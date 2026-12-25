/**
 * 用户身份：微信登录（wx.login + signInWithWechat），登录后会话由 SDK 自动附加到
 * 数据库 / 存储请求，支撑按用户隔离的私有数据读写。
 */
const { cloud } = require('./cloud');

/** 当前是否已登录并返回会话（失败静默返回 null，不伪造身份） */
async function getSession() {
  try {
    const { data, error } = await cloud.auth.getSession();
    if (error) return null;
    return data || null;
  } catch (e) {
    return null;
  }
}

/** 微信登录：wx.login 取 code → SDK 换取 WorkBuddy 会话 */
function signInWithWechat() {
  return new Promise(function (resolve) {
    wx.login({
      success: function (res) {
        if (!res.code) {
          resolve({ data: null, error: { message: '微信登录失败：未获取到 code' } });
          return;
        }
        let appid = '';
        try {
          appid = wx.getAccountInfoSync().miniProgram.appId || '';
        } catch (e) {
          appid = '';
        }
        cloud.auth.signInWithWechat(res.code, appid).then(function (result) {
          resolve(result);
        }).catch(function (err) {
          resolve({ data: null, error: { message: (err && err.message) || '微信登录失败' } });
        });
      },
      fail: function (err) {
        resolve({ data: null, error: { message: (err && err.errMsg) || '微信登录失败' } });
      }
    });
  });
}

/** 退出登录 */
async function signOut() {
  try {
    await cloud.auth.signOut();
  } catch (e) {
    // 忽略：本地状态仍会清理
  }
}

module.exports = { getSession, signInWithWechat, signOut };
