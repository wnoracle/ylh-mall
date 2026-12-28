/**
 * 驿站管理专用页：列表 + 增删改 + 业绩看板
 */
const TOKEN_KEY = 'ylh_admin_token';

Page({
  data: {
    authed: false,
    tokenInput: '',
    stations: [],
    loading: true,
    editing: false,
    form: {},
    saving: false,
    showDashboard: false,
    dashboard: [],
    showDrain: false,
    drainStationCode: '',
    drainStationName: '',
    allProducts: [],
    drainSelected: [],
    drainLoading: false
  },

  onLoad() {
    const token = wx.getStorageSync(TOKEN_KEY);
    if (token) { this.setData({ authed: true }); this.loadStations(); }
  },

  onTokenInput(e) { this.setData({ tokenInput: e.detail.value }); },

  doAuth() {
    const token = (this.data.tokenInput || '').trim();
    if (!token) { wx.showToast({ title: '请输入口令', icon: 'none' }); return; }
    const self = this;
    wx.cloud.callFunction({
      name: 'managePromoters', data: { action: 'auth', token: token },
      success(res) {
        const r = res && res.result;
        if (r && r.success && r.data && r.data.authed) {
          try { wx.setStorageSync(TOKEN_KEY, token); } catch (e) {}
          self.setData({ authed: true, tokenInput: '' });
          self.loadStations();
        } else { wx.showToast({ title: '口令不正确', icon: 'none' }); }
      },
      fail() { wx.showToast({ title: '网络异常', icon: 'none' }); }
    });
  },

  loadStations() {
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    const self = this;
    this.setData({ loading: true });
    wx.cloud.callFunction({
      name: 'managePromoters', data: { action: 'listStations', token: token },
      success(res) {
        const r = res && res.result;
        if (r && r.success && Array.isArray(r.data)) {
          const list = r.data.map(function (s) {
            return Object.assign({}, s, {
              commissionText: ((s.commissionRate || 500) / 100).toFixed(0),
              statusText: s.status === 'active' ? '营业中' : '已停用'
            });
          });
          self.setData({ stations: list, loading: false });
        } else { self.setData({ loading: false }); }
      },
      fail() { self.setData({ loading: false }); }
    });
  },

  toggleDashboard() {
    const show = !this.data.showDashboard;
    this.setData({ showDashboard: show });
    if (show) this.loadDashboard();
  },

  loadDashboard() {
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    const self = this;
    wx.cloud.callFunction({
      name: 'rankings', data: { action: 'stationDashboard', token: token },
      success(res) {
        const r = res && res.result;
        if (r && r.success && Array.isArray(r.data.stations)) {
          const list = r.data.stations.map(function (s, idx) {
            return Object.assign({}, s, {
              rank: idx + 1,
              commissionText: (s.commission / 100).toFixed(2),
              statusText: s.status === 'active' ? '营业中' : '已停用'
            });
          });
          self.setData({ dashboard: list });
        }
      },
      fail() {}
    });
  },

  openForm() {
    this.setData({ editing: true, form: { name: '', stationName: '', stationAddress: '', phone: '', hours: '', rateText: '5', code: '' } });
  },

  editStation(e) {
    const idx = e.currentTarget.dataset.index;
    const s = this.data.stations[idx];
    if (!s) return;
    this.setData({
      editing: true,
      form: {
        code: s.code, name: s.name, stationName: s.stationName || '', stationAddress: s.stationAddress || '',
        phone: s.phone || '', hours: s.hours || '', rateText: String((s.commissionRate || 500) / 100)
      }
    });
  },

  cancelForm() { if (this.data.saving) return; this.setData({ editing: false, form: {} }); },
  noop() {},

  onFormInput(e) {
    const patch = {};
    patch['form.' + e.currentTarget.dataset.field] = e.detail.value;
    this.setData(patch);
  },

  saveForm() {
    if (this.data.saving) return;
    const f = this.data.form;
    if (!f.stationName || !f.stationName.trim()) { wx.showToast({ title: '请填站点名称', icon: 'none' }); return; }
    if (!f.stationAddress || !f.stationAddress.trim()) { wx.showToast({ title: '请填站点地址', icon: 'none' }); return; }
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    const self = this;
    this.setData({ saving: true });
    const promoter = {
      code: f.code || '', type: 'station',
      name: f.stationName.trim(), stationName: f.stationName.trim(),
      stationAddress: f.stationAddress.trim(),
      phone: (f.phone || '').trim(), hours: (f.hours || '').trim(),
      commissionRate: Math.round((parseFloat(f.rateText) || 5) * 100),
      status: 'active'
    };
    wx.cloud.callFunction({
      name: 'managePromoters', data: { action: 'savePromoter', token: token, promoter: promoter },
      success(res) {
        self.setData({ saving: false, editing: false, form: {} });
        const r = res && res.result;
        if (r && r.success) { wx.showToast({ title: '已保存', icon: 'success' }); self.loadStations(); }
        else { wx.showToast({ title: (r && r.error) || '保存失败', icon: 'none' }); }
      },
      fail() { self.setData({ saving: false }); wx.showToast({ title: '网络异常', icon: 'none' }); }
    });
  },

  toggleStatus(e) {
    const code = e.currentTarget.dataset.code;
    const status = e.currentTarget.dataset.status === 'active' ? 'off' : 'active';
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    const self = this;
    wx.cloud.callFunction({
      name: 'managePromoters', data: { action: 'setPromoterStatus', code: code, status: status, token: token },
      success() { wx.showToast({ title: '已' + (status === 'active' ? '启用' : '停用'), icon: 'success' }); self.loadStations(); },
      fail() { wx.showToast({ title: '操作失败', icon: 'none' }); }
    });
  },

  copyCode(e) {
    const code = e.currentTarget.dataset.code;
    wx.setClipboardData({ data: code, success() { wx.showToast({ title: '已复制 ' + code, icon: 'success' }); } });
  },

  /** 配置驿站引流商品（多选） */
  openDrain(e) {
    const code = e.currentTarget.dataset.code;
    const name = e.currentTarget.dataset.name || '';
    const self = this;
    this.setData({ showDrain: true, drainStationCode: code, drainStationName: name, drainLoading: true, drainSelected: [] });
    wx.cloud.callFunction({
      name: 'manageProducts', data: { action: 'list' },
      success(res) {
        const r = res && res.result;
        if (r && r.success && Array.isArray(r.data)) {
          self.setData({ allProducts: r.data, drainLoading: false });
        } else { self.setData({ drainLoading: false }); }
      },
      fail() { self.setData({ drainLoading: false }); }
    });
  },

  toggleDrain(e) {
    const id = e.currentTarget.dataset.id;
    const sel = (this.data.drainSelected || []).slice();
    const idx = sel.indexOf(id);
    if (idx >= 0) sel.splice(idx, 1); else sel.push(id);
    this.setData({ drainSelected: sel });
  },

  closeDrain() { this.setData({ showDrain: false }); },

  saveDrain() {
    const code = this.data.drainStationCode;
    const ids = this.data.drainSelected || [];
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    const self = this;
    wx.cloud.callFunction({
      name: 'managePromoters', data: { action: 'saveStationDrain', code: code, drainProductIds: ids, token: token },
      success(res) {
        const r = res && res.result;
        if (r && r.success) { wx.showToast({ title: '已保存 ' + r.data.count + ' 款引流商品', icon: 'success' }); self.setData({ showDrain: false }); }
        else { wx.showToast({ title: (r && r.error) || '保存失败', icon: 'none' }); }
      },
      fail() { wx.showToast({ title: '网络异常', icon: 'none' }); }
    });
  }
});
