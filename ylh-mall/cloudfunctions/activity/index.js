// Node 16 compat
require('./polyfill');

/**
 * 云函数：activity —— 限时秒杀活动
 * 后台配置活动（时间/商品/秒杀价/库存）→ 首页活动入口 → 活动页 → 限量抢购 → 售罄下架
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const ADMIN_TOKEN = 'ylh-admin-2026';
async function verifyAdminSession(token) {
  if (!token) return false;
  try {
    const s = await db.collection('ylh_admin_sessions').where({ token: String(token), expiresAt: db.command.gt(new Date()) }).limit(1).get();
    return (s.data || []).length > 0;
  } catch (e) { return false; }
}
const COLL = { activity: 'ylh_activities', record: 'ylh_activity_records' };

function ok(d) { return { success: true, data: d }; }
function fail(m) { return { success: false, error: m }; }

async function fetchAll(name, max) {
  const cap = max || 200;
  const out = [];
  let skip = 0;
  while (skip < cap) {
    const r = await db.collection(name).skip(skip).limit(100).get();
    const rows = r.data || [];
    for (let i = 0; i < rows.length; i++) out.push(rows[i]);
    if (rows.length < 100) break;
    skip += 100;
  }
  return out;
}

exports.main = async (event) => {
  const action = event.action || '';

  // 公开接口
  if (action === 'listActive') {
    const now = Date.now();
    const list = await fetchAll(COLL.activity);
    // 活动中的：开始时间 <= now，且未结束且未售罄
    const active = list.filter(function (a) {
      const start = a.startAt ? new Date(a.startAt).getTime() : 0;
      const end = a.endAt ? new Date(a.endAt).getTime() : Infinity;
      return a.status === 'active' && start <= now && now < end && (a.stock || 0) > 0;
    });
    // 附加商品信息
    const products = await fetchAll('ylh_products', 100);
    const pMap = {};
    for (let i = 0; i < products.length; i++) pMap[products[i].id] = products[i];
    const result = active.map(function (a) {
      const p = pMap[a.productId] || {};
      return {
        id: a.id,
        title: a.title,
        productId: a.productId,
        productName: p.name || a.productName || '',
        productImage: p.image || '',
        originalPrice: p.price || a.originalPrice || 0,
        seckillPrice: a.seckillPrice || 0,
        stock: a.stock || 0,
        endAt: a.endAt
      };
    });
    return ok(result);
  }

  if (action === 'join') {
    const openid = cloud.getWXContext().OPENID;
    if (!openid) return fail('无法获取用户身份');
    const activityId = String(event.activityId || '');
    if (!activityId) return fail('缺少活动 ID');
    const act = await db.collection(COLL.activity).doc(activityId).get();
    const a = act.data;
    if (!a || a.status !== 'active') return fail('活动不存在');
    const now = Date.now();
    const start = a.startAt ? new Date(a.startAt).getTime() : 0;
    const end = a.endAt ? new Date(a.endAt).getTime() : Infinity;
    if (now < start || now >= end) return fail('活动未开始或已结束');
    if ((a.stock || 0) <= 0) return fail('已售罄');
    // 幂等：同一用户同一活动不重复
    const dup = await db.collection(COLL.record).where({ openid: openid, activityId: activityId }).limit(1).get();
    if (dup.data && dup.data.length) return fail('已参与过该活动');
    // 原子扣减库存
    const update = await db.collection(COLL.activity).doc(activityId).update({
      data: { stock: db.command.inc(-1) }
    });
    if (!update.stats || update.stats.updated === 0) return fail('库存不足，请重试');
    await db.collection(COLL.record).add({
      data: { openid: openid, activityId: activityId, createdAt: db.serverDate() }
    });
    return ok({ joined: true, seckillPrice: a.seckillPrice });
  }

  // 管理员
  if (!(await verifyAdminSession(event.token))) return fail('管理员未登录或登录已过期');

  if (action === 'save') {
    const a = event.activity || {};
    if (!a.title) return fail('活动名称必填');
    if (!a.productId) return fail('请选择商品');
    const data = {
      title: String(a.title).slice(0, 30),
      productId: String(a.productId),
      productName: String(a.productName || '').slice(0, 50),
      originalPrice: Number(a.originalPrice) || 0,
      seckillPrice: Number(a.seckillPrice) || 0,
      stock: Math.max(1, Number(a.stock) || 1),
      startAt: a.startAt || '',
      endAt: a.endAt || '',
      status: a.status === 'inactive' ? 'inactive' : 'active',
      sort: Number(a.sort) || 0,
      updatedAt: db.serverDate()
    };
    if (a.id) {
      await db.collection(COLL.activity).doc(a.id).update({ data: data });
      return ok({ id: a.id, updated: true });
    }
    data.createdAt = db.serverDate();
    const r = await db.collection(COLL.activity).add({ data: data });
    return ok({ id: r._id, created: true });
  }

  if (action === 'listAdmin') {
    const list = await fetchAll(COLL.activity);
    return ok(list.sort(function (a, b) { return (b.sort || 0) - (a.sort || 0); }));
  }

  if (action === 'delete') {
    const id = String(event.id || '');
    if (!id) return fail('缺少 ID');
    await db.collection(COLL.activity).doc(id).remove();
    return ok({ deleted: true });
  }

  return fail('未知操作：' + action);
};

