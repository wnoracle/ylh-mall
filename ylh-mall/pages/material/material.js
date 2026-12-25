/**
 * 素材中心页（达人浏览与转发）
 */
Page({
  data: {
    materials: [],
    loading: true
  },

  onLoad() {
    this.loadMaterials();
  },

  loadMaterials() {
    const self = this;
    wx.cloud.callFunction({
      name: 'material',
      data: { action: 'list' },
      success(res) {
        const r = res && res.result;
        if (r && r.success && Array.isArray(r.data)) {
          self.setData({ materials: r.data, loading: false });
        } else {
          self.setData({ loading: false });
        }
      },
      fail() { self.setData({ loading: false }); }
    });
  },

  copyText(e) {
    const content = e.currentTarget.dataset.content || '';
    wx.setClipboardData({
      data: content,
      success() { wx.showToast({ title: '文案已复制', icon: 'success' }); }
    });
  },

  previewImage(e) {
    const src = e.currentTarget.dataset.src;
    if (src) wx.previewImage({ urls: [src] });
  }
});
