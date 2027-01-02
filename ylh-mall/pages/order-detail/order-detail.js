const { formatPrice } = require('../../utils/data');
const store = require('../../utils/store');
const wxpay = require('../../utils/wxpay');

const STATUS = {
  unpaid: { text: '待支付', sub: '订单已保留，请完成支付后商家发货' },
  pending: { text: '待发货', sub: '商家正在为您备货，请耐心等待' },
  done: { text: '已完成', sub: '感谢您的购买，期待再次光临' },
  cancelled: { text: '已取消', sub: '该订单已取消' }
};

function timeText(ts) {
  const d = new Date(ts);
  const p = function (n) { return n < 10 ? '0' + n : String(n); };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

Page({
  data: { order: {}, goodsText: '0', freightText: '包邮', totalText: '0' },

  onLoad(options) {
    // 兼容三种入口：小程序内传 id / orderNo，微信「小程序购物订单」传 ?id=${商品订单号}
    this.orderId = options.id || options.orderNo || options.out_trade_no || '';
    this.refresh();
  },

  refresh() {
    let o = store.orders.get(this.orderId);
    if (!o) {
      o = store.orders.list().find(function (x) {
        return x.orderNo === this.orderId || x.id === this.orderId;
      }.bind(this)) || null;
    }
    if (o) {
      this.renderOrder(o);
      return;
    }
    // 本地无缓存（例如从微信「小程序购物订单」跳转）：按商户订单号查云端备份
    if (this.orderId && wx.cloud && wx.cloud.database) {
      const self = this;
      wx.showLoading({ title: '加载订单', mask: true });
      wx.cloud.database().collection('ylh_orders').where({
        order_no: this.orderId
      }).limit(1).get().then(function (res) {
        wx.hideLoading();
        const row = res && res.data && res.data[0];
        if (!row) { wx.showToast({ title: '订单不存在', icon: 'none' }); return; }
        const remote = {
          id: row.order_key || self.orderId,
          orderNo: row.order_no || self.orderId,
          status: row.status || 'pending',
          items: row.items || [],
          total: row.total || 0,
          freight: row.freight || 0,
          address: row.address || null,
          remark: row.remark || '',
          payMethod: row.pay_method || 'wechat',
          virtual: !!row.virtual,
          createdAt: row.created_at ? new Date(row.created_at).getTime() : Date.now()
        };
        self.renderOrder(remote);
      }).catch(function () {
        wx.hideLoading();
        wx.showToast({ title: '订单不存在', icon: 'none' });
      });
    } else {
      wx.showToast({ title: '订单不存在', icon: 'none' });
    }
  },

  renderOrder(o) {
    this.orderId = o.id;
    const st = STATUS[o.status] || STATUS.pending;
    const goods = o.items.reduce(function (s, g) { return s + g.price * g.qty; }, 0);
    // 虚拟补差订单：支付完成后显示「已支付 / 无需发货」，其余沿用通用文案
    const isVirtualDone = o.virtual === true && (o.status === 'done' || o.status === 'pending');
    // 实物订单已上传发货信息：显示「已发货 + 物流单号」
    const isShipped = !o.virtual && o.shippingUploaded && (o.status === 'pending' || o.status === 'paid');
    let statusText = isVirtualDone ? '已支付' : st.text;
    let statusSub = isVirtualDone ? '虚拟商品已到账，无需发货' : st.sub;
    if (isShipped) {
      statusText = '已发货';
      statusSub = (o.expressCompanyName ? '物流：' + o.expressCompanyName + ' ' : '物流单号：') + (o.trackingNo || '待更新，请耐心等待');
    }
    this.setData({
      order: Object.assign({}, o, {
        statusText: statusText,
        statusSub: statusSub,
        timeText: timeText(o.createdAt),
        payText: o.payMethod === 'cod' ? '货到付款' : '微信支付',
        items: o.items.map(function (g) { return Object.assign({}, g, { priceText: formatPrice(g.price) }); })
      }),
      goodsText: formatPrice(goods),
      freightText: o.freight === 0 ? '包邮' : '￥' + formatPrice(o.freight),
      totalText: formatPrice(o.total)
    });
  },

  payAgain() {
    const order = store.orders.get(this.orderId);
    if (!order) return;
    if (!wxpay.isReady()) {
      wx.showToast({ title: '支付功能尚未开通', icon: 'none' });
      return;
    }
    const self = this;
    wx.showLoading({ title: '正在拉起支付', mask: true });
    wxpay.pay(order).then(function (result) {
      wx.hideLoading();
      if (result.ok) {
        store.orders.setStatus(order.id, order.virtual ? 'done' : 'pending');
        wx.showToast({ title: '支付成功', icon: 'success' });
        self.refresh();
      } else if (result.reason !== 'user_cancel') {
        const detail = (result.error || '未知原因')
          + (result.code ? '\n错误码：' + result.code : '')
          + (result.status ? '\nHTTP：' + result.status : '');
        wx.showModal({
          title: '支付未完成',
          content: detail.slice(0, 300),
          showCancel: false,
          confirmText: '知道了'
        });
      }
    });
  },

  cancelOrder() {
    const self = this;
    wx.showModal({
      title: '取消订单',
      content: '确定要取消这笔订单吗？',
      success(res) {
        if (res.confirm) {
          store.orders.cancel(self.orderId);
          self.refresh();
          wx.showToast({ title: '订单已取消', icon: 'success' });
        }
      }
    });
  },

  confirmOrder() {
    const self = this;
    wx.showModal({
      title: '确认收货',
      content: '确认已收到商品吗？',
      success(res) {
        if (res.confirm) {
          store.orders.confirm(self.orderId);
          self.refresh();
          wx.showToast({ title: '已确认收货', icon: 'success' });
        }
      }
    });
  },

  goShop() {
    wx.switchTab({ url: '/pages/index/index' });
  }
});
