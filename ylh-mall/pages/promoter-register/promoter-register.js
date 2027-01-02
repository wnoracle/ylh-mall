/**
 * 达人 / 联盟店面 注册申请
 * 提交后进入待审核状态，管理员后台审核通过才生效（status=active）。
 * 审核通过后会分配推广码，达人/驿站可绑定后分享赚佣金。
 */
Page({
  data: {
    type: 'daren',       // daren 达人 | station 联盟店面
    name: '',
    phone: '',
    stationAddress: '',
    hours: '',
    submitting: false
  },

  onTypeChange(e) {
    this.setData({ type: e.currentTarget.dataset.type });
  },

  onInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ [field]: e.detail.value });
  },

  submit() {
    const d = this.data;
    if (!d.name.trim()) { wx.showToast({ title: '请填写名称', icon: 'none' }); return; }
    if (!d.phone.trim()) { wx.showToast({ title: '请填写手机号', icon: 'none' }); return; }
    if (d.type === 'station' && !d.stationAddress.trim()) {
      wx.showToast({ title: '请填写站点地址', icon: 'none' }); return;
    }
    if (this.data.submitting) return;
    this.setData({ submitting: true });
    const payload = {
      type: d.type,
      name: d.name.trim(),
      phone: d.phone.trim(),
      stationAddress: d.stationAddress.trim(),
      hours: d.hours.trim()
    };
    wx.cloud.callFunction({
      name: 'managePromoters',
      data: { action: 'registerPromoter', promoter: payload },
      success(res) {
        const r = res && res.result;
        if (r && r.success) {
          wx.showModal({
            title: '申请已提交',
            content: '您的' + (d.type === 'station' ? '联盟店面' : '达人') + '注册申请已提交，推送码 ' + r.data.code + ' 将在管理员审核通过后生效。请耐心等待审核通知。',
            showCancel: false,
            confirmText: '知道了',
            success() { wx.navigateBack(); }
          });
        } else {
          wx.showToast({ title: (r && r.error) || '提交失败', icon: 'none' });
        }
      },
      fail() { wx.showToast({ title: '网络异常', icon: 'none' }); },
      complete: function () { this.setData({ submitting: false }); }
    });
  }
});
