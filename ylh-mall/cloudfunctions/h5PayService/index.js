// Node 16 compat: expose Web Streams globals before loading the cloudbase SDK
require('./polyfill');

/**
 * 云函数：H5 商城订单服务（微信 H5 支付 MWEB + 云端订单 + 佣金归因）
 *
 * 为什么需要本函数：H5 是纯静态站点，下单金额必须由服务端按云端商品库重新
 * 计算校验（防止客户端改价），订单也要云端存储（支付回调/查单/佣金对账都需要）。
 *
 * 调用方式（HTTP 访问服务，格式为网关事件）：
 *   POST https://<HTTP访问服务地址>/<路径>
 *   body: JSON { action, ...payload }
 * 网关模式下 event = { path, headers, queryParams, body }
 * 云开发控制台「测试」或云函数直接调用时 event 为扁平 JSON。
 *
 * 支持的 action：
 *   - createOrder : 校验并创建云端订单；payMethod=wechat 且支付已配置时
 *                   调 APIv3 H5 支付（MWEB）返回 payUrl；cod 或未配置时降级
 *                   返回 degraded=true（前端如实提示客服确认收款）
 *   - queryOrder  : 按订单号查微信支付结果，同步云端订单状态与佣金
 *   - getStations     : 启用中的驿站自提点
 *   - promoterLogin   : 推广码 + 管理员分配的 H5 访问口令登录，签发云端会话 token
 *   - promoterSelf    : 校验当前 H5 会话
 *   - promoterLogout  : 退出并销毁会话
 *   - queryCommissions: 凭云端会话 token 查询销售与佣金统计（不接受任意推广码）
 *
 * 集合：
 *   ylh_h5orders         H5 云端订单（orderNo 唯一，金额为服务端重算值）
 *   ylh_promoters        复用推广码档案（distribute 云函数同库，含 h5Passcode）
 *   ylh_commissions      复用佣金明细
 *   ylh_promoter_sessions H5 推广会话（token 仅存 sha256 哈希，7 天有效）
 *
 * 环境变量（与 createWxPayOrder 相同）：
 *   WXPAY_MCH_ID / WXPAY_SERIAL_NO / WXPAY_PRIVATE_KEY /（可选 WXPAY_NOTIFY_URL）
 *
 * 部署：右键本目录 → 上传并部署：云端安装依赖
 *       然后在云开发控制台为它开通「HTTP 访问服务」，把地址填到 H5 端配置。
 */
const cloud = require('wx-server-sdk');
const crypto = require('crypto');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const api = require('./apiv3.js');

const COLL_SESSIONS = 'ylh_promoter_sessions';
const H5_SESSION_DAYS = 7;

const APPID = 'wx129ac07bfa5665a6';
const MWEB_PATH = '/v3/pay/transactions/h5';
const NATIVE_PATH = '/v3/pay/transactions/native';
const QUERY_PATH_PREFIX = '/v3/pay/transactions/out-trade-no/';

const H5_ORDER_HOST = process.env.H5_ORDER_HOST || ''; // 如 https://ylh.example.com，用于支付后跳回
const DEFAULT_RATE = 500;
const MAX_RATE = 2000;
const FREE_SHIPPING = 9900;
const SHIPPING_FEE = 800;

function ok(data) { return { success: true, data: data }; }
function fail(msg) { return { success: false, error: msg }; }

function normalizeCode(code) { return String(code || '').trim().toUpperCase(); }
function genToken() { return crypto.randomBytes(24).toString('base64url'); }
function hashToken(t) { return crypto.createHash('sha256').update(String(t || '')).digest('hex'); }

function promoterProfile(p) {
  return {
    code: p.code,
    type: p.type || 'daren',
    name: p.type === 'station' ? (p.stationName || p.name) : p.name,
    rate: Math.min(Math.max(Number(p.commissionRate) || DEFAULT_RATE, 0), MAX_RATE),
    status: p.status || 'active'
  };
}

/** 校验 H5 推广会话：只认云端签发的随机 token，不信任客户端传入的推广码 */
async function verifyPromoterSession(token) {
  const t = String(token || '').trim();
  if (t.length < 20) return null;
  await ensureCollection(COLL_SESSIONS);
  const res = await db.collection(COLL_SESSIONS).where({ tokenHash: hashToken(t) }).limit(1).get();
  const s = (res.data || [])[0];
  if (!s) return null;
  if (!s.expiresAt || Number(s.expiresAt) <= Date.now()) {
    try { await db.collection(COLL_SESSIONS).doc(s._id).remove(); } catch (e) {}
    return null;
  }
  const pres = await db.collection('ylh_promoters').where({ code: s.code }).limit(1).get();
  const p = (pres.data || [])[0];
  // 推广码停用或管理员重置 H5 口令后，旧会话立即失效
  if (!p || p.status !== 'active' || !p.h5Passcode) return null;
  return { session: s, promoter: p };
}

/** 兼容两种入口：网关事件（body/headers）与直接调用（扁平字段） */
function parseEvent(event) {
  if (event && typeof event.body === 'string' && event.body) {
    let payload = {};
    try { payload = JSON.parse(event.body); } catch (e) { payload = {}; }
    const headers = event.headers || {};
    const ip = headers['x-forwarded-for'] || headers['X-Forwarded-For'] || '';
    return { action: payload.action || '', payload: payload, clientIp: String(ip).split(',')[0].trim() };
  }
  return { action: (event && event.action) || '', payload: event || {}, clientIp: '' };
}

/** 服务端按云端商品库重算订单金额（不信任客户端价格） */
async function recomputeOrder(payload) {
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (!items.length) return { error: '订单缺少商品' };
  const orderItems = [];
  let goods = 0;
  let allVirtual = true;
  for (const it of items) {
    const qty = Math.max(1, Math.min(999, Number(it.qty) || 1));
    const res = await db.collection('ylh_products').where({ id: String(it.id || '') }).get();
    const p = (res.data || [])[0];
    if (!p) return { error: '商品不存在或已下架：' + (it.id || '') };
    const price = Number(p.price) || 0;
    if (price <= 0) return { error: '商品价格无效：' + p.id };
    orderItems.push({ id: p.id, name: p.name, spec: p.spec || '', price: price, qty: qty, tone: p.tone || 'amber', virtual: !!p.virtual });
    goods += price * qty;
    if (!p.virtual) allVirtual = false;
  }
  const pickup = payload.deliveryMode === 'pickup' && !allVirtual;
  const freight = allVirtual ? 0 : (pickup ? 0 : (goods >= FREE_SHIPPING ? 0 : SHIPPING_FEE));
  return { items: orderItems, goods: goods, freight: freight, total: goods + freight, allVirtual: allVirtual, pickup: pickup };
}

/** 佣金明细（幂等，与 distribute 云函数同口径） */
async function addCommission(orderNo, total, code, virtual) {
  if (!code || virtual) return null;
  const norm = String(code).trim().toUpperCase();
  try {
    const dup = await db.collection('ylh_commissions').where({ orderNo: orderNo }).get();
    if ((dup.data || []).length) return null;
    const pres = await db.collection('ylh_promoters').where({ code: norm, status: 'active' }).get();
    const promoter = (pres.data || [])[0];
    if (!promoter) return null;
    const rate = Math.min(Math.max(Number(promoter.commissionRate) || DEFAULT_RATE, 0), MAX_RATE);
    const commission = Math.round(total * rate / 10000);
    await db.collection('ylh_commissions').add({
      data: {
        orderNo: orderNo, orderTotal: total, promoterCode: norm,
        promoterType: promoter.type || 'daren', promoterName: promoter.name || '',
        rate: rate, commission: commission, status: 'pending',
        source: 'h5', createdAt: db.serverDate(), updatedAt: db.serverDate()
      }
    });
    return commission;
  } catch (e) {
    return null;
  }
}

async function ensureCollection(name) {
  try { await db.createCollection(name); }
  catch (e) {
    const msg = (e && (e.errMsg || e.message)) || '';
    if (!/exist|已存在|already/i.test(msg)) throw e;
  }
}

exports.main = async (event) => {
  const { action, payload, clientIp } = parseEvent(event);

  try {
    await ensureCollection('ylh_h5orders');
  } catch (e) {
    return fail('集合初始化失败：' + ((e && (e.errMsg || e.message)) || e));
  }

  try {
    /* ---------- H5 商品同步：读取云端在售商品（公开，供 H5 前端渲染） ---------- */
    if (action === 'listProducts') {
      try {
        const res = await db.collection('ylh_products').limit(100).get();
        const list = (res.data || [])
          .map(function (d) {
            const c = Object.assign({}, d);
            delete c._id; delete c.createdAt; delete c.updatedAt;
            return c;
          })
          .filter(function (p) { return p && p.onSale !== false; });
        list.sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); });
        // 后台上传的图片是云存储 fileID（cloud://），H5 不能直接渲染，转成临时 https 地址
        const cloudIds = list
          .filter(function (p) { return typeof p.image === 'string' && p.image.indexOf('cloud://') === 0; })
          .map(function (p) { return p.image; });
        if (cloudIds.length) {
          try {
            const t = await cloud.getTempFileURL({ fileList: cloudIds });
            const map = {};
            (t.fileList || []).forEach(function (f) { if (f && f.tempFileURL) map[f.fileID] = f.tempFileURL; });
            list.forEach(function (p) { if (p.image && map[p.image]) p.image = map[p.image]; });
          } catch (e) { /* 转换失败保留原 fileID，H5 端做兜底 */ }
        }
        return ok(list);
      } catch (e) {
        return fail('读取商品失败：' + ((e && (e.errMsg || e.message)) || e));
      }
    }

    /* ---------- 创建订单（服务端验价） ---------- */
    if (action === 'createOrder') {
      const r = await recomputeOrder(payload);
      if (r.error) return fail(r.error);
      const orderNo = String(payload.orderNo || '').trim();
      if (!/^YLH\d{10,}$/.test(orderNo)) return fail('订单号格式不正确');
      const payMethod = payload.payMethod === 'cod' ? 'cod' : 'wechat';

      // 云端订单（幂等：同单号重复请求直接返回已有记录）
      const dup = await db.collection('ylh_h5orders').where({ orderNo: orderNo }).get();
      if ((dup.data || []).length) {
        const old = dup.data[0];
        return ok({ orderNo: orderNo, total: old.total, payUrl: old.payUrl || '', degraded: !old.payUrl });
      }

      const address = payload.address && typeof payload.address === 'object' ? payload.address : null;
      if (!r.allVirtual && !r.pickup && !address) return fail('请填写收货地址');
      const station = payload.pickup && payload.pickup.code ? payload.pickup : null;

      await db.collection('ylh_h5orders').add({
        data: {
          orderNo: orderNo,
          items: r.items,
          goods: r.goods,
          freight: r.freight,
          total: r.total,
          status: 'unpaid',          // unpaid → paid（已支付待发货）→ shipped? 简化：paid / cod_pending / done
          payMethod: payMethod,
          deliveryMode: r.allVirtual ? 'virtual' : (r.pickup ? 'pickup' : 'express'),
          pickup: station,
          address: address,
          remark: String(payload.remark || '').slice(0, 100),
          promoterCode: payload.promoterCode ? String(payload.promoterCode).trim().toUpperCase() : '',
          createdAt: db.serverDate(),
          updatedAt: db.serverDate()
        }
      });
      await addCommission(orderNo, r.total, payload.promoterCode, r.allVirtual);

      // COD / 降级：直接返回，前端如实提示
      if (payMethod === 'cod') {
        await db.collection('ylh_h5orders').where({ orderNo: orderNo }).update({
          data: { status: 'cod_pending', updatedAt: db.serverDate() }
        });
        return ok({ orderNo: orderNo, total: r.total, cod: true, degraded: false });
      }

      // 微信 H5 支付（MWEB）：未配置凭据时降级
      const cfg = api.getConfig();
      if (!cfg.mchId || !cfg.serialNo || !cfg.privateKey) {
        return ok({ orderNo: orderNo, total: r.total, degraded: true, reason: 'pay_not_configured' });
      }

      const bodyObj = {
        appid: APPID,
        mchid: cfg.mchId,
        description: '钰洛禾农业园-红薯粉条',
        out_trade_no: orderNo,
        amount: { total: r.total, currency: 'CNY' },
        scene_info: {
          payer_client_ip: clientIp || '127.0.0.1',
          h5_info: { type: 'Wap' }
        }
      };
      if (cfg.notifyUrl) bodyObj.notify_url = cfg.notifyUrl;
      // notify_url 为 APIv3 必填项：未配置回调时用占位地址（对账走 queryOrder 查单），
      // 与 createWxPayOrder 云函数的约定保持一致
      if (!bodyObj.notify_url) bodyObj.notify_url = 'https://ylh-mall.app.workbuddy.host/notify';

      const resp = await api.requestApi('POST', MWEB_PATH, bodyObj);
      const data = resp.data || {};
      if (resp.status === 200 && data.h5_url) {
        // 支付完成后跳回商城（redirect_url 为微信在 h5_url 上追加的查询参数）
        let payUrl = data.h5_url;
        if (H5_ORDER_HOST) payUrl = payUrl + '&redirect_url=' + encodeURIComponent(H5_ORDER_HOST);
        await db.collection('ylh_h5orders').where({ orderNo: orderNo }).update({
          data: { payUrl: payUrl, updatedAt: db.serverDate() }
        });
        return ok({ orderNo: orderNo, total: r.total, payUrl: payUrl, degraded: false });
      }
      // 微信下单失败：保留云端订单待查单，前端降级提示
      return ok({
        orderNo: orderNo, total: r.total, degraded: true,
        reason: 'wx_order_failed:' + (data.code || resp.status)
      });
    }

    /* ---------- 扫码支付下单（Native）：返回二维码内容 code_url ---------- */
    if (action === 'createNative') {
      const r = await recomputeOrder(payload);
      if (r.error) return fail(r.error);

      const orderNo = String(payload.orderNo || '').trim();
      if (!/^YLH\d{10,}$/.test(orderNo)) return fail('订单号格式不正确');

      const address = payload.address && typeof payload.address === 'object' ? payload.address : null;
      if (!r.allVirtual && !r.pickup && !address) return fail('请填写收货地址');
      const station = payload.pickup && payload.pickup.code ? payload.pickup : null;

      // 幂等：同单号已存在则复用记录，已有可用二维码直接返回，避免重复占号
      const dup = await db.collection('ylh_h5orders').where({ orderNo: orderNo }).get();
      const exists = (dup.data || []).length > 0;
      const old = exists ? dup.data[0] : null;
      if (old && old.codeUrl && old.status === 'unpaid') {
        return ok({ orderNo: orderNo, total: old.total, codeUrl: old.codeUrl, degraded: false, reused: true });
      }

      if (!exists) {
        await db.collection('ylh_h5orders').add({
          data: {
            orderNo: orderNo,
            items: r.items,
            goods: r.goods,
            freight: r.freight,
            total: r.total,
            status: 'unpaid',
            payMethod: 'wechat',
            payMode: 'native',
            deliveryMode: r.allVirtual ? 'virtual' : (r.pickup ? 'pickup' : 'express'),
            pickup: station,
            address: address,
            remark: String(payload.remark || '').slice(0, 100),
            promoterCode: payload.promoterCode ? String(payload.promoterCode).trim().toUpperCase() : '',
            createdAt: db.serverDate(),
            updatedAt: db.serverDate()
          }
        });
        await addCommission(orderNo, r.total, payload.promoterCode, r.allVirtual);
      }

      const cfg = api.getConfig();
      if (cfg.privateKeyError) {
        return ok({ orderNo: orderNo, total: r.total, degraded: true, reason: 'private_key_invalid:' + cfg.privateKeyError });
      }
      // Native 下单 notify_url 为必填。没配回调地址就无法自动确认收款，明确降级而不是伪成功。
      if (!cfg.mchId || !cfg.serialNo || !cfg.privateKey || !cfg.notifyUrl) {
        return ok({
          orderNo: orderNo,
          total: r.total,
          degraded: true,
          reason: !cfg.notifyUrl ? 'notify_url_missing' : 'pay_not_configured'
        });
      }

      const bodyObj = {
        appid: APPID,
        mchid: cfg.mchId,
        description: '钰洛禾农业园-红薯粉条',
        out_trade_no: orderNo,
        notify_url: cfg.notifyUrl,
        amount: { total: r.total, currency: 'CNY' }
      };

      const resp = await api.requestApi('POST', NATIVE_PATH, bodyObj);
      const data = resp.data || {};
      if (resp.status === 200 && data.code_url) {
        await db.collection('ylh_h5orders').where({ orderNo: orderNo }).update({
          data: { codeUrl: data.code_url, updatedAt: db.serverDate() }
        });
        return ok({ orderNo: orderNo, total: r.total, codeUrl: data.code_url, degraded: false });
      }
      return ok({
        orderNo: orderNo,
        total: r.total,
        degraded: true,
        reason: 'native_failed:' + (data.code || resp.status) + ':' + (data.message || '')
      });
    }

    /* ---------- 查单（支付后回跳校验） ---------- */
    if (action === 'queryOrder') {
      const orderNo = String(payload.orderNo || '').trim();
      if (!orderNo) return fail('缺少订单号');
      const cfg = api.getConfig();
      if (!cfg.mchId || !cfg.privateKey) return ok({ status: 'unknown', reason: 'not_configured' });

      const urlPath = QUERY_PATH_PREFIX + orderNo + '?mchid=' + cfg.mchId;
      const resp = await api.requestApi('GET', urlPath, null);
      const data = resp.data || {};
      const tradeState = data.trade_state || '';
      if (resp.status === 200 && tradeState === 'SUCCESS') {
        // 金额校验：微信返回金额必须与云端订单一致
        const orders = await db.collection('ylh_h5orders').where({ orderNo: orderNo }).get();
        const order = (orders.data || [])[0];
        if (order) {
          const wxTotal = data.amount && Number(data.amount.total);
          if (wxTotal && Number(order.total) === wxTotal && order.status === 'unpaid') {
            await db.collection('ylh_h5orders').doc(order._id).update({
              data: { status: 'paid', paidAt: db.serverDate(), updatedAt: db.serverDate() }
            });
            await db.collection('ylh_commissions').where({ orderNo: orderNo }).update({
              data: { status: 'confirmed', updatedAt: db.serverDate() }
            });
          }
        }
        return ok({ status: 'paid' });
      }
      if (tradeState === 'CLOSED' || tradeState === 'REVOKED' || tradeState === 'PAYERROR') {
        return ok({ status: 'failed', tradeState: tradeState });
      }
      return ok({ status: 'pending', tradeState: tradeState });
    }

    /* ---------- 自提点 ---------- */
    if (action === 'getStations') {
      const res = await db.collection('ylh_promoters')
        .where({ type: 'station', status: 'active' }).limit(50).get();
      return ok((res.data || []).map(function (p) {
        return {
          code: p.code, name: p.stationName || p.name || '',
          address: p.stationAddress || '', phone: p.phone || '',
          hours: p.hours || '', status: 'active'
        };
      }));
    }

    /* ---------- 驿站引流商品（推广屏用） ---------- */
    if (action === 'getStationDrain') {
      const code = String(payload.code || '').trim().toUpperCase();
      if (!code) return fail('缺少推广码');
      const pres = await db.collection('ylh_promoters').where({ code: code, status: 'active' }).get();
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
        station: { code: station.code, name: station.stationName || station.name || '', address: station.stationAddress || '', phone: station.phone || '' },
        products: products
      });
    }

    /* ---------- 推广中心：凭推广码 + 管理员分配的 H5 访问口令登录 ---------- */
    if (action === 'promoterLogin') {
      const code = normalizeCode(payload.code);
      const passcode = String(payload.passcode || '').trim();
      if (!/^Y[0-9A-Z]{3,7}$/.test(code)) return fail('推广码格式不正确');
      if (!passcode) return fail('请输入 H5 访问口令');
      const pres = await db.collection('ylh_promoters').where({ code: code }).limit(1).get();
      const p = (pres.data || [])[0];
      if (!p || p.status !== 'active' || !p.h5Passcode) {
        return fail('推广码无效、未启用或未开通 H5 访问');
      }
      if (p.h5Passcode !== passcode) return fail('推广码或访问口令不正确');

      await ensureCollection(COLL_SESSIONS);
      const token = genToken();
      const expiresAt = Date.now() + H5_SESSION_DAYS * 24 * 3600 * 1000;
      await db.collection(COLL_SESSIONS).add({
        data: {
          code: code,
          tokenHash: hashToken(token),
          createdAt: Date.now(),
          expiresAt: expiresAt,
          clientIp: clientIp || ''
        }
      });
      return ok({ token: token, expiresAt: expiresAt, profile: promoterProfile(p) });
    }

    /* ---------- 推广中心：校验当前 H5 会话 ---------- */
    if (action === 'promoterSelf') {
      const auth = await verifyPromoterSession(payload.token);
      if (!auth) return fail('H5 登录已失效，请重新登录');
      return ok({ bound: true, profile: promoterProfile(auth.promoter), expiresAt: auth.session.expiresAt });
    }

    /* ---------- 推广中心：退出登录 ---------- */
    if (action === 'promoterLogout') {
      const t = String(payload.token || '').trim();
      if (t.length >= 20) {
        try {
          await ensureCollection(COLL_SESSIONS);
          const res = await db.collection(COLL_SESSIONS).where({ tokenHash: hashToken(t) }).get();
          for (const s of (res.data || [])) {
            await db.collection(COLL_SESSIONS).doc(s._id).remove();
          }
        } catch (e) {}
      }
      return ok({ loggedOut: true });
    }

    /* ---------- 推广中心：校验推广码（公开，仅用于下单归因提示） ---------- */
    if (action === 'checkPromoter') {
      const code = normalizeCode(payload.code);
      if (!code) return fail('缺少推广码');
      const res = await db.collection('ylh_promoters').where({ code: code, status: 'active' }).get();
      return ok({ exists: (res.data || []).length > 0 });
    }

    /* ---------- 推广中心：销售与佣金统计（只认云端会话 token，不接受任意推广码） ---------- */
    if (action === 'queryCommissions') {
      const auth = await verifyPromoterSession(payload.token);
      if (!auth) return fail('H5 登录已失效，请重新输入推广码和访问口令');
      const reqCode = normalizeCode(payload.code);
      if (reqCode && reqCode !== auth.promoter.code) return fail('无权查看其他推广码的数据');
      const res = await db.collection('ylh_commissions')
        .where({ promoterCode: auth.promoter.code })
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
        profile: promoterProfile(auth.promoter),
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

    return fail('未知 action: ' + action);
  } catch (e) {
    return fail('处理失败：' + ((e && (e.errMsg || e.message)) || e));
  }
};
