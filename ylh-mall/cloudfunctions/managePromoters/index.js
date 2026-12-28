// Node 16 compat: expose Web Streams globals before loading the cloudbase SDK
require('./polyfill');

/**
 * 云函数：达人/驿站推广管理（后台）
 *
 * 与 manageProducts 同款口令校验（ADMIN_TOKEN / ylh-admin-2026）。
 * 管理端功能：
 *   - auth              校验口令
 *   - listPromoters     推广码档案列表
 *   - savePromoter      新增/更新推广码（达人或驿站；自动生成推广码）
 *   - setPromoterStatus 启用/停用推广码
 *   - listCommissions   佣金明细列表（可按状态筛选）
 *   - setCommissionStatus 佣金对账：置为 confirmed / settled / cancelled
 *
 * 结算口径（与《推广合作协议》一致）：
 *   pending（下单未对账）→ confirmed（对账确认）→ settled（公司已线下发放）
 *   订单取消/退款时置为 cancelled，不计入结算。
 *
 * 部署：右键本目录 → 上传并部署：云端安装依赖
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const COLL_PROMOTERS = 'ylh_promoters';
const COLL_COMMISSIONS = 'ylh_commissions';

// 管理员口令：与 manageProducts 保持一致，改口令需两处同步并重新上传
const ADMIN_TOKEN = 'ylh-admin-2026';

const DEFAULT_RATE = 500;  // 万分比 5%
const MAX_RATE = 2000;      // 单笔上限 20%

function ok(data) { return { success: true, data: data }; }
function fail(msg) { return { success: false, error: msg }; }

/** 生成不重复推广码：Y + 4 位数字 */
async function genCode() {
  for (let i = 0; i < 20; i++) {
    const code = 'Y' + String(Math.floor(1000 + Math.random() * 9000));
    const dup = await db.collection(COLL_PROMOTERS).where({ code: code }).get();
    if (!(dup.data || []).length) return code;
  }
  // 兜底：时间戳尾 4 位
  return 'Y' + String(Date.now()).slice(-4);
}

exports.main = async (event) => {
  const action = (event && event.action) || '';

  if (action === 'auth') {
    return ok({ authed: event.token === ADMIN_TOKEN });
  }

  if (event.token !== ADMIN_TOKEN) {
    return fail('管理员口令不正确');
  }

  try {
    /* ---------- 推广码档案 ---------- */
    if (action === 'listPromoters') {
      const res = await db.collection(COLL_PROMOTERS).orderBy('createdAt', 'desc').limit(100).get();
      return ok(res.data || []);
    }

    if (action === 'savePromoter') {
      const p = event.promoter || {};
      const type = p.type === 'station' ? 'station' : 'daren';
      if (!p.name || !String(p.name).trim()) return fail('请填写名称');
      const rate = Math.min(Math.max(Number(p.commissionRate) || DEFAULT_RATE, 0), MAX_RATE);

      let code = String(p.code || '').trim().toUpperCase();
      if (code) {
        // 更新：按 code 查已有档案
        const exist = await db.collection(COLL_PROMOTERS).where({ code: code }).get();
        const old = (exist.data || [])[0];
        if (old) {
          await db.collection(COLL_PROMOTERS).doc(old._id).update({
            data: {
              type: type,
              name: String(p.name).trim(),
              phone: p.phone || '',
              stationName: p.stationName || '',
              stationAddress: p.stationAddress || '',
              hours: p.hours || '',
              commissionRate: rate,
              status: p.status === 'off' ? 'off' : 'active',
              updatedAt: db.serverDate()
            }
          });
          return ok({ code: code, updated: true });
        }
        return fail('推广码 ' + code + ' 不存在，请留空让系统生成新码');
      }

      code = await genCode();
      await db.collection(COLL_PROMOTERS).add({
        data: {
          code: code,
          type: type,
          name: String(p.name).trim(),
          phone: p.phone || '',
          stationName: p.stationName || '',
          stationAddress: p.stationAddress || '',
          hours: p.hours || '',
          commissionRate: rate,
          status: p.status === 'off' ? 'off' : 'active',
          createdAt: db.serverDate(),
          updatedAt: db.serverDate()
        }
      });
      return ok({ code: code, updated: false });
    }

    if (action === 'setPromoterStatus') {
      const code = String(event.code || '').trim().toUpperCase();
      const status = event.status === 'off' ? 'off' : 'active';
      if (!code) return fail('缺少推广码');
      const res = await db.collection(COLL_PROMOTERS).where({ code: code }).get();
      const old = (res.data || [])[0];
      if (!old) return fail('推广码不存在');
      await db.collection(COLL_PROMOTERS).doc(old._id).update({
        data: { status: status, updatedAt: db.serverDate() }
      });
      return ok({ code: code, status: status });
    }

    /* ---------- 佣金明细对账 ---------- */
    if (action === 'listCommissions') {
      let query = db.collection(COLL_COMMISSIONS);
      if (event.status) query = query.where({ status: event.status });
      // 按推广人类型筛选：station=驿站、daren=达人
      if (event.promoterType) query = query.where({ promoterType: event.promoterType });
      const res = await query.orderBy('createdAt', 'desc').limit(200).get();
      return ok(res.data || []);
    }

    if (action === 'setCommissionStatus') {
      const orderNo = String(event.orderNo || '').trim();
      const status = String(event.status || '');
      if (!orderNo) return fail('缺少订单号');
      if (['pending', 'confirmed', 'settled', 'cancelled'].indexOf(status) < 0) {
        return fail('状态不合法');
      }
      const res = await db.collection(COLL_COMMISSIONS).where({ orderNo: orderNo }).get();
      const old = (res.data || [])[0];
      if (!old) return fail('佣金明细不存在');
      await db.collection(COLL_COMMISSIONS).doc(old._id).update({
        data: { status: status, updatedAt: db.serverDate() }
      });
      return ok({ orderNo: orderNo, status: status });
    }

    /* ---------- 批量结算 ---------- */
    if (action === 'batchSetCommissionStatus') {
      const orderNos = Array.isArray(event.orderNos) ? event.orderNos : [];
      const status = String(event.status || '');
      if (!orderNos.length) return fail('请选择要操作的佣金');
      if (['confirmed', 'settled', 'cancelled'].indexOf(status) < 0) {
        return fail('目标状态不合法');
      }
      let updated = 0, skipped = 0;
      for (let i = 0; i < orderNos.length; i++) {
        const no = String(orderNos[i] || '').trim();
        if (!no) continue;
        const res = await db.collection(COLL_COMMISSIONS).where({ orderNo: no }).get();
        const old = (res.data || [])[0];
        if (!old || old.status === status) { skipped++; continue; }
        await db.collection(COLL_COMMISSIONS).doc(old._id).update({
          data: { status: status, updatedAt: db.serverDate() }
        });
        updated++;
      }
      return ok({ updated: updated, skipped: skipped, total: orderNos.length });
    }

    /* ---------- 驿站专用列表 ---------- */
    if (action === 'listStations') {
      const res = await db.collection(COLL_PROMOTERS)
        .where({ type: 'station' })
        .orderBy('createdAt', 'desc').limit(100).get();
      return ok(res.data || []);
    }

    if (action === 'saveStationDrain') {
      // 驿站引流商品：为指定驿站保存引流商品 id 列表（后台配置）
      const code = String(event.code || '').trim().toUpperCase();
      const ids = Array.isArray(event.drainProductIds)
        ? event.drainProductIds.map(String).filter(Boolean)
        : [];
      if (!code) return fail('缺少驿站推广码');
      const res = await db.collection(COLL_PROMOTERS).where({ code: code }).get();
      const old = (res.data || [])[0];
      if (!old) return fail('驿站不存在');
      await db.collection(COLL_PROMOTERS).doc(old._id).update({
        data: { drainProductIds: ids, drainUpdatedAt: db.serverDate() }
      });
      return ok({ code: code, count: ids.length });
    }

    return fail('未知 action: ' + action);
  } catch (e) {
    return fail('处理失败：' + ((e && (e.errMsg || e.message)) || e));
  }
};
