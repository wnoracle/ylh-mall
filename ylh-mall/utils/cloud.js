/**
 * 云服务统一入口 —— 全应用只初始化一次客户端。
 * 配置值来自 workbuddy_cloud_service 激活后返回的 publicConfig（可公开的前端配置）。
 * endpoint / publishableKey 为必填；小程序使用 /miniprogram 子路径工厂。
 *
 * 【真机健壮性】
 * 本模块在 app.js 加载阶段被 require，属于「模块顶层同步执行」。
 * 真机旧基础库 / 插件环境若缺少 SDK 依赖的 API，工厂函数可能抛错，
 * 一旦抛出会导致 app.js 注册失败 → 所有页面打不开（真机提示"服务器忙"）。
 * 因此这里用 try/catch 兜底：SDK 初始化失败时导出一个安全降级桩，
 * 保证 require 永不抛错、商城本地浏览照常可用（云端登录/同步降级为不可用）。
 */

/** 安全降级桩：接口形状与 SDK 一致，所有方法返回失败结果，绝不抛错 */
function createFallbackCloud() {
  const noopPromise = function (value) {
    return Promise.resolve(value || { data: null, error: { message: '云服务暂不可用' } });
  };
  const chainable = {
    select: function () { return chainable; },
    order: function () { return chainable; },
    limit: function () { return chainable; },
    where: function () { return chainable; },
    eq: function () { return chainable; },
    neq: function () { return chainable; },
    delete: function () { return noopPromise(); },
    insert: function () { return noopPromise(); },
    update: function () { return noopPromise(); },
    then: function (resolve) { return Promise.resolve({ data: [], error: null }).then(resolve); }
  };
  return {
    auth: {
      getSession: function () { return noopPromise({ data: null, error: { message: '云服务暂不可用' } }); },
      signInWithWechat: function () { return noopPromise({ data: null, error: { message: '云服务暂不可用' } }); },
      signOut: function () { return Promise.resolve(); }
    },
    database: {
      from: function () { return chainable; }
    },
    __fallback: true
  };
}

let cloud;
try {
  const { createMiniProgramWorkBuddyCloud } = require('@tencent-ai/workbuddy-cloud-sdk/miniprogram');
  const { createDiagnosticWx } = require('./workbuddy-cloud-diagnostics');
  cloud = createMiniProgramWorkBuddyCloud({
    endpoint: 'https://mp-api.app.workbuddy.host',
    publishableKey: 'wbpk_xQJN5nOh7FdYce3CYH4BoK_MZwOiLXYYmDpD6qmwFq4H1J0Khzhbc7d',
    workBuddyOAuthClientId: 'cb_jq6QyEPkOkJXPcpz0JxS_wbapp_xQJN5nOh7FdYce3CYH4BoK',
    wx: createDiagnosticWx(wx),
  });
  // 极端情况：工厂返回空值也视为失败
  if (!cloud || !cloud.auth || !cloud.database) cloud = createFallbackCloud();
} catch (e) {
  try { console.warn('[钰洛禾] 云服务初始化失败，已降级为本地模式', (e && e.message) || e); } catch (_) {}
  cloud = createFallbackCloud();
}

module.exports = { cloud };
