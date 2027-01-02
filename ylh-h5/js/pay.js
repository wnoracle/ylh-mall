/* ============================================================
   钰洛禾商城 H5 · 支付封装
   对接云函数 h5PayService（HTTP 访问服务）：
   - createOrder: 服务端验价 + 云端订单 + MWEB 微信 H5 支付
   - queryOrder : 支付后回跳查单确认
   未配置 endpoint 时全部降级为本地下单（如实提示客服确认收款）。
   ============================================================ */
(function (global) {
  'use strict';

  var CFG = global.YLH_H5PAY || {};

  function isConfigured() {
    return typeof CFG.endpoint === 'string' && CFG.endpoint.indexOf('http') === 0;
  }

  function post(payload) {
    return fetch(CFG.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (r) {
      if (!r || r.success !== true) {
        throw new Error((r && r.error) || '订单服务返回异常');
      }
      return r.data;
    });
  }

  /**
   * 创建订单（服务端权威计价）
   * @param {Object} payload { orderNo, items:[{id,qty}], deliveryMode, pickup, promoterCode, address, remark, payMethod }
   * @returns Promise<data> { orderNo, total, payUrl?, cod?, degraded?, reason? }
   */
  function createOrder(payload) {
    if (!isConfigured()) {
      return Promise.resolve({ degraded: true, reason: 'not_configured' });
    }
    return post(Object.assign({ action: 'createOrder' }, payload));
  }

  /**
   * 扫码支付下单（Native）：返回二维码内容 codeUrl，前端渲染成二维码
   * @returns Promise<data> { orderNo, total, codeUrl?, degraded?, reason? }
   */
  function createNative(payload) {
    if (!isConfigured()) {
      return Promise.resolve({ degraded: true, reason: 'not_configured' });
    }
    return post(Object.assign({ action: 'createNative' }, payload));
  }

  /**
   * 查单确认支付状态
   * @returns Promise<data> { status: 'paid'|'pending'|'failed'|'unknown' }
   */
  function queryOrder(orderNo) {
    if (!isConfigured()) return Promise.resolve({ status: 'unknown' });
    return post({ action: 'queryOrder', orderNo: orderNo });
  }

  /** 校验推广码（公开，推广归因提示用） */
  function checkPromoter(code) {
    if (!isConfigured()) return Promise.resolve({ exists: true });
    return post({ action: 'checkPromoter', code: code });
  }

  /** 推广中心登录：推广码 + 管理员分配的 H5 访问口令，换取云端会话 token */
  function promoterLogin(code, passcode) {
    if (!isConfigured()) return Promise.reject(new Error('not_configured'));
    return post({ action: 'promoterLogin', code: code, passcode: passcode });
  }

  /** 校验当前云端 H5 会话 */
  function promoterSelf(token) {
    if (!isConfigured()) return Promise.reject(new Error('not_configured'));
    return post({ action: 'promoterSelf', token: token });
  }

  /** 退出 H5 推广会话 */
  function promoterLogout(token) {
    if (!isConfigured()) return Promise.resolve({ loggedOut: true });
    return post({ action: 'promoterLogout', token: token });
  }

  /** 销售与佣金统计（只传云端会话 token，不传推广码） */
  function queryCommissions(token) {
    if (!isConfigured()) return Promise.resolve({ list: [], summary: { pending: 0, confirmed: 0, settled: 0 }, salesTotal: 0, orderCount: 0 });
    return post({ action: 'queryCommissions', token: token });
  }

  /** 自提点列表（云端优先，失败由调用方回退静态数据） */
  function getStations() {
    if (!isConfigured()) return Promise.reject(new Error('not_configured'));
    return post({ action: 'getStations' });
  }

  global.YLH_PAY = {
    endpoint: CFG.endpoint,
    isConfigured: isConfigured,
    createOrder: createOrder,
    createNative: createNative,
    queryOrder: queryOrder,
    checkPromoter: checkPromoter,
    promoterLogin: promoterLogin,
    promoterSelf: promoterSelf,
    promoterLogout: promoterLogout,
    queryCommissions: queryCommissions,
    getStations: getStations
  };
})(window);
