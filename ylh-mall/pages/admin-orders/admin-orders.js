/**
 * 订单发货管理
 * 数据来源：workbench 云函数 action=listOrders（订单 + 发货状态）
 * 发货动作：调用 uploadShippingInfo 云函数上传微信「发货信息」（wxa.sec.order.uploadShippingInfo）
 * 进入需管理员口令，与商品后台共用（storage: ylh_admin_token）。
 */
const TOKEN_KEY = 'ylh_admin_token';

// 常用快递公司（微信物流公司编码 delivery_id）
const EXPRESS = [
  { code: 'SF', name: '顺丰速运' },
  { code: 'ZTO', name: '中通快递' },
  { code: 'YTO', name: '圆通速递' },
  { code: 'YD', name: '韵达快递' },
  { code: 'STO', name: '申通快递' },
  { code: 'JTSD', name: '极兔速递' },
  { code: 'YZPY', name: '邮政快递包裹' },
  { code: 'JD', name: '京东物流' },
  { code: 'DBL', name: '德邦快递' }
];

Page({
  data: {
    authed: false,
    tokenInput: '',
    loading: false,
    orders: [],
    filtered: [],
    filter: 'all',
    filters: [
      { key: 'all', name: '全部' },
      { key: 'toship', name: '待发货' },
      { key: 'shipped', name: '已发货' }
    ],
    expressNames: EXPRESS.map(function (e) { return e.name; }),
    // 发货弹层
    showSheet: false,
    sheet: { orderNo: '', virtual: false, itemDesc: '', trackingNo: '', expressIndex: 0 }
  },

  onLoad() {
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    if (token) {
      this.setData({ authed: true, token: token });
      this.load();
    }
  },

  onPullDownRefresh() {
    if (!this.data.authed) { wx.stopPullDownRefresh(); return; }
    const self = this;
    this.load(function () { wx.stopPullDownRefresh(); });
  },

  onTokenInput(e) {
    this.setData({ tokenInput: e.detail.value });
  },

  doAuth() {
    const token = (this.data.tokenInput || '').trim();
    if (!token) { wx.showToast({ title: '请输入管理口令', icon: 'none' }); return; }
    const self = this;
    wx.showLoading({ title: '验证中' });
    wx.cloud.callFunction({
      name: 'workbench',
      data: { action: 'auth', token: token },
      success(res) {
        wx.hideLoading();
        const r = res && res.result;
        if (r && r.success && r.data && r.data.authed) {
          try { wx.setStorageSync(TOKEN_KEY, token); } catch (e) {}
          self.setData({ authed: true, token: token, tokenInput: '' });
          self.load();
        } else {
          wx.showToast({ title: '口令不正确', icon: 'none' });
        }
      },
      fail() {
        wx.hideLoading();
        wx.showToast({ title: '云函数未部署或网络异常', icon: 'none' });
      }
    });
  },

  // ---------- 数据 ----------
  load(done) {
    const self = this;
    this.setData({ loading: true });
    wx.cloud.callFunction({
      name: 'workbench',
      data: { action: 'listOrders', token: this.data.token },
      success(res) {
        self.setData({ loading: false });
        const r = res && res.result;
        if (r && r.success && r.data) {
          const orders = r.data.orders || [];
          self.setData({ orders: orders });
          self.applyFilter();
        } else {
          wx.showToast({ title: (r && r.error) || '加载失败', icon: 'none' });
        }
        if (done) done();
      },
      fail() {
        self.setData({ loading: false });
        wx.showToast({ title: '网络异常', icon: 'none' });
        if (done) done();
      }
    });
  },

  onFilter(e) {
    this.setData({ filter: e.currentTarget.dataset.key });
    this.applyFilter();
  },

  applyFilter() {
    const f = this.data.filter;
    const all = this.data.orders || [];
    let list = all;
    if (f === 'toship') list = all.filter(function (o) { return o.canShip; });
    else if (f === 'shipped') list = all.filter(function (o) { return o.shippingUploaded; });
    this.setData({ filtered: list });
  },

  // ---------- 发货 ----------
  openShip(e) {
    const ds = e.currentTarget.dataset;
    const orderNo = ds.order;
    const virtual = ds.virtual === true || ds.virtual === 'true';
    const hasOpenid = ds.openid === true || ds.openid === 'true';
    if (!hasOpenid) {
      wx.showModal({
        title: '无法上传发货信息',
        content: '该订单缺少付款人 openid（多为支付回调上线前的历史订单），无法上传微信发货信息。新订单支付后会自动记录。',
        showCancel: false
      });
      return;
    }
    if (virtual) {
      const self = this;
      wx.showModal({
        title: '虚拟发货',
        content: '虚拟商品无需物流单号，确认上传微信发货信息？',
        success(res) { if (res.confirm) self.doUpload({ orderNo: orderNo, virtual: true, itemDesc: ds.items || '虚拟商品' }); }
      });
      return;
    }
    this.setData({
      showSheet: true,
      sheet: { orderNo: orderNo, virtual: false, itemDesc: ds.items || '钰洛禾农业园商品', trackingNo: '', expressIndex: 0 }
    });
  },

  closeSheet() {
    this.setData({ showSheet: false });
  },

  noop() {},

  onTrackingInput(e) {
    this.setData({ 'sheet.trackingNo': e.detail.value });
  },

  onExpressChange(e) {
    this.setData({ 'sheet.expressIndex': Number(e.detail.value) });
  },

  submitShip() {
    const s = this.data.sheet;
    const trackingNo = (s.trackingNo || '').trim();
    if (!trackingNo) { wx.showToast({ title: '请填写快递单号', icon: 'none' }); return; }
    const express = EXPRESS[s.expressIndex] || EXPRESS[0];
    this.doUpload({
      orderNo: s.orderNo,
      virtual: false,
      trackingNo: trackingNo,
      expressCompany: express.code,
      expressCompanyName: express.name,
      itemDesc: s.itemDesc
    });
  },

  doUpload(payload) {
    const self = this;
    wx.showLoading({ title: '上传中', mask: true });
    const data = Object.assign({ token: this.data.token }, payload);
    wx.cloud.callFunction({
      name: 'uploadShippingInfo',
      data: data,
      success(res) {
        wx.hideLoading();
        const r = res && res.result;
        if (r && r.success) {
          self.setData({ showSheet: false });
          wx.showToast({ title: '发货信息已上传', icon: 'success' });
          self.load();
        } else {
          const msg = (r && (r.error || r.errmsg)) || '上传失败';
          wx.showModal({ title: '发货信息上传失败', content: String(msg).slice(0, 240), showCancel: false });
        }
      },
      fail() {
        wx.hideLoading();
        wx.showToast({ title: '网络异常', icon: 'none' });
      }
    });
  }
});
