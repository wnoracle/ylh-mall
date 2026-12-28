const { formatPrice } = require('../../utils/data');
const store = require('../../utils/store');

const STATUS_TEXT = {
  unpaid: '待支付',
  pending: '待发货',
  done: '已完成',
  cancelled: '已取消'
};

function timeText(ts) {
  const d = new Date(ts);
  const p = function (n) { return n < 10 ? '0' + n : String(n); };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

Page({
  data: {
    tabs: [
      { key: 'all', name: '全部' },
      { key: 'pending', name: '待发货' },
      { key: 'done', name: '已完成' },
      { key: 'cancelled', name: '已取消' }
    ],
    tab: 'all',
    orders: []
  },

  onLoad(options) {
    if (options.status) {
      const found = this.data.tabs.find(function (t) { return t.key === options.status; });
      if (found) this.setData({ tab: options.status });
    }
  },

  onShow() {
    this.refresh();
  },

  onTab(e) {
    this.setData({ tab: e.currentTarget.dataset.key });
    this.refresh();
  },

  refresh() {
    let list = store.orders.list();
    if (this.data.tab !== 'all') {
      list = list.filter(function (o) { return o.status === this.data.tab; }.bind(this));
    }
    const orders = list.map(function (o) {
      const shipped = o.shippingUploaded && (o.status === 'pending' || o.status === 'paid');
      return Object.assign({}, o, {
        statusText: shipped ? '已发货' : (STATUS_TEXT[o.status] || '待发货'),
        timeText: timeText(o.createdAt),
        items: o.items.map(function (g) {
          return Object.assign({}, g, { priceText: formatPrice(g.price) });
        })
      });
    });
    this.setData({ orders: orders });
  },

  goDetail(e) {
    wx.navigateTo({ url: '/pages/order-detail/order-detail?id=' + e.currentTarget.dataset.id });
  },

  onCancel(e) {
    const self = this;
    wx.showModal({
      title: '取消订单',
      content: '确定要取消这笔订单吗？',
      success(res) {
        if (res.confirm) {
          store.orders.cancel(e.currentTarget.dataset.id);
          self.refresh();
          wx.showToast({ title: '订单已取消', icon: 'success' });
        }
      }
    });
  },

  goShop() {
    wx.switchTab({ url: '/pages/index/index' });
  }
});
