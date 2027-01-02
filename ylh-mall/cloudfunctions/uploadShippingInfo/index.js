// Node 16 compat: expose Web Streams globals before loading the cloudbase SDK
require('./polyfill');

/**
 * 云函数：小程序发货信息录入（订单发货管理）
 *
 * 官方接口：wxa.sec.order.uploadShippingInfo
 *   HTTPS: POST https://api.weixin.qq.com/wxa/sec/order/upload_shipping_info?access_token=...
 *   云调用: cloud.openapi.wxa.sec.order.uploadShippingInfo
 *
 * 入参 event：
 *   orderNo        商户侧订单号（与支付时 out_trade_no 一致），与 transactionId 二选一
 *   transactionId  微信支付单号，与 orderNo 二选一（优先）
 *   openid         支付者 openid；省略时按 orderNo 从 ylh_orders 查询
 *   virtual        true=虚拟商品(logistics_type=3，免物流单号)
 *   trackingNo     快递单号（实物必填）
 *   expressCompany 快递公司编码（实物必填，如 SF / STO / YTO）
 *   itemDesc       商品描述（必填，<=120 字）
 *   contact        顺丰等必填的联系方式对象 { consignor_contact, receiver_contact }
 *
 * 环境变量（可选）：
 *   WXPAY_MCH_ID   商户号，未设用兜底 1009867114
 *   WX_APP_SECRET  小程序 AppSecret；仅云调用不可用时用于 HTTPS 兜底换 access_token
 */
const cloud = require('wx-server-sdk');
const https = require('https');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const APPID = 'wx129ac07bfa5665a6';
const FALLBACK_MCH_ID = '1009867114';
const ADMIN_TOKEN = 'ylh-admin-2026';
async function verifyAdminSession(token) {
  if (!token) return false;
  try {
    const s = await db.collection('ylh_admin_sessions').where({ token: String(token), expiresAt: db.command.gt(new Date()) }).limit(1).get();
    return (s.data || []).length > 0;
  } catch (e) { return false; }
}

function rfc3339Now() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().replace('Z', '+08:00');
}

function httpsRequest(method, url, bodyObj) {
  return new Promise(function (resolve, reject) {
    const data = bodyObj ? JSON.stringify(bodyObj) : '';
    const req = https.request(url, {
      method: method,
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data, 'utf8')
      }
    }, function (res) {
      let chunks = '';
      res.on('data', function (d) { chunks += d; });
      res.on('end', function () {
        let parsed = null;
        try { parsed = chunks ? JSON.parse(chunks) : null; } catch (e) { parsed = { raw: chunks }; }
        resolve({ status: res.statusCode, data: parsed });
      });
    });
    req.on('error', reject);
    if (data) req.write(data, 'utf8');
    req.end();
  });
}

async function getAccessToken() {
  const secret = process.env.WX_APP_SECRET;
  if (!secret) throw new Error('云调用不可用且未配置 WX_APP_SECRET，无法换取 access_token');
  const url = 'https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential' +
    '&appid=' + encodeURIComponent(APPID) + '&secret=' + encodeURIComponent(secret);
  const resp = await httpsRequest('GET', url);
  const d = resp.data || {};
  if (!d.access_token) throw new Error('获取 access_token 失败：' + (d.errmsg || d.errcode || resp.status));
  return d.access_token;
}

exports.main = async (event) => {
  const e = event || {};
  // 发货信息录入属敏感运营操作，仅管理员可调用
  if (!(await verifyAdminSession(e.token))) {
    return { success: false, error: '管理员未登录或登录已过期' };
  }
  if (e.action === 'diagnose') {
    const out = { appid: APPID, mchid: process.env.WXPAY_MCH_ID || FALLBACK_MCH_ID };
    const openapi = cloud.openapi || {};
    const ns = openapi.wxaSecOrder || (openapi.wxa && openapi.wxa.sec && openapi.wxa.sec.order) || openapi;
    const checks = [
      ['isTradeManaged', { appid: APPID }],
      ['isTradeManagementConfirmationCompleted', { appid: APPID }],
      ['getOrderDetailPath', {}]
    ];
    for (const pair of checks) {
      const name = pair[0];
      try {
        const fn = (openapi.wxa && openapi.wxa.sec && openapi.wxa.sec.order && openapi.wxa.sec.order[name])
          || (openapi.wxaSecOrder && openapi.wxaSecOrder[name]);
        if (!fn) { out[name] = 'SDK 未提供该云调用方法'; continue; }
        out[name] = await fn.call(ns, pair[1]);
      } catch (err) {
        out[name] = {
          errCode: err && err.errCode,
          error: (err && (err.errMsg || err.message)) || String(err)
        };
      }
    }
    return out;
  }

  const orderNo = String(e.orderNo || '').trim();
  const transactionId = String(e.transactionId || '').trim();
  const virtual = e.virtual === true || e.virtual === 'true' || e.virtual === 1;
  const itemDesc = String(e.itemDesc || '钰洛禾农业园-红薯粉条').trim().slice(0, 120);

  if (!orderNo && !transactionId) {
    return { success: false, error: '缺少 orderNo 或 transactionId' };
  }
  if (!virtual && (!String(e.trackingNo || '').trim() || !String(e.expressCompany || '').trim())) {
    return { success: false, error: '实物发货必须填写 trackingNo 与 expressCompany' };
  }

  let openid = String(e.openid || '').trim();
  if (!openid && orderNo) {
    try {
      const db = cloud.database();
      let found = await db.collection('ylh_orders').where({ order_no: orderNo }).limit(1).get();
      if (!(found && found.data && found.data.length)) {
        found = await db.collection('ylh_orders').where({ orderNo: orderNo }).limit(1).get();
      }
      const order = found && found.data && found.data[0];
      if (order && order.openid) openid = order.openid;
    } catch (err) { /* 查单失败时交由参数校验返回明确错误 */ }
  }
  if (!openid || openid.length > 128) {
    return { success: false, error: '缺少有效 openid（支付者标识），请传入或从订单中补齐' };
  }

  const orderKey = transactionId
    ? { order_number_type: 2, transaction_id: transactionId }
    : {
      order_number_type: 1,
      mchid: process.env.WXPAY_MCH_ID || FALLBACK_MCH_ID,
      out_trade_no: orderNo
    };

  const shippingItem = { item_desc: itemDesc };
  if (!virtual) {
    shippingItem.tracking_no = String(e.trackingNo).trim().slice(0, 128);
    shippingItem.express_company = String(e.expressCompany).trim().slice(0, 128);
  }
  if (e.contact && typeof e.contact === 'object') shippingItem.contact = e.contact;

  const body = {
    order_key: orderKey,
    delivery_mode: 1,
    logistics_type: virtual ? 3 : 1,
    shipping_list: [shippingItem],
    upload_time: rfc3339Now(),
    payer: { openid: openid }
  };

  let mode = 'cloud_openapi';
  let result = null;
  try {
    const openapi = cloud.openapi || {};
    const fn = (openapi.wxa && openapi.wxa.sec && openapi.wxa.sec.order && openapi.wxa.sec.order.uploadShippingInfo)
      || (openapi.wxaSecOrder && openapi.wxaSecOrder.uploadShippingInfo);
    if (!fn) throw new Error('SDK 未提供 wxa.sec.order.uploadShippingInfo 云调用方法');
    result = await fn.call(openapi.wxaSecOrder || (openapi.wxa && openapi.wxa.sec && openapi.wxa.sec.order) || openapi, body);
  } catch (err) {
    if (!process.env.WX_APP_SECRET) {
      return {
        success: false,
        mode: mode,
        error: '云调用发货信息录入失败：' + ((err && err.errMsg) || (err && err.message) || String(err)),
        detail: err && err.errCode ? { errCode: err.errCode } : undefined
      };
    }
    mode = 'https';
    try {
      const token = await getAccessToken();
      const resp = await httpsRequest(
        'POST',
        'https://api.weixin.qq.com/wxa/sec/order/upload_shipping_info?access_token=' + encodeURIComponent(token),
        body
      );
      result = resp.data;
    } catch (err2) {
      return {
        success: false,
        mode: mode,
        error: 'HTTPS 兜底发货信息录入失败：' + ((err2 && err2.message) || String(err2))
      };
    }
  }

  const d = result || {};
  const errcode = Number(d.errcode || 0);
  if (errcode !== 0) {
    return {
      success: false,
      mode: mode,
      errcode: errcode,
      errmsg: d.errmsg || '发货信息录入失败',
      error: d.errmsg || '发货信息录入失败（errcode=' + errcode + '）'
    };
  }

  if (orderNo) {
    try {
      const coll = cloud.database().collection('ylh_orders');
      const upd = {
        shippingUploaded: true,
        shippingLogisticsType: body.logistics_type,
        shippingUploadedAt: cloud.database().serverDate(),
        shippedAt: cloud.database().serverDate()
      };
      if (!virtual) {
        upd.trackingNo = String(e.trackingNo || '').trim();
        upd.expressCompany = String(e.expressCompany || '').trim();
        const nm = String(e.expressCompanyName || '').trim();
        if (nm) upd.expressCompanyName = nm;
      }
      const updateData = { data: upd };
      let up = await coll.where({ order_no: orderNo }).update(updateData);
      if (!(up && up.stats && up.stats.updated)) {
        await coll.where({ orderNo: orderNo }).update(updateData);
      }
    } catch (err3) { /* 订单状态回写失败不影响发货信息已录入的事实 */ }
  }

  return { success: true, mode: mode, errcode: 0, orderNo: orderNo || '', transactionId: transactionId || '' };
};


