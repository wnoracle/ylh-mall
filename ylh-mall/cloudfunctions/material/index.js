// Node 16 compat
require('./polyfill');

/**
 * 云函数：material —— 素材中心
 * 后台上传营销素材（文案+图片）→ 达人浏览 → 一键转发
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const COLL = 'ylh_materials';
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
  const cap = max || 100;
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
  if (action === 'list') {
    const list = await fetchAll(COLL);
    return ok(list.filter(function (m) { return m.status === 'active'; })
      .sort(function (a, b) { return (b.sort || 0) - (a.sort || 0); }));
  }

  // 管理员
  if (!(await verifyAdminSession(event.token))) return fail('管理员未登录或登录已过期');

  if (action === 'save') {
    const m = event.material || {};
    if (!m.title) return fail('标题必填');
    const data = {
      title: String(m.title).slice(0, 50),
      content: String(m.content || '').slice(0, 500),
      image: String(m.image || '').slice(0, 500),
      type: String(m.type || 'text'), // text / image / video
      status: m.status === 'inactive' ? 'inactive' : 'active',
      sort: Number(m.sort) || 0,
      updatedAt: db.serverDate()
    };
    if (m.id) {
      await db.collection(COLL).doc(m.id).update({ data: data });
      return ok({ id: m.id, updated: true });
    }
    data.createdAt = db.serverDate();
    const r = await db.collection(COLL).add({ data: data });
    return ok({ id: r._id, created: true });
  }

  if (action === 'listAdmin') {
    const list = await fetchAll(COLL);
    return ok(list.sort(function (a, b) { return (b.sort || 0) - (a.sort || 0); }));
  }

  if (action === 'delete') {
    const id = String(event.id || '');
    if (!id) return fail('缺少 ID');
    await db.collection(COLL).doc(id).remove();
    return ok({ deleted: true });
  }

  return fail('未知操作：' + action);
};

