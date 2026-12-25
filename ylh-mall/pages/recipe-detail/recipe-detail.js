const { RECIPES } = require('../../utils/data');

Page({
  data: { recipe: {} },

  onLoad(options) {
    const recipe = RECIPES.find(function (r) { return r.id === options.id; }) || RECIPES[0];
    this.setData({ recipe: recipe });
    wx.setNavigationBarTitle({ title: recipe.name });
  },

  goBuy() {
    wx.switchTab({ url: '/pages/category/category' });
  }
});
