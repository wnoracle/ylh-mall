const store = require('../../utils/store');

Page({
  data: {
    user: {},
    initial: '?',
    signedIn: false,
    cloudReady: false,
    stats: { orders: 0, favorites: 0, cart: 0 },
    points: 0,
    orderEntries: [
      { key: 'pending', name: '待发货', icon: '◷', status: 'pending' },
      { key: 'done', name: '已完成', icon: '✓', status: 'done' },
      { key: 'cancelled', name: '已取消', icon: '×', status: 'cancelled' },
      { key: 'all', name: '全部订单', icon: '▤', status: 'all' }
    ]
  },

  onShow() {
    this.refresh();
    getApp().refreshCartBadge();
  },

  refresh() {
    const app = getApp();
    const user = store.user.get() || {};
    const initial = user.nickname ? user.nickname.charAt(0) : (app.globalData.signedIn ? '禾' : '?');
    this.setData({
      user: user,
      initial: initial,
      signedIn: !!app.globalData.signedIn,
      cloudReady: !!app.globalData.cloudReady
    });
    // 加载积分
    if (wx.cloud && wx.cloud.callFunction) {
      wx.cloud.callFunction({
        name: 'points',
        data: { action: 'get' },
        success: (res) => {
          const r = res && res.result;
          if (r && r.success && r.data) {
            this.setData({ points: r.data.totalPoints || 0 });
          }
        },
        fail: () => {}
      });
    }
  },

  onUserTap() {
    const self = this;
    if (this.data.signedIn) {
      wx.showActionSheet({
        itemList: ['修改昵称', '退出登录'],
        success(res) {
          if (res.tapIndex === 0) self.editNickname();
          else if (res.tapIndex === 1) self.doLogout();
        }
      });
      return;
    }
    this.doLogin();
  },

  async doLogin() {
    wx.showLoading({ title: '登录中...' });
    const app = getApp();
    const result = await app.login();
    wx.hideLoading();
    if (result.success) {
      wx.showToast({ title: '登录成功', icon: 'success' });
      this.refresh();
      app.refreshCartBadge();
    } else {
      const msg = result.error && result.error.message ? result.error.message : '登录失败，请稍后重试';
      wx.showToast({ title: msg, icon: 'none' });
    }
  },

  editNickname() {
    const self = this;
    const current = this.data.user.nickname || '';
    wx.showModal({
      title: '设置昵称',
      content: current,
      editable: true,
      placeholderText: '如：张先生',
      success(res) {
        if (res.confirm && res.content && res.content.trim()) {
          store.user.save({ nickname: res.content.trim() });
          self.refresh();
          wx.showToast({ title: '已保存', icon: 'success' });
        }
      }
    });
  },

  doLogout() {
    const self = this;
    wx.showModal({
      title: '退出登录',
      content: '退出后本机订单与地址仅保存在本地，再次登录将自动同步云端数据。',
      success(res) {
        if (res.confirm) {
          getApp().logout();
          store.user.clear();
          self.refresh();
          wx.showToast({ title: '已退出登录', icon: 'none' });
        }
      }
    });
  },

  goOrders() {
    wx.navigateTo({ url: '/pages/order-list/order-list' });
  },

  goPromoter() {
    wx.navigateTo({ url: '/pages/promoter/promoter' });
  },

  goCoupon() {
    wx.navigateTo({ url: '/pages/coupon-list/coupon-list' });
  },

  goActivity() {
    wx.navigateTo({ url: '/pages/activity/activity' });
  },

  goRankings() {
    wx.navigateTo({ url: '/pages/rankings/rankings' });
  },

  redeemPoints() {
    const self = this;
    wx.showModal({
      title: '积分兑换',
      content: '消耗 100 积分兑换一张 5 元无门槛优惠券。确认兑换？',
      success(res) {
        if (!res.confirm) return;
        wx.showLoading({ title: '兑换中' });
        wx.cloud.callFunction({
          name: 'points', data: { action: 'redeem' },
          success(r) {
            wx.hideLoading();
            const rr = r && r.result;
            if (rr && rr.success) {
              wx.showToast({ title: '兑换成功！', icon: 'success' });
              self.refresh();
            } else {
              wx.showToast({ title: (rr && rr.error) || '兑换失败', icon: 'none' });
            }
          },
          fail() { wx.hideLoading(); wx.showToast({ title: '网络异常', icon: 'none' }); }
        });
      }
    });
  },

  goOrderTab(e) {
    wx.navigateTo({ url: '/pages/order-list/order-list?status=' + e.currentTarget.dataset.status });
  },

  goFavorites() {
    wx.showToast({ title: '收藏商品共 ' + this.data.stats.favorites + ' 件', icon: 'none' });
  },

  goCart() {
    wx.switchTab({ url: '/pages/cart/cart' });
  },

  goAddress() {
    wx.navigateTo({ url: '/pages/address/address' });
  },

  goRecipes() {
    wx.navigateTo({ url: '/pages/recipes/recipes' });
  },

  goAbout() {
    wx.navigateTo({ url: '/pages/about/about' });
  },

  goAdmin() {
    wx.navigateTo({ url: '/pages/admin/admin' });
  },

  // 隐蔽入口：长按「品牌故事」5 秒进入商品管理后台（需口令）
  // 用定时器自定义时长，短按仍正常进入品牌故事页。
  onSecretTouchStart() {
    this._secretFired = false;
    if (this._secretTimer) clearTimeout(this._secretTimer);
    const self = this;
    this._secretTimer = setTimeout(function () {
      self._secretTimer = null;
      self._secretFired = true;
      wx.vibrateShort && wx.vibrateShort({ type: 'medium' });
      wx.navigateTo({ url: '/pages/admin/admin' });
    }, SECRET_HOLD_MS);
  },

  onSecretTouchEnd() {
    if (this._secretTimer) {
      clearTimeout(this._secretTimer);
      this._secretTimer = null;
    }
  },

  onSecretTouchMove() {
    // 手指明显滑动则取消长按，避免滚动列表时误入后台
    if (this._secretTimer) {
      clearTimeout(this._secretTimer);
      this._secretTimer = null;
    }
  },

  callPhone() {
    wx.makePhoneCall({ phoneNumber: '15573277327' });
  }
});
