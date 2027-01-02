// Node 16 compat: expose Web Streams globals before loading the cloudbase SDK
require('./polyfill');

/**
 * 云函数：支付结果回调（微信支付 APIv3）
 *
 * 职责：
 *  1. 接收 APIv3 回调（经 HTTP 访问服务触发，event.body 为原始报文）
 *  2. 用 APIv3 密钥解密 resource（AES-256-GCM）
 *  3. 幂等写入 ylh_pay_results（按 out_trade_no 去重，避免微信重发产生重复对账）
 *  4. 校验金额一致后，把 ylh_orders 对应订单状态推进为「已支付」
 *
 * 必须返回 { errcode: 0 }，否则微信会在两天内持续重发。
 * 任何内部异常都吞掉并返回成功，失败留日志。
 *
 * 说明：小程序端在 wx.requestPayment 成功后会立即把本地订单推进到「待发货」，
 * 本回调仅作服务端对账与状态兜底，不配置 HTTP 触发器也不影响正常收款。
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const crypto = require('crypto');

function decryptResource(apiV3Key, resource) {
  try {
    const key = Buffer.from(apiV3Key, 'utf8');
    const nonce = Buffer.from(resource.nonce, 'utf8');
    const ciphertext = Buffer.from(resource.ciphertext, 'base64');
    const associatedData = Buffer.from(resource.associated_data, 'utf8');
    const authTag = Buffer.from(resource.tag || resource.authtag, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAuthTag(authTag);
    decipher.setAAD(associatedData);
    let decrypted = decipher.update(ciphertext, undefined, 'utf8');
    decrypted += decipher.final('utf8');
    return JSON.parse(decrypted);
  } catch (e) {
    console.error('[payCallback] decrypt failed:', e && e.message);
    return null;
  }
}

exports.main = async (event) => {
  try {
    // HTTP 触发器：event.body 为 JSON 字符串；云函数直调：event 即对象
    let payload = event;
    if (event && event.body) {
      try { payload = typeof event.body === 'string' ? JSON.parse(event.body) : event.body; } catch (e) {}
    }
    const apiV3Key = process.env.WXPAY_API_V3_KEY || '';

    let data = payload;
    if (payload && payload.resource && payload.resource.ciphertext && apiV3Key) {
      data = decryptResource(apiV3Key, payload.resource) || {};
    }

    // —— 商家转账回调（新版 /v3/fund-app/mch-transfer/transfer-bills）——
    // 与支付回调共用 /payCallback 路由，按 out_bill_no 区分
    const outBillNo = data.out_bill_no || '';
    if (outBillNo) {
      const transferState = data.state || '';
      const wdRes = await db.collection('ylh_withdrawals').where({ withdrawalNo: outBillNo }).limit(1).get();
      const w = (wdRes.data || [])[0];
      if (w && w.status !== 'success') {
        if (transferState === 'SUCCESS') {
          await db.collection('ylh_withdrawals').doc(w._id).update({
            data: { status: 'success', state: 'SUCCESS', paidAt: Date.now(), updatedAt: Date.now() }
          });
          for (const no of (w.lockedCommissionNos || [])) {
            try {
              await db.collection('ylh_commissions')
                .where({ orderNo: no, promoterCode: w.code, status: 'confirmed' })
                .update({ data: { status: 'settled', withdrawalNo: outBillNo, updatedAt: db.serverDate() } });
            } catch (e) {}
          }
        } else if (transferState === 'FAIL' || transferState === 'CANCELLED') {
          await db.collection('ylh_withdrawals').doc(w._id).update({
            data: {
              status: 'failed', state: transferState,
              failReason: data.fail_reason || transferState, updatedAt: Date.now()
            }
          });
        }
      }
      return { errcode: 0, code: 'SUCCESS', message: '成功' };
    }

    const outTradeNo = data.out_trade_no || data.outTradeNo || '';
    const paidFee = (data.amount && data.amount.total) || data.total_fee || data.totalFee || 0;
    const tradeState = data.trade_state || data.resultCode || '';
    const attach = data.attach || '';

    // 仅处理支付成功
    if (!outTradeNo || (tradeState && tradeState !== 'SUCCESS')) {
      return { errcode: 0, ignored: true };
    }

    // —— 幂等：先查后写，微信重发时不重复入账 ——
    const exist = await db.collection('ylh_pay_results').where({ outTradeNo: outTradeNo }).limit(1).get();
    if (exist && exist.data && exist.data.length > 0) {
      return { errcode: 0, duplicate: true };
    }

    await db.collection('ylh_pay_results').add({
      data: {
        outTradeNo: outTradeNo,
        totalFee: paidFee,
        resultCode: tradeState || 'SUCCESS',
        attach: attach,
        paidAt: db.serverDate()
      }
    });

    // —— 金额校验 + 更新订单状态（按商户订单号匹配）——
    try {
      const orders = await db.collection('ylh_orders').where({ order_no: outTradeNo }).limit(1).get();
      const order = orders && orders.data && orders.data[0];
      if (order) {
        const orderAmt = Number(order.total || 0);
        if (!orderAmt || orderAmt === Number(paidFee)) {
          // 回写付款人 openid 与微信支付单号：发货信息录入（uploadShippingInfo）必须用到 payer.openid
          const upd = { status: 'paid', paid_fee: paidFee, paid_at: db.serverDate() };
          const payerOpenid = (data.payer && data.payer.openid) || '';
          if (payerOpenid) upd.openid = payerOpenid;
          if (data.transaction_id) upd.transaction_id = data.transaction_id;
          await db.collection('ylh_orders').doc(order._id).update({ data: upd });
        } else {
          console.error('[payCallback] amount mismatch', outTradeNo, orderAmt, paidFee);
        }
      }
    } catch (e) {
      console.error('[payCallback] order update failed:', e && e.message);
    }

    // —— H5 扫码订单同步（ylh_h5orders 用驼峰 orderNo），支付成功即「已收款待发货」 ——
    try {
      const h5 = await db.collection('ylh_h5orders').where({ orderNo: outTradeNo }).limit(1).get();
      const h5order = h5 && h5.data && h5.data[0];
      if (h5order) {
        const h5amt = Number(h5order.total || 0);
        if (!h5amt || h5amt === Number(paidFee)) {
          await db.collection('ylh_h5orders').doc(h5order._id).update({
            data: {
              status: h5order.deliveryMode === 'virtual' ? 'done' : 'paid',
              paidFee: paidFee,
              paidAt: db.serverDate(),
              updatedAt: db.serverDate()
            }
          });
        } else {
          console.error('[payCallback] h5 amount mismatch', outTradeNo, h5amt, paidFee);
        }
      }
    } catch (e) {
      console.error('[payCallback] h5 order update failed:', e && e.message);
    }
  } catch (e) {
    console.error('[payCallback]', e);
  }
  // 同时兼容 APIv3 回调应答规范与云函数直调测试
  return { errcode: 0, code: 'SUCCESS', message: '成功' };
};
