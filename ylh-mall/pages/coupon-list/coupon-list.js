/**
 * 优惠券中心页
 */
const TOKEN_KEY = 'ylh_admin_token';

Page({
  data: {
    templates: [],
    userCoupons: [],
    loading: true,
    claiming: ''
  },

  onLoad() {
    this.loadTemplates();
    this.loadUserCoupons();
  },

  loadTemplates() {
    const self = this;
    wx.cloud.callFunction({
      name: 'coupon',
      data: { action: 'listTemplates' },
      success(res) {
        const r = res && res.result;
        if (r && r.success && Array.isArray(r.data)) {
          const list = r.data.map(function (t) {
            return Object.assign({}, t, {
              thresholdText: t.threshold > 0 ? '满' + (t.threshold / 100).toFixed(0) + '元' : '无门槛',
              discountText: '减' + (t.discount / 100).toFixed(2) + '元',
              claimedText: t.total > 0 ? '已领' + t.claimed + '/' + t.total : '限量发放'
            });
          });
          self.setData({ templates: list });
        }
      },
      fail() { self.setData({ loading: false }); }
    });
  },

  loadUserCoupons() {
    const self = this;
    wx.cloud.callFunction({
      name: 'coupon',
      data: { action: 'listUser' },
      success(res) {
        const r = res && res.result;
        if (r && r.success && Array.isArray(r.data)) {
          const list = r.data.map(function (c) {
            return Object.assign({}, c, {
              thresholdText: c.threshold > 0 ? '满' + (c.threshold / 100).toFixed(0) + '元' : '无门槛',
              discountText: '减' + (c.discount / 100).toFixed(2) + '元',
              statusText: c.status === 'used' ? '已使用' : '未使用'
            });
          });
          self.setData({ userCoupons: list });
        }
      },
      fail() {}
    });
  },

  onClaim(e) {
    const id = e.currentTarget.dataset.id;
    if (this.data.claiming) return;
    const self = this;
    this.setData({ claiming: id });
    wx.showLoading({ title: '领取中' });
    wx.cloud.callFunction({
      name: 'coupon',
      data: { action: 'claim', templateId: id },
      success(res) {
        wx.hideLoading();
        self.setData({ claiming: '' });
        const r = res && res.result;
        if (r && r.success) {
          wx.showToast({ title: '领取成功', icon: 'success' });
          self.loadTemplates();
          self.loadUserCoupons();
        } else {
          wx.showToast({ title: (r && r.error) || '领取失败', icon: 'none' });
        }
      },
      fail() {
        wx.hideLoading();
        self.setData({ claiming: '' });
        wx.showToast({ title: '网络异常', icon: 'none' });
      }
    });
  }
});
