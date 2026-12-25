// Node 16 compat: expose Web Streams globals before loading the cloudbase SDK
require('./polyfill');

/**
 * 云函数：一键初始化云数据库集合 + 首次自动装入商品
 *
 * 微信云数据库集合必须在「云函数端」创建（小程序端无权限），
 * 因此把建库动作封装成云函数：小程序启动后自动调用一次，
 * 或可在云开发控制台 → 云函数 → initDatabase → 测试 手动运行。
 *
 * 行为：
 * - 创建 3 个集合，已存在则跳过（重复运行安全）
 * - 写一条探针记录验证「可写」，随后删除，保持集合干净
 * - 商品库 ylh_products 为空时，自动装入 4 款初始粉条（开箱即用）
 *   已存在商品时跳过，绝不覆盖管理员在后台改过的数据
 * - 全程 try-catch，任何失败都不会抛出到小程序端
 *
 * 部署：微信开发者工具中右键本目录 → 上传并部署：云端安装依赖
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

// 需要初始化的集合及用途说明
const COLLECTIONS = [
  { name: 'ylh_products', desc: '商品库（展示用，价格不可被顾客修改）' },
  { name: 'ylh_orders', desc: '订单云端备份' },
  { name: 'ylh_pay_results', desc: '支付回调对账记录' },
  { name: 'ylh_promoters', desc: '达人/驿站推广码档案（分销归因）' },
  { name: 'ylh_commissions', desc: '佣金明细（一级直推，人工对账结算）' },
  { name: 'ylh_customers', desc: '客户档案（从订单自动汇总，按收货手机号唯一化）' },
  { name: 'ylh_tasks', desc: '经营待办任务（规则自动生成：补货/发货/唤醒/对账）' },
  { name: 'ylh_coupons', desc: '优惠券模板 + 用户领取记录' },
  { name: 'ylh_user_coupons', desc: '用户已领取的优惠券' },
  { name: 'ylh_activities', desc: '限时秒杀活动配置' },
  { name: 'ylh_activity_records', desc: '秒杀抢购记录' },
  { name: 'ylh_points', desc: '会员积分记录（消费得积分）' },
  { name: 'ylh_materials', desc: '营销素材中心（文案+图片）' }
];

// 初始商品种子（与 manageProducts 云函数、utils/data.js 保持一致）
const SEED_PRODUCTS = [
  {
    id: 'p1', name: '一级红薯粉条 · 家用装', spec: '200g / 袋',
    price: 1000, originalPrice: 1200, category: 'single', badge: '口碑爆款', sort: 0,
    tags: ['纯手工', '零食用胶', '久煮不烂'],
    brief: '北洛河沙地红薯，二十余道古法工序，颗颗晶莹剔透。',
    desc: '精选陕西渭南北洛河边沙质土壤孕育的高淀粉红薯，遵循四百余年传承古法，经清洗、粉碎、过滤、沉淀、打芡、漏丝、蒸煮、冷冻、晾晒等二十余道纯手工工序匠心制作。全程传统工艺、零食用胶，粉条晶莹剔透、筋道爽滑、久煮不烂。',
    weight: '200g', shelfLife: '18个月', storage: '阴凉干燥处存放',
    origin: '陕西 · 渭南 · 蒲城', tone: 'amber', image: '/images/product-200a.jpg'
  },
  {
    id: 'p2', name: '包子专用粉条', spec: '200g / 袋',
    price: 1000, originalPrice: 1200, category: 'single', badge: '馅料首选', sort: 1,
    tags: ['包子好用', '吸味入馅', '纯手工'],
    brief: '专为粉条豆腐包子等馅料设计，短段易包、吸味十足。',
    desc: '针对家庭制作粉条豆腐包子、饺子等馅料场景精选的专用粉条。温水泡软后切 1cm 短段，与豆腐、葱花拌馅，吸味入味、口感筋道。同样采用北洛河沙地红薯与二十余道纯手工古法工序，零食用胶，吃得放心。',
    weight: '200g', shelfLife: '18个月', storage: '阴凉干燥处存放',
    origin: '陕西 · 渭南 · 蒲城', tone: 'green', image: '/images/product-bag.jpg'
  },
  {
    id: 'p3', name: '一级红薯粉条 · 分享装', spec: '750g / 袋',
    price: 2700, originalPrice: 3000, category: 'family', badge: '家庭实惠', sort: 2,
    tags: ['家庭装', '酸辣粉', '炖菜皆宜'],
    brief: '一家人吃得过瘾，酸辣粉、炖菜、凉拌样样出彩。',
    desc: '750g 家庭分享装，适合日常三餐与亲友聚餐。无论是开胃酸辣粉、秋冬暖身的猪肉白菜炖粉条，还是清爽凉拌粉条，都能展现纯手工红薯粉条筋道爽滑、久煮不烂的地道口感。北洛河沙地红薯，二十余道古法工序，零食用胶。',
    weight: '750g', shelfLife: '18个月', storage: '阴凉干燥处存放',
    origin: '陕西 · 渭南 · 蒲城', tone: 'coral', image: '/images/product-750.jpg'
  },
  {
    id: 'p4', name: '一级红薯粉条 · 囤货装', spec: '2500g / 袋',
    price: 7000, originalPrice: 8000, category: 'bulk', badge: '超值囤货', sort: 3,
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

exports.main = async () => {
  const results = [];

  for (const item of COLLECTIONS) {
    try {
      await db.createCollection(item.name);
      results.push({ collection: item.name, status: 'created', desc: item.desc });
    } catch (e) {
      const msg = (e && (e.errMsg || e.message)) || '';
      // 集合已存在视为成功；其他错误如实记录但不抛出
      const exists = /exist|已存在|already/i.test(msg);
      results.push({
        collection: item.name,
        status: exists ? 'exists' : 'error',
        desc: item.desc,
        error: exists ? undefined : msg
      });
    }
  }

  // 写一条探针记录验证集合可写，再删除，保持集合干净
  let writeCheck = { ok: false };
  try {
    const probe = await db.collection('ylh_pay_results').add({
      data: { _probe: true, desc: '初始化探针，可删除', createdAt: db.serverDate() }
    });
    if (probe && probe._id) {
      await db.collection('ylh_pay_results').doc(probe._id).remove();
    }
    writeCheck = { ok: true };
  } catch (e) {
    writeCheck = { ok: false, error: (e && (e.errMsg || e.message)) || String(e) };
  }

  // 商品库为空时自动装入 4 款初始粉条；已有商品则跳过，绝不覆盖后台改动
  let seedResult = { skipped: true, created: 0, reason: '' };
  try {
    const countRes = await db.collection('ylh_products').count();
    const total = (countRes && countRes.total) || 0;
    if (total > 0) {
      seedResult = { skipped: true, created: 0, reason: '商品库已有 ' + total + ' 款，保留现有数据' };
    } else {
      let created = 0;
      for (const p of SEED_PRODUCTS) {
        const data = Object.assign({}, p, { createdAt: db.serverDate(), updatedAt: db.serverDate() });
        await db.collection('ylh_products').add({ data: data });
        created++;
      }
      seedResult = { skipped: false, created: created, reason: '首次初始化，自动装入 ' + created + ' 款商品' };
    }
  } catch (e) {
    seedResult = { skipped: true, created: 0, reason: '自动装货失败：' + ((e && (e.errMsg || e.message)) || String(e)) };
  }

  // 推广码档案为空时，种入默认驿站自提点（与 utils/data.js 的 STATIONS 同码）
  // 使「驿站自提 + 站点佣金」开箱即用；已有档案则跳过，绝不覆盖管理员录入的数据
  let promoterResult = { skipped: true, reason: '' };
  try {
    const pCount = await db.collection('ylh_promoters').count();
    if ((pCount && pCount.total) > 0) {
      promoterResult = { skipped: true, reason: '推广码档案已有 ' + pCount.total + ' 条，保留现有数据' };
    } else {
      await db.collection('ylh_promoters').add({
        data: {
          code: 'Y1001', type: 'station', name: '钰洛禾农业园自提点',
          phone: '15573277327',
          stationName: '钰洛禾农业园自提点',
          stationAddress: '陕西省渭南市蒲城县永丰镇 钰洛禾农业园',
          hours: '周一至周日 8:00-18:00',
          commissionRate: 500, status: 'active',
          createdAt: db.serverDate(), updatedAt: db.serverDate()
        }
      });
      promoterResult = { skipped: false, reason: '已种入默认驿站自提点 Y1001' };
    }
  } catch (e) {
    promoterResult = { skipped: true, reason: '种入推广码失败：' + ((e && (e.errMsg || e.message)) || String(e)) };
  }

  const allOk = results.every(function (r) { return r.status !== 'error'; }) && writeCheck.ok;
  return {
    success: allOk,
    env: cloud.DYNAMIC_CURRENT_ENV,
    collections: results,
    writeCheck: writeCheck,
    seed: seedResult,
    promoterSeed: promoterResult,
    tip: allOk
      ? '数据库已就绪；ylh_products 权限请在控制台设为「所有用户可读，仅创建者可写」'
      : '部分集合创建/写入未成功，请检查云开发环境权限'
  };
};
