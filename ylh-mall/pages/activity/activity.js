/**
 * 限时秒杀活动页
 */
Page({
  data: {
    activities: [],
    loading: true,
    joining: ''
  },

  onLoad() {
    this.loadActivities();
  },

  onPullDownRefresh() {
    this.loadActivities(function () { wx.stopPullDownRefresh(); });
  },

  loadActivities(done) {
    const self = this;
    wx.cloud.callFunction({
      name: 'activity',
      data: { action: 'listActive' },
      success(res) {
        const r = res && res.result;
        if (r && r.success && Array.isArray(r.data)) {
          const list = r.data.map(function (a) {
            return Object.assign({}, a, {
              originalPriceText: (a.originalPrice / 100).toFixed(2),
              seckillPriceText: (a.seckillPrice / 100).toFixed(2),
              stockText: a.stock + '件',
              endText: a.endAt ? a.endAt.slice(5, 16).replace('T', ' ') : ''
            });
          });
          self.setData({ activities: list });
        }
        self.setData({ loading: false });
        if (done) done();
      },
      fail() {
        self.setData({ loading: false });
        if (done) done();
      }
    });
  },

  onJoin(e) {
    const id = e.currentTarget.dataset.id;
    if (this.data.joining) return;
    const self = this;
    this.setData({ joining: id });
    wx.showLoading({ title: '抢购中' });
    wx.cloud.callFunction({
      name: 'activity',
      data: { action: 'join', activityId: id },
      success(res) {
        wx.hideLoading();
        self.setData({ joining: '' });
        const r = res && res.result;
        if (r && r.success) {
          wx.showToast({ title: '抢购成功！', icon: 'success' });
          self.loadActivities();
        } else {
          wx.showToast({ title: (r && r.error) || '抢购失败', icon: 'none' });
        }
      },
      fail() {
        wx.hideLoading();
        self.setData({ joining: '' });
        wx.showToast({ title: '网络异常', icon: 'none' });
      }
    });
  }
});
