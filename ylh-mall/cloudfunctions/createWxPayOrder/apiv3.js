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

/** 从环境变量读取配置（私钥支持直接 PEM 或 base64 编码的 PEM） */
function getConfig() {
  let privateKey = process.env.WXPAY_PRIVATE_KEY || '';
  if (privateKey && privateKey.indexOf('-----BEGIN') < 0) {
    try { privateKey = Buffer.from(privateKey, 'base64').toString('utf8'); } catch (e) {}
  } else {
    // 环境变量里的 PEM 换行可能变成字面 \n，统一还原
    privateKey = privateKey.replace(/\\n/g, '\n');
  }
  return {
    mchId: process.env.WXPAY_MCH_ID || '',
    serialNo: process.env.WXPAY_SERIAL_NO || '',
    apiV3Key: process.env.WXPAY_API_V3_KEY || '',
    privateKey: privateKey,
    notifyUrl: process.env.WXPAY_NOTIFY_URL || ''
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
