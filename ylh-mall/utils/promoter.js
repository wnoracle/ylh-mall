/**
 * 推广归因模块（达人/驿站一级直推）
 *
 * 规则（与《推广合作协议》口径一致）：
 * - 每位达人/驿站分配唯一推广码（如 Y8234），由管理后台录入（managePromoters 云函数）；
 * - 分享卡片/链接携带推广码参数 p=CODE，新顾客进入后本地归因 30 天；
 * - 带码订单成交后由云函数 distribute 记入佣金明细（pending），
 *   后台人工对账确认后结算（settle），公司对公/线下发放，代码不做自动打款。
 * - 虚拟补差商品不计佣金（云函数侧过滤）。
 */
const KEY = 'ylh_promoter';
const VALID_DAYS = 30;

/** 默认佣金比例说明（万分比），与云函数 distribute 默认值保持一致 */
const DEFAULT_RATE = 500; // 5%

/** 读取当前归因的推广码；过期自动清除 */
function get() {
  try {
    const raw = wx.getStorageSync(KEY);
    if (!raw || !raw.code) return null;
    if (raw.at && (Date.now() - raw.at) > VALID_DAYS * 24 * 3600 * 1000) {
      wx.removeStorageSync(KEY);
      return null;
    }
    return raw;
  } catch (e) {
    return null;
  }
}

/** 归因推广码；非法输入静默忽略。来源 source 仅作记录，便于后台分析 */
function save(code, source) {
  const c = String(code || '').trim().toUpperCase();
  if (!/^Y[0-9A-Z]{3,7}$/.test(c)) return false;
  try {
    wx.setStorageSync(KEY, { code: c, at: Date.now(), source: source || '' });
    return true;
  } catch (e) {
    return false;
  }
}

/** 从页面 onLoad options 或 App.onLaunch options.query 解析推广码 */
function saveFromOptions(options) {
  if (!options) return false;
  const q = options.p || (options.query && options.query.p) || '';
  if (!q) return false;
  return save(q, options.scene ? 'scene:' + options.scene : 'share');
}

/** 解绑（退出推广身份时用） */
function clear() {
  try { wx.removeStorageSync(KEY); } catch (e) {}
}

/** 当前绑定的推广身份（推广中心页用）：绑定码本地保存 */
const BIND_KEY = 'ylh_promoter_bind';

/** 推广中心：绑定自己的推广码（达人/驿站本人使用） */
function bindSelf(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!/^Y[0-9A-Z]{3,7}$/.test(c)) return false;
  try { wx.setStorageSync(BIND_KEY, { code: c, at: Date.now() }); return true; } catch (e) { return false; }
}

function getSelf() {
  try {
    const raw = wx.getStorageSync(BIND_KEY);
    return raw && raw.code ? raw : null;
  } catch (e) { return null; }
}

function unbindSelf() {
  try { wx.removeStorageSync(BIND_KEY); } catch (e) {}
}

/** 分享路径拼推广码：绑定了身份用绑定码，否则用归因码（可无） */
function shareCode() {
  const self = getSelf();
  if (self && self.code) return self.code;
  const p = get();
  return p && p.code ? p.code : '';
}

/** 给页面路径附加推广码参数 */
function buildPath(path) {
  const code = shareCode();
  if (!code) return path;
  return path + (path.indexOf('?') >= 0 ? '&' : '?') + 'p=' + code;
}

/** 带码下单：checkout 提交时调用，无码返回空串 */
function orderCode() {
  const p = get();
  return p && p.code ? p.code : '';
}

module.exports = {
  get, save, saveFromOptions, clear,
  bindSelf, getSelf, unbindSelf,
  shareCode, buildPath, orderCode,
  DEFAULT_RATE
};
