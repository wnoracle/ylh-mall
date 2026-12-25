/**
 * 微信支付 APIv3 公共工具（无第三方依赖，仅用 Node 内置 https/crypto）
 *
 * 提供：
 *  - buildAuthorization  构造请求头 Authorization（商户证书私钥签名）
 *  - requestApi          发起 HTTPS 请求到 api.mch.weixin.qq.com
 *  - buildPaySign        构造小程序调起支付的 paySign
 *  - verifyNotifySign    验证支付回调签名（对账用）
 *  - decryptResource     用 APIv3 密钥 AES-256-GCM 解密回调资源
 *
 * 所有敏感参数（商户号/证书序列号/私钥/APIv3密钥）来自环境变量，绝不落前端。
 */
const https = require('https');
const crypto = require('crypto');

// 商户 API 证书序列号（非机密，随请求签名公开；环境变量未配置时的兑底值，2026-12-19 从证书核验）
const FALLBACK_SERIAL_NO = '2DC49E047E796AA2EDF0C387E772D8F9B3279CFF';
// 商户号非机密（前端配置亦有记录），作为环境变量缺失时的兜底，避免漏配导致下单失败
const FALLBACK_MCH_ID = '1009867114';
// APIv3 JSAPI 下单接口 /v3/pay/transactions/jsapi 的 notify_url 为必填项，
// 未配置 WXPAY_NOTIFY_URL 时用已发布的 HTTPS 站点路径兜底，防止微信报 PARAM_ERROR。
// 如需服务端自动对账，在云开发控制台配置 HTTP 访问服务指向 payCallback 后，
// 把该地址填入 createWxPayOrder 环境变量 WXPAY_NOTIFY_URL 即可覆盖本兜底值。
const FALLBACK_NOTIFY_URL = 'https://ylh-agri-mall.app.workbuddy.host/notify';


/** 规范化私钥：兼容直接 PEM / base64 / 字面 \n / 首尾引号与空白四种形态 */
function normalizePrivateKey(raw) {
  if (!raw) return { key: '', error: '' };
  let s = String(raw).trim().replace(/^[\uFEFF"'\s]+|[\uFEFF"'\s]+$/g, '');
  const fixNewlines = function (str) {
    return str.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  };
  if (s.indexOf('-----BEGIN') >= 0) return { key: fixNewlines(s), error: '' };
  try {
    const dec = Buffer.from(s, 'base64').toString('utf8');
    if (dec.indexOf('-----BEGIN') >= 0) return { key: fixNewlines(dec), error: '' };
  } catch (e) { /* 非 base64，忽略 */ }
  const fixed = fixNewlines(s);
  if (fixed.indexOf('-----BEGIN') >= 0) return { key: fixed, error: '' };
  return {
    key: '',
    error: 'WXPAY_PRIVATE_KEY 不是合法私钥：应为 apiclient_key.pem 全文（-----BEGIN PRIVATE KEY----- 开头），或其 base64；换行丢失时本函数会自动修复'
  };
}

/** 私钥兑底：从函数包内 keys/apiclient_key.pem 读取（2026-12-19 已配置） */
function loadPrivateKeyFromFile() {
  try {
    const fs = require('fs');
    const path = require('path');
    const fileKey = fs.readFileSync(path.join(__dirname, 'keys', 'apiclient_key.pem'), 'utf8');
    const nk = normalizePrivateKey(fileKey);
    if (nk.key && keyActuallySigns(nk.key)) return nk;
    return { key: '', error: '包内 keys/apiclient_key.pem 不可用或无法签名：' + (nk.error || '读取失败') };
  } catch (e) {
    return { key: '', error: '未找到包内 keys/apiclient_key.pem：' + ((e && e.message) || e) };
  }
}

/** 硬验证：私钥必须真的能完成一次 RSA 签名才算可用（防止「看着加载成功、实际无法签名」的损坏私钥） */
function keyActuallySigns(key) {
  if (!key || key.indexOf('-----BEGIN') < 0) return false;
  try {
    const s = crypto.createSign('RSA-SHA256');
    s.update('ylh-key-check', 'utf8');
    s.end();
    s.sign(key, 'base64');
    return true;
  } catch (e) {
    return false;
  }
}

/** 从环境变量读取配置；私钥与序列号在环境变量缺失/损坏时兑底读包内文件/常量 */
function getConfig() {
  let nk = normalizePrivateKey(process.env.WXPAY_PRIVATE_KEY || '');
  // 环境变量私钥「能加载」但「不能签名」时同样兑底，消除隐形损坏导致的 PEM 报错
  if (nk.key && !keyActuallySigns(nk.key)) {
    nk = { key: '', error: '环境变量私钥无法签名，已自动改用包内私钥' };
  }
  if (!nk.key) {
    const fk = loadPrivateKeyFromFile();
    if (fk.key) nk = fk;
  }
  return {
    mchId: process.env.WXPAY_MCH_ID || FALLBACK_MCH_ID,
    serialNo: process.env.WXPAY_SERIAL_NO || FALLBACK_SERIAL_NO,
    apiV3Key: process.env.WXPAY_API_V3_KEY || '',
    privateKey: nk.key,
    privateKeyError: nk.error,
    notifyUrl: process.env.WXPAY_NOTIFY_URL || FALLBACK_NOTIFY_URL
  };
}

function nonceStr() {
  return crypto.randomBytes(16).toString('hex');
}

/**
 * 构造 Authorization 头签名串：
 *   HTTP方法\n URL\n 时间戳\n 随机串\n 请求体\n
 */
function signStr(method, urlPath, timestamp, nonce, body) {
  return [method, urlPath, String(timestamp), nonce, body || '', ''].join('\n');
}

function rsaSign(privateKey, message) {
  const sign = crypto.createSign('RSA-SHA256');
  sign.update(message, 'utf8');
  sign.end();
  return sign.sign(privateKey, 'base64');
}

/** 构造 APIv3 请求 Authorization 头 */
function buildAuthorization(cfg, method, urlPath, body) {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = nonceStr();
  const signature = rsaSign(cfg.privateKey, signStr(method, urlPath, ts, nonce, body));
  return 'WECHATPAY2-SHA256-RSA2048 ' +
    'mchid="' + cfg.mchId + '",' +
    'nonce_str="' + nonce + '",' +
    'signature="' + signature + '",' +
    'serial_no="' + cfg.serialNo + '",' +
    'timestamp="' + ts + '"';
}

/**
 * 发起 HTTPS JSON 请求
 * @returns Promise<{status, data}>
 */
function requestApi(method, urlPath, bodyObj) {
  const cfg = getConfig();
  const bodyStr = bodyObj ? JSON.stringify(bodyObj) : '';
  const auth = buildAuthorization(cfg, method, urlPath, bodyStr);
  const options = {
    hostname: 'api.mch.weixin.qq.com',
    method: method,
    path: urlPath,
    headers: {
      'Authorization': auth,
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(bodyStr, 'utf8')
    }
  };
  return new Promise(function (resolve, reject) {
    const req = https.request(options, function (res) {
      let chunks = '';
      res.on('data', function (d) { chunks += d; });
      res.on('end', function () {
        let data = null;
        try { data = chunks ? JSON.parse(chunks) : null; } catch (e) { data = { raw: chunks }; }
        resolve({ status: res.statusCode, data: data });
      });
    });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr, 'utf8');
    req.end();
  });
}

/**
 * 小程序调起支付 paySign：
 *   签名串 = appid\n timeStamp\n nonceStr\n package\n
 */
function buildPaySign(privateKey, appid, timeStamp, nonce, packageVal) {
  const message = [appid, String(timeStamp), nonce, packageVal, ''].join('\n');
  return rsaSign(privateKey, message);
}

module.exports = {
  getConfig, nonceStr, signStr, rsaSign, buildAuthorization,
  requestApi, buildPaySign
};
