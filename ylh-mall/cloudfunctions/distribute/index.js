// Node 16 compat: expose Web Streams globals before loading the cloudbase SDK
require('./polyfill');

/**
 * 云函数：分销/驿站归因与佣金明细（顾客侧）
 *
 * 一级直推佣金制（与《推广合作协议》口径一致）：
 * - 达人/驿站推广码由 managePromoters 云函数录入 ylh_promoters 集合；
 * - 带码订单由小程序端下单后调用 addCommission 记入佣金明细（pending）；
 * - 公司人工对账后在管理端把明细置为 confirmed（已确认）/ settled（已结算）；
 * - 代码不做自动打款，结算动作由公司财务线下完成。
 *
 * 支持的 action：
 *   - checkPromoter    : 校验推广码是否有效（推广中心绑定时用）
 *   - addCommission    : 带码订单记佣金（幂等，按 orderNo 去重；虚拟商品跳过）
 *   - queryCommissions : 按推广码查询佣金统计与明细（推广中心用）
 *   - getStations      : 读取启用中的驿站自提点（结算页用）
 *   - getPromoterSelf  : 读取当前微信 openid 绑定的推广码身份（达人/驿站面板用）
 *   - bindSelf         : 将当前微信 openid 绑定到推广码（一人一码、一码一绑定）
 *   - unbindSelf       : 解除当前微信 openid 的推广码绑定
 *
 * 集合（首次调用自动创建，重复创建安全）：
 *   ylh_promoters   推广码档案（code 唯一）
 *   ylh_commissions 佣金明细（orderNo 唯一）
 *
 * 部署：右键本目录 → 上传并部署：云端安装依赖
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const COLL_PROMOTERS = 'ylh_promoters';
const COLL_COMMISSIONS = 'ylh_commissions';

/** 默认佣金比例（万分比）：5%。单个推广人可在 managePromoters 里单独覆盖（上限 20%） */
const DEFAULT_RATE = 500;

/** 单笔佣金上限（万分比 2000 = 20%），防误录离谱比例 */
const MAX_RATE = 2000;

function ok(data) { return { success: true, data: data }; }
function fail(msg) { return { success: false, error: msg }; }

/** 幂等建集合：已存在视为成功 */
async function ensureCollections() {
  for (const name of [COLL_PROMOTERS, COLL_COMMISSIONS]) {
    try {
      await db.createCollection(name);
    } catch (e) {
      const msg = (e && (e.errMsg || e.message)) || '';
      if (!/exist|已存在|already/i.test(msg)) throw e;
    }
  }
}

function normalizeCode(code) {
  return String(code || '').trim().toUpperCase();
}

function currentOpenid() {
  try {
    return (cloud.getWXContext() && cloud.getWXContext().OPENID) || '';
  } catch (e) { return ''; }
}

/** 按当前调用者 openid 查找已绑定的推广码档案 */
async function findBoundPromoter(openid) {
  if (!openid) return null;
  const res = await db.collection(COLL_PROMOTERS).where({ openid: openid }).limit(1).get();
  return (res.data || [])[0] || null;
}

function promoterProfile(p) {
  return {
    code: p.code,
    type: p.type || 'daren',
    name: p.type === 'station' ? (p.stationName || p.name) : p.name,
    rate: Math.min(Math.max(Number(p.commissionRate) || DEFAULT_RATE, 0), MAX_RATE),
    status: p.status || 'active'
  };
}

exports.main = async (event) => {
  const action = (event && event.action) || '';

  try {
    await ensureCollections();
  } catch (e) {
    return fail('数据库集合初始化失败：' + ((e && (e.errMsg || e.message)) || e));
  }

  try {
    /* ---------- 校验推广码（公开） ---------- */
    if (action === 'checkPromoter') {
      const code = normalizeCode(event.code);
      if (!code) return fail('缺少推广码');
      const res = await db.collection(COLL_PROMOTERS).where({ code: code, status: 'active' }).get();
      const p = (res.data || [])[0];
      if (!p) return ok({ exists: false });
      return ok({
        exists: true,
        type: p.type || 'daren',
        name: p.type === 'station' ? (p.stationName || p.name) : p.name
      });
    }

    /* ---------- 达人/驿站身份：读取当前微信已绑定的推广码 ---------- */
    if (action === 'getPromoterSelf') {
      const openid = currentOpenid();
      if (!openid) return fail('无法获取微信身份，请在微信中打开小程序');
      const bound = await findBoundPromoter(openid);
      if (!bound) return ok({ bound: false });
      return ok(Object.assign({ bound: true }, promoterProfile(bound)));
    }

    /* ---------- 达人/驿站身份：绑定当前微信到推广码（开放码校验 + 归属互斥） ---------- */
    if (action === 'bindSelf') {
      const openid = currentOpenid();
      if (!openid) return fail('无法获取微信身份，请在微信中打开小程序');
      const code = normalizeCode(event.code);
      if (!/^Y[0-9A-Z]{3,7}$/.test(code)) return fail('推广码格式不正确');

      const already = await findBoundPromoter(openid);
      if (already && already.code !== code) {
        return fail('当前微信已绑定推广码 ' + already.code + '，请先解除绑定');
      }
      const pres = await db.collection(COLL_PROMOTERS).where({ code: code }).limit(1).get();
      const p = (pres.data || [])[0];
      if (!p || p.status !== 'active') return fail('推广码无效或未启用，请联系管理员');
      if (p.openid && p.openid !== openid) {
        return fail('该推广码已绑定其他微信账号，请联系管理员解绑后再试');
      }
      await db.collection(COLL_PROMOTERS).doc(p._id).update({
        data: { openid: openid, boundAt: db.serverDate(), updatedAt: db.serverDate() }
      });
      return ok(Object.assign({ bound: true }, promoterProfile(p)));
    }

    /* ---------- 达人/驿站身份：解除当前微信的推广码绑定 ---------- */
    if (action === 'unbindSelf') {
      const openid = currentOpenid();
      if (!openid) return fail('无法获取微信身份，请在微信中打开小程序');
      const bound = await findBoundPromoter(openid);
      if (!bound) return ok({ unbound: false });
      await db.collection(COLL_PROMOTERS).doc(bound._id).update({
        data: { openid: '', boundAt: null, updatedAt: db.serverDate() }
      });
      return ok({ unbound: true, code: bound.code });
    }

    /* ---------- 带码订单记佣金（幂等） ---------- */
    if (action === 'addCommission') {
      const orderNo = String(event.orderNo || '').trim();
      const code = normalizeCode(event.promoterCode);
      const total = Number(event.total) || 0;
      if (!orderNo) return fail('缺少订单号');
      if (!code) return fail('缺少推广码');
      if (total <= 0) return fail('订单金额无效');
      if (event.virtual) return ok({ skipped: true, reason: 'virtual' });

      // 幂等：同一订单只记一次
      const dup = await db.collection(COLL_COMMISSIONS).where({ orderNo: orderNo }).get();
      if ((dup.data || []).length > 0) {
        return ok({ duplicated: true, orderNo: orderNo });
      }

      const pres = await db.collection(COLL_PROMOTERS).where({ code: code, status: 'active' }).get();
      const promoter = (pres.data || [])[0];
      if (!promoter) return fail('推广码无效或未启用');

      // 新客判断：该推广码下首笔成交订单视为"新客"，用于驿站联盟引流归因展示
      let isNewCustomer = false;
      try {
        const hist = await db.collection(COLL_COMMISSIONS).where({ promoterCode: code }).count();
        isNewCustomer = (hist.total || 0) === 0;
      } catch (e) { isNewCustomer = false; }

      const rate = Math.min(Math.max(Number(promoter.commissionRate) || DEFAULT_RATE, 0), MAX_RATE);
      const commission = Math.round(total * rate / 10000);
      const rec = await db.collection(COLL_COMMISSIONS).add({
        data: {
          orderNo: orderNo,
          orderTotal: total,
          promoterCode: code,
          promoterType: promoter.type || 'daren',
          promoterName: promoter.name || '',
          rate: rate,
          commission: commission,
          isNewCustomer: isNewCustomer,
          status: 'pending',       // pending 待确认 → confirmed 已确认 → settled 已结算
          createdAt: db.serverDate(),
          updatedAt: db.serverDate()
        }
      });
      return ok({ id: rec && rec._id, commission: commission, rate: rate });
    }

    /* ---------- 推广中心：佣金与销售统计（按当前微信 openid 鉴权，不接受任意推广码） ---------- */
    if (action === 'queryCommissions') {
      const openid = currentOpenid();
      if (!openid) return fail('无法获取微信身份，请在微信中打开小程序');
      const bound = await findBoundPromoter(openid);
      if (!bound) return fail('尚未绑定推广码，请先绑定后再查看');
      const reqCode = normalizeCode(event.code);
      if (reqCode && reqCode !== bound.code) return fail('无权查看其他推广码的佣金数据');

      const res = await db.collection(COLL_COMMISSIONS)
        .where({ promoterCode: bound.code })
        .orderBy('createdAt', 'desc')
        .limit(100)
        .get();
      const list = res.data || [];
      const summary = { pending: 0, confirmed: 0, settled: 0, cancelled: 0 };
      let salesTotal = 0;
      const orderSet = {};
      for (const x of list) {
        const s = x.status || 'pending';
        if (summary[s] !== undefined) summary[s] += Number(x.commission) || 0;
        if (s !== 'cancelled') {
          salesTotal += Number(x.orderTotal) || 0;
          if (x.orderNo) orderSet[x.orderNo] = true;
        }
      }
      return ok({
        profile: promoterProfile(bound),
        salesTotal: salesTotal,
        orderCount: Object.keys(orderSet).length,
        summary: summary,
        list: list.map(function (d) {
          const copy = Object.assign({}, d);
          delete copy._id;
          delete copy.openid;
          // 只返回订单号尾号，避免泄露顾客完整订单号
          copy.orderNo = String(copy.orderNo || '').slice(-6);
          return copy;
        })
      });
    }

    /* ---------- 结算页：启用中的自提点 ---------- */
    if (action === 'getStations') {
      const res = await db.collection(COLL_PROMOTERS)
        .where({ type: 'station', status: 'active' })
        .limit(50)
        .get();
      const stations = (res.data || []).map(function (p) {
        return {
          code: p.code,
          name: p.stationName || p.name || '',
          address: p.stationAddress || '',
          phone: p.phone || '',
          hours: p.hours || '',
          status: 'active'
        };
      });
      return ok(stations);
    }

    /* ---------- 驿站引流商品：读取某驿站配置的引流商品详情 ---------- */
    if (action === 'getStationDrain') {
      const code = normalizeCode(event.code);
      if (!code) return fail('缺少推广码');
      const pres = await db.collection(COLL_PROMOTERS).where({ code: code, status: 'active' }).get();
      const station = (pres.data || [])[0];
      if (!station) return ok({ station: null, products: [] });
      const ids = Array.isArray(station.drainProductIds) ? station.drainProductIds : [];
      let products = [];
      if (ids.length) {
        try {
          const res = await db.collection('ylh_products').where({ id: db.command.in(ids) }).get();
          products = (res.data || []).filter(function (p) { return p && p.onSale !== false; });
        } catch (e) { products = []; }
      }
      return ok({
        station: {
          code: station.code,
          name: station.stationName || station.name || '',
          address: station.stationAddress || '',
          phone: station.phone || ''
        },
        products: products
      });
    }

    return fail('未知 action: ' + action);
  } catch (e) {
    return fail('处理失败：' + ((e && (e.errMsg || e.message)) || e));
  }
};
