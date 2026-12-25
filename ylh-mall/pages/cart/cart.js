const { formatPrice } = require('../../utils/data');
const store = require('../../utils/store');

Page({
  data: {
    items: [],
    allSelected: false,
    totalText: '0',
    saveText: 0,
    selectedCount: 0
  },

  onShow() {
    this.refresh();
    getApp().refreshCartBadge();
  },

  refresh() {
    const raw = store.cart.list();
    const items = raw.map(function (i) {
      return Object.assign({}, i, { priceText: formatPrice(i.price) });
    });
    const selected = items.filter(function (i) { return i.selected; });
    const total = selected.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
    const allSelected = items.length > 0 && selected.length === items.length;
    this.setData({
      items: items,
      allSelected: allSelected,
      totalText: formatPrice(total),
      selectedCount: selected.reduce(function (s, i) { return s + i.qty; }, 0),
      saveText: 0
    });
  },

  onToggle(e) {
    store.cart.toggle(e.currentTarget.dataset.key);
    this.refresh();
  },

  onToggleAll() {
    store.cart.toggleAll(!this.data.allSelected);
    this.refresh();
  },

  onQty(e) {
    const key = e.currentTarget.dataset.key;
    const op = e.currentTarget.dataset.op;
    const item = this.data.items.find(function (i) { return i.key === key; });
    if (item) {
      store.cart.setQty(key, op === 'inc' ? item.qty + 1 : item.qty - 1);
      this.refresh();
    }
  },

  onRemove(e) {
    const self = this;
    wx.showModal({
      title: '移除商品',
      content: '确定要移除这件商品吗？',
      success(res) {
        if (res.confirm) {
          store.cart.remove(e.currentTarget.dataset.key);
          self.refresh();
          getApp().refreshCartBadge();
        }
      }
    });
  },

  checkout() {
    const selected = store.cart.list().filter(function (i) { return i.selected; });
    if (selected.length === 0) {
      wx.showToast({ title: '请先选择商品', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: '/pages/checkout/checkout' });
  },

  goShop() {
    wx.switchTab({ url: '/pages/index/index' });
  }
});
