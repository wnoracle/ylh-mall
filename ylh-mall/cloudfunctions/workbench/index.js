// Node 16 compat: expose Web Streams globals before loading the cloudbase SDK
require('./polyfill');

/**
 * 云函数：workbench —— 经营工作台（客户 / 商品 / 自动待办 / 运营方案）
 *
 * 设计原则：
 *  1. 客户档案由订单自动汇总（按收货手机号唯一化），不要求人工录入；
 *  2. 待办任务由规则自动生成（补货、沉睡客户、超时未发货、佣金对账、新客跟进），
 *     同一任务未处理前不会重复生成；
 *  3. 运营方案优先调用 AI（需配环境变量），未配置时自动降级为规则模板，
 *     保证功能始终可用，不会因为缺 key 卡住。
 *
 * 支持的 action：
 *   auth            校验管理员口令
 *   syncCustomers   从订单汇总客户档案（幂等，保留人工备注与标签）
 *   listCustomers   客户列表
 *   saveCustomer    更新客户备注 / 标签
 *   buildTasks      扫描数据生成待办（幂等）
 *   listTasks       待办列表
 *   updateTask      标记完成 / 忽略 / 恢复
 *   stats           工作台首页统计
 *   generatePlan    生成运营方案（AI 或规则降级）
 *
 * AI 相关环境变量（不配也能用，走规则版）：
 *   AI_API_KEY   API 密钥
 *   AI_BASE_URL  默认 https://api.openai.com/v1
 *   AI_MODEL     默认 gpt-4o-mini
 *
 * 规则阈值环境变量（可调）：
 *   LOW_STOCK_THRESHOLD   默认 10
 *   CUSTOMER_STALE_DAYS   默认 30
 *   SHIP_TIMEOUT_HOURS    默认 24
 */
const cloud = require('wx-server-sdk');
const crypto = require('crypto');
const https = require('https');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

// 安全修复：禁止仅凭手机号登录。手机号登录必须同时匹配云函数端口令（优先读环境变量），
// 常规登录走 ylh_admin_openids 白名单；口令绝不下发到小程序前端包。
const ADMIN_PHONE = '15573277327';
const ADMIN_LOGIN_PASSCODE = process.env.ADMIN_LOGIN_PASSCODE || 'fE5qjSGKVAHJH5p7';
const SESSION_DAYS = 3;

const COLL = {
  customer: 'ylh_customers',
  task: 'ylh_tasks',
  order: 'ylh_orders',
  product: 'ylh_products',
  commission: 'ylh_commissions',
  session: 'ylh_admin_sessions',
  openid: 'ylh_admin_openids'
};

/** 校验管理员会话 token（登录后下发，存在 ylh_admin_sessions） */
async function verifyAdminSession(token) {
  if (!token) return false;
  try {
    const s = await db.collection(COLL.session)
      .where({ token: String(token), expiresAt: db.command.gt(new Date()) })
      .limit(1).get();
    return (s.data || []).length > 0;
  } catch (e) { return false; }
}

/** 生成随机会话 token */
function genSessionToken() {
  return crypto.randomBytes(24).toString('base64url');
}

const RULES = {
  lowStock: Number(process.env.LOW_STOCK_THRESHOLD || 10),
  staleDays: Number(process.env.CUSTOMER_STALE_DAYS || 30),
  shipHours: Number(process.env.SHIP_TIMEOUT_HOURS || 24),
  newCustomerDays: 3
};

function ok(data) { return { success: true, data: data }; }
function fail(msg) { return { success: false, error: msg }; }

/** 分页读取集合全部数据（云函数单次 get 上限 100 条） */
async function fetchAll(name, max) {
  const cap = max || 1000;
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

/** 兼容数字 / ISO 字符串 / Date 的时间解析 */
function ts(v) {
  if (!v) return 0;
  if (typeof v === 'number') return v;
  if (v instanceof Date) return v.getTime();
  const t = Date.parse(v);
  return isNaN(t) ? 0 : t;
}

function money(fen) { return (Number(fen || 0) / 100).toFixed(2); }

function levelOf(totalAmount) {
  if (totalAmount >= 50000) return 'vip';   // 累计 500 元以上
  if (totalAmount >= 20000) return 'active'; // 累计 200 元以上
  if (totalAmount > 0) return 'normal';
  return 'new';
}

/* ---------------- 客户档案 ---------------- */

async function syncCustomers() {
  const orders = await fetchAll(COLL.order, 2000);
  const map = {};

  for (let i = 0; i < orders.length; i++) {
    const o = orders[i] || {};
    const addr = o.address || {};
    const phone = String(addr.phone || '').trim();
    const key = phone || String(o.order_key || o.order_no || '');
    if (!key) continue;

    const t = ts(o.created_at) || ts(o.createdAt);
    let c = map[key];
    if (!c) {
      c = map[key] = {
        key: key,
        name: String(addr.name || '(未留名)'),
        phone: phone,
        region: String(addr.region || ''),
        detail: String(addr.detail || ''),
        orderCount: 0,
        totalAmount: 0,
        lastOrderAt: 0,
        firstOrderAt: t || 0,
        promoterCode: ''
      };
    }
    c.orderCount += 1;
    if (o.status !== 'cancelled') c.totalAmount += Number(o.total || 0);
    if (t > c.lastOrderAt) c.lastOrderAt = t;
    if (t && (!c.firstOrderAt || t < c.firstOrderAt)) c.firstOrderAt = t;
    if (o.promoterCode) c.promoterCode = String(o.promoterCode);
    if (addr.name) c.name = String(addr.name);
    if (addr.region) c.region = String(addr.region);
  }

  const existing = await fetchAll(COLL.customer, 2000);
  const byKey = {};
  for (let i = 0; i < existing.length; i++) byKey[existing[i].key] = existing[i];

  const keys = Object.keys(map);
  let created = 0, updated = 0;

  for (let i = 0; i < keys.length; i++) {
    const c = map[keys[i]];
    const old = byKey[c.key];
    const base = {
      key: c.key,
      name: c.name,
      phone: c.phone,
      region: c.region,
      detail: c.detail,
      orderCount: c.orderCount,
      totalAmount: c.totalAmount,
      lastOrderAt: c.lastOrderAt,
      firstOrderAt: c.firstOrderAt,
      promoterCode: c.promoterCode || (old && old.promoterCode) || '',
      level: levelOf(c.totalAmount),
      updatedAt: db.serverDate()
    };
    if (old) {
      await db.collection(COLL.customer).doc(old._id).update({ data: base });
      updated += 1;
    } else {
      base.tags = [];
      base.note = '';
      base.createdAt = db.serverDate();
      await db.collection(COLL.customer).add({ data: base });
      created += 1;
    }
  }

  return { scannedOrders: orders.length, customers: keys.length, created: created, updated: updated };
}

/* ---------------- 待办任务 ---------------- */

function makeTask(key, type, level, title, desc, refId) {
  return { taskKey: key, type: type, level: level, title: title, desc: desc, refId: refId };
}

async function buildTasks() {
  const products = await fetchAll(COLL.product, 300);
  const customers = await fetchAll(COLL.customer, 2000);
  const orders = await fetchAll(COLL.order, 2000);
  let commissions = [];
  try { commissions = await fetchAll(COLL.commission, 1000); } catch (e) { commissions = []; }

  const now = Date.now();
  const candidates = [];

  // 1) 低库存
  for (let i = 0; i < products.length; i++) {
    const p = products[i];
    const stock = Number(p.stock);
    if (p.onSale === false) continue;
    if (!isNaN(stock) && stock <= RULES.lowStock) {
      candidates.push(makeTask('stock:' + p.id, 'stock', stock <= 3 ? 'high' : 'mid',
        '库存偏低：' + (p.name || p.id),
        '当前库存 ' + stock + ' 件，低于预警线 ' + RULES.lowStock + ' 件，建议补货或临时下架。',
        p.id));
    }
  }

  // 2) 超时未发货
  for (let i = 0; i < orders.length; i++) {
    const o = orders[i];
    if (o.status !== 'paid') continue;
    const t = ts(o.created_at) || ts(o.createdAt);
    if (!t) continue;
    const hours = Math.floor((now - t) / 3600000);
    if (hours >= RULES.shipHours) {
      const no = o.order_no || o.order_key || '';
      candidates.push(makeTask('ship:' + no, 'ship', hours >= 48 ? 'high' : 'mid',
        '订单待发货超时：' + no,
        '已付款 ' + hours + ' 小时仍未发货，请及时处理，避免影响店铺体验分。',
        no));
    }
  }

  // 3) 沉睡客户
  for (let i = 0; i < customers.length; i++) {
    const c = customers[i];
    const last = ts(c.lastOrderAt);
    if (!last || !c.orderCount) continue;
    const days = Math.floor((now - last) / 86400000);
    if (days >= RULES.staleDays) {
      candidates.push(makeTask('stale:' + c.key, 'stale', 'mid',
        '沉睡客户待唤醒：' + (c.name || c.phone),
        days + ' 天未下单，累计消费 ' + money(c.totalAmount) + ' 元 / 共 ' + c.orderCount + ' 单。',
        c.key));
    }
  }

  // 4) 新客待跟进
  for (let i = 0; i < customers.length; i++) {
    const c = customers[i];
    if (c.orderCount !== 1) continue;
    const first = ts(c.firstOrderAt);
    if (!first) continue;
    const days = Math.floor((now - first) / 86400000);
    if (days <= RULES.newCustomerDays) {
      candidates.push(makeTask('follow:' + c.key, 'follow', 'low',
        '新客待跟进：' + (c.name || c.phone),
        '首次下单 ' + days + ' 天内，建议回访口感与吃法，争取复购与分享。',
        c.key));
    }
  }

  // 5) 佣金待对账
  const pendingComm = commissions.filter(function (c) { return c.status === 'pending'; });
  if (pendingComm.length) {
    let sum = 0;
    for (let i = 0; i < pendingComm.length; i++) sum += Number(pendingComm[i].amount || 0);
    candidates.push(makeTask('commission:pending', 'commission', 'mid',
      '佣金待对账：' + pendingComm.length + ' 笔',
      '合计 ' + money(sum) + ' 元待确认，按协议对账周期处理。',
      'pending'));
  }

  // 幂等入库：已有未完成同 key 任务则跳过
  const pendingRows = await fetchAll(COLL.task, 1000);
  const exist = {};
  for (let i = 0; i < pendingRows.length; i++) {
    if (pendingRows[i].status === 'pending') exist[pendingRows[i].taskKey] = true;
  }

  let created = 0, skipped = 0;
  for (let i = 0; i < candidates.length; i++) {
    const t = candidates[i];
    if (exist[t.taskKey]) { skipped += 1; continue; }
    await db.collection(COLL.task).add({
      data: {
        taskKey: t.taskKey, type: t.type, level: t.level,
        title: t.title, desc: t.desc, refId: t.refId,
        status: 'pending', createdAt: db.serverDate()
      }
    });
    created += 1;
    exist[t.taskKey] = true;
  }

  return { candidates: candidates.length, created: created, skipped: skipped };
}

/* ---------------- 统计 ---------------- */

async function stats() {
  const tasks = await fetchAll(COLL.task, 1000);
  const customers = await fetchAll(COLL.customer, 2000);
  const orders = await fetchAll(COLL.order, 2000);
  const products = await fetchAll(COLL.product, 300);

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const nowTs = now.getTime();

  const pending = tasks.filter(function (t) { return t.status === 'pending'; });

  let monthAmount = 0, monthOrders = 0, totalAmount = 0;
  for (let i = 0; i < orders.length; i++) {
    const o = orders[i];
    if (o.status === 'cancelled') continue;
    const amt = Number(o.total || 0);
    totalAmount += amt;
    const t = ts(o.created_at) || ts(o.createdAt);
    if (t >= monthStart) { monthAmount += amt; monthOrders += 1; }
  }

  let lowStock = 0;
  for (let i = 0; i < products.length; i++) {
    const s = Number(products[i].stock);
    if (!isNaN(s) && s <= RULES.lowStock) lowStock += 1;
  }

  let stale = 0;
  for (let i = 0; i < customers.length; i++) {
    const l = ts(customers[i].lastOrderAt);
    if (l && (nowTs - l) / 86400000 >= RULES.staleDays) stale += 1;
  }

  return {
    pendingTasks: pending.length,
    highTasks: pending.filter(function (t) { return t.level === 'high'; }).length,
    customers: customers.length,
    vipCustomers: customers.filter(function (c) { return c.level === 'vip'; }).length,
    monthOrders: monthOrders,
    monthAmount: monthAmount,
    totalAmount: totalAmount,
    lowStock: lowStock,
    staleCustomers: stale,
    products: products.length,
    orders: orders.length,
    rules: RULES
  };
}

/* ---------------- 运营方案（AI 优先，规则降级） ---------------- */

function callAI(prompt) {
  return new Promise(function (resolve) {
    const key = process.env.AI_API_KEY;
    if (!key) { resolve(null); return; }

    const base = String(process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
    let u;
    try { u = new (require('url').URL)(base + '/chat/completions'); } catch (e) { resolve(null); return; }

    const payload = JSON.stringify({
      model: process.env.AI_MODEL || 'gpt-4o-mini',
      messages: [
        { role: 'system', content: '你是农产品电商运营顾问。回答必须具体、可执行、中文，每条一句话，不要空话和套话。' },
        { role: 'user', content: prompt }
      ],
      temperature: 0.6
    });

    const req = https.request({
      hostname: u.hostname,
      port: u.port || 443,
      path: u.pathname + (u.search || ''),
      method: 'POST',
      timeout: 25000,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + key,
        'Content-Length': Buffer.byteLength(payload)
      }
    }, function (res) {
      let buf = '';
      res.on('data', function (c) { buf += c; });
      res.on('end', function () {
        try {
          const j = JSON.parse(buf);
          const txt = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
          resolve(txt || null);
        } catch (e) { resolve(null); }
      });
    });

    req.on('error', function () { resolve(null); });
    req.on('timeout', function () { req.destroy(); resolve(null); });
    req.write(payload);
    req.end();
  });
}

function rulePlan(s) {
  const items = [];
  if (s.lowStock > 0) {
    items.push('有 ' + s.lowStock + ' 款商品库存低于 ' + RULES.lowStock + ' 件，先安排补货，避免分享带来订单却发不出货。');
  }
  if (s.staleCustomers > 0) {
    items.push('有 ' + s.staleCustomers + ' 位老客户超过 ' + RULES.staleDays + ' 天未复购，可发一条粉条家常做法短视频或小额复购券唤醒。');
  }
  if (s.pendingTasks > 0) {
    items.push('当前 ' + s.pendingTasks + ' 项待办，其中高优先级 ' + s.highTasks + ' 项，建议先清高优先级。');
  }
  items.push('本月已完成 ' + s.monthOrders + ' 单、成交 ' + money(s.monthAmount) + ' 元，把本周主推款放在达人分享素材首位。');
  items.push('佣金按协议周期对账，先核对明细再结算，避免口头约定产生分歧。');
  return { source: 'rule', title: '本周运营建议（规则版）', items: items };
}

async function generatePlan() {
  const s = await stats();
  const prompt = '本周经营数据（农产品商城，主营纯手工红薯粉条）：' +
    JSON.stringify({
      待办数: s.pendingTasks, 高优先级待办: s.highTasks,
      客户数: s.customers, 高价值客户: s.vipCustomers,
      本月订单数: s.monthOrders, 本月成交额元: Number(money(s.monthAmount)),
      低库存商品: s.lowStock, 沉睡客户: s.staleCustomers,
      商品总数: s.products
    }) +
    '。请给出 3 到 5 条本周可执行的运营动作，每条一句话，直接说做什么。';

  const ai = await callAI(prompt);
  if (ai) {
    const items = ai.split(/\r?\n+/)
      .map(function (x) { return x.replace(/^[\s\d.、\-*#>]+/, '').trim(); })
      .filter(function (x) { return x.length > 2; })
      .slice(0, 6);
    if (items.length) return { source: 'ai', title: '本周运营建议（AI）', items: items };
  }
  return rulePlan(s);
}

/* ---------------- 入口 ---------------- */

exports.main = async (event) => {
  const action = (event && event.action) || 'stats';

  /* ---------- 管理员登录（手机号 或 微信 openid） ---------- */
  if (action === 'adminLogin') {
    const wxContext = cloud.getWXContext();
    const openid = wxContext.OPENID || '';
    const phone = String(event.phone || '').trim();
    const passcode = String(event.passcode || '').trim();
    let authed = false;
    let via = '';
    let bindOpenid = false;

    // 1) 微信 openid 白名单：仅 ylh_admin_openids 中已登记的管理员可登录
    if (openid) {
      try {
        const o = await db.collection(COLL.openid).where({ openid: openid }).limit(1).get();
        if ((o.data || []).length > 0) { authed = true; via = 'wechat'; }
      } catch (e) { authed = false; }
    }

    // 2) 应急登录：必须同时匹配管理员手机号与云函数端口令，禁止仅凭手机号放行
    if (!authed && phone && passcode && phone === ADMIN_PHONE && passcode === ADMIN_LOGIN_PASSCODE) {
      authed = true;
      via = 'passcode';
      bindOpenid = !!openid;
    }

    if (!authed) return fail('登录失败：微信未登记为管理员，或手机号/口令不正确');

    // 仅通过口令验证后才登记该 openid，避免任意用户自助写入白名单
    if (bindOpenid) {
      try {
        const exist = await db.collection(COLL.openid).where({ openid: openid }).limit(1).get();
        if (!(exist.data || []).length) {
          await db.collection(COLL.openid).add({ data: { openid: openid, phone: phone, via: 'passcode', createdAt: db.serverDate() } });
        }
      } catch (e) {}
    }

    const token = genSessionToken();
    await db.collection(COLL.session).add({
      data: { token: token, openid: openid, phone: phone, via: via, expiresAt: new Date(Date.now() + SESSION_DAYS * 24 * 3600 * 1000), createdAt: db.serverDate() }
    });
    return ok({ token: token, via: via });
  }

  if (action === 'auth') {
    return ok({ authed: await verifyAdminSession(event.token) });
  }

  // 客户与经营数据敏感，全部要求有效会话
  if (!(await verifyAdminSession(event.token))) {
    return fail('管理员未登录或登录已过期');
  }

  try {
    if (action === 'syncCustomers') return ok(await syncCustomers());

    if (action === 'listCustomers') {
      const list = await fetchAll(COLL.customer, 2000);
      const kw = String(event.keyword || '').trim();
      let rows = list;
      if (kw) {
        rows = rows.filter(function (c) {
          return String(c.name || '').indexOf(kw) >= 0 || String(c.phone || '').indexOf(kw) >= 0;
        });
      }
      rows.sort(function (a, b) { return (ts(b.lastOrderAt) || 0) - (ts(a.lastOrderAt) || 0); });
      const total = rows.length;
      const page = Math.max(1, Number(event.page) || 1);
      const size = Math.min(50, Number(event.pageSize) || 20);
      const start = (page - 1) * size;
      return ok({ total: total, page: page, list: rows.slice(start, start + size) });
    }

    if (action === 'saveCustomer') {
      const key = String(event.key || '');
      if (!key) return fail('缺少客户标识');
      const hit = await db.collection(COLL.customer).where({ key: key }).limit(1).get();
      if (!hit.data || !hit.data.length) return fail('客户不存在');
      const patch = { updatedAt: db.serverDate() };
      if (typeof event.note === 'string') patch.note = event.note.slice(0, 200);
      if (Array.isArray(event.tags)) patch.tags = event.tags.slice(0, 10).map(function (t) { return String(t).slice(0, 10); });
      await db.collection(COLL.customer).doc(hit.data[0]._id).update({ data: patch });
      return ok({ key: key, updated: true });
    }

    if (action === 'buildTasks') return ok(await buildTasks());

    if (action === 'listTasks') {
      const list = await fetchAll(COLL.task, 1000);
      const status = event.status || 'pending';
      let rows = list;
      if (status !== 'all') rows = rows.filter(function (t) { return t.status === status; });
      const order = { high: 0, mid: 1, low: 2 };
      rows.sort(function (a, b) { return (order[a.level] || 3) - (order[b.level] || 3); });
      return ok({ total: rows.length, list: rows.slice(0, 100) });
    }

    if (action === 'updateTask') {
      const key = String(event.taskKey || '');
      const status = String(event.status || '');
      if (!key || ['pending', 'done', 'ignored'].indexOf(status) < 0) return fail('参数不正确');
      const hit = await db.collection(COLL.task).where({ taskKey: key, status: 'pending' }).limit(1).get();
      if (!hit.data || !hit.data.length) return fail('任务不存在或已处理');
      await db.collection(COLL.task).doc(hit.data[0]._id).update({
        data: { status: status, doneAt: db.serverDate() }
      });
      return ok({ taskKey: key, status: status });
    }

    if (action === 'stats') return ok(await stats());

    if (action === 'generatePlan') return ok(await generatePlan());

    if (action === 'listOrders') {
      const orders = await fetchAll(COLL.order, 1000);
      const STATUS_TEXT = { pending: '待发货', paid: '待发货', done: '已完成', cancelled: '已取消', unpaid: '待支付' };
      const rows = orders.map(function (o) {
        const addr = o.address || {};
        const items = (o.items || []).map(function (it) { return (it.name || '商品') + '×' + (it.qty || 1); }).join('、');
        const t = ts(o.created_at || o.createdAt);
        const shipped = !!o.shippingUploaded;
        let statusText = STATUS_TEXT[o.status] || o.status || '';
        if (shipped && (o.status === 'pending' || o.status === 'paid')) statusText = '已发货';
        const canShip = !shipped && (o.status === 'pending' || o.status === 'paid' || (o.virtual === true && o.status === 'done'));
        return {
          orderNo: o.order_no || o.orderNo || '',
          status: o.status || '',
          statusText: statusText,
          itemsText: items,
          totalText: money(o.total),
          freightText: money(o.freight),
          addressText: [addr.name || '', addr.phone || '', ((addr.region || '') + ' ' + (addr.detail || '')).trim()].filter(Boolean).join(' / '),
          virtual: o.virtual === true,
          createdAt: t,
          createdAtText: t ? new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ') : '',
          shippingUploaded: shipped,
          trackingNo: o.trackingNo || '',
          expressCompany: o.expressCompany || '',
          expressCompanyName: o.expressCompanyName || '',
          hasOpenid: !!o.openid,
          canShip: canShip
        };
      });
      rows.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
      return ok({ orders: rows, count: rows.length });
    }

    if (action === 'exportOrders') {
      const orders = await fetchAll(COLL.order, 500);
      const STATUS_TEXT = { pending: '待发货', paid: '已支付', done: '已完成', cancelled: '已取消', unpaid: '待支付' };
      const lines = ['订单号,状态,商品,金额(元),运费(元),收货人,电话,地址,下单时间'];
      for (let i = 0; i < orders.length; i++) {
        const o = orders[i];
        const addr = o.address || {};
        const items = (o.items || []).map(function (it) { return it.name + 'x' + it.qty; }).join(';');
        const t = o.created_at ? new Date(o.created_at) : (o.createdAt ? new Date(o.createdAt) : new Date());
        const pad = function (n) { return n < 10 ? '0' + n : String(n); };
        const timeStr = t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()) + ' ' + pad(t.getHours()) + ':' + pad(t.getMinutes());
        lines.push([
          o.order_no || o.orderNo || '',
          STATUS_TEXT[o.status] || o.status || '',
          '"' + items.replace(/"/g, '""') + '"',
          (Number(o.total || 0) / 100).toFixed(2),
          (Number(o.freight || 0) / 100).toFixed(2),
          addr.name || '',
          addr.phone || '',
          '"' + ((addr.region || '') + ' ' + (addr.detail || '')).replace(/"/g, '""') + '"',
          timeStr
        ].join(','));
      }
      return ok({ csv: lines.join('\n'), count: orders.length });
    }

    return fail('未知操作：' + action);
  } catch (e) {
    return fail('操作失败：' + ((e && e.errMsg) || (e && e.message) || String(e)));
  }
};
