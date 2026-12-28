/**
 * 驿站联盟 · 推广屏（全屏轮动）
 * 展示某驿站配置的引流商品，全屏轮播；新客扫码（带驿站码）进入即归因到该驿站。
 * 数据：distribute 云函数 getStationDrain（按 code 读引流商品详情）。
 */
const promoter = require('../../utils/promoter');
const { formatPrice } = require('../../utils/data');

Page({
  data: {
    station: null,
    products: [],
    loading: true,
    current: 0,
    empty: false
  },

  onLoad(options) {
    const code = (options && options.code) || (promoter.get() && promoter.get().code) || '';
    if (code) this.loadDrain(code);
    else this.setData({ loading: false, empty: true });
  },

  loadDrain(code) {
    const self = this;
    wx.cloud.callFunction({
      name: 'distribute',
      data: { action: 'getStationDrain', code: code },
      success(res) {
        const r = res && res.result;
        if (r && r.success && r.data) {
          const products = (r.data.products || []).map(function (p) {
            return Object.assign({}, p, { priceText: formatPrice(p.price) });
          });
          self.setData({
            station: r.data.station,
            products: products,
            loading: false,
            empty: products.length === 0
          });
        } else {
          self.setData({ loading: false, empty: true });
        }
      },
      fail() { self.setData({ loading: false, empty: true }); }
    });
  },

  onSwiperChange(e) {
    this.setData({ current: e.detail.current });
  },

  goDetail(e) {
    wx.navigateTo({ url: '/pages/detail/detail?id=' + e.currentTarget.dataset.id });
  },

  goHome() {
    wx.switchTab({ url: '/pages/index/index' });
  },

  onShareAppMessage() {
    const code = (this.data.station && this.data.station.code) || '';
    return {
      title: '钰洛禾农业园 · 驿站联盟引流好物',
      path: '/pages/promoter-screen/promoter-screen?code=' + code
    };
  }
});
