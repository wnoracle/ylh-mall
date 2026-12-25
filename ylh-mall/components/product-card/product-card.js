const { formatPrice } = require('../../utils/data');
const store = require('../../utils/store');

Component({
  properties: {
    product: {
      type: Object,
      value: {}
    }
  },

  data: {
    priceText: ''
  },

  observers: {
    'product': function (p) {
      if (p && p.price !== undefined) {
        this.setData({ priceText: formatPrice(p.price) });
      }
    }
  },

  methods: {
    onTap() {
      wx.navigateTo({ url: '/pages/detail/detail?id=' + this.properties.product.id });
    },
    onAdd() {
      store.cart.add(this.properties.product, 1);
      getApp().refreshCartBadge();
      wx.showToast({ title: '已加入购物车', icon: 'success' });
    }
  }
});
