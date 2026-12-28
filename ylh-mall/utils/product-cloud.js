/**
 * 云端商品数据层
 *
 * 策略：云端优先 + 本地缓存兜底
 * - getProducts()：先返回本地缓存（秒开），再异步拉云端覆盖并刷新缓存
 * - 云端读失败时静默回退到本地 utils/data.js 的初始商品，商城照常显示
 * - 后台增删改由 manageProducts 云函数完成（需口令），本模块只负责读
 * - 云端为空数组是「合法状态」：表示后台把商品删空了，不回退到本地种子
 */
const localData = require('./data');

const CACHE_KEY = 'ylh_products_cloud';
const CACHE_TIME_KEY = 'ylh_products_cloud_at';
const EMPTY_FLAG = 'ylh_products_cloud_empty'; // 云端确认为空的标记，避免删空的商品复活

/** 同步读取本地缓存商品；没有则返回初始商品 */
function getCached() {
  try {
    const cached = wx.getStorageSync(CACHE_KEY);
    if (Array.isArray(cached)) {
      // 空数组且带空标记 => 云端确实删空了，尊重这个状态
      if (cached.length === 0 && wx.getStorageSync(EMPTY_FLAG)) return [];
      if (cached.length) return cached;
    }
  } catch (e) {}
  return localData.PRODUCTS;
}

/** 把云端结果写入本地缓存 */
function saveCache(list) {
  try {
    wx.setStorageSync(CACHE_KEY, list);
    wx.setStorageSync(CACHE_TIME_KEY, Date.now());
    if (list.length === 0) wx.setStorageSync(EMPTY_FLAG, true);
    else wx.removeStorageSync(EMPTY_FLAG);
  } catch (e) {}
}

/**
 * 异步拉取云端商品，成功后写入缓存。
 * @param {boolean} force 是否强制拉取（用于管理页保存后刷新）
 * @returns {Promise<Array>} 商品数组；云端不可用时回退本地缓存
 */
function fetchProducts(force) {
  return new Promise(function (resolve) {
    try {
      if (!wx.cloud || !wx.cloud.callFunction) {
        resolve(getCached());
        return;
      }
      wx.cloud.callFunction({
        name: 'manageProducts',
        data: { action: 'list' },
        success: function (res) {
          const r = res && res.result;
          // 只要云端返回成功且是数组，就以云端为准（含空数组 = 后台删空）
          if (r && r.success && Array.isArray(r.data)) {
            saveCache(r.data);
            resolve(r.data);
          } else {
            resolve(getCached());
          }
        },
        fail: function () { resolve(getCached()); }
      });
    } catch (e) {
      resolve(getCached());
    }
  });
}

/**
 * 把云端商品原地写回内存中的 PRODUCTS 数组。
 * 因为各页面 require 的是同一个数组引用，原地更新后所有页面都能拿到最新商品。
 * 空数组同样写回（清空），这样后台删空商品后顾客端也会清空。
 */
function applyToLocal(list) {
  if (!Array.isArray(list)) return;
  const arr = localData.PRODUCTS;
  // 关键：先快照 list。云端不可用(getCached 回退)时 list 可能就是 PRODUCTS 本身，
  // 若直接 splice 清空 arr 会把 list 一起清空，导致首页商品全部消失。
  const snapshot = list.slice();
  try {
    arr.splice(0, arr.length);
    for (let i = 0; i < snapshot.length; i++) arr.push(snapshot[i]);
  } catch (e) {}
}

/**
 * 保底注入虚拟补差商品：即使云端列表里没有（例如老数据、或管理员尚未同步），
 * 也让顾客端始终能看到这个必备的虚拟商品。已在云端存在时不重复添加、不覆盖管理员改过的价格。
 */
function ensureVirtualProduct(list) {
  if (!Array.isArray(list)) return list;
  const template = localData.PRODUCTS.find(function (p) { return p.virtual === true; });
  if (!template) return list;
  const has = list.some(function (p) { return p.virtual === true || p.id === template.id; });
  if (!has) list.push(Object.assign({}, template));
  return list;
}

/** 拉取并应用（app 启动 / 管理页改动后调用） */
function refresh() {
  return fetchProducts(true).then(function (list) {
    // 顾客端只展示在售商品：后台把 onSale 置为 false 即下架，前台/分类/详情都看不到。
    // 云端不可用时 fetchProducts 回退到本地缓存/种子，内容一致，过滤后应用幂等无副作用。
    var active = (Array.isArray(list) ? list : []).filter(function (p) {
      return p && p.onSale !== false;
    });
    ensureVirtualProduct(active);
    applyToLocal(active);
    return active;
  });
}

/** 清空商品缓存（管理页改动后可调用，下次读取走云端） */
function clearCache() {
  try {
    wx.removeStorageSync(CACHE_KEY);
    wx.removeStorageSync(CACHE_TIME_KEY);
    wx.removeStorageSync(EMPTY_FLAG);
  } catch (e) {}
}

module.exports = {
  getCached: getCached,
  fetchProducts: fetchProducts,
  applyToLocal: applyToLocal,
  refresh: refresh,
  clearCache: clearCache
};
