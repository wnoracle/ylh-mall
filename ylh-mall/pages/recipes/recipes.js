const { RECIPES, TIPS } = require('../../utils/data');

Page({
  data: {
    recipes: RECIPES,
    tips: TIPS
  },

  goDetail(e) {
    wx.navigateTo({ url: '/pages/recipe-detail/recipe-detail?id=' + e.currentTarget.dataset.id });
  }
});
