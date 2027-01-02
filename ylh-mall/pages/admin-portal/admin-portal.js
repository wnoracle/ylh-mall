/**
 * 管理门户（独立入口）
 * 登录方式：微信 openid 白名单 或 管理员手机号+口令（双因子）
 * 登录后进入统一管理入口：商品 / 达人 / 联盟店面 / 订单 / 客户 / 驿站 等。
 * 登录态存 ylh_admin_token，与各管理子页共用。
 */
const TOKEN_KEY = 'ylh_admin_token';

Page({
  data: {
    logged: false,
    phoneInput: '',
    passcodeInput: '',
    logging: false,
    via: ''
  },

  onLoad() {
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    if (token) {
      // 已有登录态，直接校验一次再进
      this.checkToken(token);
    }
  },

  onPhoneInput(e) {
    this.setData({ phoneInput: e.detail.value });
  },

  onPasscodeInput(e) {
    this.setData({ passcodeInput: e.detail.value });
  },

  /** 手机号登录 */
  loginByPhone() {
    const phone = (this.data.phoneInput || '').trim();
    const passcode = (this.data.passcodeInput || '').trim();
    if (!phone || !passcode) { wx.showToast({ title: '请输入管理员手机号和口令', icon: 'none' }); return; }
    if (this.data.logging) return;
    this.setData({ logging: true });
    const self = this;
    wx.cloud.callFunction({
      name: 'workbench',
      data: { action: 'adminLogin', phone: phone, passcode: passcode },
      success(res) {
        const r = res && res.result;
        if (r && r.success && r.data && r.data.token) {
          try { wx.setStorageSync(TOKEN_KEY, r.data.token); } catch (e) {}
          self.setData({ logged: true, via: '手机号', logging: false });
        } else {
          self.setData({ logging: false });
          wx.showToast({ title: (r && r.error) || '手机号或口令不正确', icon: 'none' });
        }
      },
      fail() { self.setData({ logging: false }); wx.showToast({ title: '网络异常', icon: 'none' }); }
    });
  },

  /** 微信登录（openid 走云函数上下文，自动校验白名单） */
  loginByWechat() {
    if (this.data.logging) return;
    this.setData({ logging: true });
    const self = this;
    wx.cloud.callFunction({
      name: 'workbench',
      data: { action: 'adminLogin' },
      success(res) {
        const r = res && res.result;
        if (r && r.success && r.data && r.data.token) {
          try { wx.setStorageSync(TOKEN_KEY, r.data.token); } catch (e) {}
          self.setData({ logged: true, via: '微信', logging: false });
        } else {
          self.setData({ logging: false });
          wx.showToast({ title: (r && r.error) || '微信未登记为管理员，请先用手机号+口令登录', icon: 'none' });
        }
      },
      fail() { self.setData({ logging: false }); wx.showToast({ title: '网络异常', icon: 'none' }); }
    });
  },

  /** 已有 token 时校验有效性 */
  checkToken(token) {
    const self = this;
    wx.cloud.callFunction({
      name: 'workbench',
      data: { action: 'auth', token: token },
      success(res) {
        const r = res && res.result;
        if (r && r.success && r.data && r.data.authed) {
          self.setData({ logged: true, via: '已登录' });
        } else {
          try { wx.removeStorageSync(TOKEN_KEY); } catch (e) {}
          self.setData({ logged: false });
        }
      },
      fail() { self.setData({ logged: false }); }
    });
  },

  logout() {
    const self = this;
    wx.showModal({
      title: '退出管理',
      content: '退出后需重新登录',
      success(res) {
        if (res.confirm) {
          try { wx.removeStorageSync(TOKEN_KEY); } catch (e) {}
          self.setData({ logged: false, phoneInput: '' });
        }
      }
    });
  },

  go(e) {
    wx.navigateTo({ url: e.currentTarget.dataset.url });
  }
});

