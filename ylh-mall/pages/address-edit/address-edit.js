const store = require('../../utils/store');

Page({
  data: {
    form: { name: '', phone: '', region: '', detail: '', isDefault: false },
    isEdit: false,
    id: ''
  },

  onLoad(options) {
    if (options.id) {
      const addr = store.addresses.get(options.id);
      if (addr) {
        this.setData({ form: addr, isEdit: true, id: addr.id });
        wx.setNavigationBarTitle({ title: '编辑地址' });
      }
    } else {
      wx.setNavigationBarTitle({ title: '新增地址' });
    }
  },

  onInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ ['form.' + field]: e.detail.value });
  },

  onSwitch(e) {
    this.setData({ 'form.isDefault': e.detail.value });
  },

  save() {
    const f = this.data.form;
    if (!f.name.trim()) {
      wx.showToast({ title: '请填写收货人', icon: 'none' });
      return;
    }
    if (!/^1\d{10}$/.test(f.phone)) {
      wx.showToast({ title: '请填写正确手机号', icon: 'none' });
      return;
    }
    if (!f.region.trim() || !f.detail.trim()) {
      wx.showToast({ title: '请填写完整地址', icon: 'none' });
      return;
    }
    const addr = Object.assign({}, f, { id: this.data.id || undefined });
    store.addresses.save(addr);
    wx.showToast({ title: '保存成功', icon: 'success' });
    setTimeout(function () { wx.navigateBack(); }, 600);
  },

  remove() {
    const self = this;
    wx.showModal({
      title: '删除地址',
      content: '确定删除该收货地址吗？',
      success(res) {
        if (res.confirm) {
          store.addresses.remove(self.data.id);
          wx.showToast({ title: '已删除', icon: 'success' });
          setTimeout(function () { wx.navigateBack(); }, 600);
        }
      }
    });
  }
});
