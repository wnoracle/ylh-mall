/**
 * 微信云开发 + 微信支付 —— 唯一配置文件
 *
 * 【接入模式：标准 APIv3 直连（绕开云调用/工作流限制）】
 * 微信《交易类小程序运营规范》：实物快递发货不允许用「云调用支付」
 * （cloudPay.unifiedOrder，绑定商户号时报 268500896）；而云开发「工作流」
 * 又因内测/环境限制无法创建。故改用微信支付最基础的标准 APIv3：
 * 云函数用商户证书做 RSA-SHA256 签名，直接 HTTPS 调用 JSAPI 下单接口。
 * 这是所有电商小程序的通行做法，实物交易天然合规，不依赖云开发支付特权。
 *
 * 【使用方式】
 * 0. 小程序 AppID / 云环境 ID 已填好（见下方），payMode 默认 'apiv3'。
 * 1. 商户平台下载 API 证书，拿到：商户号、证书序列号、私钥 apiclient_key.pem，
 *    并设置 APIv3 密钥；把它们配到云函数环境变量（见 createWxPayOrder 注释）。
 * 2. 上传 cloudfunctions 下的云函数（右键 → 上传并部署：云端安装依赖）。
 *
 * 【降级说明】
 * - 云开发：只要 env 填了就自动初始化（数据库/云函数可用），不依赖支付。
 * - 支付：env 就绪且 payMode='apiv3' 时 isReady() 为 true，支付入口点亮。
 *   证书配置不全时云函数返回明确错误、前端降级为本地下单，不影响浏览。
 *   想临时关闭在线支付，把 payMode 改成 'off' 即可。
 */
const CONFIG = {
  // 已认证小程序 AppID（云支付 sub_appid 与商户平台绑定用；与 project.config.json 一致）
  appId: 'wx129ac07bfa5665a6',

  // 云开发环境 ID（2026-12-08 从开发者工具环境列表确认，别名 wnoracle，个人版）
  env: 'wnoracle-d4gpnz6jw73489cae',

  // 微信支付商户号（10 位数字）——仅作展示记录。
  // 标准 APIv3 模式下，商户号/证书序列号/APIv3 密钥/私钥均从云函数环境变量读取，
  // 前端不接触任何敏感凭据，也不再通过参数传递商户号。
  mchId: '1009867114',

  // 接入模式：
  //   'apiv3'    = 标准 APIv3 直连（当前方案，实物交易合规）
  //   'workflow' = 云开发工作流（历史方案，本环境无法创建，保留仅为回退）
  //   'off'      = 关闭在线支付，仅本地下单/货到付款
  payMode: 'apiv3',

  // 云函数名：统一下单（与 cloudfunctions 目录名一致，一般不用改）
  createOrderFunction: 'createWxPayOrder',

  // 顾客支付页显示的商品描述前缀
  bodyPrefix: '钰洛禾农业园-红薯粉条'
};

/** 云开发是否已配置就绪（只需环境 ID，与商户号无关） */
function isCloudReady() {
  return !!(CONFIG.env && CONFIG.env.trim());
}

/** 支付是否已配置就绪：云开发环境就绪且未关闭在线支付即点亮 */
function isReady() {
  return isCloudReady() && CONFIG.payMode === 'apiv3';
}

/** 初始化 wx.cloud（未配置或基础库不支持时安全返回 false） */
function initCloud() {
  if (!isCloudReady()) return false;
  if (!wx.cloud) return false;
  try {
    wx.cloud.init({ env: CONFIG.env, traceUser: true });
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = { CONFIG, isCloudReady, isReady, initCloud };
