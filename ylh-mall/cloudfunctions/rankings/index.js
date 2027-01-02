// Node 16 compat
require('./polyfill');

/**
 * 云函数：rankings —— 推广排行榜 + 驿站业绩看板
 * 月度达人/驿站排行 → 后台查看 → 推广中心查看个人排名
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const COLL = { promoter: 'ylh_promoters', commission: 'ylh_commissions', order: 'ylh_orders' };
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

  if (action === 'getRankings') {
    // 月度排行：按推广码汇总佣金
    const openid = cloud.getWXContext().OPENID;
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const commissions = await fetchAll(COLL.commission, 1000);
    const promoters = await fetchAll(COLL.promoter, 200);

    const codeMap = {};
    for (let i = 0; i < promoters.length; i++) {
      codeMap[promoters[i].code] = promoters[i];
    }

    // 按推广码汇总本月佣金
    const stats = {};
    for (let i = 0; i < commissions.length; i++) {
      const c = commissions[i];
      const t = c.createdAt ? (c.createdAt.$date ? new Date(c.createdAt.$date).getTime() : new Date(c.createdAt).getTime()) : 0;
      if (t < monthStart) continue;
      if (c.status === 'cancelled') continue;
      const code = c.promoterCode;
      if (!code) continue;
      if (!stats[code]) stats[code] = { code: code, name: (codeMap[code] || {}).name || code, type: (codeMap[code] || {}).type || 'daren', commission: 0, orders: 0 };
      stats[code].commission += Number(c.commission || 0);
      stats[code].orders += 1;
    }

    const list = Object.keys(stats).map(function (k) {
      return stats[k];
    }).sort(function (a, b) { return b.commission - a.commission; });

    // 当前用户排名
    let myRank = 0;
    if (openid) {
      // 通过 openid 反查推广码：暂用 promoterCode 匹配
      // （推广码绑定关系在客户端 localStorage，这里用 promoterCode 传入）
    }
    const myCode = String(event.promoterCode || '');
    if (myCode && stats[myCode]) {
      myRank = list.findIndex(function (x) { return x.code === myCode; }) + 1;
    }

    return ok({ rankings: list.slice(0, 50), myRank: myRank, total: list.length });
  }

  if (action === 'stationDashboard') {
    if (!(await verifyAdminSession(event.token))) return fail('管理员未登录或登录已过期');
    const commissions = await fetchAll(COLL.commission, 1000);
    const promoters = await fetchAll(COLL.promoter, 200);
    const stations = promoters.filter(function (p) { return p.type === 'station'; });

    const stationStats = stations.map(function (s) {
      const sComms = commissions.filter(function (c) {
        return c.promoterCode === s.code && c.status !== 'cancelled';
      });
      const totalCommission = sComms.reduce(function (sum, c) { return sum + Number(c.commission || 0); }, 0);
      const orderCount = sComms.length;
      return {
        code: s.code, name: s.stationName || s.name, address: s.stationAddress || '',
        commission: totalCommission, orders: orderCount, status: s.status
      };
    }).sort(function (a, b) { return b.commission - a.commission; });

    return ok({ stations: stationStats });
  }

  return fail('未知操作：' + action);
};

