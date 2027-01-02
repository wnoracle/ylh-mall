const { formatPrice, STATIONS } = require('../../utils/data');
const store = require('../../utils/store');
const wxpay = require('../../utils/wxpay');
const promoter = require('../../utils/promoter');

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
    submitting: false,
    deliveryMode: 'express',        // express 快递配送 | pickup 驿站自提
    stations: [],                   // 可选自提点（静态兑底 + 云端覆盖）
    station: null,                  // 已选自提点
    promoterCode: '',                // 带码下单（达人/驿站归因），静默携带
    coupons: [],                    // 可用优惠券
    selectedCoupon: null,           // 已选优惠券
    couponDiscount: 0               // 券抵扣金额（分）
  },

  onLoad(options) {
    this.setData({ mode: options.mode || 'cart' });
  },

  onShow() {
    const items = store.cart.list().filter(function (i) { return i.selected; });
    const goods = items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
    const allVirtual = this.isAllVirtual(items);
    const deliveryMode = this.data.deliveryMode || 'express';
    // 运费规则：全虚拟免运费；驿站自提免运费；快递满 99 包邮、否则 8 元
    const freight = (allVirtual || deliveryMode === 'pickup')
      ? 0
      : (goods >= FREE_SHIPPING ? 0 : (items.length > 0 ? SHIPPING_FEE : 0));
    const itemsView = items.map(function (i) {
      return Object.assign({}, i, { priceText: formatPrice(i.price) });
    });
    this.setData({
      items: itemsView,
      allVirtual: allVirtual,
      address: store.addresses.getDefault(),
      goodsText: formatPrice(goods),
      freight: freight,
      freightText: freight === 0 ? (allVirtual ? '无需配送' : (deliveryMode === 'pickup' ? '自提免运费' : '包邮')) : '￥' + formatPrice(freight),
      totalText: formatPrice(goods + freight),
      promoterCode: promoter.orderCode()
    });
    this.loadStations();
    this.loadCoupons(goods);
  },

  noop() {},

  /** 加载可用优惠券 */
  loadCoupons(goodsAmount) {
    const self = this;
    if (!wx.cloud || !wx.cloud.callFunction) return;
    wx.cloud.callFunction({
      name: 'coupon',
      data: { action: 'listUser' },
      success: function (res) {
        const r = res && res.result;
        if (r && r.success && Array.isArray(r.data)) {
          const usable = r.data.filter(function (c) {
            return c.status === 'unused' && (!c.threshold || goodsAmount >= c.threshold);
          }).map(function (c) {
            return Object.assign({}, c, {
              thresholdText: c.threshold > 0 ? '满' + (c.threshold / 100).toFixed(0) + '元可用' : '无门槛',
              discountText: '减' + (c.discount / 100).toFixed(2) + '元'
            });
          });
          self.setData({ coupons: usable });
        }
      },
      fail: function () {}
    });
  },

  /** 选择/取消优惠券 */
  selectCoupon(e) {
    const id = e.currentTarget.dataset.id;
    const cur = this.data.selectedCoupon;
    let selected = null;
    let discount = 0;
    if (cur && cur.id === id) {
      // 取消选择
    } else {
      const c = this.data.coupons.find(function (x) { return x.id === id; });
      if (c) { selected = c; discount = c.discount || 0; }
    }
    const goods = this.data.items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
    const freight = this.data.freight;
    const total = Math.max(0, goods + freight - discount);
    this.setData({
      selectedCoupon: selected,
      couponDiscount: discount,
      totalText: formatPrice(total)
    });
  },

  /** 自提点：先用静态兑底秒开，再拉云端覆盖（与商品刷新同一套路） */
  loadStations() {
    this.setData({ stations: STATIONS.filter(function (s) { return s.status === 'active'; }) });
    if (!wx.cloud || !wx.cloud.callFunction) return;
    const self = this;
    wx.cloud.callFunction({
      name: 'distribute',
      data: { action: 'getStations' },
      success: function (res) {
        const r = res && res.result;
        if (r && r.success && Array.isArray(r.data) && r.data.length) {
          self.setData({ stations: r.data });
        }
      },
      fail: function () {}
    });
  },

  setDelivery(e) {
    const mode = e.currentTarget.dataset.mode;
    if (mode === this.data.deliveryMode) return;
    this.setData({ deliveryMode: mode });
    this.recalc();
  },

  pickStation() {
    const names = this.data.stations.map(function (s) { return s.name + '（' + s.address + '）'; });
    if (!names.length) {
      wx.showToast({ title: '暂无可选自提点', icon: 'none' });
      return;
    }
    const self = this;
    wx.showActionSheet({
      itemList: names,
      success(res) {
        self.setData({ station: self.data.stations[res.tapIndex] });
        self.recalc();
      }
    });
  },

  /** 配送方式/自提点变化后重算运费与合计 */
  recalc() {
    const goods = this.data.items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
    const pickup = this.data.deliveryMode === 'pickup';
    const allVirtual = this.data.allVirtual;
    const freight = (allVirtual || pickup)
      ? 0
      : (goods >= FREE_SHIPPING ? 0 : (this.data.items.length > 0 ? SHIPPING_FEE : 0));
    this.setData({
      freight: freight,
      freightText: freight === 0 ? (allVirtual ? '无需配送' : (pickup ? '自提免运费' : '包邮')) : '￥' + formatPrice(freight),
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
    const pickup = this.data.deliveryMode === 'pickup' && !allVirtual;
    const station = this.data.station;
    // 自提订单必须选自提点；快递实物订单必须有收货地址；全虚拟无需地址
    if (pickup && !station) {
      wx.showToast({ title: '请先选择自提点', icon: 'none' });
      return;
    }
    if (!this.data.address && !allVirtual && !pickup) {
      wx.showToast({ title: '请先添加收货地址', icon: 'none' });
      return;
    }
    if (this.data.submitting) return;
    this.setData({ submitting: true });

    const goods = this.data.items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
    const payMethod = this.data.payMethod;
    const useWxPay = payMethod === 'wechat' && wxpay.isReady();

    // 自提订单把自提点写进地址位（订单详情/后台都沿用同一展示结构）
    const orderAddress = allVirtual ? null
      : (pickup ? {
          name: station.name,
          phone: station.phone || '',
          region: station.address || '',
          detail: '驿站自提（' + station.name + '）'
        }
        : this.data.address);

    const payload = {
      items: this.data.items.map(function (i) {
        return { id: i.productId || i.id, name: i.name, spec: i.spec, price: i.price, qty: i.qty, tone: i.tone, virtual: !!i.virtual };
      }),
      total: Math.max(0, goods + this.data.freight - this.data.couponDiscount),
      freight: this.data.freight,
      address: orderAddress,
      remark: this.data.remark,
      payMethod: payMethod,
      virtual: allVirtual,
      deliveryMode: allVirtual ? 'virtual' : (pickup ? 'pickup' : 'express'),
      couponDiscount: Number(this.data.couponDiscount) || 0
    };
    // 优惠券：记录券 ID，支付成功后核销
    if (this.data.selectedCoupon) {
      payload.couponId = this.data.selectedCoupon.id;
    }
    // 推广归因：带码订单静默携带推广码，成交后由云函数记佣金明细
    const promoterCode = promoter.orderCode();
    if (promoterCode) payload.promoterCode = promoterCode;
    if (pickup) payload.pickup = { code: station.code, name: station.name };
    // 微信支付：先建「待支付」订单；支付成功后实物推进「待发货」、虚拟直接「已完成」
    if (useWxPay) payload.status = 'unpaid';

    const order = store.orders.create(payload);
    // 显式挂到支付订单对象：传给支付云函数做服务端验价（自提免运费、优惠券抵扣）
    order.deliveryMode = payload.deliveryMode || 'express';
    order.pickup = payload.pickup || null;
    order.couponDiscount = payload.couponDiscount || 0;
    store.cart.clearSelected();
    getApp().refreshCartBadge();

    // 支付成功后核销优惠券
    if (payload.couponId && wx.cloud && wx.cloud.callFunction) {
      wx.cloud.callFunction({
        name: 'coupon',
        data: { action: 'useCoupon', couponId: payload.couponId },
        fail: function () {}
      });
    }

    // 带码订单：异步上报佣金明细（幂等，失败不影响下单与支付）
    if (promoterCode && wx.cloud && wx.cloud.callFunction) {
      wx.cloud.callFunction({
        name: 'distribute',
        data: {
          action: 'addCommission',
          orderNo: order.orderNo,
          total: order.total,
          promoterCode: promoterCode,
          virtual: !!allVirtual
        },
        fail: function () {}
      });
    }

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
          // 支付成功：入账积分（1 元 = 1 积分）
          if (wx.cloud && wx.cloud.callFunction) {
            wx.cloud.callFunction({
              name: 'points',
              data: { action: 'earn', orderNo: order.orderNo },
              fail: function () {}
            });
          }
          wx.showToast({ title: '支付成功', icon: 'success' });
        } else if (result.reason === 'user_cancel') {
          wx.showToast({ title: '已取消支付，订单已保留', icon: 'none' });
        } else {
          // 把具体失败原因显式展示出来，并附带云端自检与失败瞬间配置快照
          const sc = result.selfCheck || {};
          const dg = result.diag || {};
          const detail = '客户端版本：' + wxpay.APP_VERSION + '\n'
            + (result.error || '未知原因')
            + (result.code ? '\n错误码：' + result.code : '')
            + (result.status ? '\nHTTP：' + result.status : '')
            + (dg.env ? '\n云端环境：' + dg.env : '')
            + (dg.keyLoaded !== undefined
              ? '\n\n失败瞬间配置：私钥=' + (dg.keyLoaded ? '已加载' : '未加载')
                + '，来源=' + (dg.source || '?')
                + '，错误=' + (dg.keyError || '无')
                + '，商户号=' + (dg.mchId || '?')
                + '，序列号=' + (dg.serialNo || '?')
              : '')
            + (sc.privateKeyLoaded !== undefined
              ? '\n\n稍后自检：私钥=' + (sc.privateKeyLoaded ? '已加载' : '未加载')
                + '，来源=' + (sc.keySource || '?')
              : '');
          wx.showModal({
            title: '支付未完成',
            content: detail.slice(0, 600),
            showCancel: false,
            confirmText: '知道了'
          });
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
