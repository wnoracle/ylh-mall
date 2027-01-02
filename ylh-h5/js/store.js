/* 钰洛禾商城 - 本地存储数据层（localStorage，保持与原小程序同步 API 一致） */
(function (global) {
  'use strict';

  var K = {
    cart: 'ylh_cart', orders: 'ylh_orders', addresses: 'ylh_addresses',
    user: 'ylh_user', favorites: 'ylh_favorites',
    promoter: 'ylh_promoter', promoterBind: 'ylh_promoter_bind'
  };

  function read(key, fallback) {
    try {
      var raw = global.localStorage.getItem(key);
      if (raw === null || raw === undefined || raw === '') return fallback;
      return JSON.parse(raw);
    } catch (e) { return fallback; }
  }
  function write(key, value) {
    try { global.localStorage.setItem(key, JSON.stringify(value)); }
    catch (e) { console.warn('[store] write failed', key, e); }
  }
  function genId(prefix) {
    var d = new Date();
    var t = d.getTime().toString(36);
    var r = Math.floor(Math.random() * 10000).toString(36);
    return prefix + '_' + t + r;
  }

  var cart = {
    list: function () { return read(K.cart, []); },
    add: function (product, qty) {
      var list = this.list();
      var found = list.find(function (i) { return i.productId === product.id; });
      if (found) found.qty += qty;
      else list.push({
        key: genId('c'), productId: product.id, name: product.name, spec: product.spec,
        price: product.price, tone: product.tone, qty: qty, selected: true
      });
      write(K.cart, list); return list;
    },
    setQty: function (key, qty) {
      var list = this.list();
      var item = list.find(function (i) { return i.key === key; });
      if (item) { item.qty = Math.max(1, qty); write(K.cart, list); }
      return list;
    },
    remove: function (key) {
      var list = this.list().filter(function (i) { return i.key !== key; });
      write(K.cart, list); return list;
    },
    toggle: function (key) {
      var list = this.list();
      var item = list.find(function (i) { return i.key === key; });
      if (item) { item.selected = !item.selected; write(K.cart, list); }
      return list;
    },
    toggleAll: function (selected) {
      var list = this.list();
      list.forEach(function (i) { i.selected = selected; });
      write(K.cart, list); return list;
    },
    clearSelected: function () {
      var list = this.list().filter(function (i) { return !i.selected; });
      write(K.cart, list); return list;
    },
    count: function () {
      return this.list().reduce(function (s, i) { return s + i.qty; }, 0);
    }
  };

  var orders = {
    list: function () { return read(K.orders, []); },
    create: function (payload) {
      var list = this.list();
      var order = {
        id: genId('SO'), orderNo: payload.orderNo || ('YLH' + Date.now().toString().slice(-10)),
        createdAt: Date.now(), status: payload.status || 'pending', items: payload.items,
        total: payload.total, freight: payload.freight, address: payload.address,
        remark: payload.remark || '', payMethod: payload.payMethod || 'wechat',
        deliveryMode: payload.deliveryMode || 'express',
        promoterCode: payload.promoterCode || '',
        pickup: payload.pickup || null,
        server: !!payload.server,
        codeUrl: payload.codeUrl || ''
      };
      list.unshift(order); write(K.orders, list); return order;
    },
    get: function (id) {
      return this.list().find(function (o) { return o.id === id; }) || null;
    },
    setStatus: function (id, status) {
      var list = this.list();
      var order = list.find(function (o) { return o.id === id; });
      if (order) { order.status = status; write(K.orders, list); }
      return order;
    },
    cancel: function (id) { return this.setStatus(id, 'cancelled'); },
    confirm: function (id) { return this.setStatus(id, 'done'); }
  };

  var addresses = {
    list: function () { return read(K.addresses, []); },
    save: function (addr) {
      var list = this.list();
      if (addr.id) {
        var idx = list.findIndex(function (a) { return a.id === addr.id; });
        if (idx >= 0) list[idx] = addr; else list.push(addr);
      } else { addr.id = genId('AD'); list.push(addr); }
      if (addr.isDefault) {
        list.forEach(function (a) { a.isDefault = (a.id === addr.id); });
      }
      write(K.addresses, list); return addr;
    },
    remove: function (id) {
      var list = this.list().filter(function (a) { return a.id !== id; });
      write(K.addresses, list); return list;
    },
    getDefault: function () {
      var list = this.list();
      return list.find(function (a) { return a.isDefault; }) || list[0] || null;
    },
    get: function (id) {
      return this.list().find(function (a) { return a.id === id; }) || null;
    }
  };

  var user = {
    get: function () { return read(K.user, null); },
    save: function (u) { write(K.user, u); return u; },
    clear: function () { write(K.user, null); }
  };

  var favorites = {
    list: function () { return read(K.favorites, []); },
    toggle: function (productId) {
      var list = this.list();
      var idx = list.indexOf(productId);
      if (idx >= 0) list.splice(idx, 1); else list.push(productId);
      write(K.favorites, list); return list;
    },
    has: function (productId) { return this.list().indexOf(productId) >= 0; }
  };

  /* ---------------- 推广归因（达人/驿站一级直推） ----------------
     链路：分享链接 ?p=CODE 进入 → 归因 30 天 → 下单带 promoterCode
     → 云端订单记佣金明细 → 公司人工对账结算（与小程序同口径） */
  var VALID_DAYS = 30;
  var promoter = {
    get: function () {
      var raw = read(K.promoter, null);
      if (!raw || !raw.code) return null;
      if (raw.at && (Date.now() - raw.at) > VALID_DAYS * 24 * 3600 * 1000) {
        try { global.localStorage.removeItem(K.promoter); } catch (e) {}
        return null;
      }
      return raw;
    },
    save: function (code) {
      var c = String(code || '').trim().toUpperCase();
      if (!/^Y[0-9A-Z]{3,7}$/.test(c)) return false;
      write(K.promoter, { code: c, at: Date.now() });
      return true;
    },
    orderCode: function () {
      var p = this.get();
      return p && p.code ? p.code : '';
    },
    /* 推广中心：保存云端签发会话（本地仅作展示缓存，身份以云端为准） */
    bindSelf: function (data) {
      var c = String(data && data.code || '').trim().toUpperCase();
      if (!/^Y[0-9A-Z]{3,7}$/.test(c)) return false;
      if (!data.token) return false;
      write(K.promoterBind, {
        code: c, token: data.token, profile: data.profile || null,
        expiresAt: data.expiresAt || 0, at: Date.now()
      });
      return true;
    },
    getSelf: function () {
      var s = read(K.promoterBind, null);
      if (!s || !s.token || !s.code) return null;
      if (s.expiresAt && Number(s.expiresAt) <= Date.now()) {
        write(K.promoterBind, null);
        return null;
      }
      return s;
    },
    unbindSelf: function () { write(K.promoterBind, null); },
    shareCode: function () {
      var self = this.getSelf();
      if (self && self.code) return self.code;
      var p = this.get();
      return p && p.code ? p.code : '';
    }
  };

  global.YLH_STORE = {
    cart: cart, orders: orders, addresses: addresses, user: user,
    favorites: favorites, promoter: promoter, genId: genId
  };
})(window);
