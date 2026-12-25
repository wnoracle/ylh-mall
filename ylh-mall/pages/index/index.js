const { PRODUCTS, SEED_PRODUCTS } = require('../../utils/data');
const promoter = require('../../utils/promoter');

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

  onLoad(options) {
    // 推广归因：冷启动直接落到首页时（分享卡片 path 指向首页）解析推广码
    try { promoter.saveFromOptions(options); } catch (e) {}
  },

  /** 转发好友：带推广码归因 */
  onShareAppMessage() {
    return {
      title: '钰洛禾农业园 · 四十年古法纯手工红薯粉条',
      path: promoter.buildPath('/pages/index/index')
    };
  },

  onShareTimeline() {
    return {
      title: '钰洛禾农业园 · 四十年古法纯手工红薯粉条',
      query: promoter.shareCode() ? 'p=' + promoter.shareCode() : ''
    };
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
