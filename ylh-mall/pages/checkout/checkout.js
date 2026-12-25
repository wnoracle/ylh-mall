const { formatPrice } = require('../../utils/data');
const store = require('../../utils/store');
const wxpay = require('../../utils/wxpay');

const FREE_SHIPPING = 9900;
const SHIPPING_FEE = 800;

Page({
  data: {
    items: [],
    address: null,
    goodsText: '0',
    totalText: '0',
    freight: 0,
    freightText: '包邮',
    remark: '',
    payMethod: 'wechat',
    submitting: false
  },

  onLoad(options) {
    this.setData({ mode: options.mode || 'cart' });
  },

  onShow() {
    const items = store.cart.list().filter(function (i) { return i.selected; });
    const goods = items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
    const allVirtual = this.isAllVirtual(items);
    // 全虚拟订单（补差/测试）免运费；实物订单维持满 99 包邮、否则 8 元运费
    const freight = allVirtual ? 0 : (goods >= FREE_SHIPPING ? 0 : (items.length > 0 ? SHIPPING_FEE : 0));
    const itemsView = items.map(function (i) {
      return Object.assign({}, i, { priceText: formatPrice(i.price) });
    });
    this.setData({
      items: itemsView,
      allVirtual: allVirtual,
      address: store.addresses.getDefault(),
      goodsText: formatPrice(goods),
      freight: freight,
      freightText: freight === 0 ? (allVirtual ? '无需配送' : '包邮') : '¥' + formatPrice(freight),
      totalText: formatPrice(goods + freight)
    });
  },

  /** 订单内是否全为虚拟商品（补差商品）：全是才免运费、免地址、免发货 */
  isAllVirtual(items) {
    return items.length > 0 && items.every(function (i) { return i.virtual === true; });
  },

  chooseAddress() {
    wx.navigateTo({ url: '/pages/address/address?from=checkout' });
  },

  onRemark(e) {
    this.setData({ remark: e.detail.value });
  },

  setPay(e) {
    this.setData({ payMethod: e.currentTarget.dataset.method });
  },

  submitOrder() {
    const allVirtual = this.isAllVirtual(this.data.items);
    // 实物订单必须有收货地址；全虚拟订单（补差）无需地址
    if (!this.data.address && !allVirtual) {
      wx.showToast({ title: '请先添加收货地址', icon: 'none' });
      return;
    }
    if (this.data.submitting) return;
    this.setData({ submitting: true });

    const goods = this.data.items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
    const payMethod = this.data.payMethod;
    const useWxPay = payMethod === 'wechat' && wxpay.isReady();

    const payload = {
      items: this.data.items.map(function (i) {
        return { name: i.name, spec: i.spec, price: i.price, qty: i.qty, tone: i.tone, virtual: !!i.virtual };
      }),
      total: goods + this.data.freight,
      freight: this.data.freight,
      address: allVirtual ? null : this.data.address,
      remark: this.data.remark,
      payMethod: payMethod,
      virtual: allVirtual
    };
    // 微信支付：先建「待支付」订单；支付成功后实物推进「待发货」、虚拟直接「已完成」
    if (useWxPay) payload.status = 'unpaid';

    const order = store.orders.create(payload);
    store.cart.clearSelected();
    getApp().refreshCartBadge();

    const self = this;
    const detailUrl = '/pages/order-detail/order-detail?id=' + order.id;

    if (useWxPay) {
      wx.showLoading({ title: '正在拉起支付', mask: true });
      wxpay.pay(order).then(function (result) {
        wx.hideLoading();
        self.setData({ submitting: false });
        if (result.ok) {
          // 虚拟商品无需发货，直接标记完成；实物订单进入待发货
          store.orders.setStatus(order.id, allVirtual ? 'done' : 'pending');
          wx.showToast({ title: '支付成功', icon: 'success' });
        } else if (result.reason === 'user_cancel') {
          wx.showToast({ title: '已取消支付，订单已保留', icon: 'none' });
        } else {
          wx.showToast({ title: '支付未完成，可在订单中重试', icon: 'none' });
        }
        setTimeout(function () {
          wx.redirectTo({ url: detailUrl });
        }, 800);
      });
      return;
    }

    // 降级模式：云支付未配置或货到付款，沿用原流程
    setTimeout(function () {
      self.setData({ submitting: false });
      if (allVirtual) {
        // 虚拟补差商品在降级模式下也直接完成，不进入发货流程
        store.orders.setStatus(order.id, 'done');
        wx.showToast({ title: '支付成功', icon: 'success' });
      } else if (payMethod === 'wechat') {
        wx.showToast({ title: '下单成功', icon: 'success' });
      } else {
        wx.showToast({ title: '下单成功，货到付款', icon: 'success' });
      }
      setTimeout(function () {
        wx.redirectTo({ url: detailUrl });
      }, 700);
    }, 400);
  }
});
