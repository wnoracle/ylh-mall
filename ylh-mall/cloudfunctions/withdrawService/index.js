// Node 16 compat: expose Web Streams globals before loading the cloudbase SDK
require('./polyfill');

/**
 * 云函数：达人/驿站佣金提现与微信商家转账（新版商家转账 APIv3）
 *
 * 业务流程（用户确认收款模式，2025-01-15 后开通的新版商家转账）：
 *   1. applyWithdraw  : 小程序端凭 openid 申请提现，锁定已确认未提现的佣金明细
 *   2. reviewWithdraw : 管理员审核通过 / 驳回
 *   3. initiateTransfer: 管理员调用 /v3/fund-app/mch-transfer/transfer-bills 发起转账，
 *                        保存 package_info，状态置 waiting_confirm
 *   4. confirmReceive : 收款人本人在小程序拉起 wx.requestMerchantTransfer 确认收款
 *   5. syncWithdraw   : 主动查单兜底（回调 payCallback 亦会同步），SUCCESS 后把佣金置 settled
 *
 * 收款口径：
 *   - 可提现余额 = ylh_commissions 中 status='confirmed' 且未被有效提现单锁定的佣金合计
 *   - 提现成功后对应佣金置 settled（与既有「佣金已发放」对账口径一致）
 *   - 驳回/失败/撤销自动释放锁定，可重新申请
 *
 * 环境变量：
 *   WXPAY_MCH_ID / WXPAY_SERIAL_NO / WXPAY_PRIVATE_KEY / WXPAY_API_V3_KEY（复用收款支付配置）
 *   WXPAY_TRANSFER_SCENE_ID  必填：商户平台「商家转账-佣金报酬」场景 ID（如 100x）
 *   WXPAY_WITHDRAW_NOTIFY_URL 选填：默认复用 /payCallback 的 HTTP 访问服务地址
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const api = require('./apiv3.js');

const APPID = 'wx129ac07bfa5665a6';
const COLL_PROMOTERS = 'ylh_promoters';
const COLL_COMMISSIONS = 'ylh_commissions';
const COLL_WITHDRAWALS = 'ylh_withdrawals';
const COLL_ADMIN_SESSIONS = 'ylh_admin_sessions';

const MIN_WITHDRAW = 1000;      // 最低 10 元（分）
const MAX_WITHDRAW = 100000;    // 单笔最高 1000 元；>=2000 元微信强制校验收款人姓名（需加密），故不开放
const MAX_DAILY = 200000;       // 单码单日累计最高 2000 元
const TRANSFER_PATH = '/v3/fund-app/mch-transfer/transfer-bills';
const FALLBACK_NOTIFY_URL = 'https://wnoracle-d4gpnz6jw73489cae-1549356956.ap-shanghai.app.tcloudbase.com/payCallback';

// 占用佣金的有效提现单状态
const ACTIVE_STATUSES = ['pending', 'approved', 'paying', 'waiting_confirm', 'success'];
const IN_FLIGHT_STATUSES = ['pending', 'approved', 'paying', 'waiting_confirm'];
const FAIL_REASON_TEXT = {
  NOT_ENOUGH: '商户转账账户余额不足',
  NO_AUTH: '未开通商家转账权限或场景未配置',
  PRODUCT_AUTH_CHECK_FAIL: '未开通商家转账权限',
  REAL_NAME_CHECK_FAIL: '收款人未完成微信实名认证',
  PAYEE_ACCOUNT_ABNORMAL: '收款人微信账户异常，请完善身份信息',
  TRANSFER_QUOTA_EXCEED: '超出收款额度限制',
  TRANSFER_RISK: '转账被风控拦截',
  MERCHANT_NOT_CONFIRM: '付款验密超时',
  MERCHANT_REJECT: '付款验密被驳回',
  OVERDUE_CLOSE: '超时未确认收款，系统自动关单',
  OPENID_INVALID: '收款 openid 无效或不属于当前 appid'
};

function ok(data) { return { success: true, data: data }; }
function fail(msg) { return { success: false, error: msg }; }
function normalizeCode(code) { return String(code || '').trim().toUpperCase(); }

function currentOpenid() {
  try { return (cloud.getWXContext() && cloud.getWXContext().OPENID) || ''; }
  catch (e) { return ''; }
}

async function verifyAdminSession(token) {
  if (!token) return false;
  try {
    const s = await db.collection(COLL_ADMIN_SESSIONS)
      .where({ token: String(token), expiresAt: db.command.gt(new Date()) }).limit(1).get();
    return (s.data || []).length > 0;
  } catch (e) { return false; }
}

async function ensureCollection(name) {
  try { await db.createCollection(name); }
  catch (e) {
    const msg = (e && (e.errMsg || e.message)) || '';
    if (!/exist|已存在|already/i.test(msg)) throw e;
  }
}

function genWithdrawalNo() {
  const d = new Date();
  const day = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let rand = '';
  for (let i = 0; i < 8; i++) rand += chars[Math.floor(Math.random() * chars.length)];
  return 'W' + day + rand; // 仅字母数字、<=32 位，满足微信 out_bill_no 规范
}

function readableFailReason(code, msg) {
  if (code && FAIL_REASON_TEXT[code]) return FAIL_REASON_TEXT[code] + (msg ? '（' + msg + '）' : '');
  return msg || code || '转账失败';
}

function promoterProfile(p) {
  return {
    code: p.code,
    type: p.type || 'daren',
    name: p.type === 'station' ? (p.stationName || p.name) : p.name,
    status: p.status || 'active'
  };
}

/** 计算某推广码的可提现余额：只锁定 confirmed 且未被有效提现单占用的佣金 */
async function calcWallet(code) {
  const commRes = await db.collection(COLL_COMMISSIONS)
    .where({ promoterCode: code, status: 'confirmed' }).limit(1000).get();
  const comms = commRes.data || [];

  const wdRes = await db.collection(COLL_WITHDRAWALS)
    .where({ code: code, status: db.command.in(ACTIVE_STATUSES) }).limit(100).get();
  const wds = wdRes.data || [];

  const locked = {};
  let withdrawnFee = 0;
  for (const w of wds) {
    for (const no of (w.lockedCommissionNos || [])) locked[no] = true;
    if (w.status === 'success') withdrawnFee += Number(w.amount) || 0;
  }

  const available = comms.filter(function (c) { return !locked[c.orderNo]; });
  let availableFee = 0;
  for (const c of available) availableFee += Number(c.commission) || 0;

  const pendingRes = await db.collection(COLL_COMMISSIONS)
    .where({ promoterCode: code, status: 'pending' }).limit(1000).get();
  let pendingFee = 0;
  for (const c of (pendingRes.data || [])) pendingFee += Number(c.commission) || 0;

  return {
    code: code,
    availableFee: availableFee,
    pendingFee: pendingFee,
    withdrawnFee: withdrawnFee,
    minFee: MIN_WITHDRAW,
    maxFee: MAX_WITHDRAW,
    channel: 'wechat_balance',
    channelReady: !!currentOpenid()
  };
}

/** 把提现单推进到终态：成功时同步佣金明细为 settled，失败时自动释放锁定 */
async function finalizeWithdrawal(w, status, extra) {
  const upd = Object.assign({ status: status, updatedAt: Date.now() }, extra || {});
  if (status === 'success') upd.paidAt = Date.now();
  await db.collection(COLL_WITHDRAWALS).doc(w._id).update({ data: upd });
  if (status === 'success') {
    const nos = w.lockedCommissionNos || [];
    for (const no of nos) {
      try {
        await db.collection(COLL_COMMISSIONS)
          .where({ orderNo: no, promoterCode: w.code, status: 'confirmed' })
          .update({ data: { status: 'settled', withdrawalNo: w.withdrawalNo, updatedAt: db.serverDate() } });
      } catch (e) {}
    }
  }
}

/** 调用微信查单接口核对转账单状态 */
async function queryTransferBill(outBillNo) {
  const path = TRANSFER_PATH + '/out-bill-no/' + encodeURIComponent(outBillNo);
  return api.requestApi('GET', path, null);
}

exports.main = async (event) => {
  const action = (event && event.action) || '';
  try {
    await ensureCollection(COLL_WITHDRAWALS);
  } catch (e) {
    return fail('提现集合初始化失败：' + ((e && (e.errMsg || e.message)) || e));
  }

  try {
    /* ================= 达人/驿站侧（小程序 openid 鉴权） ================= */
    if (action === 'getMyWallet' || action === 'applyWithdraw' || action === 'cancelWithdraw' || action === 'confirmReceive') {
      const openid = currentOpenid();
      if (!openid) return fail('无法获取微信身份，请在微信中打开小程序');
      const pres = await db.collection(COLL_PROMOTERS).where({ openid: openid }).limit(1).get();
      const p = (pres.data || [])[0];
      if (!p || p.status !== 'active') return fail('当前微信未绑定启用中的推广码，请先绑定或联系管理员');

      if (action === 'getMyWallet') {
        const wallet = await calcWallet(p.code);
        const res = await db.collection(COLL_WITHDRAWALS)
          .where({ code: p.code }).orderBy('createdAt', 'desc').limit(50).get();
        const list = (res.data || []).map(function (w) {
          const copy = Object.assign({}, w);
          delete copy._id;
          delete copy.openid;
          // packageInfo 仅下发给收款人本人，用于拉起确认收款页
          return copy;
        });
        return ok({ profile: promoterProfile(p), wallet: wallet, list: list });
      }

      if (action === 'applyWithdraw') {
        const amount = Number(event.amount);
        if (!Number.isInteger(amount) || amount < MIN_WITHDRAW || amount > MAX_WITHDRAW) {
          return fail('提现金额需在 ￥' + (MIN_WITHDRAW / 100).toFixed(2) + ' ~ ￥' + (MAX_WITHDRAW / 100).toFixed(2) + ' 之间');
        }
        const inflight = await db.collection(COLL_WITHDRAWALS)
          .where({ code: p.code, status: db.command.in(IN_FLIGHT_STATUSES) }).limit(1).get();
        if ((inflight.data || []).length) return fail('已有处理中的提现申请，请等待完成后再申请');

        // 单日累计限额
        const startOfDay = new Date();
        startOfDay.setHours(0, 0, 0, 0);
        const todayRes = await db.collection(COLL_WITHDRAWALS)
          .where({ code: p.code, createdAt: db.command.gte(startOfDay.getTime()) }).limit(100).get();
        let todayFee = 0;
        for (const w of (todayRes.data || [])) {
          if (w.status !== 'rejected' && w.status !== 'failed') todayFee += Number(w.amount) || 0;
        }
        if (todayFee + amount > MAX_DAILY) {
          return fail('今日累计提现不能超过 ￥' + (MAX_DAILY / 100).toFixed(2));
        }

        // 按时间正序锁定已确认未占用的佣金明细
        const commRes = await db.collection(COLL_COMMISSIONS)
          .where({ promoterCode: p.code, status: 'confirmed' }).orderBy('createdAt', 'asc').limit(1000).get();
        const occupied = await db.collection(COLL_WITHDRAWALS)
          .where({ code: p.code, status: db.command.in(ACTIVE_STATUSES) }).limit(100).get();
        const locked = {};
        for (const w of (occupied.data || [])) {
          for (const no of (w.lockedCommissionNos || [])) locked[no] = true;
        }
        let sum = 0;
        const chosen = [];
        for (const c of (commRes.data || [])) {
          if (locked[c.orderNo]) continue;
          chosen.push(c.orderNo);
          sum += Number(c.commission) || 0;
          if (sum >= amount) break;
        }
        if (sum < amount) return fail('可提现余额不足，当前可提 ￥' + ((sum) / 100).toFixed(2));

        const now = Date.now();
        const withdrawalNo = genWithdrawalNo();
        await db.collection(COLL_WITHDRAWALS).add({
          data: {
            withdrawalNo: withdrawalNo,
            code: p.code,
            promoterType: p.type || 'daren',
            promoterName: p.type === 'station' ? (p.stationName || p.name) : p.name,
            openid: openid,
            amount: amount,
            channel: 'wechat_balance',
            status: 'pending',
            lockedCommissionNos: chosen,
            state: '',
            transferBillNo: '',
            packageInfo: '',
            failReason: '',
            createdAt: now,
            updatedAt: now
          }
        });
        return ok({ withdrawalNo: withdrawalNo, amount: amount, lockedCount: chosen.length });
      }

      if (action === 'cancelWithdraw') {
        const no = String(event.withdrawalNo || '').trim();
        const res = await db.collection(COLL_WITHDRAWALS).where({ withdrawalNo: no, openid: openid }).limit(1).get();
        const w = (res.data || [])[0];
        if (!w) return fail('提现单不存在');
        if (w.status !== 'pending') return fail('仅待审核的提现单可自行取消');
        await db.collection(COLL_WITHDRAWALS).doc(w._id).update({
          data: { status: 'rejected', failReason: '用户主动取消', updatedAt: Date.now() }
        });
        return ok({ withdrawalNo: no, status: 'rejected' });
      }

      if (action === 'confirmReceive') {
        // 拉起前端 wx.requestMerchantTransfer 所需的参数（仅收款人本人可取）
        const no = String(event.withdrawalNo || '').trim();
        const res = await db.collection(COLL_WITHDRAWALS).where({ withdrawalNo: no, openid: openid }).limit(1).get();
        const w = (res.data || [])[0];
        if (!w) return fail('提现单不存在');
        if (w.status === 'waiting_confirm' && w.packageInfo) {
          return ok({
            withdrawalNo: no,
            mchId: api.getConfig().mchId,
            appId: APPID,
            package: w.packageInfo
          });
        }
        // 单据状态可能已变化，主动查单兜底
        if (w.status === 'paying' || w.status === 'waiting_confirm') {
          return syncSingleBill(w);
        }
        return fail('当前提现单无需确认收款（状态：' + w.status + '）');
      }
    }

    /* ---------- 查单同步：收款人本人或管理员均可调用 ---------- */
    if (action === 'syncWithdraw') {
      const no = String(event.withdrawalNo || '').trim();
      const res = await db.collection(COLL_WITHDRAWALS).where({ withdrawalNo: no }).limit(1).get();
      const w = (res.data || [])[0];
      if (!w) return fail('提现单不存在');
      const openid = currentOpenid();
      if (w.openid !== openid && !(await verifyAdminSession(event.token || ''))) {
        return fail('无权查询该提现单');
      }
      if (!w.transferBillNo) return fail('该单尚未发起微信转账，无需查单');
      return syncSingleBill(w);
    }

    /* ================= 管理员侧（会话 token 鉴权） ================= */
    const adminToken = event.token || '';
    if (!(await verifyAdminSession(adminToken))) return fail('管理员未登录或登录已过期');

    if (action === 'listWithdrawals') {
      const res = await db.collection(COLL_WITHDRAWALS).orderBy('createdAt', 'desc').limit(100).get();
      const list = (res.data || []).map(function (w) {
        const copy = Object.assign({}, w);
        delete copy.packageInfo; // 不向管理端暴露收款拉起凭证
        return copy;
      });
      return ok(list);
    }

    if (action === 'reviewWithdraw') {
      const no = String(event.withdrawalNo || '').trim();
      const status = event.status === 'reject' ? 'rejected' : 'approved';
      const reason = String(event.reason || '').trim();
      const res = await db.collection(COLL_WITHDRAWALS).where({ withdrawalNo: no, status: 'pending' }).limit(1).get();
      const w = (res.data || [])[0];
      if (!w) return fail('提现单不存在或已处理');
      await db.collection(COLL_WITHDRAWALS).doc(w._id).update({
        data: {
          status: status,
          failReason: status === 'rejected' ? (reason || '管理员驳回') : '',
          reviewedAt: Date.now(),
          updatedAt: Date.now()
        }
      });
      return ok({ withdrawalNo: no, status: status });
    }

    if (action === 'initiateTransfer') {
      const no = String(event.withdrawalNo || '').trim();
      const sceneId = String(process.env.WXPAY_TRANSFER_SCENE_ID || '').trim();
      if (!sceneId) {
        return fail('未配置转账场景：请在商户平台开通「商家转账-佣金报酬」获取场景 ID，并配置云函数环境变量 WXPAY_TRANSFER_SCENE_ID');
      }
      const cfg = api.getConfig();
      if (!cfg.mchId || !cfg.privateKey) {
        return fail('微信支付商户配置缺失：' + (cfg.privateKeyError || '请检查 WXPAY_MCH_ID / WXPAY_PRIVATE_KEY'));
      }
      const res = await db.collection(COLL_WITHDRAWALS).where({ withdrawalNo: no }).limit(1).get();
      const w = (res.data || [])[0];
      if (!w) return fail('提现单不存在');
      if (w.status !== 'approved' && w.status !== 'failed' && w.status !== 'paying') {
        return fail('仅审核通过或转账失败的提现单可发起转账（当前：' + w.status + '）');
      }
      // 转账中禁止重复发起，防止重复出款
      if (w.status === 'paying' && w.transferBillNo) return fail('该单已发起转账，请先查单确认结果');
      if (w.status === 'failed' && w.transferBillNo) {
        return fail('该单已有微信转账单号，为避免重复出款请使用「查单同步」核实；如确需重发请先撤销原转账单');
      }

      // 原子占位：仅 approved 可进入 paying
      if (w.status === 'approved') {
        const claim = await db.collection(COLL_WITHDRAWALS)
          .where({ _id: w._id, status: 'approved' })
          .update({ data: { status: 'paying', updatedAt: Date.now() } });
        if (!(claim && claim.stats && claim.stats.updated)) return fail('提现单状态已变化，请刷新后重试');
      }

      const body = {
        appid: APPID,
        out_bill_no: w.withdrawalNo,
        transfer_scene_id: sceneId,
        openid: w.openid,
        transfer_amount: Number(w.amount),
        transfer_remark: '钰洛禾佣金提现',
        notify_url: process.env.WXPAY_WITHDRAW_NOTIFY_URL || FALLBACK_NOTIFY_URL,
        transfer_scene_report_infos: [
          { info_type: '岗位类型', info_content: w.promoterType === 'station' ? '联盟驿站' : '推广达人' },
          { info_type: '报酬说明', info_content: '钰洛禾商城销售佣金提现' }
        ]
      };
      let r;
      try {
        r = await api.requestApi('POST', TRANSFER_PATH, body);
      } catch (e) {
        return fail('微信转账接口请求异常：' + ((e && e.message) || e));
      }
      const d = (r && r.data) || {};
      const state = d.state || '';
      const extra = {
        state: state,
        transferBillNo: d.transfer_bill_no || '',
        transferCreatedAt: d.create_time || '',
        lastError: r.status === 200 ? '' : JSON.stringify(d).slice(0, 500),
        updatedAt: Date.now()
      };
      if (r.status === 200 && state === 'WAIT_USER_CONFIRM') {
        extra.status = 'waiting_confirm';
        extra.packageInfo = d.package_info || '';
        await db.collection(COLL_WITHDRAWALS).doc(w._id).update({ data: extra });
        return ok({ withdrawalNo: no, state: state, message: '转账已发起，请通知收款人在小程序「确认收款」' });
      }
      if (r.status === 200 && state === 'SUCCESS') {
        await finalizeWithdrawal(w, 'success', extra);
        return ok({ withdrawalNo: no, state: state, message: '转账已成功' });
      }
      if (r.status === 200 && (state === 'FAIL' || state === 'CANCELLED')) {
        extra.status = 'failed';
        extra.failReason = readableFailReason(d.code || d.error_code, d.message || d.fail_reason);
        await db.collection(COLL_WITHDRAWALS).doc(w._id).update({ data: extra });
        return fail('转账失败：' + extra.failReason);
      }
      // ACCEPTED / PROCESSING / TRANSFERING 或 HTTP 非 200：保留原商户单号，等待查单
      await db.collection(COLL_WITHDRAWALS).doc(w._id).update({ data: extra });
      return fail(r.status === 200
        ? '转账单状态为 ' + state + '，请使用「查单同步」确认结果，切勿更换单号重试'
        : '微信受理异常（HTTP ' + r.status + '）：' + readableFailReason(d.code, d.message) + '；请用「查单同步」确认原单结果');
    }

    if (action === 'cancelTransfer') {
      const no = String(event.withdrawalNo || '').trim();
      const res = await db.collection(COLL_WITHDRAWALS).where({ withdrawalNo: no }).limit(1).get();
      const w = (res.data || [])[0];
      if (!w) return fail('提现单不存在');
      if (w.status !== 'waiting_confirm' && w.status !== 'paying') return fail('仅待确认收款/处理中的转账可撤销');
      const path = TRANSFER_PATH + '/out-bill-no/' + encodeURIComponent(w.withdrawalNo) + '/cancel';
      const r = await api.requestApi('POST', path, {});
      if (r.status === 200) {
        await db.collection(COLL_WITHDRAWALS).doc(w._id).update({
          data: { status: 'cancelling', updatedAt: Date.now(), state: (r.data && r.data.state) || 'CANCELING' }
        });
        return ok({ withdrawalNo: no, message: '撤销请求已受理，请稍后点「查单同步」确认' });
      }
      return fail('撤销失败：' + readableFailReason(r.data && r.data.code, r.data && r.data.message));
    }
  } catch (e) {
    return fail('处理失败：' + ((e && (e.errMsg || e.message)) || e));
  }
  return fail('未知 action: ' + action);
};

/** 查单并按微信状态收口 */
async function syncSingleBill(w) {
  let r;
  try { r = await queryTransferBill(w.withdrawalNo); }
  catch (e) { return fail('查单请求异常：' + ((e && e.message) || e)); }
  const d = (r && r.data) || {};
  const state = d.state || '';
  if (r.status !== 200 || !state) {
    return fail('查单失败：' + readableFailReason(d.code, d.message));
  }
  const extra = { state: state, updatedAt: Date.now() };
  if (d.transfer_bill_no) extra.transferBillNo = d.transfer_bill_no;
  if (d.package_info) extra.packageInfo = d.package_info;

  if (state === 'SUCCESS') {
    await finalizeWithdrawal(w, 'success', extra);
    return ok({ withdrawalNo: w.withdrawalNo, status: 'success', message: '转账已成功到账' });
  }
  if (state === 'FAIL' || state === 'CANCELLED') {
    extra.status = 'failed';
    extra.failReason = readableFailReason(d.fail_reason || d.code, d.message);
    await db.collection(COLL_WITHDRAWALS).doc(w._id).update({ data: extra });
    return ok({ withdrawalNo: w.withdrawalNo, status: 'failed', message: extra.failReason });
  }
  extra.status = state === 'WAIT_USER_CONFIRM' ? 'waiting_confirm' : 'paying';
  await db.collection(COLL_WITHDRAWALS).doc(w._id).update({ data: extra });
  return ok({
    withdrawalNo: w.withdrawalNo,
    status: extra.status,
    message: state === 'WAIT_USER_CONFIRM' ? '等待收款人确认收款' : '转账处理中：' + state
  });
}

/** 供 payCallback 回调复用：按 out_bill_no 收口（通过云函数直接调用本函数 action=syncCallback） */
exports.finalizeByBillNo = async function (outBillNo, state, failReason) {
  const res = await db.collection(COLL_WITHDRAWALS).where({ withdrawalNo: outBillNo }).limit(1).get();
  const w = (res.data || [])[0];
  if (!w) return { ignored: true };
  if (w.status === 'success') return { duplicate: true };
  if (state === 'SUCCESS') {
    await finalizeWithdrawal(w, 'success', { state: state });
    return { updated: 'success' };
  }
  if (state === 'FAIL' || state === 'CANCELLED') {
    await db.collection(COLL_WITHDRAWALS).doc(w._id).update({
      data: { status: 'failed', state: state, failReason: readableFailReason(failReason, ''), updatedAt: Date.now() }
    });
    return { updated: 'failed' };
  }
  return { ignored: true };
};
