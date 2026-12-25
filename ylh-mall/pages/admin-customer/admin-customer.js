/**
 * 客户管理工作台
 * 数据来源：workbench 云函数从订单自动汇总的客户档案（按收货手机号唯一化）。
 * 进入需管理员口令，与商品后台共用同一口令（storage: ylh_admin_token）。
 */
const TOKEN_KEY = 'ylh_admin_token';
const SYNC_KEY = 'ylh_customers_synced_at';
const LEVEL_TEXT = { vip: '高价值', active: '活跃', normal: '普通', new: '新客' };
const TAG_OPTIONS = ['高意向', '需唤醒', '批发询价', '驿站合作', '达人合作'];

function fmtDay(ms) {
  if (!ms) return '—';
  const d = new Date(Number(ms));
  if (isNaN(d.getTime())) return '—';
  return (d.getMonth() + 1) + '-' + d.getDate();
}

function money(fen) {
  return (Number(fen || 0) / 100).toFixed(2);
}

/** 构造标签展示列表（WXML 不支持方法调用，需在 JS 里算好 on 状态） */
function buildTagList(tags) {
  const has = tags || [];
  return TAG_OPTIONS.map(function (t) {
    return { label: t, on: has.indexOf(t) >= 0 };
  });
}

Page({
  data: {
    authed: false,
    tokenInput: '',
    loading: false,
    syncing: false,
    keyword: '',
    list: [],
    total: 0,
    page: 1,
    hasMore: false,
    detail: null,
    tagOptions: TAG_OPTIONS,
    lastSyncText: '未同步'
  },

  onLoad() {
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    if (token) {
      this.setData({ authed: true, token: token });
      this.bootstrap();
    }
  },

  onPullDownRefresh() {
    if (!this.data.authed) { wx.stopPullDownRefresh(); return; }
    const self = this;
    this.load(1, function () { wx.stopPullDownRefresh(); });
  },

  // ---------- 口令 ----------
  onTokenInput(e) {
    this.setData({ tokenInput: e.detail.value });
  },

  doAuth() {
    const token = (this.data.tokenInput || '').trim();
    if (!token) {
      wx.showToast({ title: '请输入管理口令', icon: 'none' });
      return;
    }
    const self = this;
    wx.showLoading({ title: '验证中' });
    wx.cloud.callFunction({
      name: 'workbench',
      data: { action: 'auth', token: token },
      success(res) {
        wx.hideLoading();
        const r = res && res.result;
        if (r && r.success && r.data && r.data.authed) {
          try { wx.setStorageSync(TOKEN_KEY, token); } catch (e) {}
          self.setData({ authed: true, token: token, tokenInput: '' });
          self.bootstrap();
        } else {
          wx.showToast({ title: '口令不正确', icon: 'none' });
        }
      },
      fail() {
        wx.hideLoading();
        wx.showToast({ title: '云函数未部署或网络异常', icon: 'none' });
      }
    });
  },

  // ---------- 数据 ----------
  bootstrap() {
    const last = Number(wx.getStorageSync(SYNC_KEY) || 0);
    const self = this;
    // 首次进入或超过 1 小时没有同步过，自动汇总一次
    if (!last || Date.now() - last > 3600000) {
      this.sync(true);
    } else {
      this.load(1);
    }
    this.setData({ lastSyncText: last ? fmtDay(last) : '未同步' });
  },

  sync(silent) {
    const self = this;
    this.setData({ syncing: true });
    if (!silent) wx.showLoading({ title: '汇总中' });
    wx.cloud.callFunction({
      name: 'workbench',
      data: { action: 'syncCustomers', token: this.data.token },
      success(res) {
        if (!silent) wx.hideLoading();
        const r = res && res.result;
        self.setData({ syncing: false });
        if (r && r.success) {
          try { wx.setStorageSync(SYNC_KEY, Date.now()); } catch (e) {}
          self.setData({ lastSyncText: fmtDay(Date.now()) });
          if (!silent) {
            wx.showToast({ title: '已汇总 ' + (r.data.customers || 0) + ' 位客户', icon: 'none' });
          }
        } else if (!silent) {
          wx.showToast({ title: (r && r.error) || '汇总失败', icon: 'none' });
        }
        self.load(1);
      },
      fail() {
        if (!silent) wx.hideLoading();
        self.setData({ syncing: false });
        self.load(1);
      }
    });
  },

  onSyncTap() {
    this.sync(false);
  },

  onKeyword(e) {
    this.setData({ keyword: e.detail.value });
  },

  onSearch() {
    this.load(1);
  },

  load(page, done) {
    if (this.data.loading) { if (done) done(); return; }
    const self = this;
    this.setData({ loading: true });
    wx.cloud.callFunction({
      name: 'workbench',
      data: {
        action: 'listCustomers',
        token: this.data.token,
        keyword: this.data.keyword,
        page: page,
        pageSize: 20
      },
      success(res) {
        const r = res && res.result;
        self.setData({ loading: false });
        if (!r || !r.success) {
          wx.showToast({ title: (r && r.error) || '读取失败', icon: 'none' });
          if (done) done();
          return;
        }
        const rows = (r.data.list || []).map(function (c) {
          return Object.assign({}, c, {
            avatar: String(c.name || '客').slice(0, 1),
            levelText: LEVEL_TEXT[c.level] || '普通',
            totalText: money(c.totalAmount),
            lastText: fmtDay(c.lastOrderAt),
            tagText: (c.tags || []).join(' · ')
          });
        });
        const merged = page === 1 ? rows : self.data.list.concat(rows);
        self.setData({
          list: merged,
          total: r.data.total || 0,
          page: page,
          hasMore: merged.length < (r.data.total || 0)
        });
        if (done) done();
      },
      fail() {
        self.setData({ loading: false });
        wx.showToast({ title: '网络异常', icon: 'none' });
        if (done) done();
      }
    });
  },

  onMore() {
    if (!this.data.hasMore || this.data.loading) return;
    this.load(this.data.page + 1);
  },

  // ---------- 客户操作 ----------
  openDetail(e) {
    const idx = e.currentTarget.dataset.index;
    const c = this.data.list[idx];
    if (c) {
      this.setData({ detail: Object.assign({}, c, { tagList: buildTagList(c.tags) }) });
    }
  },

  closeDetail() {
    this.setData({ detail: null });
  },

  noop() {},

  editNote() {
    const self = this;
    const cur = this.data.detail;
    if (!cur) return;
    wx.showModal({
      title: '客户备注',
      editable: true,
      content: cur.note || '',
      placeholderText: '例如：爱吃宽粉、下次推囤货装',
      success(res) {
        if (res.confirm) {
          self.saveCustomer({ note: String(res.content || '').slice(0, 200) });
        }
      }
    });
  },

  toggleTag(e) {
    const tag = e.currentTarget.dataset.tag;
    const cur = this.data.detail;
    if (!cur) return;
    const tags = (cur.tags || []).slice();
    const i = tags.indexOf(tag);
    if (i >= 0) tags.splice(i, 1);
    else if (tags.length < 10) tags.push(tag);
    this.saveCustomer({ tags: tags });
  },

  saveCustomer(patch) {
    const self = this;
    const cur = this.data.detail;
    if (!cur) return;
    wx.showLoading({ title: '保存中' });
    wx.cloud.callFunction({
      name: 'workbench',
      data: Object.assign({ action: 'saveCustomer', token: this.data.token, key: cur.key }, patch),
      success(res) {
        wx.hideLoading();
        const r = res && res.result;
        if (r && r.success) {
          const nextTags = (patch.tags || cur.tags || []);
          const detail = Object.assign({}, cur, patch, {
            tagText: nextTags.join(' · '),
            tagList: buildTagList(nextTags)
          });
          const list = self.data.list.map(function (c) {
            if (c.key !== detail.key) return c;
            return Object.assign({}, c, patch, { tagText: detail.tagText });
          });
          self.setData({ detail: detail, list: list });
          wx.showToast({ title: '已保存', icon: 'success' });
        } else {
          wx.showToast({ title: (r && r.error) || '保存失败', icon: 'none' });
        }
      },
      fail() {
        wx.hideLoading();
        wx.showToast({ title: '网络异常', icon: 'none' });
      }
    });
  }
});
