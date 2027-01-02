// Node 16 compat
require('./polyfill');

/**
 * 云函数：coupon —— 优惠券系统
 * 模板：满减券 / 新人券 / 节日券
 * 用户领取 → 结算页选择可用券 → 抵扣下单 → 核销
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
const COLL = { template: 'ylh_coupons', user: 'ylh_user_coupons' };

function ok(d) { return { success: true, data: d }; }
function fail(m) { return { success: false, error: m }; }

async function fetchAll(name, max) {
  const cap = max || 500;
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

  // 公开接口（无需口令）
  if (action === 'listTemplates') {
    const list = await fetchAll(COLL.template);
    // 只返回启用的模板
    return ok(list.filter(function (t) { return t.status === 'active'; })
      .sort(function (a, b) { return (b.sort || 0) - (a.sort || 0); }));
  }

  if (action === 'listUser') {
    const openid = cloud.getWXContext().OPENID;
    if (!openid) return fail('无法获取用户身份');
    const list = await fetchAll(COLL.user);
    return ok(list.filter(function (c) { return c.openid === openid; })
      .sort(function (a, b) { return (b.claimedAt || 0) - (a.claimedAt || 0); }));
  }

  if (action === 'claim') {
    const openid = cloud.getWXContext().OPENID;
    if (!openid) return fail('无法获取用户身份');
    const templateId = String(event.templateId || '');
    if (!templateId) return fail('缺少券模板 ID');
    const tpl = await db.collection(COLL.template).doc(templateId).get();
    const t = tpl.data;
    if (!t || t.status !== 'active') return fail('优惠券不存在或已下架');
    if (t.total && t.claimed >= t.total) return fail('优惠券已被领完');
    if (t.perUserLimit && t.perUserLimit > 0) {
      const mine = await fetchAll(COLL.user);
      const count = mine.filter(function (c) { return c.openid === openid && c.templateId === templateId; }).length;
      if (count >= t.perUserLimit) return fail('每人限领 ' + t.perUserLimit + ' 张，已领完');
    }
    // 幂等：同一用户同一模板不重复领取
    const dup = await db.collection(COLL.user).where({ openid: openid, templateId: templateId }).limit(1).get();
    if (dup.data && dup.data.length) return fail('已领取过该券');
    await db.collection(COLL.user).add({
      data: { openid: openid, templateId: templateId, name: t.name, type: t.type, threshold: t.threshold || 0, discount: t.discount || 0, status: 'unused', claimedAt: db.serverDate() }
    });
    await db.collection(COLL.template).doc(templateId).update({ data: { claimed: (t.claimed || 0) + 1 } });
    return ok({ claimed: true });
  }

  if (action === 'checkout') {
    // 结算页：校验可用券
    const openid = cloud.getWXContext().OPENID;
    if (!openid) return fail('无法获取用户身份');
    const couponId = String(event.couponId || '');
    if (!couponId) return ok({ coupon: null });
    const hit = await db.collection(COLL.user).where({ openid: openid, id: couponId, status: 'unused' }).limit(1).get();
    if (!hit.data || !hit.data.length) return fail('优惠券不可用');
    const c = hit.data[0];
    return ok({ coupon: c, threshold: c.threshold || 0, discount: c.discount || 0 });
  }

  if (action === 'useCoupon') {
    // 核销
    const openid = cloud.getWXContext().OPENID;
    if (!openid) return fail('无法获取用户身份');
    const couponId = String(event.couponId || '');
    if (!couponId) return fail('缺少券 ID');
    const hit = await db.collection(COLL.user).where({ openid: openid, id: couponId, status: 'unused' }).limit(1).get();
    if (!hit.data || !hit.data.length) return fail('优惠券不可用');
    await db.collection(COLL.user).doc(hit.data[0]._id).update({ data: { status: 'used', usedAt: db.serverDate() } });
    return ok({ used: true });
  }

  // 以下需管理员口令
  if (!(await verifyAdminSession(event.token))) return fail('管理员未登录或登录已过期');

  if (action === 'saveTemplate') {
    const t = event.template || {};
    if (!t.name) return fail('券名称必填');
    if (!t.type) return fail('券类型必填');
    const data = {
      name: String(t.name).slice(0, 30),
      type: String(t.type), // fullcut 满减 / newuser 新人 / festival 节日
      threshold: Number(t.threshold) || 0, // 满 X 元
      discount: Number(t.discount) || 0, // 减 Y 元
      total: Number(t.total) || 0, // 发放总量，0=不限
      perUserLimit: Number(t.perUserLimit) || 1,
      status: t.status === 'inactive' ? 'inactive' : 'active',
      sort: Number(t.sort) || 0,
      updatedAt: db.serverDate()
    };
    if (t.id) {
      await db.collection(COLL.template).doc(t.id).update({ data: data });
      return ok({ id: t.id, updated: true });
    }
    data.claimed = 0;
    data.createdAt = db.serverDate();
    const r = await db.collection(COLL.template).add({ data: data });
    return ok({ id: r._id, created: true });
  }

  if (action === 'listTemplatesAdmin') {
    const list = await fetchAll(COLL.template);
    return ok(list.sort(function (a, b) { return (b.sort || 0) - (a.sort || 0); }));
  }

  if (action === 'deleteTemplate') {
    const id = String(event.id || '');
    if (!id) return fail('缺少 ID');
    await db.collection(COLL.template).doc(id).remove();
    return ok({ deleted: true });
  }

  return fail('未知操作：' + action);
};

