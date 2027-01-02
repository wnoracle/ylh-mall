// Node 16 compat: expose Web Streams globals before loading the cloudbase SDK
require('./polyfill');

/**
 * 云函数：商品管理（后台增删改查）
 *
 * 以管理员权限读写云数据库 ylh_products 集合。
 * 顾客端小程序可直接读（集合权限「所有人可读，仅创建者可写」），
 * 但新增/修改/删除必须走本云函数（管理端权限）+ 口令校验。
 *
 * 支持的 action：
 *   - auth : 校验管理员口令
 *   - list : 读取全部商品（公开，无需口令）
 *   - save : 新增或更新一个商品（需口令）
 *   - remove : 删除一个商品（需口令）
 *   - seed : 把 utils/data.js 的 4 款初始商品写入云端（需口令，幂等）
 *   - addVirtual : 幂等加入虚拟补差商品（需口令，不覆盖已改过的价格）
 *
 * 部署：右键本目录 → 上传并部署：云端安装依赖
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const COLL = 'ylh_products';

// 管理员口令：在小程序管理页输入。要改口令，改这一行后重新上传云函数。
const ADMIN_TOKEN = 'ylh-admin-2026';
async function verifyAdminSession(token) {
  if (!token) return false;
  try {
    const s = await db.collection('ylh_admin_sessions').where({ token: String(token), expiresAt: db.command.gt(new Date()) }).limit(1).get();
    return (s.data || []).length > 0;
  } catch (e) { return false; }
}

// 初始商品种子（与 utils/data.js 的 PRODUCTS 一致，仅保留后台可编辑字段）
const SEED_PRODUCTS = [
  {
    id: 'p1', name: '一级红薯粉条 · 家用装', spec: '200g / 袋',
    price: 1000, originalPrice: 1200, category: 'single', badge: '口碑爆款',
    tags: ['纯手工', '零食用胶', '久煮不烂'],
    brief: '北洛河沙地红薯，二十余道古法工序，颗颗晶莹剔透。',
    desc: '精选陕西渭南北洛河边沙质土壤孕育的高淀粉红薯，遵循四百余年传承古法，经清洗、粉碎、过滤、沉淀、打芡、漏丝、蒸煮、冷冻、晾晒等二十余道纯手工工序匠心制作。全程传统工艺、零食用胶，粉条晶莹剔透、筋道爽滑、久煮不烂。',
    weight: '200g', shelfLife: '18个月', storage: '阴凉干燥处存放',
    origin: '陕西 · 渭南 · 蒲城', tone: 'amber', image: '/images/product-200a.jpg'
  },
  {
    id: 'p2', name: '包子专用粉条', spec: '200g / 袋',
    price: 1000, originalPrice: 1200, category: 'single', badge: '馅料首选',
    tags: ['包子好用', '吸味入馅', '纯手工'],
    brief: '专为粉条豆腐包子等馅料设计，短段易包、吸味十足。',
    desc: '针对家庭制作粉条豆腐包子、饺子等馅料场景精选的专用粉条。温水泡软后切 1cm 短段，与豆腐、葱花拌馅，吸味入味、口感筋道。同样采用北洛河沙地红薯与二十余道纯手工古法工序，零食用胶，吃得放心。',
    weight: '200g', shelfLife: '18个月', storage: '阴凉干燥处存放',
    origin: '陕西 · 渭南 · 蒲城', tone: 'green', image: '/images/product-bag.jpg'
  },
  {
    id: 'p3', name: '一级红薯粉条 · 分享装', spec: '750g / 袋',
    price: 2700, originalPrice: 3000, category: 'family', badge: '家庭实惠',
    tags: ['家庭装', '酸辣粉', '炖菜皆宜'],
    brief: '一家人吃得过瘾，酸辣粉、炖菜、凉拌样样出彩。',
    desc: '750g 家庭分享装，适合日常三餐与亲友聚餐。无论是开胃酸辣粉、秋冬暖身的猪肉白菜炖粉条，还是清爽凉拌粉条，都能展现纯手工红薯粉条筋道爽滑、久煮不烂的地道口感。北洛河沙地红薯，二十余道古法工序，零食用胶。',
    weight: '750g', shelfLife: '18个月', storage: '阴凉干燥处存放',
    origin: '陕西 · 渭南 · 蒲城', tone: 'coral', image: '/images/product-750.jpg'
  },
  {
    id: 'p4', name: '一级红薯粉条 · 囤货装', spec: '2500g / 袋',
    price: 7000, originalPrice: 8000, category: 'bulk', badge: '超值囤货',
    tags: ['大规格', '餐饮首选', '更划算'],
    brief: '2.5kg 大规格，家庭常备与餐饮商用都划算。',
    desc: '2500g 大规格囤货装，适合大家庭常备、农家乐与餐饮商用。精选北洛河沙地高淀粉红薯，四百余年古法、二十余道纯手工工序，全程零食用胶。粉条晶莹剔透、筋道爽滑，久煮不烂，是三秦大地传承至今的地道风味。',
    weight: '2500g', shelfLife: '18个月', storage: '阴凉干燥处存放',
    origin: '陕西 · 渭南 · 蒲城', tone: 'red', image: '/images/product-2500.jpg'
  },
  {
    // 虚拟补差商品：免运费、免发货，默认 1 分 = 0.01 元，可在后台改价
    id: 'pv_001', name: '补差专用 · 虚拟商品', spec: '虚拟商品 / 无需发货',
    price: 1, originalPrice: 1, category: 'service', badge: '补差专用', sort: 99,
    tags: ['无需发货', '虚拟商品', '补差测试'],
    brief: '用于订单补差价或支付测试，拍下支付后无需发货。',
    desc: '本商品为虚拟商品，仅用于订单补差价或支付联调测试。完成支付后订单将直接标记完成，不涉及实物发货与物流配送。请按与客服确认的金额拍下对应数量。',
    weight: '无', shelfLife: '—', storage: '—', origin: '—',
    tone: 'teal', image: '/images/field.jpg', virtual: true
  }
];

// 虚拟补差商品模板（用于 addVirtual 幂等写入，不覆盖管理员已改过的价格）
const VIRTUAL_PRODUCT = SEED_PRODUCTS[SEED_PRODUCTS.length - 1];

function ok(data) { return { success: true, data: data }; }
function fail(msg) { return { success: false, error: msg }; }

exports.main = async (event) => {
  const action = (event && event.action) || 'list';

  // 读商品是公开的（顾客端也要读）
  if (action === 'list') {
    try {
      const res = await db.collection(COLL).limit(100).get();
      // 按 sort 字段排序；无则按原顺序
      const list = (res.data || []).map(function (d) {
        const copy = Object.assign({}, d);
        delete copy._id;
        return copy;
      });
      list.sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); });
      return ok(list);
    } catch (e) {
      return fail('读取商品失败：' + ((e && e.errMsg) || e));
    }
  }

  if (action === 'auth') {
    return ok({ authed: await verifyAdminSession(event.token) });
  }

  // 写操作需要口令
  if (!(await verifyAdminSession(event.token))) {
    return fail('管理员未登录或登录已过期');
  }

  try {
    if (action === 'save') {
      const p = event.product || {};
      if (!p.id || !p.name) return fail('商品缺少 id 或名称');
      p.price = Number(p.price) || 0;
      p.originalPrice = Number(p.originalPrice) || 0;
      p.sort = Number(p.sort) || 0;
      // 库存：只在显式传入时规范化，避免历史商品被误写成 0 触发低库存预警
      if (p.stock !== undefined && p.stock !== null && p.stock !== '') {
        p.stock = Math.max(0, Math.floor(Number(p.stock) || 0));
      } else {
        delete p.stock;
      }
      // 上下架开关：默认上架
      if (p.onSale !== undefined) p.onSale = p.onSale !== false;
      if (!Array.isArray(p.tags)) p.tags = [];
      const exist = await db.collection(COLL).where({ id: p.id }).get();
      const data = Object.assign({}, p, { updatedAt: db.serverDate() });
      if (exist.data && exist.data.length) {
        await db.collection(COLL).doc(exist.data[0]._id).update({ data: data });
        return ok({ id: p.id, updated: true });
      }
      data.createdAt = db.serverDate();
      await db.collection(COLL).add({ data: data });
      return ok({ id: p.id, created: true });
    }

    if (action === 'remove') {
      if (!event.id) return fail('缺少商品 id');
      const exist = await db.collection(COLL).where({ id: event.id }).get();
      if (!exist.data || !exist.data.length) return ok({ id: event.id, removed: false });
      await db.collection(COLL).doc(exist.data[0]._id).remove();
      return ok({ id: event.id, removed: true });
    }

    if (action === 'seed') {
      let created = 0, updated = 0;
      for (const p of SEED_PRODUCTS) {
        const exist = await db.collection(COLL).where({ id: p.id }).get();
        const data = Object.assign({}, p, { sort: created, updatedAt: db.serverDate() });
        if (exist.data && exist.data.length) {
          await db.collection(COLL).doc(exist.data[0]._id).update({ data: data });
          updated++;
        } else {
          data.createdAt = db.serverDate();
          await db.collection(COLL).add({ data: data });
          created++;
        }
      }
      return ok({ created: created, updated: updated, total: SEED_PRODUCTS.length });
    }

    // 幂等写入虚拟补差商品：已存在则只补 virtual 标记，绝不覆盖管理员改过的价格/名称
    if (action === 'addVirtual') {
      const exist = await db.collection(COLL).where({ id: VIRTUAL_PRODUCT.id }).get();
      if (exist.data && exist.data.length) {
        const cur = exist.data[0];
        if (cur.virtual !== true) {
          await db.collection(COLL).doc(cur._id).update({ data: { virtual: true, updatedAt: db.serverDate() } });
          return ok({ id: VIRTUAL_PRODUCT.id, patched: true });
        }
        return ok({ id: VIRTUAL_PRODUCT.id, existed: true });
      }
      const data = Object.assign({}, VIRTUAL_PRODUCT, { createdAt: db.serverDate(), updatedAt: db.serverDate() });
      await db.collection(COLL).add({ data: data });
      return ok({ id: VIRTUAL_PRODUCT.id, created: true });
    }

    return fail('未知操作：' + action);
  } catch (e) {
    return fail('操作失败：' + ((e && e.errMsg) || (e && e.message) || String(e)));
  }
};


