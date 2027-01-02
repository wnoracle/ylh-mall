/** 推广管理后台：推广码档案 + 佣金对账（口令与商品后台一致） */
const TOKEN_KEY = 'ylh_admin_token'; // 与 pages/admin/admin.js 保持一致

const STATUS_TEXT = { pending: '待确认', confirmed: '已确认', settled: '已结算', cancelled: '已取消' };
const WD_STATUS_TEXT = {
  pending: '待审核', approved: '审核通过', paying: '转账处理中',
  waiting_confirm: '待确认收款', success: '已到账', rejected: '已驳回',
  cancelled: '已取消', cancelling: '撤销中', failed: '转账失败'
};

function fenToYuan(fen) {
  return ((fen || 0) / 100).toFixed(2).replace(/\.00$/, '');
}

function call(self, data, onOk, onFail) {
  const token = wx.getStorageSync(TOKEN_KEY) || '';
  wx.cloud.callFunction({
    name: 'managePromoters',
    data: Object.assign({ token: token }, data),
    success(res) {
      const r = res && res.result;
      if (r && r.success) { if (onOk) onOk(r.data, r); }
      else if (onFail) onFail((r && r.error) || '操作失败');
      else wx.showToast({ title: (r && r.error) || '操作失败', icon: 'none' });
    },
    fail(err) {
      const msg = (err && err.errMsg) || '云函数调用失败';
      if (onFail) onFail(msg);
      else wx.showToast({ title: '云函数未部署或网络异常', icon: 'none' });
    }
  });
}

/** 调用提现云函数：自动注入管理员会话 token */
function callWithdraw(self, data, onOk, onFail) {
  const token = wx.getStorageSync(TOKEN_KEY) || '';
  wx.cloud.callFunction({
    name: 'withdrawService',
    data: Object.assign({ token: token }, data),
    success(res) {
      const r = res && res.result;
      if (r && r.success) { if (onOk) onOk(r.data, r); }
      else if (onFail) onFail((r && r.error) || '操作失败');
      else wx.showToast({ title: (r && r.error) || '操作失败', icon: 'none' });
    },
    fail(err) {
      const msg = (err && err.errMsg) || '云函数调用失败';
      if (onFail) onFail(msg);
      else wx.showToast({ title: '提现服务未部署或网络异常', icon: 'none' });
    }
  });
}

Page({
  data: {
    authed: false,
    withdrawals: [],
    tokenInput: '',
    tab: 'promoters',
    filter: '',
    promoterType: '',     // 佣金筛选类型：daren / station / ''
    promoters: [],
    pending: [],
    commissions: [],
    editing: false,
    saving: false,
    form: {},
    selected: {},         // 批量选中：{ orderNo: true }
    selectedCount: 0
  },

  onLoad() {
    const token = wx.getStorageSync(TOKEN_KEY);
    if (!token) { wx.redirectTo({ url: '/pages/admin-portal/admin-portal' }); return; }
    const self = this;
    call(this, { action: 'auth', token: token }, function (data) {
      if (data && data.authed) {
        self.setData({ authed: true });
        self.loadAll();
      } else {
        wx.removeStorageSync(TOKEN_KEY);
        wx.redirectTo({ url: '/pages/admin-portal/admin-portal' });
      }
    }, function () {
      wx.redirectTo({ url: '/pages/admin-portal/admin-portal' });
    });
  },

  // 口令登录已废弃：统一从管理门户进入
  doAuth() {
    wx.redirectTo({ url: '/pages/admin-portal/admin-portal' });
  },

  logout() {
    const self = this;
    wx.showModal({
      title: '退出管理',
      content: '仅退出本页，商品后台的登录状态不受影响。',
      success(res) {
        if (res.confirm) self.setData({ authed: false });
      }
    });
  },

  setTab(e) {
    this.setData({ tab: e.currentTarget.dataset.tab });
    this.loadAll();
  },

  setFilter(e) {
    this.setData({ filter: e.currentTarget.dataset.status });
    this.loadCommissions();
  },

  setPromoterType(e) {
    const t = e.currentTarget.dataset.type || '';
    this.setData({ promoterType: t, selected: {}, selectedCount: 0 });
    this.loadCommissions();
  },

  loadAll() {
    if (this.data.tab === 'promoters') this.loadPromoters();
    else if (this.data.tab === 'pending') this.loadPending();
    else if (this.data.tab === 'withdrawals') this.loadWithdrawals();
    else this.loadCommissions();
  },

  /** 提现单列表 */
  loadWithdrawals() {
    const self = this;
    callWithdraw(this, { action: 'listWithdrawals' }, function (data) {
      const list = (data || []).map(function (w) {
        return Object.assign({}, w, {
          amountText: ((w.amount || 0) / 100).toFixed(2),
          statusText: WD_STATUS_TEXT[w.status] || w.status,
          timeText: w.createdAt ? new Date(w.createdAt).toLocaleString('zh-CN', { hour12: false }) : '',
          canApprove: w.status === 'pending',
          canTransfer: w.status === 'approved' || w.status === 'failed',
          canSync: w.status === 'paying' || w.status === 'waiting_confirm' || w.status === 'cancelling',
          canCancelTransfer: w.status === 'waiting_confirm' || w.status === 'paying'
        });
      });
      self.setData({ withdrawals: list });
    });
  },

  /** 审核提现申请：通过 / 驳回 */
  reviewWithdraw(e) {
    const no = e.currentTarget.dataset.no;
    const status = e.currentTarget.dataset.status;
    const self = this;
    wx.showModal({
      title: status === 'approve' ? '审核通过' : '驳回提现',
      editable: status === 'reject',
      placeholderText: '请填写驳回原因',
      content: status === 'approve' ? '确认通过提现单 ' + no + '？通过后仍需点「发起转账」才会向用户付款。' : '',
      success(res) {
        if (!res.confirm) return;
        callWithdraw(self, {
          action: 'reviewWithdraw', withdrawalNo: no,
          status: status, reason: status === 'reject' ? String(res.content || '').trim() : ''
        }, function () {
          wx.showToast({ title: status === 'approve' ? '已通过' : '已驳回', icon: 'success' });
          self.loadWithdrawals();
        });
      }
    });
  },

  /** 调用微信商家转账发起付款 */
  startTransfer(e) {
    const no = e.currentTarget.dataset.no;
    const self = this;
    wx.showModal({
      title: '发起微信转账',
      content: '确认向收款人微信零钱发起转账（单号 ' + no + '）？\n发起后需由收款人在微信内确认收款才会到账。',
      success(res) {
        if (!res.confirm) return;
        wx.showLoading({ title: '发起转账中', mask: true });
        callWithdraw(self, { action: 'initiateTransfer', withdrawalNo: no }, function (d) {
          wx.hideLoading();
          wx.showModal({ title: '发起结果', content: (d && d.message) || '已发起', showCancel: false });
          self.loadWithdrawals();
        }, function (err) {
          wx.hideLoading();
          wx.showModal({ title: '发起失败', content: err || '请稍后重试', showCancel: false });
          self.loadWithdrawals();
        });
      }
    });
  },

  /** 主动查单兜底 */
  syncWithdraw(e) {
    const no = e.currentTarget.dataset.no;
    const self = this;
    callWithdraw(this, { action: 'syncWithdraw', withdrawalNo: no }, function (d) {
      wx.showToast({ title: (d && d.message) || '已同步', icon: 'none' });
      self.loadWithdrawals();
    });
  },

  /** 撤销未确认收款的转账单 */
  cancelTransfer(e) {
    const no = e.currentTarget.dataset.no;
    const self = this;
    wx.showModal({
      title: '撤销转账',
      content: '确认撤销转账单 ' + no + '？撤销后资金退回商户账户，请随后点「查单同步」确认。',
      success(res) {
        if (!res.confirm) return;
        callWithdraw(self, { action: 'cancelTransfer', withdrawalNo: no }, function (d) {
          wx.showToast({ title: (d && d.message) || '已撤销', icon: 'none' });
          self.loadWithdrawals();
        });
      }
    });
  },

  loadPromoters() {
    const self = this;
    call(this, { action: 'listPromoters' }, function (data) {
      self.setData({ promoters: data || [] });
    });
  },

  loadPending() {
    const self = this;
    call(this, { action: 'listPendingPromoters' }, function (data) {
      const list = (data || []).map(function (p) {
        return Object.assign({}, p, {
          typeText: p.type === 'station' ? '联盟店面' : '达人',
          statusText: '待审核'
        });
      });
      self.setData({ pending: list });
    });
  },

  approvePromoter(e) {
    const code = e.currentTarget.dataset.code;
    const self = this;
    wx.showModal({
      title: '审核通过',
      content: '确认通过该申请？通过后推广码 ' + code + ' 生效，对方即可绑定赚佣金。',
      success(res) {
        if (!res.confirm) return;
        call(self, { action: 'approvePromoter', code: code, status: 'active' }, function () {
          wx.showToast({ title: '已通过', icon: 'success' });
          self.loadPending();
        });
      }
    });
  },

  rejectPromoter(e) {
    const code = e.currentTarget.dataset.code;
    const self = this;
    wx.showModal({
      title: '拒绝申请',
      content: '确认拒绝该申请？拒绝后推广码 ' + code + ' 不会生效。',
      success(res) {
        if (!res.confirm) return;
        call(self, { action: 'approvePromoter', code: code, status: 'off' }, function () {
          wx.showToast({ title: '已拒绝', icon: 'success' });
          self.loadPending();
        });
      }
    });
  },

  loadCommissions() {
    const self = this;
    const payload = { action: 'listCommissions' };
    if (this.data.filter) payload.status = this.data.filter;
    if (this.data.promoterType) payload.promoterType = this.data.promoterType;
    call(this, payload, function (data) {
      const list = (data || []).map(function (x) {
        const t = new Date((x.createdAt && x.createdAt.$date) || x.createdAt || Date.now());
        const p = function (n) { return n < 10 ? '0' + n : String(n); };
        return Object.assign({}, x, {
          statusText: STATUS_TEXT[x.status || 'pending'] || '待确认',
          totalText: fenToYuan(x.orderTotal),
          commissionText: fenToYuan(x.commission),
          timeText: t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate()) + ' ' + p(t.getHours()) + ':' + p(t.getMinutes()),
          typeText: x.promoterType === 'station' ? '驿站' : '达人',
          selected: !!(self.data.selected && self.data.selected[x.orderNo])
        });
      });
      self.setData({ commissions: list });
    });
  },

  togglePromoter(e) {
    const code = e.currentTarget.dataset.code;
    const status = e.currentTarget.dataset.status === 'active' ? 'off' : 'active';
    const self = this;
    call(this, { action: 'setPromoterStatus', code: code, status: status }, function () {
      wx.showToast({ title: '已' + (status === 'active' ? '启用' : '停用'), icon: 'success' });
      self.loadPromoters();
    });
  },

  openForm() {
    this.setData({
      editing: true,
      form: { type: 'daren', name: '', phone: '', stationName: '', stationAddress: '', hours: '', rateText: '5', code: '' }
    });
  },

  editPromoter(e) {
    const idx = e.currentTarget.dataset.index;
    const p = this.data.promoters[idx];
    if (!p) return;
    this.setData({
      editing: true,
      form: {
        code: p.code, type: p.type || 'daren', name: p.name || '', phone: p.phone || '',
        stationName: p.stationName || '', stationAddress: p.stationAddress || '', hours: p.hours || '',
        rateText: String((p.commissionRate || 500) / 100)
      }
    });
  },

  cancelForm() {
    if (this.data.saving) return;
    this.setData({ editing: false, form: {} });
  },

  noop() {},

  onTypeChange(e) {
    this.setData({ 'form.type': e.detail.value });
  },

  onFormInput(e) {
    const patch = {};
    patch['form.' + e.currentTarget.dataset.field] = e.detail.value;
    this.setData(patch);
  },

  saveForm() {
    if (this.data.saving) return;
    const f = this.data.form;
    if (!f.name || !String(f.name).trim()) { wx.showToast({ title: '请填写名称', icon: 'none' }); return; }
    if (f.type === 'station' && (!f.stationAddress || !String(f.stationAddress).trim())) {
      wx.showToast({ title: '驿站请填写站点地址', icon: 'none' });
      return;
    }
    const rateNum = Math.round((parseFloat(f.rateText) || 5) * 100); // % → 万分比
    const promoter = {
      code: f.code || '',
      type: f.type,
      name: String(f.name).trim(),
      phone: (f.phone || '').trim(),
      stationName: (f.stationName || '').trim(),
      stationAddress: (f.stationAddress || '').trim(),
      hours: (f.hours || '').trim(),
      commissionRate: rateNum,
      status: 'active'
    };
    const self = this;
    this.setData({ saving: true });
    call(this, { action: 'savePromoter', promoter: promoter }, function (data) {
      self.setData({ saving: false, editing: false, form: {} });
      const msg = data && data.updated ? '已更新' : '已保存，推广码 ' + (data && data.code);
      wx.showModal({ title: '成功', content: msg + '。请把推广码告知对方并签署《推广合作协议》。', showCancel: false });
      self.loadPromoters();
    }, function (err) {
      self.setData({ saving: false });
      wx.showToast({ title: err || '保存失败', icon: 'none' });
    });
  },

  markStatus(e) {
    const orderNo = e.currentTarget.dataset.order;
    const status = e.currentTarget.dataset.status;
    const self = this;
    const tips = { confirmed: '确认这笔佣金无误？（对账确认后进入待结算）', settled: '确认佣金已线下发放给对方？', cancelled: '取消这笔佣金？（订单取消/退款时使用）' };
    wx.showModal({
      title: '佣金对账',
      content: tips[status] || '更新佣金状态？',
      success(res) {
        if (!res.confirm) return;
        call(self, { action: 'setCommissionStatus', orderNo: orderNo, status: status }, function () {
          wx.showToast({ title: '已更新', icon: 'success' });
          self.loadCommissions();
        });
      }
    });
  },

  /** 复制驿站推广码（可用于生成二维码印在门店） */
  copyCode(e) {
    const code = e.currentTarget.dataset.code;
    wx.setClipboardData({
      data: code,
      success() { wx.showToast({ title: '已复制 ' + code, icon: 'success' }); }
    });
  },

  /** 设置/重置/清空推广码的 H5 访问口令（变更后该码所有 H5 会话立即失效） */
  setH5Passcode(e) {
    const code = e.currentTarget.dataset.code;
    const self = this;
    wx.showModal({
      title: '设置 H5 访问口令',
      editable: true,
      placeholderText: '6~32 位口令；留空则关闭 H5 访问',
      content: '',
      success(res) {
        if (!res.confirm) return;
        const passcode = String(res.content || '').trim();
        call(self, { action: 'setH5Passcode', code: code, passcode: passcode }, function () {
          wx.showToast({ title: passcode ? '已设置并清空旧会话' : '已关闭 H5 访问', icon: 'success' });
          self.loadPromoters();
        });
      }
    });
  },

  /** 管理员重置推广码与微信账号的绑定（换人/换设备时使用） */
  unbindPromoter(e) {
    const code = e.currentTarget.dataset.code;
    const self = this;
    wx.showModal({
      title: '解除微信绑定',
      content: '解绑后，' + code + ' 原绑定的微信将无法再查看该码佣金，需重新绑定。确认解绑？',
      success(res) {
        if (!res.confirm) return;
        call(self, { action: 'unbindPromoter', code: code }, function () {
          wx.showToast({ title: '已解绑', icon: 'success' });
          self.loadPromoters();
        });
      }
    });
  },

  /** 批量选中/取消选中 */
  toggleSelect(e) {
    const orderNo = e.currentTarget.dataset.order;
    const sel = Object.assign({}, this.data.selected);
    if (sel[orderNo]) delete sel[orderNo];
    else sel[orderNo] = true;
    this.setData({ selected: sel, selectedCount: Object.keys(sel).length });
  },

  selectAll() {
    const sel = {};
    this.data.commissions.forEach(function (c) { sel[c.orderNo] = true; });
    this.setData({ selected: sel, selectedCount: Object.keys(sel).length });
  },

  clearSelect() {
    this.setData({ selected: {}, selectedCount: 0 });
  },

  /** 批量更新佣金状态 */
  batchSetStatus(e) {
    const status = e.currentTarget.dataset.status;
    const orderNos = Object.keys(this.data.selected);
    if (!orderNos.length) { wx.showToast({ title: '请先勾选佣金', icon: 'none' }); return; }
    const self = this;
    const tips = { confirmed: '批量确认 ' + orderNos.length + ' 笔佣金？', settled: '批量标记 ' + orderNos.length + ' 笔已结算？', cancelled: '批量取消 ' + orderNos.length + ' 笔佣金？' };
    wx.showModal({
      title: '批量操作',
      content: tips[status] || '批量更新状态？',
      success(res) {
        if (!res.confirm) return;
        wx.showLoading({ title: '处理中' });
        call(self, { action: 'batchSetCommissionStatus', orderNos: orderNos, status: status }, function (data) {
          wx.hideLoading();
          const d = data || {};
          wx.showToast({ title: '已更新 ' + (d.updated || 0) + ' 笔', icon: 'success' });
          self.setData({ selected: {}, selectedCount: 0 });
          self.loadCommissions();
        }, function (err) {
          wx.hideLoading();
          wx.showToast({ title: err || '操作失败', icon: 'none' });
        });
      }
    });
  }
});
