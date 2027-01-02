/** 达人/驿站推广中心：微信身份绑定 + 销售与佣金统计 + 明细 + 带码分享 */
const promoter = require('../../utils/promoter');

const STATUS_TEXT = { pending: '待确认', confirmed: '已确认', settled: '已结算', cancelled: '已取消' };
const WD_STATUS_TEXT = {
  pending: '待审核', approved: '审核通过', paying: '转账处理中',
  waiting_confirm: '待确认收款', success: '已到账', rejected: '已驳回',
  cancelled: '已取消', cancelling: '撤销中', failed: '转账失败'
};

function fenToYuan(fen) {
  return ((fen || 0) / 100).toFixed(2);
}

function fmtTime(ts) {
  const t = new Date(ts || Date.now());
  const p = function (n) { return n < 10 ? '0' + n : String(n); };
  return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate()) + ' ' + p(t.getHours()) + ':' + p(t.getMinutes());
}

Page({
  data: {
    bound: false,
    self: null,
    codeInput: '',
    checking: false,
    rateText: '5%',
    summary: { salesText: '0.00', orderCount: 0, pendingText: '0.00', confirmedText: '0.00', settledText: '0.00' },
    records: [],
    wallet: { availableText: '0.00', pendingText: '0.00', withdrawnText: '0.00', minText: '10.00', maxText: '1000.00' },
    withdrawals: [],
    withdrawAmountInput: '',
    withdrawing: false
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
            bound: false, self: null, records: [], withdrawals: [],
            summary: { salesText: '0.00', orderCount: 0, pendingText: '0.00', confirmedText: '0.00', settledText: '0.00' }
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
        page.loadWallet();
      },
      fail() {}
    });
  },

  /** 加载可提现余额与提现单记录 */
  loadWallet() {
    const page = this;
    wx.cloud.callFunction({
      name: 'withdrawService',
      data: { action: 'getMyWallet' },
      success(res) {
        const r = res && res.result;
        if (!(r && r.success && r.data)) return;
        const d = r.data;
        const w = d.wallet || {};
        page.setData({
          wallet: {
            availableText: fenToYuan(w.availableFee),
            pendingText: fenToYuan(w.pendingFee),
            withdrawnText: fenToYuan(w.withdrawnFee),
            minText: fenToYuan(w.minFee || 1000),
            maxText: fenToYuan(w.maxFee || 100000)
          },
          withdrawals: (d.list || []).map(function (x) {
            return {
              withdrawalNo: x.withdrawalNo,
              amountText: fenToYuan(x.amount),
              status: x.status,
              statusText: WD_STATUS_TEXT[x.status] || x.status,
              failReason: x.failReason || '',
              timeText: fmtTime(x.createdAt),
              canConfirm: x.status === 'waiting_confirm' && !!x.packageInfo,
              canSync: x.status === 'waiting_confirm' || x.status === 'paying' || x.status === 'cancelling',
              canCancel: x.status === 'pending'
            };
          })
        });
      },
      fail() {}
    });
  },

  onWithdrawAmountInput(e) {
    this.setData({ withdrawAmountInput: e.detail.value });
  },

  /** 发起提现申请：服务端按已确认未占用佣金计算余额并锁定 */
  doApplyWithdraw() {
    const yuan = Number((this.data.withdrawAmountInput || '').trim());
    if (!yuan || !Number.isFinite(yuan) || yuan <= 0) {
      wx.showToast({ title: '请输入提现金额', icon: 'none' });
      return;
    }
    const amount = Math.round(yuan * 100);
    const self = this;
    wx.showModal({
      title: '确认提现',
      content: '申请提现 ￥' + yuan.toFixed(2) + ' 到当前微信零钱？\n审核通过后需由你在微信内确认收款。',
      success(res) {
        if (!res.confirm) return;
        wx.showLoading({ title: '提交中', mask: true });
        wx.cloud.callFunction({
          name: 'withdrawService',
          data: { action: 'applyWithdraw', amount: amount },
          success(r2) {
            wx.hideLoading();
            const r = r2 && r2.result;
            if (r && r.success) {
              self.setData({ withdrawAmountInput: '' });
              wx.showToast({ title: '申请已提交', icon: 'success' });
              self.loadWallet();
              self.loadRecords();
            } else {
              wx.showModal({ title: '申请失败', content: (r && r.error) || '请稍后重试', showCancel: false });
            }
          },
          fail() {
            wx.hideLoading();
            wx.showToast({ title: '网络异常，请稍后再试', icon: 'none' });
          }
        });
      }
    });
  },

  /** 取消待审核提现申请 */
  doCancelWithdraw(e) {
    const no = e.currentTarget.dataset.no;
    const self = this;
    wx.showModal({
      title: '取消提现申请',
      content: '确认取消提现单 ' + no + '？取消后佣金将恢复可提现。',
      success(res) {
        if (!res.confirm) return;
        wx.cloud.callFunction({
          name: 'withdrawService',
          data: { action: 'cancelWithdraw', withdrawalNo: no },
          success(r2) {
            const r = r2 && r2.result;
            wx.showToast({ title: (r && r.success) ? '已取消' : ((r && r.error) || '取消失败'), icon: 'none' });
            self.loadWallet();
          }
        });
      }
    });
  },

  /** 拉起微信官方收款确认页：用户确认后资金实时入账微信零钱 */
  doConfirmReceive(e) {
    const no = e.currentTarget.dataset.no;
    const self = this;
    wx.showLoading({ title: '正在拉起收款', mask: true });
    wx.cloud.callFunction({
      name: 'withdrawService',
      data: { action: 'confirmReceive', withdrawalNo: no },
      success(r2) {
        wx.hideLoading();
        const r = r2 && r2.result;
        if (!(r && r.success && r.data && r.data.package)) {
          wx.showModal({ title: '无法确认收款', content: (r && r.error) || '请稍后重试或点「刷新状态」', showCancel: false });
          self.loadWallet();
          return;
        }
        if (!wx.canIUse('requestMerchantTransfer')) {
          wx.showModal({ title: '微信版本过低', content: '请更新微信至最新版本后重试', showCancel: false });
          return;
        }
        wx.requestMerchantTransfer({
          mchId: r.data.mchId,
          appId: r.data.appId,
          package: r.data.package,
          success() {
            // 页面展示成功不代表已到账，需以查单/回调结果为准
            wx.showToast({ title: '请在微信页面确认收款', icon: 'none' });
            setTimeout(function () { self.doSyncWithdraw({ currentTarget: { dataset: { no: no } } }); }, 2500);
          },
          fail() {
            wx.showToast({ title: '未打开收款页，可稍后重试', icon: 'none' });
          }
        });
      },
      fail() {
        wx.hideLoading();
        wx.showToast({ title: '网络异常，请稍后再试', icon: 'none' });
      }
    });
  },

  /** 主动查单兜底，确认到账或失败原因 */
  doSyncWithdraw(e) {
    const no = e.currentTarget.dataset.no;
    const self = this;
    wx.cloud.callFunction({
      name: 'withdrawService',
      data: { action: 'syncWithdraw', withdrawalNo: no },
      success(r2) {
        const r = r2 && r2.result;
        wx.showToast({ title: (r && r.success && r.data && r.data.message) || (r && r.error) || '查询完成', icon: 'none' });
        self.loadWallet();
        self.loadRecords();
      },
      fail() { wx.showToast({ title: '查询失败，请稍后再试', icon: 'none' }); }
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
              bound: false, self: null, records: [], withdrawals: [],
              summary: { salesText: '0.00', orderCount: 0, pendingText: '0.00', confirmedText: '0.00', settledText: '0.00' }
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
