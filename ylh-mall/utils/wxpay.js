/**
 * 微信支付封装（小程序端）—— 标准 APIv3 直连模式
 *
 * 链路：调用云函数 createWxPayOrder（云函数用商户证书签名直连微信支付）
 *       → 拿到 payment → wx.requestPayment 拉起收银台。
 * 证书/密钥全在云函数环境变量，客户端不接触任何敏感凭据，也不传商户号。
 * 未配置支付时返回 { ok:false, reason:'not_configured' }，由调用方降级处理。
 */
const { CONFIG, isReady } = require('./cloudbase-config');

// 客户端版本探针：动态读取小程序线上版本，避免硬编码与实际发布版本不一致
function getAppVersion() {
  try {
    const info = wx.getAccountInfoSync && wx.getAccountInfoSync();
    const version = info && info.miniProgram && info.miniProgram.version;
    if (version) return version;
  } catch (e) {}
  return '1.3.4';
}
const APP_VERSION = getAppVersion();

/**
 * 发起微信支付
 * @param {Object} order - 订单对象，需含 orderNo / total(分) / id
 * @returns {Promise<Object>} { ok, reason?, error? }
 */
function pay(order) {
  return new Promise(function (resolve) {
    if (!isReady()) {
      resolve({ ok: false, reason: 'not_configured' });
      return;
    }
    if (!wx.cloud) {
      resolve({ ok: false, reason: 'cloud_unsupported' });
      return;
    }
    wx.cloud.callFunction({
      name: CONFIG.createOrderFunction,
      data: {
        outTradeNo: order.orderNo,
        totalFee: order.total,
        body: CONFIG.bodyPrefix,
        attach: order.id || '',
        // 云端验价需要商品明细（id/qty）、配送方式与优惠券抵扣，缺一会被拒单
        items: (order.items || []).map(function (i) {
          return { id: i.id || i.productId || '', qty: i.qty || 1 };
        }),
        deliveryMode: order.deliveryMode || 'express',
        couponDiscount: order.couponDiscount || 0
      },
      success: function (res) {
        const r = res && res.result ? res.result : {};
        if (!r.success || !r.payment) {
          console.error('[ylh][pay] 统一下单失败', r);
          // 失败时附带一次云端自检，把配置状态一起带回来，一次测试看清全部真相
          wx.cloud.callFunction({
            name: CONFIG.createOrderFunction,
            data: { action: 'selfCheck' },
            success: function (sres) {
              const sc = (sres && sres.result && sres.result.data) || {};
          resolve({
            ok: false,
            reason: 'unified_order_failed',
            error: r.error || r.returnMsg || '下单失败',
            code: r.code || '',
            status: r.status || '',
            diag: r.diag || null,
            selfCheck: sc
          });
            },
            fail: function () {
              resolve({
                ok: false,
                reason: 'unified_order_failed',
                error: r.error || r.returnMsg || '下单失败',
                code: r.code || '',
                status: r.status || ''
              });
            }
          });
          return;
        }
        wx.requestPayment({
          timeStamp: r.payment.timeStamp,
          nonceStr: r.payment.nonceStr,
          package: r.payment.package,
          signType: r.payment.signType || 'RSA',
          paySign: r.payment.paySign,
          success: function () {
            // 支付成功后立即向微信支付服务端查单对账（幂等 + 金额校验），
            // 替代 HTTP 回调，无需在控制台配置 WXPAY_NOTIFY_URL；
            // 对账失败不影响用户已支付成功的结果。
            wx.cloud.callFunction({
              name: CONFIG.createOrderFunction,
              data: { action: 'verifyOrder', outTradeNo: order.orderNo || order.id },
              success: function (vres) {
                resolve({ ok: true, verify: (vres && vres.result) || null });
              },
              fail: function () { resolve({ ok: true }); }
            });
          },
          fail: function (err) {
            const msg = (err && err.errMsg) || '';
            console.error('[ylh][pay] requestPayment 失败', err);
            resolve({ ok: false, reason: msg.indexOf('cancel') >= 0 ? 'user_cancel' : 'pay_failed', error: msg });
          }
        });
      },
      fail: function (err) {
        console.error('[ylh][pay] 云函数调用失败', err);
        resolve({ ok: false, reason: 'cloud_call_failed', error: (err && err.errMsg) || '云函数调用失败' });
      }
    });
  });
}

module.exports = { pay, isReady, APP_VERSION };
