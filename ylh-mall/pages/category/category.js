const { PRODUCTS, CATEGORIES } = require('../../utils/data');

Page({
  data: {
    categories: CATEGORIES,
    activeId: 'all',
    current: CATEGORIES[0],
    products: PRODUCTS
  },

  onLoad() {
    this.filter('all');
  },

  onShow() {
    getApp().refreshCartBadge();
    // 云端商品可能被后台更新，按当前分类重新过滤
    this.filter(this.data.activeId);
  },

  onCatTap(e) {
    this.filter(e.currentTarget.dataset.id);
  },

  filter(id) {
    const current = this.data.categories.find(function (c) { return c.id === id; });
    const products = id === 'all' ? PRODUCTS : PRODUCTS.filter(function (p) { return p.category === id; });
    this.setData({ activeId: id, current: current, products: products });
  }
});
