/** 推广中心：绑定推广码 + 佣金统计/明细 + 带码分享 */
const promoter = require('../../utils/promoter');

const STATUS_TEXT = { pending: '待确认', confirmed: '已确认', settled: '已结算', cancelled: '已取消' };

function fenToYuan(fen) {
  return ((fen || 0) / 100).toFixed(2).replace(/\.00$/, '');
}

Page({
  data: {
    bound: false,
    self: null,
    codeInput: '',
    checking: false,
    rateText: '5%',
    summary: { pendingText: '0', confirmedText: '0', settledText: '0' },
    records: []
  },

  onShow() {
    this.refreshSelf();
    if (this.data.bound) this.loadRecords();
  },

  refreshSelf() {
    const self = promoter.getSelf();
    this.setData({
      bound: !!(self && self.code),
      self: self,
      rateText: Math.round((promoter.DEFAULT_RATE || 500) / 100) + '%'
    });
    if (self && self.code) this.loadRecords();
  },

  onCodeInput(e) {
    this.setData({ codeInput: e.detail.value });
  },

  /** 绑定推广码：云端校验通过才绑定（无效码/未签约码会被拒） */
  doBind() {
    const code = (this.data.codeInput || '').trim().toUpperCase();
    if (!/^Y[0-9A-Z]{3,7}$/.test(code)) {
      wx.showToast({ title: '推广码格式不正确', icon: 'none' });
      return;
    }
    if (this.data.checking) return;
    this.setData({ checking: true });
    const self = this;
    if (!wx.cloud || !wx.cloud.callFunction) {
      this.setData({ checking: false });
      wx.showToast({ title: '云开发不可用，稍后再试', icon: 'none' });
      return;
    }
    wx.showLoading({ title: '校验中' });
    wx.cloud.callFunction({
      name: 'distribute',
      data: { action: 'checkPromoter', code: code },
      success(res) {
        wx.hideLoading();
        self.setData({ checking: false });
        const r = res && res.result;
        if (r && r.success && r.data && r.data.exists) {
          promoter.bindSelf(code);
          self.setData({ codeInput: '' });
          self.refreshSelf();
          wx.showToast({ title: '绑定成功', icon: 'success' });
        } else {
          wx.showToast({ title: (r && r.error) || '推广码无效或未启用', icon: 'none' });
        }
      },
      fail() {
        wx.hideLoading();
        self.setData({ checking: false });
        wx.showToast({ title: '网络异常，请稍后再试', icon: 'none' });
      }
    });
  },

  /** 拉取佣金统计与明细（云函数按码查询） */
  loadRecords() {
    const self = promoter.getSelf();
    if (!self || !wx.cloud || !wx.cloud.callFunction) return;
    const page = this;
    wx.cloud.callFunction({
      name: 'distribute',
      data: { action: 'queryCommissions', code: self.code },
      success(res) {
        const r = res && res.result;
        if (!(r && r.success && r.data)) return;
        const d = r.data;
        const s = d.summary || {};
        page.setData({
          summary: {
            pendingText: fenToYuan(s.pending),
            confirmedText: fenToYuan(s.confirmed),
            settledText: fenToYuan(s.settled)
          },
          records: (d.list || []).map(function (x) {
            const t = new Date(x.createdAt || Date.now());
            const p = function (n) { return n < 10 ? '0' + n : String(n); };
            return {
              orderNo: x.orderNo,
              orderNoTail: String(x.orderNo || '').slice(-6),
              commissionText: fenToYuan(x.commission),
              status: x.status || 'pending',
              statusText: STATUS_TEXT[x.status || 'pending'] || '待确认',
              timeText: t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate()) + ' ' + p(t.getHours()) + ':' + p(t.getMinutes())
            };
          })
        });
      },
      fail() {}
    });
  },

  doUnbind() {
    const page = this;
    wx.showModal({
      title: '解除绑定',
      content: '解除后需要重新输入推广码才能查看佣金明细。',
      success(res) {
        if (!res.confirm) return;
        promoter.unbindSelf();
        page.setData({ bound: false, self: null, records: [], summary: { pendingText: '0', confirmedText: '0', settledText: '0' } });
      }
    });
  },

  goMaterial() {
    wx.navigateTo({ url: '/pages/material/material' });
  },

  goRankings() {
    wx.navigateTo({ url: '/pages/rankings/rankings' });
  },

  /** 打开驿站联盟推广屏（全屏轮动引流商品） */
  goScreen() {
    const code = this.data.self ? this.data.self.code : '';
    wx.navigateTo({ url: '/pages/promoter-screen/promoter-screen?code=' + code });
  },

  goRegister() {
    wx.navigateTo({ url: '/pages/promoter-register/promoter-register' });
  },

  /** 带码分享商城首页 */
  onShareAppMessage() {
    return {
      title: '钰洛禾农业园 · 四十年古法纯手工红薯粉条',
      path: '/pages/index/index?p=' + (this.data.self ? this.data.self.code : '')
    };
  }
});
