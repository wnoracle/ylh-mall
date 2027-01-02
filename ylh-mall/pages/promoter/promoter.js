/** 达人/驿站推广中心：微信身份绑定 + 销售与佣金统计 + 明细 + 带码分享 */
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
    summary: { salesText: '0', orderCount: 0, pendingText: '0', confirmedText: '0', settledText: '0' },
    records: []
  },

  onShow() {
    this.refreshSelf();
  },

  /** 以云端绑定的微信身份为准，不信任本地缓存 */
  refreshSelf() {
    const self = this;
    if (!wx.cloud || !wx.cloud.callFunction) {
      wx.showToast({ title: '云开发暂不可用，稍后再试', icon: 'none' });
      return;
    }
    wx.cloud.callFunction({
      name: 'distribute',
      data: { action: 'getPromoterSelf' },
      success(res) {
        const r = res && res.result;
        if (!(r && r.success && r.data)) {
          wx.showToast({ title: (r && r.error) || '身份校验失败', icon: 'none' });
          return;
        }
        const d = r.data;
        if (!d.bound) {
          promoter.unbindSelf();
          self.setData({
            bound: false, self: null, records: [],
            summary: { salesText: '0', orderCount: 0, pendingText: '0', confirmedText: '0', settledText: '0' }
          });
          return;
        }
        const profile = { code: d.code, type: d.type, name: d.name };
        promoter.bindSelf(d.code); // 本地仅用于带码分享路径
        self.setData({
          bound: true,
          self: profile,
          rateText: Math.round((Number(d.rate) || 500) / 100) + '%'
        });
        self.loadRecords();
      },
      fail() {
        wx.showToast({ title: '网络异常，请稍后再试', icon: 'none' });
      }
    });
  },

  onCodeInput(e) {
    this.setData({ codeInput: e.detail.value });
  },

  /** 将当前微信绑定到管理员分配的推广码（一码一微信，云端校验） */
  doBind() {
    const code = (this.data.codeInput || '').trim().toUpperCase();
    if (!/^Y[0-9A-Z]{3,7}$/.test(code)) {
      wx.showToast({ title: '推广码格式不正确', icon: 'none' });
      return;
    }
    if (this.data.checking || !wx.cloud || !wx.cloud.callFunction) return;
    this.setData({ checking: true });
    wx.showLoading({ title: '绑定中', mask: true });
    const self = this;
    wx.cloud.callFunction({
      name: 'distribute',
      data: { action: 'bindSelf', code: code },
      success(res) {
        wx.hideLoading();
        self.setData({ checking: false });
        const r = res && res.result;
        if (r && r.success && r.data && r.data.bound) {
          self.setData({ codeInput: '' });
          wx.showToast({ title: '绑定成功', icon: 'success' });
          self.refreshSelf();
        } else {
          wx.showModal({ title: '绑定失败', content: (r && r.error) || '推广码无效或未启用', showCancel: false });
        }
      },
      fail() {
        wx.hideLoading();
        self.setData({ checking: false });
        wx.showToast({ title: '网络异常，请稍后再试', icon: 'none' });
      }
    });
  },

  /** 拉取销售与佣金统计（云端按 openid 定位，不接受任意推广码） */
  loadRecords() {
    if (!wx.cloud || !wx.cloud.callFunction) return;
    const page = this;
    wx.cloud.callFunction({
      name: 'distribute',
      data: { action: 'queryCommissions' },
      success(res) {
        const r = res && res.result;
        if (!(r && r.success && r.data)) {
          if (r && r.error) wx.showToast({ title: r.error, icon: 'none' });
          return;
        }
        const d = r.data;
        const s = d.summary || {};
        page.setData({
          summary: {
            salesText: fenToYuan(d.salesTotal),
            orderCount: Number(d.orderCount) || 0,
            pendingText: fenToYuan(s.pending),
            confirmedText: fenToYuan(s.confirmed),
            settledText: fenToYuan(s.settled)
          },
          records: (d.list || []).map(function (x) {
            const t = new Date(x.createdAt || Date.now());
            const p = function (n) { return n < 10 ? '0' + n : String(n); };
            return {
              orderNoTail: String(x.orderNo || '').slice(-6),
              orderTotalText: fenToYuan(x.orderTotal),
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
      content: '解绑后本微信将无法查看推广码的销售与佣金数据，需重新绑定。',
      success(res) {
        if (!res.confirm) return;
        if (!wx.cloud || !wx.cloud.callFunction) return;
        wx.cloud.callFunction({
          name: 'distribute',
          data: { action: 'unbindSelf' },
          success() {
            promoter.unbindSelf();
            page.setData({
              bound: false, self: null, records: [],
              summary: { salesText: '0', orderCount: 0, pendingText: '0', confirmedText: '0', settledText: '0' }
            });
            wx.showToast({ title: '已解绑', icon: 'success' });
          },
          fail() { wx.showToast({ title: '解绑失败，请重试', icon: 'none' }); }
        });
      }
    });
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
