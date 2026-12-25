const { PRODUCTS, formatPrice } = require('../../utils/data');
const store = require('../../utils/store');
const promoter = require('../../utils/promoter');

Page({
  data: {
    product: {},
    qty: 1,
    isFav: false,
    sales: 0,
    priceText: '0',
    originText: '0'
  },

  onLoad(options) {
    this.productId = options.id;
    // 推广归因：从分享卡片/扫码进入时解析推广码（本地归因 30 天）
    try { promoter.saveFromOptions(options); } catch (e) {}
    this.loadProduct();
    this.setData({ sales: 120 + Math.floor(Math.random() * 800) });
  },

  /** 转发好友：携带商品信息与推广码（达人/驿站分享带码归因计佣金） */
  onShareAppMessage() {
    const p = this.data.product || {};
    return {
      title: (p.name || '钰洛禾红薯粉条') + ' · 纯手工古法粉条',
      path: promoter.buildPath('/pages/detail/detail?id=' + (p.id || 'p1')),
      imageUrl: p.image && p.image.indexOf('cloud://') === 0 ? '' : (p.image || '')
    };
  },

  /** 朋友圈分享 */
  onShareTimeline() {
    const p = this.data.product || {};
    return {
      title: (p.name || '钰洛禾红薯粉条') + ' · 纯手工古法粉条',
      query: 'id=' + (p.id || 'p1') + (promoter.shareCode() ? '&p=' + promoter.shareCode() : '')
    };
  },

  /** 从最新 PRODUCTS（可能被云端刷新过）读取当前商品 */
  loadProduct() {
    const id = this.productId;
    const product = PRODUCTS.find(function (p) { return p.id === id; }) || PRODUCTS[0] || {};
    this.setData({
      product: product,
      priceText: formatPrice(product.price),
      originText: formatPrice(product.originalPrice),
      isFav: product.id ? store.favorites.has(product.id) : false
    });
  },

  onShow() {
    getApp().refreshCartBadge();
    // 云端商品可能在后台被改价/更新，重新读取最新数据
    this.loadProduct();
  },

  incQty() {
    this.setData({ qty: this.data.qty + 1 });
  },

  decQty() {
    if (this.data.qty > 1) this.setData({ qty: this.data.qty - 1 });
  },

  addToCart() {
    store.cart.add(this.data.product, this.data.qty);
    getApp().refreshCartBadge();
    wx.showToast({ title: '已加入购物车', icon: 'success' });
  },

  buyNow() {
    store.cart.clearSelected();
    store.cart.add(this.data.product, this.data.qty);
    getApp().refreshCartBadge();
    wx.navigateTo({ url: '/pages/checkout/checkout?mode=buynow' });
  },

  toggleFav() {
    const isFav = store.favorites.toggle(this.data.product.id);
    this.setData({ isFav: isFav.indexOf(this.data.product.id) >= 0 });
    wx.showToast({
      title: this.data.isFav ? '已收藏' : '已取消收藏',
      icon: 'none'
    });
  },

  goCart() {
    wx.switchTab({ url: '/pages/cart/cart' });
  },

  goRecipes() {
    wx.navigateTo({ url: '/pages/recipes/recipes' });
  }
});
