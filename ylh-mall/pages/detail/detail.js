const { PRODUCTS, formatPrice } = require('../../utils/data');
const store = require('../../utils/store');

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
    this.loadProduct();
    this.setData({ sales: 120 + Math.floor(Math.random() * 800) });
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
