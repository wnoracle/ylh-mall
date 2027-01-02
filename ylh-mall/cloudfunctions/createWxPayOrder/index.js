// Node 16 compat: expose Web Streams globals before loading the cloudbase SDK
require('./polyfill');

/**
 * 云函数：统一下单（微信支付标准 APIv3 直连）
 *
 * 为什么不云调用/工作流：
 *  - 云调用支付（cloudPay.unifiedOrder）被微信实物交易规范禁用（报错 268500896）；
 *  - 云开发工作流在本环境无法创建（内测/版本限制）。
 *  故改用微信支付标准 APIv3：商户证书私钥签名，直接 HTTPS 调 JSAPI 下单接口。
 *
 * 【部署前必配：云函数环境变量】
 *   WXPAY_MCH_ID       商户号，如 1009867114
 *   WXPAY_SERIAL_NO    商户 API 证书序列号
 *   WXPAY_PRIVATE_KEY  商户 API 私钥（apiclient_key.pem 全文，或 base64）
 *   WXPAY_NOTIFY_URL   支付回调 HTTPS 地址（可留空，留空则对账走前端状态推进）
 * 配置路径：云开发控制台 → 云函数 → createWxPayOrder → 配置 → 环境变量。
 *
 * 部署：微信开发者工具中右键本目录 → 上传并部署：云端安装依赖
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const api = require('./apiv3.js');

const APPID = 'wx129ac07bfa5665a6'; // 与商户号绑定的认证小程序
const ORDER_PATH = '/v3/pay/transactions/jsapi';
const FREE_SHIPPING = 9900; // 满99元包邮（分），与结算页规则一致
const SHIPPING_FEE = 800;    // 不满包邮线收8元运费（分）

/** 服务端验价：按 ylh_products 云端商品库重算订单金额，与客户端传入 totalFee 比对 */
async function recomputeOrder(event) {
  const items = Array.isArray(event.items) ? event.items : [];
  if (!items.length) return { error: '订单缺少商品明细' };
  let goods = 0;
  let allVirtual = true;
  for (const it of items) {
    const qty = Math.max(1, Math.min(999, Number(it.qty) || 1));
    const res = await db.collection('ylh_products').where({ id: String(it.id || '') }).get();
    const p = (res.data || [])[0];
    if (!p) return { error: '商品不存在或已下架：' + (it.id || '') };
    if (p.onSale === false) return { error: '商品已下架：' + (it.id || '') };
    const price = Number(p.price) || 0;
    if (price <= 0) return { error: '商品价格无效：' + (it.id || '') };
    goods += price * qty;
    if (!p.virtual) allVirtual = false;
  }
  const pickup = event.deliveryMode === 'pickup' && !allVirtual;
  const freight = allVirtual ? 0 : (pickup ? 0 : (goods >= FREE_SHIPPING ? 0 : SHIPPING_FEE));
  // 优惠券抵扣：上限为商品+运费总额，防止伪造超额抵扣
  const discount = Math.max(0, Math.min(Number(event.couponDiscount) || 0, goods + freight));
  return { goods: goods, freight: freight, total: Math.max(0, goods + freight - discount), allVirtual: allVirtual };
}

exports.main = async (event) => {
  const outTradeNo = event.outTradeNo;
  let totalFee = Number(event.totalFee);
  const description = event.body || '钰洛禾农业园-红薯粉条';
  const attach = event.attach || '';

  // 自检接口：诊断云端支付配置实际加载状态。
  // 放在最前：无订单参数（如控制台空测试）时直接返回自检；真实订单必带 outTradeNo，不受影响。
  if (event.action === 'selfCheck' || !outTradeNo) {
    const cfg = api.getConfig();
    return {
      success: true,
      data: {
        mchId: cfg.mchId || '(未设置)',
        serialNo: cfg.serialNo || '(未设置)',
        apiV3Key: cfg.apiV3Key ? '(已设置 ' + cfg.apiV3Key.length + ' 位)' : '(未设置)',
        privateKeyLoaded: !!cfg.privateKey,
        privateKeyHead: cfg.privateKey ? cfg.privateKey.slice(0, 27) : '',
        privateKeyError: cfg.privateKeyError || '(无)',
        keySource: cfg.privateKeyError
          ? '包内文件（环境变量私钥不可用）'
          : (process.env.WXPAY_PRIVATE_KEY ? '环境变量' : '包内文件兜底'),
        notifyUrl: cfg.notifyUrl || '(未设置)'
      }
    };
  }

  if (!totalFee || totalFee <= 0) return { success: false, error: '订单金额无效' };

  // 服务端验价：按云端商品库重算金额，与客户端传入 totalFee 比对，防篡改
  const recomputed = await recomputeOrder(event);
  if (recomputed.error) return { success: false, error: recomputed.error };
  const serverTotal = recomputed.total;
  if (Math.round(serverTotal) !== Math.round(Number(totalFee))) {
    return { success: false, error: '订单金额校验失败（服务端 ￥' + (serverTotal / 100).toFixed(2) + ' ≠ 客户端 ￥' + (Number(totalFee) / 100).toFixed(2) + '），已拒绝下单' };
  }
  totalFee = serverTotal; // 以服务端重算值为准

  const cfg = api.getConfig();
  if (cfg.privateKeyError) {
    return { success: false, error: cfg.privateKeyError };
  }
  if (!cfg.mchId || !cfg.serialNo || !cfg.privateKey) {
    return {
      success: false,
      error: '支付未配置：请在云函数环境变量设置 WXPAY_MCH_ID / WXPAY_SERIAL_NO / WXPAY_PRIVATE_KEY'
    };
  }

  const wxContext = cloud.getWXContext();
  const openid = wxContext.OPENID;
  if (!openid) return { success: false, error: '无法获取用户 openid，请在真机/云函数中调用' };

  const bodyObj = {
    appid: APPID,
    mchid: cfg.mchId,
    description: description,
    out_trade_no: outTradeNo,
    attach: attach,
    amount: { total: totalFee, currency: 'CNY' },
    payer: { openid: openid }
  };

  // 支付回调地址：只有显式配置了 WXPAY_NOTIFY_URL 才传给微信。
  // 不配置时不下发 notify_url，由小程序端主动查单兜底，避免把支付通知发到无关域名。
  if (cfg.notifyUrl) bodyObj.notify_url = cfg.notifyUrl;

  try {
    const resp = await api.requestApi('POST', ORDER_PATH, bodyObj);
    const data = resp.data || {};
    if (resp.status === 200 && data.prepay_id) {
      const timeStamp = String(Math.floor(Date.now() / 1000));
      const nonce = api.nonceStr();
      const packageVal = 'prepay_id=' + data.prepay_id;
      const paySign = api.buildPaySign(cfg.privateKey, APPID, timeStamp, nonce, packageVal);
      return {
        success: true,
        payment: {
          timeStamp: timeStamp,
          nonceStr: nonce,
          package: packageVal,
          signType: 'RSA',
          paySign: paySign
        },
        outTradeNo: outTradeNo
      };
    }
    return {
      success: false,
      status: resp.status,
      code: data.code,
      error: '微信下单失败：' + (data.message || data.code || JSON.stringify(data))
    };
  } catch (e) {
    // 失败瞬间抓取配置快照：区分「私钥当时就没加载」还是「私钥正常但签名/请求另有问题」
    let diag = null;
    try {
      const d = api.getConfig();
      diag = {
        env: cloud.DYNAMIC_CURRENT_ENV || '(未知)',
        keyLoaded: !!d.privateKey,
        keyHead: d.privateKey ? d.privateKey.slice(0, 27) : '',
        keyError: d.privateKeyError || '(无)',
        source: d.privateKeyError
          ? '包内文件（环境变量私钥不可用：' + d.privateKeyError + '）'
          : (process.env.WXPAY_PRIVATE_KEY ? '环境变量' : '包内文件兜底'),
        mchId: d.mchId || '(未设置)',
        serialNo: d.serialNo || '(未设置)'
      };
    } catch (e2) { diag = { diagFailed: String(e2 && e2.message || e2) }; }
    return { success: false, error: (e && e.message) || '下单异常', diag: diag };
  }
};
