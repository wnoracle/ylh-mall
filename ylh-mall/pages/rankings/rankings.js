/**
 * 排行榜与驿站看板页
 */
const TOKEN_KEY = 'ylh_admin_token';

Page({
  data: {
    tab: 'ranking',
    rankings: [],
    myRank: 0,
    total: 0,
    stations: [],
    loading: true
  },

  onLoad() {
    this.loadRankings();
  },

  setTab(e) {
    this.setData({ tab: e.currentTarget.dataset.tab });
    if (this.data.tab === 'station' && !this.data.stations.length) this.loadStations();
  },

  loadRankings() {
    const self = this;
    const promoter = require('../../utils/promoter');
    wx.cloud.callFunction({
      name: 'rankings',
      data: { action: 'getRankings', promoterCode: promoter.shareCode() },
      success(res) {
        const r = res && res.result;
        if (r && r.success && Array.isArray(r.data.rankings)) {
          const list = r.data.rankings.map(function (item, idx) {
            return Object.assign({}, item, {
              rank: idx + 1,
              rankText: idx < 3 ? ['🥇', '🥈', '🥉'][idx] : (idx + 1),
              commissionText: (item.commission / 100).toFixed(2),
              typeText: item.type === 'station' ? '驿站' : '达人'
            });
          });
          self.setData({ rankings: list, myRank: r.data.myRank || 0, total: r.data.total || 0, loading: false });
        } else {
          self.setData({ loading: false });
        }
      },
      fail() { self.setData({ loading: false }); }
    });
  },

  loadStations() {
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    const self = this;
    wx.cloud.callFunction({
      name: 'rankings',
      data: { action: 'stationDashboard', token: token },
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
          self.setData({ stations: list });
        }
      },
      fail() {}
    });
  }
});
