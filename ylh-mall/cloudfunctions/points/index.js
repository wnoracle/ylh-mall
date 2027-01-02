// Node 16 compat
require('./polyfill');

/**
 * 云函数：points —— 会员积分体系
 * 消费得积分 → 积分兑换优惠券 → 积分等级（普通/银/金/钻）
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const COLL = { points: 'ylh_points', order: 'ylh_orders', coupon: 'ylh_user_coupons' };
const ADMIN_TOKEN = 'ylh-admin-2026';
async function verifyAdminSession(token) {
  if (!token) return false;
  try {
    const s = await db.collection('ylh_admin_sessions').where({ token: String(token), expiresAt: db.command.gt(new Date()) }).limit(1).get();
    return (s.data || []).length > 0;
  } catch (e) { return false; }
}

function ok(d) { return { success: true, data: d }; }
function fail(m) { return { success: false, error: m }; }

function levelOf(totalSpent) {
  if (totalSpent >= 100000) return { name: '钻石', min: 1000, color: '#8C2F22' };
  if (totalSpent >= 50000) return { name: '金牌', min: 500, color: '#B68A3E' };
  if (totalSpent >= 20000) return { name: '银牌', min: 200, color: '#807A70' };
  return { name: '普通', min: 0, color: '#9A948A' };
}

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
  const openid = cloud.getWXContext().OPENID;
  if (!openid && action !== 'adminStats') return fail('无法获取用户身份');

  if (action === 'earn') {
    // 消费得积分：1 元 = 1 积分
    const orderNo = String(event.orderNo || '');
    if (!orderNo) return fail('缺少订单号');
    const orders = await fetchAll(COLL.order, 500);
    const order = orders.find(function (o) { return o.order_no === orderNo || o.orderNo === orderNo; });
    if (!order) return fail('订单不存在');
    if (order.status === 'cancelled') return fail('订单已取消');
    // 幂等：同一订单不重复加积分
    const dup = await db.collection(COLL.points).where({ orderNo: orderNo }).limit(1).get();
    if (dup.data && dup.data.length) return ok({ earned: 0, message: '已加过积分' });
    const amount = Number(order.total || 0);
    const pts = Math.floor(amount / 100);
    if (pts <= 0) return ok({ earned: 0, message: '金额太小' });
    await db.collection(COLL.points).add({
      data: { openid: openid, orderNo: orderNo, points: pts, createdAt: db.serverDate() }
    });
    return ok({ earned: pts });
  }

  if (action === 'get') {
    const list = await fetchAll(COLL.points, 500);
    const mine = list.filter(function (p) { return p.openid === openid; });
    const total = mine.reduce(function (s, p) { return s + (p.points || 0); }, 0);
    // 累计消费 = 积分总和（1元=1积分）
    const summary = { totalPoints: total, level: levelOf(total) };
    return ok(summary);
  }

  if (action === 'redeem') {
    // 积分兑换优惠券：100 积分 = 5 元无门槛券
    const cost = 100;
    const list = await fetchAll(COLL.points, 500);
    const mine = list.filter(function (p) { return p.openid === openid; });
    const total = mine.reduce(function (s, p) { return s + (p.points || 0); }, 0);
    if (total < cost) return fail('积分不足，需要 ' + cost + ' 积分');
    // 扣减积分（简单实现：取最早的积分记录扣减）
    let remaining = cost;
    for (let i = 0; i < mine.length && remaining > 0; i++) {
      const p = mine[i];
      if (p.points <= remaining) { remaining -= p.points; await db.collection(COLL.points).doc(p._id).remove(); }
      else { await db.collection(COLL.points).doc(p._id).update({ data: { points: p.points - remaining } }); remaining = 0; }
    }
    // 创建优惠券
    await db.collection(COLL.coupon).add({
      data: {
        openid: openid, templateId: 'points_redeem',
        name: '积分兑换 · 无门槛5元券', type: 'fullcut',
        threshold: 0, discount: 500, status: 'unused', claimedAt: db.serverDate()
      }
    });
    return ok({ redeemed: cost, remaining: total - cost });
  }

  // 管理员：积分总览
  if (action === 'adminStats') {
    if (!(await verifyAdminSession(event.token))) return fail('管理员未登录或登录已过期');
    const list = await fetchAll(COLL.points, 1000);
    const userMap = {};
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (!userMap[p.openid]) userMap[p.openid] = 0;
      userMap[p.openid] += p.points || 0;
    }
    const users = Object.keys(userMap).map(function (id) {
      return { openid: id, points: userMap[id], level: levelOf(userMap[id]) };
    }).sort(function (a, b) { return b.points - a.points; });
    return ok({ totalUsers: users.length, totalPoints: users.reduce(function (s, u) { return s + u.points; }, 0), topUsers: users.slice(0, 20) });
  }

  return fail('未知操作：' + action);
};

