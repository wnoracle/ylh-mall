const store = require('../../utils/store');

Page({
  data: {
    list: [],
    from: ''
  },

  onLoad(options) {
    this.setData({ from: options.from || '' });
  },

  onShow() {
    this.setData({ list: store.addresses.list() });
  },

  selectAddr(e) {
    if (this.data.from === 'checkout') {
      const addr = store.addresses.get(e.currentTarget.dataset.id);
      if (addr) {
        const pages = getCurrentPages();
        const prev = pages[pages.length - 2];
        if (prev && prev.setData) prev.setData({ address: addr });
      }
      wx.navigateBack();
    }
  },

  editAddr(e) {
    wx.navigateTo({ url: '/pages/address-edit/address-edit?id=' + e.currentTarget.dataset.id });
  },

  addAddr() {
    wx.navigateTo({ url: '/pages/address-edit/address-edit' });
  }
});
