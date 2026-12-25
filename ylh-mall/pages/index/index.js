const { PRODUCTS, SEED_PRODUCTS } = require('../../utils/data');

// 首屏兜底：即便云端数据尚未就绪或 PRODUCTS 被意外清空，也用本地种子秒开。
function safeProducts() {
  try {
    if (Array.isArray(PRODUCTS) && PRODUCTS.length) return PRODUCTS.slice();
  } catch (e) {}
  return SEED_PRODUCTS.slice();
}

Page({
  data: {
    products: safeProducts(),
    craftSteps: ['清洗', '粉碎', '过滤', '沉淀', '打芡', '漏丝', '蒸煮', '冷冻', '晾晒']
  },

  onShow() {
    getApp().refreshCartBadge();
    // 云端商品可能在后台被更新过，重新取一次保证显示最新；为空时回退种子。
    this.setData({ products: safeProducts() });
  },

  goCategory() {
    wx.switchTab({ url: '/pages/category/category' });
  },
  goRecipes() {
    wx.navigateTo({ url: '/pages/recipes/recipes' });
  },
  goAbout() {
    wx.navigateTo({ url: '/pages/about/about' });
  },
  goOrders() {
    wx.navigateTo({ url: '/pages/order-list/order-list' });
  }
});
