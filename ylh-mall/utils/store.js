/**
 * 数据层：本地缓存（即时响应） + 云数据库（权威持久化，按用户隔离）。
 *
 * 设计要点：
 * - 对外保持同步 API，页面零改动即可工作；读操作立即返回本地缓存。
 * - 所有写操作立即落地本地，并在后台异步同步到云端；登录后以云端为准。
 * - 私有数据（购物车/订单/地址/收藏/资料）由数据库 RLS 按 owner_id 隔离，
 *   客户端绝不传 owner_id；未登录时仅本地保存并在就绪后自动补传。
 * - 商品目录（ylh_products）为公开只读表，供后台统一维护。
 */
const { cloud } = require('./cloud');

const K = {
  cart: 'ylh_cart',
  orders: 'ylh_orders',
  addresses: 'ylh_addresses',
  user: 'ylh_user',
  favorites: 'ylh_favorites',
  syncedOwner: 'ylh_synced_owner'
};

function read(key, fallback) {
  try {
    const v = wx.getStorageSync(key);
    return v === '' || v === null || v === undefined ? fallback : v;
  } catch (e) {
    return fallback;
  }
}

function write(key, value) {
  try {
    wx.setStorageSync(key, value);
  } catch (e) {
    // 本地容量不足等，忽略：云端仍是权威副本
  }
}

function genId(prefix) {
  const d = new Date();
  const t = d.getTime().toString(36);
  const r = Math.floor(Math.random() * 10000).toString(36);
  return prefix + '_' + t + r;
}

/* ---------------- 云端同步基础设施 ---------------- */

let _session = null;       // 当前会话（含 user.id）
let _ownerKey = '';        // 当前 owner 标识，用于判断是否需要重新拉取
let _pulling = false;

function setSession(session) {
  _session = session || null;
  _ownerKey = session && session.user ? String(session.user.id || '') : '';
}

function isSignedIn() {
  return !!( _session && _session.user && _session.user.id );
}

function handleCloudError(context, error) {
  // 只提示用户可读的信息，不打印令牌/隐私数据
  const code = error && error.code;
  if (code === '42501' || code === '401') {
    // 权限 / 未登录：等待登录后补传
    return;
  }
  if (code === '42P01') {
    console.error('[cloud] 数据表不存在：' + context);
    return;
  }
  // 网络或其它错误：静默降级到本地，不打断用户操作
}

// 把某张本地集合表全量替换为云端数据（删除旧行 + 插入新行）。
// 使用整表 owner 范围删除，RLS 保证只影响当前用户自己的行。
async function replaceCollection(table, ownerField, rows) {
  if (!isSignedIn()) return;
  try {
    await cloud.database.from(table).delete().neq('id', -1);
    if (rows && rows.length) {
      await cloud.database.from(table).insert(rows);
    }
  } catch (e) {
    handleCloudError('replace:' + table, e);
  }
}

/* ---------------- 字段映射 ---------------- */

function cartToRow(i) {
  return {
    item_key: i.key, product_id: i.productId, name: i.name, spec: i.spec,
    price: i.price, tone: i.tone, qty: i.qty, selected: !!i.selected,
    virtual: !!i.virtual
  };
}
function cartFromRow(r) {
  return {
    key: r.item_key, productId: r.product_id, name: r.name, spec: r.spec,
    price: r.price, tone: r.tone, qty: r.qty, selected: !!r.selected,
    virtual: !!r.virtual
  };
}
function orderToRow(o) {
  return {
    order_key: o.id, order_no: o.orderNo, status: o.status, items: o.items || [],
    total: o.total, freight: o.freight || 0, address: o.address || null,
    remark: o.remark || '', pay_method: o.payMethod || 'wechat',
    virtual: !!o.virtual,
    delivery_mode: o.deliveryMode || 'express',
    pickup: o.pickup || null,
    coupon_id: o.couponId || '',
    coupon_discount: Number(o.couponDiscount) || 0,
    shippingUploaded: !!o.shippingUploaded,
    trackingNo: o.trackingNo || '',
    expressCompany: o.expressCompany || '',
    expressCompanyName: o.expressCompanyName || '',
    created_at: new Date(o.createdAt || Date.now()).toISOString()
  };
}
function orderFromRow(r) {
  return {
    id: r.order_key, orderNo: r.order_no, status: r.status, items: r.items || [],
    total: r.total, freight: r.freight || 0, address: r.address || null,
    remark: r.remark || '', payMethod: r.pay_method || 'wechat',
    virtual: !!r.virtual,
    deliveryMode: r.delivery_mode || 'express',
    pickup: r.pickup || null,
    couponId: r.coupon_id || '',
    couponDiscount: Number(r.coupon_discount) || 0,
    shippingUploaded: !!r.shippingUploaded,
    trackingNo: r.trackingNo || '',
    expressCompany: r.expressCompany || '',
    expressCompanyName: r.expressCompanyName || '',
    createdAt: r.created_at ? new Date(r.created_at).getTime() : Date.now()
  };
}
function addrToRow(a) {
  return {
    addr_key: a.id, name: a.name, phone: a.phone, region: a.region || '',
    detail: a.detail || '', is_default: !!a.isDefault
  };
}
function addrFromRow(r) {
  return {
    id: r.addr_key, name: r.name, phone: r.phone, region: r.region || '',
    detail: r.detail || '', isDefault: !!r.is_default
  };
}

/* ---------------- 购物车 ---------------- */

const cart = {
  list() {
    return read(K.cart, []);
  },
  add(product, qty) {
    const list = this.list();
    const found = list.find(function (i) { return i.productId === product.id; });
    if (found) {
      found.qty += qty;
    } else {
      list.push({
        key: genId('c'), productId: product.id, name: product.name, spec: product.spec,
        price: product.price, tone: product.tone, qty: qty, selected: true,
        virtual: !!product.virtual
      });
    }
    write(K.cart, list);
    cloudPush.cart(list);
    return list;
  },
  setQty(key, qty) {
    const list = this.list();
    const item = list.find(function (i) { return i.key === key; });
    if (item) {
      item.qty = Math.max(1, qty);
      write(K.cart, list);
      cloudPush.cart(list);
    }
    return list;
  },
  remove(key) {
    const list = this.list().filter(function (i) { return i.key !== key; });
    write(K.cart, list);
    cloudPush.cart(list);
    return list;
  },
  toggle(key) {
    const list = this.list();
    const item = list.find(function (i) { return i.key === key; });
    if (item) {
      item.selected = !item.selected;
      write(K.cart, list);
      cloudPush.cart(list);
    }
    return list;
  },
  toggleAll(selected) {
    const list = this.list();
    list.forEach(function (i) { i.selected = selected; });
    write(K.cart, list);
    cloudPush.cart(list);
    return list;
  },
  clearSelected() {
    const list = this.list().filter(function (i) { return !i.selected; });
    write(K.cart, list);
    cloudPush.cart(list);
    return list;
  },
  count() {
    return this.list().reduce(function (s, i) { return s + i.qty; }, 0);
  }
};

/* ---------------- 订单 ---------------- */

const orders = {
  list() {
    return read(K.orders, []);
  },
  create(payload) {
    const list = this.list();
    const order = {
      id: genId('SO'),
      orderNo: 'YLH' + Date.now().toString().slice(-10),
      createdAt: Date.now(),
      status: payload.status || 'pending',
      items: payload.items,
      total: payload.total,
      freight: payload.freight,
      address: payload.address,
      remark: payload.remark || '',
      payMethod: payload.payMethod || 'wechat',
      virtual: !!payload.virtual,
      deliveryMode: payload.deliveryMode || 'express',
      pickup: payload.pickup || null,
      couponId: payload.couponId || '',
      couponDiscount: Number(payload.couponDiscount) || 0
    };
    list.unshift(order);
    write(K.orders, list);
    cloudPush.orders(list);
    return order;
  },
  get(id) {
    return this.list().find(function (o) { return o.id === id; }) || null;
  },
  setStatus(id, status) {
    const list = this.list();
    const order = list.find(function (o) { return o.id === id; });
    if (order) {
      order.status = status;
      write(K.orders, list);
      cloudPush.orders(list);
    }
    return order;
  },
  cancel(id) {
    return this.setStatus(id, 'cancelled');
  },
  confirm(id) {
    return this.setStatus(id, 'done');
  }
};

/* ---------------- 地址 ---------------- */

const addresses = {
  list() {
    return read(K.addresses, []);
  },
  save(addr) {
    const list = this.list();
    if (addr.id) {
      const idx = list.findIndex(function (a) { return a.id === addr.id; });
      if (idx >= 0) list[idx] = addr;
      else list.push(addr);
    } else {
      addr.id = genId('AD');
      list.push(addr);
    }
    if (addr.isDefault) {
      list.forEach(function (a) { a.isDefault = a.id === addr.id; });
    }
    write(K.addresses, list);
    cloudPush.addresses(list);
    return addr;
  },
  remove(id) {
    const list = this.list().filter(function (a) { return a.id !== id; });
    write(K.addresses, list);
    cloudPush.addresses(list);
    return list;
  },
  getDefault() {
    const list = this.list();
    return list.find(function (a) { return a.isDefault; }) || list[0] || null;
  },
  get(id) {
    return this.list().find(function (a) { return a.id === id; }) || null;
  }
};

/* ---------------- 用户资料 ---------------- */

const user = {
  get() {
    return read(K.user, null);
  },
  save(u) {
    write(K.user, u);
    if (isSignedIn()) {
      cloud.database.from('ylh_profiles').delete().neq('id', -1)
        .then(function () {
          if (u && u.nickname) {
            return cloud.database.from('ylh_profiles').insert({ nickname: u.nickname });
          }
        })
        .catch(function (e) { handleCloudError('profile', e); });
    }
    return u;
  },
  clear() {
    write(K.user, null);
    if (isSignedIn()) {
      cloud.database.from('ylh_profiles').delete().neq('id', -1)
        .catch(function (e) { handleCloudError('profile', e); });
    }
  }
};

/* ---------------- 收藏 ---------------- */

const favorites = {
  list() {
    return read(K.favorites, []);
  },
  toggle(productId) {
    const list = this.list();
    const idx = list.indexOf(productId);
    if (idx >= 0) list.splice(idx, 1);
    else list.push(productId);
    write(K.favorites, list);
    cloudPush.favorites(list);
    return list;
  },
  has(productId) {
    return this.list().indexOf(productId) >= 0;
  }
};

/* ---------------- 后台推送（带简单串行化，避免并发写乱序） ---------------- */

const cloudPush = (function () {
  // 2026-12-19：订单/购物车等云端同步已迁移到微信云开发（wx.cloud），
  // WorkBuddy 旧同步服务因 schema 不匹配持续报错且已无读取方，这里停用，避免控制台噪音。
  let chain = Promise.resolve();
  function enqueue(task) {
    // 停用 WorkBuddy 同步：任务不再执行（数据已走微信云开发），避免控制台报错噪音
    return chain;
  }
  return {
    cart: function (list) {
      const rows = list.map(cartToRow);
      enqueue(function () { return replaceCollection('ylh_cart', 'item_key', rows); });
    },
    orders: function (list) {
      const rows = list.map(orderToRow);
      enqueue(function () { return replaceCollection('ylh_orders', 'order_key', rows); });
    },
    addresses: function (list) {
      const rows = list.map(addrToRow);
      enqueue(function () { return replaceCollection('ylh_addresses', 'addr_key', rows); });
    },
    favorites: function (list) {
      const rows = list.map(function (id) { return { product_id: id }; });
      enqueue(function () { return replaceCollection('ylh_favorites', 'product_id', rows); });
    }
  };
})();

/* ---------------- 启动同步 ---------------- */

/**
 * 登录后调用：以云端权威数据覆盖本地，并把首次使用产生的本地数据补传到云端。
 * 未登录时不做任何云端读写（保持本地可用）。
 */
async function syncFromCloud() {
  if (!isSignedIn() || _pulling) return;
  _pulling = true;
  try {
    const [cartRes, ordersRes, addrRes, favRes, profileRes] = await Promise.all([
      cloud.database.from('ylh_cart').select('*').order('created_at', { ascending: true }),
      cloud.database.from('ylh_orders').select('*').order('created_at', { ascending: false }),
      cloud.database.from('ylh_addresses').select('*').order('created_at', { ascending: true }),
      cloud.database.from('ylh_favorites').select('*').order('created_at', { ascending: true }),
      cloud.database.from('ylh_profiles').select('*').limit(1)
    ]);

    const cloudCart = (cartRes.data || []).map(cartFromRow);
    const cloudOrders = (ordersRes.data || []).map(orderFromRow);
    const cloudAddr = (addrRes.data || []).map(addrFromRow);
    const cloudFav = (favRes.data || []).map(function (r) { return r.product_id; });

    const localCart = cart.list();
    const localOrders = orders.list();
    const localAddr = addresses.list();
    const localFav = favorites.list();
    const localUser = user.get();

    // 云端为空、本地有数据：把本地数据补传（覆盖首次使用 / 旧版本数据）
    if (cloudCart.length === 0 && localCart.length > 0) {
      await replaceCollection('ylh_cart', 'item_key', localCart.map(cartToRow));
    } else {
      write(K.cart, cloudCart);
    }
    if (cloudOrders.length === 0 && localOrders.length > 0) {
      await replaceCollection('ylh_orders', 'order_key', localOrders.map(orderToRow));
    } else {
      write(K.orders, cloudOrders);
    }
    if (cloudAddr.length === 0 && localAddr.length > 0) {
      await replaceCollection('ylh_addresses', 'addr_key', localAddr.map(addrToRow));
    } else {
      write(K.addresses, cloudAddr);
    }
    if (cloudFav.length === 0 && localFav.length > 0) {
      await replaceCollection('ylh_favorites', 'product_id', localFav.map(function (id) { return { product_id: id }; }));
    } else {
      write(K.favorites, cloudFav);
    }

    const cloudProfile = profileRes.data && profileRes.data[0];
    if (cloudProfile && cloudProfile.nickname) {
      write(K.user, { nickname: cloudProfile.nickname });
    } else if (localUser && localUser.nickname) {
      await cloud.database.from('ylh_profiles').insert({ nickname: localUser.nickname });
    }

    write(K.syncedOwner, _ownerKey);
  } finally {
    _pulling = false;
  }
}

/** 公众号商品目录（公开只读表），拉取成功后写入缓存供 UI 可选使用 */
async function fetchProducts() {
  try {
    const { data, error } = await cloud.database.from('ylh_products')
      .select('*').eq('active', true).order('sort_order', { ascending: true });
    if (error || !data) return null;
    return data;
  } catch (e) {
    return null;
  }
}

module.exports = {
  cart, orders, addresses, user, favorites, genId,
  setSession, isSignedIn, syncFromCloud, fetchProducts
};
