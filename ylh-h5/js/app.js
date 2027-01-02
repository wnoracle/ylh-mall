/* ============================================================
   钰洛禾商城 H5 · 应用主逻辑
   路由 / UI 浮层 / 页面渲染 / 事件委托
   ============================================================ */
(function (global) {
  'use strict';

  var D = global.YLH_DATA;
  var S = global.YLH_STORE;
  var fp = D.formatPrice;
  var PRODUCTS = D.PRODUCTS, RECIPES = D.RECIPES, CATEGORIES = D.CATEGORIES, STATIONS = D.STATIONS;
  var PAY = global.YLH_PAY || { isConfigured: function () { return false; } };

  var $ = function (id) { return document.getElementById(id); };
  var viewport = $('viewport');
  var navbar = $('navbar');
  var navBack = $('navBack');
  var navTitle = $('navTitle');
  var navRight = $('navRight');
  var tabbar = $('tabbar');
  var cartBadge = $('cartBadge');

  var TAB_PAGES = { home: 1, category: 1, cart: 1, mine: 1 };
  var TAB_TITLE = { home: '钰洛禾农业园', category: '商品分类', cart: '购物车', mine: '我的' };
  var stack = [];            // 导航历史栈 [{path, params, title}]
  var current = null;
  var pageState = {};        // 各页面临时状态

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------------- UI 浮层 ---------------- */
  var toastTimer = null;
  function toast(msg) {
    var el = $('toast');
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 1800);
  }
  function loading(on) { $('loading').hidden = !on; }

  var modalResolve = null;
  function showModal(opt) {
    $('modalTitle').textContent = opt.title || '';
    $('modalContent').textContent = opt.content || '';
    $('modalContent').style.display = opt.content ? '' : 'none';
    var iw = $('modalInputWrap');
    iw.hidden = !opt.input;
    if (opt.input) {
      $('modalInput').value = opt.input.value || '';
      $('modalInput').placeholder = opt.input.placeholder || '';
    }
    var acts = $('modalActions');
    acts.innerHTML = '';
    (opt.buttons || [{ text: '确定', primary: true }]).forEach(function (b, i) {
      var btn = document.createElement('button');
      btn.className = 'modal-btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : '');
      btn.textContent = b.text;
      btn.addEventListener('click', function () {
        hideModal();
        var val = opt.input ? $('modalInput').value : undefined;
        if (b.onClick) b.onClick(val);
        if (modalResolve) { var r = modalResolve; modalResolve = null; r(b.resolve !== undefined ? b.resolve : val); }
      });
      acts.appendChild(btn);
    });
    $('modal').hidden = false;
    if (opt.input) setTimeout(function () { $('modalInput').focus(); }, 50);
  }
  function hideModal() { $('modal').hidden = true; }
  function confirm(title, content, danger) {
    return new Promise(function (resolve) {
      showModal({
        title: title, content: content,
        buttons: [
          { text: '取消', resolve: false },
          { text: '确定', primary: !danger, danger: !!danger, resolve: true }
        ]
      });
      modalResolve = resolve;
    });
  }
  function prompt(title, content, value, placeholder) {
    return new Promise(function (resolve) {
      showModal({
        title: title, content: content, input: { value: value, placeholder: placeholder },
        buttons: [{ text: '取消', resolve: null }, { text: '保存', primary: true }]
      });
      modalResolve = resolve;
    });
  }
  function actionSheet(items) {
    return new Promise(function (resolve) {
      var box = $('sheetBox');
      box.innerHTML = '<div class="sheet-title">请选择</div>';
      items.forEach(function (it, i) {
        var d = document.createElement('div');
        d.className = 'sheet-item'; d.textContent = it;
        d.addEventListener('click', function () { $('sheet').hidden = true; resolve(i); });
        box.appendChild(d);
      });
      var c = document.createElement('div');
      c.className = 'sheet-cancel'; c.textContent = '取消';
      c.addEventListener('click', function () { $('sheet').hidden = true; resolve(-1); });
      box.appendChild(c);
      $('sheet').hidden = false;
    });
  }
  function previewImage(src) {
    $('lightboxImg').src = src;
    $('lightbox').hidden = false;
  }

  /* ---------------- 购物车角标 ---------------- */
  function refreshCartBadge() {
    var n = S.cart.count();
    cartBadge.textContent = n > 99 ? '99+' : String(n);
    cartBadge.hidden = n === 0;
  }

  /* ---------------- 导航 / 路由 ---------------- */
  function parseHash() {
    var h = (location.hash || '').replace(/^#\/?/, '');
    if (!h) return { path: 'home', params: {} };
    var parts = h.split('?');
    var params = {};
    if (parts[1]) {
      parts[1].split('&').forEach(function (kv) {
        var p = kv.split('=');
        try { params[p[0]] = decodeURIComponent(p[1] || ''); } catch (e) { params[p[0]] = p[1] || ''; }
      });
    }
    return { path: parts[0] || 'home', params: params };
  }
  function buildHash(path, params) {
    var q = Object.keys(params || {}).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
    }).join('&');
    return '#/' + path + (q ? '?' + q : '');
  }
  var PAGES = {}; // 页面渲染器，后文注册

  function navigate(path, params, mode) {
    params = params || {};
    var title = PAGES[path] ? (PAGES[path].title || TAB_TITLE[path] || '钰洛禾农业园') : '钰洛禾农业园';
    if (typeof title === 'function') title = title(params);
    if (mode === 'tab') {
      stack = [{ path: path, params: params, title: title }];
    } else if (mode === 'replace') {
      if (stack.length) stack[stack.length - 1] = { path: path, params: params, title: title };
      else stack = [{ path: path, params: params, title: title }];
    } else {
      stack.push({ path: path, params: params, title: title });
    }
    current = stack[stack.length - 1];
    history.replaceState(null, '', buildHash(path, params));
    render();
  }
  function goBack() {
    if (stack.length > 1) { stack.pop(); current = stack[stack.length - 1]; }
    else { stack = [{ path: 'home', params: {}, title: TAB_TITLE.home }]; current = stack[0]; }
    history.replaceState(null, '', buildHash(current.path, current.params));
    render();
  }
  function switchTab(tab) {
    if (current && current.path === tab) { viewport.scrollTop = 0; return; }
    navigate(tab, {}, 'tab');
  }

  function render() {
    var path = current.path;
    var isTab = !!TAB_PAGES[path];
    navBack.classList.toggle('show', !isTab);
    tabbar.style.display = isTab ? '' : 'none';
    viewport.style.paddingBottom = isTab ? '62px' : (path === 'detail' || path === 'cart' || path === 'checkout' ? '64px' : '20px');
    navTitle.textContent = current.title;
    document.title = current.title + ' · 钰洛禾农业园';
    var renderer = PAGES[path] || PAGES.home;
    viewport.innerHTML = renderer.render(current.params);
    viewport.scrollTop = 0;
    if (renderer.after) renderer.after(current.params);
    document.querySelectorAll('.tab-item').forEach(function (el) {
      el.classList.toggle('active', el.getAttribute('data-tab') === path);
    });
    refreshCartBadge();
  }

  /* 扫码支付轮询：每 3 秒查一次云端订单，支付成功即改写本地状态并刷新页面 */
  var payPolling = {};
  function stopPoll(orderId) {
    if (payPolling[orderId]) { clearInterval(payPolling[orderId]); delete payPolling[orderId]; }
  }
  function pollPay(orderId) {
    if (payPolling[orderId]) return;
    var tries = 0;
    payPolling[orderId] = setInterval(function () {
      tries += 1;
      var o = S.orders.get(orderId);
      if (!o || o.status !== 'unpaid') { stopPoll(orderId); return; }
      if (tries > 200) { stopPoll(orderId); return; }
      PAY.queryOrder(o.orderNo).then(function (r) {
        if (r && r.status === 'paid') {
          S.orders.setStatus(orderId, 'pending');
          stopPoll(orderId);
          toast('支付成功，商家将尽快发货');
          render();
        }
      }).catch(function () {});
    }, 3000);
  }

  // 全局点击委托
  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-action]');
    if (!el) return;
    var act = el.getAttribute('data-action');
    var id = el.getAttribute('data-id');
    var key = el.getAttribute('data-key');
    var val = el.getAttribute('data-value');
    handleAction(act, { el: el, id: id, key: key, value: val, event: e });
  });
  // 全局输入委托
  document.addEventListener('input', function (e) {
    var el = e.target;
    if (el.id === 'remarkInput') { pageState.remark = el.value; return; }
    var field = el.getAttribute('data-field');
    if (field && pageState.addrForm) { pageState.addrForm[field] = el.value; }
  });
  document.addEventListener('change', function (e) {
    if (e.target.id === 'defaultSwitch') {
      if (pageState.addrForm) pageState.addrForm.isDefault = e.target.checked;
    }
  });

  function handleAction(act, ctx) {
    var id = ctx.id, key = ctx.key;
    switch (act) {
      /* --- 通用导航 --- */
      case 'back': goBack(); break;
      case 'tab': switchTab(ctx.el.getAttribute('data-tab')); break;
      case 'goCategory': switchTab('category'); break;
      case 'goHome': case 'goShop': switchTab('home'); break;
      case 'goCart': switchTab('cart'); break;
      case 'goMine': switchTab('mine'); break;
      case 'goRecipes': navigate('recipes'); break;
      case 'goAbout': navigate('about'); break;
      case 'goOrders': navigate('order-list'); break;
      case 'goAddress': navigate('address'); break;
      case 'detail': navigate('detail', { id: id }); break;
      case 'recipeDetail': navigate('recipe-detail', { id: id }); break;
      case 'orderDetail': navigate('order-detail', { id: id }); break;
      case 'orderTab': navigate('order-list', { status: ctx.value }); break;

      /* --- 配送方式 / 自提点 --- */
      case 'setDelivery': {
        if (ctx.value === pageState.deliveryMode) return;
        pageState.deliveryMode = ctx.value;
        render();
        break;
      }
      case 'pickStation': {
        var list = pageState.stations && pageState.stations.length ? pageState.stations : STATIONS.filter(function (s) { return s.status === 'active'; });
        if (!list.length) { toast('暂无可选自提点'); return; }
        actionSheet(list.map(function (s) { return s.name + '（' + s.address + '）'; })).then(function (i) {
          if (i >= 0) { pageState.station = list[i]; render(); }
        });
        break;
      }
      case 'confirmPaid': {
        // 待支付订单：订单服务查单确认支付结果（不虚假标记）
        var o = S.orders.get(id);
        if (!o) return;
        if (!PAY.isConfigured()) { toast('支付确认通道未配置，请联系客服核实'); return; }
        loading(true);
        PAY.queryOrder(o.orderNo).then(function (r) {
          loading(false);
          if (r.status === 'paid') { S.orders.setStatus(id, 'pending'); toast('支付已确认，等待发货'); }
          else if (r.status === 'failed') { toast('支付未完成，订单可继续支付或取消'); }
          else { toast('未查到支付结果，请稍后再试'); }
          render();
        }).catch(function () { loading(false); toast('查询失败，请稍后再试'); });
        break;
      }

      /* --- 分享 / 推广 --- */
      case 'shareProduct': {
        var pd = PRODUCTS.find(function (x) { return x.id === current.params.id; });
        if (!pd) return;
        var code = S.promoter.shareCode();
        var url = location.origin + location.pathname + '#/detail?id=' + pd.id + (code ? '&p=' + code : '');
        copyText(url).then(function (okc) {
          if (okc) toast('链接已复制，粘贴给好友即算你的推广');
          else toast('复制失败，长按地址栏手动复制');
        });
        break;
      }
      case 'goPromo': navigate('promo'); break;
      case 'goScreen': {
        var sc = (S.promoter.getSelf() || {}).code || '';
        navigate('screen', { code: sc });
        break;
      }
      case 'promoLogin': {
        var codeEl = $('promoCodeInput');
        var passEl = $('promoPassInput');
        var c = (codeEl ? codeEl.value : '').trim().toUpperCase();
        var p = (passEl ? passEl.value : '').trim();
        if (!/^Y[0-9A-Z]{3,7}$/.test(c)) { toast('推广码格式不正确'); return; }
        if (!p) { toast('请输入 H5 访问口令'); return; }
        loading(true);
        PAY.promoterLogin(c, p).then(function (r) {
          loading(false);
          S.promoter.bindSelf({
            code: r.profile ? r.profile.code : c,
            token: r.token, profile: r.profile, expiresAt: r.expiresAt
          });
          toast('登录成功');
          render();
        }).catch(function (err) {
          loading(false);
          toast((err && err.message) || '登录失败，请检查推广码与口令');
        });
        break;
      }
      case 'promoUnbind': {
        confirm('退出登录', '退出后需重新输入推广码和访问口令才能查看佣金。').then(function (ok) {
          if (!ok) return;
          var cur = S.promoter.getSelf();
          S.promoter.unbindSelf();
          if (cur && cur.token && PAY.isConfigured()) {
            PAY.promoterLogout(cur.token).catch(function () {});
          }
          render();
        });
        break;
      }
      case 'promoCopy': {
        var sc = S.promoter.shareCode();
        var u = location.origin + location.pathname + '#/home' + (sc ? '?p=' + sc : '');
        copyText(u).then(function (okc) {
          if (okc) toast('推广链接已复制，发给好友下单即计佣金');
        });
        break;
      }

      /* --- 首页快捷 --- */
      case 'addCartQuick': {
        var p = PRODUCTS.find(function (x) { return x.id === id; });
        if (p) { S.cart.add(p, 1); refreshCartBadge(); toast('已加入购物车'); }
        break;
      }
      case 'goBuy': switchTab('category'); break;

      /* --- 商品详情 --- */
      case 'incQty': pageState.detailQty = (pageState.detailQty || 1) + 1; updateDetailQty(); break;
      case 'decQty': if ((pageState.detailQty || 1) > 1) { pageState.detailQty--; updateDetailQty(); } break;
      case 'addToCart': {
        var pd = PRODUCTS.find(function (x) { return x.id === current.params.id; });
        if (pd) { S.cart.add(pd, pageState.detailQty || 1); refreshCartBadge(); toast('已加入购物车'); }
        break;
      }
      case 'buyNow': {
        var pb = PRODUCTS.find(function (x) { return x.id === current.params.id; });
        if (pb) {
          S.cart.clearSelected(); S.cart.add(pb, pageState.detailQty || 1);
          refreshCartBadge(); navigate('checkout', { mode: 'buynow' });
        }
        break;
      }
      case 'toggleFav': {
        var list = S.favorites.toggle(id);
        var favEl = ctx.el;
        var on = list.indexOf(id) >= 0;
        favEl.textContent = on ? '♥' : '♡';
        favEl.classList.toggle('faved', on);
        toast(on ? '已收藏' : '已取消收藏');
        break;
      }

      /* --- 购物车 --- */
      case 'cartToggle': S.cart.toggle(key); render(); break;
      case 'cartToggleAll': {
        var items = S.cart.list();
        var all = items.length > 0 && items.every(function (i) { return i.selected; });
        S.cart.toggleAll(!all); render(); break;
      }
      case 'cartQty': {
        var item = S.cart.list().find(function (i) { return i.key === key; });
        if (item) { S.cart.setQty(key, ctx.value === 'inc' ? item.qty + 1 : item.qty - 1); render(); }
        break;
      }
      case 'cartRemove': {
        confirm('移除商品', '确定要移除这件商品吗？', true).then(function (ok) {
          if (ok) { S.cart.remove(key); render(); refreshCartBadge(); }
        });
        break;
      }
      case 'checkout': {
        var sel = S.cart.list().filter(function (i) { return i.selected; });
        if (!sel.length) { toast('请先选择商品'); return; }
        navigate('checkout');
        break;
      }

      /* --- 结算 --- */
      case 'chooseAddress': navigate('address', { from: 'checkout' }); break;
      case 'setPay': {
        pageState.payMethod = ctx.value;
        document.querySelectorAll('.pay-check').forEach(function (c) {
          c.classList.toggle('checked', c.getAttribute('data-value') === ctx.value);
        });
        break;
      }
      case 'submitOrder': submitOrder(); break;

      /* --- 地址 --- */
      case 'selectAddr': {
        if (current.params.from === 'checkout') {
          var addr = S.addresses.get(id);
          if (addr) { pageState.checkoutAddress = addr; goBack(); }
        }
        break;
      }
      case 'editAddr': navigate('address-edit', { id: id }); break;
      case 'addAddr': navigate('address-edit'); break;
      case 'saveAddr': saveAddr(); break;
      case 'removeAddr': {
        confirm('删除地址', '确定删除该收货地址吗？', true).then(function (ok) {
          if (ok) { S.addresses.remove(current.params.id); toast('已删除'); goBack(); }
        });
        break;
      }

      /* --- 订单 --- */
      case 'cancelOrder': {
        confirm('取消订单', '确定要取消这笔订单吗？', true).then(function (ok) {
          if (ok) { S.orders.cancel(id); toast('订单已取消'); render(); }
        });
        break;
      }
      case 'confirmOrder': {
        confirm('确认收货', '确认已收到商品吗？').then(function (ok) {
          if (ok) { S.orders.confirm(id); toast('已确认收货'); render(); }
        });
        break;
      }

      /* --- 我的 --- */
      case 'userTap': userTap(); break;
      case 'editNickname': {
        var u = S.user.get() || {};
        prompt('设置昵称', '', u.nickname || '', '如：张先生').then(function (v) {
          if (v && v.trim()) { S.user.save({ nickname: v.trim() }); toast('已保存'); render(); }
        });
        break;
      }
      case 'doLogout': {
        confirm('退出登录', '退出后本机订单与地址仅保存在本地。').then(function (ok) {
          if (ok) { pageState.signedIn = false; S.user.clear(); toast('已退出登录'); render(); }
        });
        break;
      }
      case 'goFavorites': {
        var n = S.favorites.list().length;
        switchTab('category');
        setTimeout(function () { toast('收藏商品共 ' + n + ' 件'); }, 100);
        break;
      }

      /* --- 其它 --- */
      case 'callPhone': location.href = 'tel:15573277327'; break;
      case 'preview': previewImage(ctx.value); break;
      case 'closeLightbox': $('lightbox').hidden = true; break;
    }
  }

  function updateDetailQty() {
    var el = $('detailQtyNum');
    if (el) el.textContent = pageState.detailQty || 1;
  }

  function submitOrder() {
    var pickup = pageState.deliveryMode === 'pickup';
    if (pickup && !pageState.station) { toast('请先选择自提点'); return; }
    var addr = pageState.checkoutAddress || S.addresses.getDefault();
    if (!pickup && !addr) { toast('请先添加收货地址'); return; }
    if (pageState.submitting) return;
    pageState.submitting = true;
    loading(true);
    var items = S.cart.list().filter(function (i) { return i.selected; });
    var goods = items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
    var freight = pickup ? 0 : (goods >= 9900 ? 0 : (items.length ? 800 : 0));
    var payMethod = pageState.payMethod || 'wechat';
    var station = pageState.station;
    var promoterCode = S.promoter.orderCode();
    var orderNo = 'YLH' + Date.now().toString().slice(-10);
    // 自提订单把自提点写进地址位，订单详情沿用同一展示结构
    var orderAddress = pickup
      ? { name: station.name, phone: station.phone || '', region: station.address || '', detail: '驿站自提（' + station.name + '）' }
      : addr;

    function finishLocal(order, msg, thenPay) {
      S.cart.clearSelected(); refreshCartBadge();
      pageState.checkoutAddress = null; pageState.remark = '';
      pageState.submitting = false; loading(false);
      toast(msg);
      setTimeout(function () {
        navigate('order-detail', { id: order.id }, 'replace');
        if (thenPay) setTimeout(function () { location.href = thenPay; }, 700);
      }, 600);
    }

    // 微信支付且已接订单服务：服务端验价建单，返回二维码内容（微信 Native 扫码支付）
    if (payMethod === 'wechat' && PAY.isConfigured()) {
      PAY.createNative({
        orderNo: orderNo,
        items: items.map(function (i) { return { id: i.productId, qty: i.qty }; }),
        deliveryMode: pickup ? 'pickup' : 'express',
        pickup: pickup ? { code: station.code, name: station.name } : null,
        promoterCode: promoterCode,
        address: pickup ? null : addr,
        remark: pageState.remark || '',
        payMethod: 'wechat'
      }).then(function (r) {
        var order = S.orders.create({
          orderNo: r.orderNo || orderNo,
          items: (r.items || items).map(function (i) {
            return { name: i.name, spec: i.spec, price: i.price, qty: i.qty, tone: i.tone || 'amber' };
          }),
          total: typeof r.total === 'number' ? r.total : goods + freight,
          freight: typeof r.freight === 'number' ? r.freight : freight,
          address: orderAddress, remark: pageState.remark || '', payMethod: 'wechat',
          status: r.codeUrl ? 'unpaid' : 'pending',
          codeUrl: r.codeUrl || '',
          deliveryMode: pickup ? 'pickup' : 'express',
          promoterCode: promoterCode, pickup: pickup ? { code: station.code, name: station.name } : null,
          server: true
        });
        if (r.codeUrl) finishLocal(order, '订单已创建，请扫码支付');
        else finishLocal(order, '下单成功，客服将联系您确认收款');
      }).catch(function () {
        // 订单服务异常：降级本地下单，如实提示（不虚假宣称支付成功）
        var order = S.orders.create({
          items: items.map(function (i) { return { name: i.name, spec: i.spec, price: i.price, qty: i.qty, tone: i.tone }; }),
          total: goods + freight, freight: freight, address: orderAddress,
          remark: pageState.remark || '', payMethod: 'wechat',
          deliveryMode: pickup ? 'pickup' : 'express', promoterCode: promoterCode
        });
        finishLocal(order, '下单成功，客服将联系您确认收款');
      });
      return;
    }

    // 货到付款 / 未配置在线支付：本地下单，如实提示
    var localOrder = S.orders.create({
      items: items.map(function (i) { return { name: i.name, spec: i.spec, price: i.price, qty: i.qty, tone: i.tone }; }),
      total: goods + freight, freight: freight, address: orderAddress,
      remark: pageState.remark || '', payMethod: payMethod,
      deliveryMode: pickup ? 'pickup' : 'express', promoterCode: promoterCode
    });
    finishLocal(localOrder, payMethod === 'wechat' ? '下单成功，客服将联系您确认收款' : '下单成功，货到付款');
  }

  function saveAddr() {
    var f = pageState.addrForm || {};
    if (!f.name || !f.name.trim()) { toast('请填写收货人'); return; }
    if (!/^1\d{10}$/.test(f.phone || '')) { toast('请填写正确手机号'); return; }
    if (!f.region || !f.region.trim() || !f.detail || !f.detail.trim()) { toast('请填写完整地址'); return; }
    var addr = { id: current.params.id || undefined, name: f.name.trim(), phone: f.phone, region: f.region.trim(), detail: f.detail.trim(), isDefault: !!f.isDefault };
    S.addresses.save(addr); toast('保存成功'); goBack();
  }

  function userTap() {
    if (pageState.signedIn || S.user.get()) {
      actionSheet(['修改昵称', '退出登录']).then(function (i) {
        if (i === 0) handleAction('editNickname', {});
        else if (i === 1) handleAction('doLogout', {});
      });
    } else {
      loading(true);
      setTimeout(function () { loading(false); pageState.signedIn = true; S.user.save({ nickname: '钰洛禾用户' }); toast('登录成功'); render(); }, 500);
    }
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }
  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }

  function timeText(ts) {
    var d = new Date(ts), p = function (n) { return n < 10 ? '0' + n : String(n); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function productCard(p) {
    return '<div class="product-card" data-action="detail" data-id="' + p.id + '">' +
      '<div class="pc-thumb"><span class="pc-badge">' + esc(p.badge) + '</span>' +
      '<img src="' + p.image + '" alt="' + esc(p.name) + '"></div>' +
      '<div class="pc-body"><div class="pc-name">' + esc(p.name) + '</div>' +
      '<div class="pc-brief">' + esc(p.brief) + '</div>' +
      '<div class="pc-bottom"><div class="pc-price"><small>￥</small>' + fp(p.price) + '</div>' +
      '<div class="pc-origin">￥' + fp(p.originalPrice) + '</div></div></div></div>';
  }

  /* ==================== 页面渲染器 ==================== */
  PAGES.home = {
    title: '钰洛禾农业园',
    render: function () {
      var cards = PRODUCTS.map(productCard).join('');
      var craft = D.CRAFT_STEPS.map(function (s) { return '<text>' + s + '</text>'; }).join('');
      return '<div class="page index-page">' +
        '<div class="hero"><div class="hero-deco deco-1"></div><div class="hero-deco deco-2"></div>' +
        '<div class="hero-inner"><div class="hero-eyebrow">陕西 · 蒲城 · 北洛河</div>' +
        '<div class="hero-title">钰洛禾农业园</div>' +
        '<div class="hero-slogan">四十年古法 · 纯手工红薯粉条</div>' +
        '<div class="hero-line"></div><div class="hero-desc">管理赋能实业，匠心守护本味</div></div>' +
        '<div class="hero-seal">手工<br>古法</div></div>' +
        '<div class="quick-row">' +
        '<div class="quick-item" data-action="goCategory"><div class="quick-icon q1">◈</div><span>全部商品</span></div>' +
        '<div class="quick-item" data-action="goRecipes"><div class="quick-icon q2">✦</div><span>家常菜谱</span></div>' +
        '<div class="quick-item" data-action="goAbout"><div class="quick-icon q3">禾</div><span>品牌故事</span></div>' +
        '<div class="quick-item" data-action="goOrders"><div class="quick-icon q4">▤</div><span>我的订单</span></div></div>' +
        '<div class="story-strip" data-action="goAbout"><img class="story-logo" src="images/logo.jpg" alt="logo">' +
        '<div class="story-text"><div class="story-h">源自北洛河沙地的自然馈赠</div>' +
        '<div class="story-p">精选高淀粉红薯，二十余道纯手工工序，零食用胶，晶莹剔透、筋道爽滑。</div></div>' +
        '<div class="story-arrow">›</div></div>' +
        '<div class="field-banner"><img src="images/field.jpg" alt="田野"><div class="fb-mask">' +
        '<span class="fb-t">北洛河畔 · 生态沃土</span><span class="fb-s">公司 + 基地 + 合作社 · 产地直发</span></div></div>' +
        '<div class="section-hd"><div class="section-title">招牌推荐</div><div class="section-sub" data-action="goCategory">查看全部 ›</div></div>' +
        '<div class="product-grid">' + cards + '</div>' +
        '<div class="recipe-banner" data-action="goRecipes"><div class="recipe-banner-deco">粉</div>' +
        '<div class="recipe-banner-body"><div class="recipe-banner-title">一粉十做 · 家常菜谱</div>' +
        '<div class="recipe-banner-sub">酸辣粉、炖菜、凉拌、包子……10 道地道做法</div></div>' +
        '<div class="recipe-banner-btn">去看看</div></div>' +
        '<div class="craft-card"><div class="craft-title">二十余道纯手工工序</div>' +
        '<div class="craft-steps">' + craft + '</div>' +
        '<div class="craft-foot">全程传统工艺 · 零食用胶 · 久煮不烂</div></div>' +
        '<div class="footer-note"><div>蒲城钰洛禾农业发展有限公司</div><div>地址：陕西 · 蒲城　电话：155 7327 7327</div></div></div>';
    }
  };

  PAGES.category = {
    title: '商品分类',
    render: function () {
      var id = current && current.params && current.params.cat || 'all';
      var cur = CATEGORIES.find(function (c) { return c.id === id; }) || CATEGORIES[0];
      var list = id === 'all' ? PRODUCTS : PRODUCTS.filter(function (p) { return p.category === id; });
      var side = CATEGORIES.map(function (c) {
        return '<div class="cat-item ' + (c.id === id ? 'active' : '') + '" data-action="catFilter" data-value="' + c.id + '">' +
          '<span class="cat-icon">' + c.icon + '</span><span>' + c.name + '</span></div>';
      }).join('');
      var cards = list.length ? list.map(productCard).join('') : '<div class="cat-tip">该分类暂无商品</div>';
      return '<div class="page category-page"><div class="cat-layout">' +
        '<div class="cat-side">' + side + '</div>' +
        '<div class="cat-main"><div class="cat-banner"><div class="cat-banner-t">' + cur.name + '</div>' +
        '<div class="cat-banner-s">北洛河沙地红薯 · 纯手工古法制作</div></div>' +
        '<div class="cat-list">' + cards + '</div></div></div></div>';
    }
  };

  PAGES.detail = {
    title: function (p) { var x = PRODUCTS.find(function (v) { return v.id === p.id; }); return x ? x.name : '商品详情'; },
    render: function (params) {
      pageState.detailQty = 1;
      var pd = PRODUCTS.find(function (x) { return x.id === params.id; }) || PRODUCTS[0];
      var fav = S.favorites.has(pd.id);
      var tags = pd.tags.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('');
      var img = pd.image
        ? '<img class="detail-img" src="' + pd.image + '" alt="' + esc(pd.name) + '">'
        : '<div class="detail-noodle"><div class="dn-line"></div><div class="dn-line"></div><div class="dn-line"></div><div class="dn-line"></div><div class="dn-line"></div></div>';
      return '<div class="page detail-page">' +
        '<div class="detail-hero tone-' + pd.tone + '"><span class="detail-badge">' + esc(pd.badge) + '</span>' + img +
        '<span class="detail-weight">' + pd.weight + '</span></div>' +
        '<div class="detail-price-bar"><div><div class="dp-price"><span class="dp-yen">￥</span>' + fp(pd.price) + '</div>' +
        '<div class="dp-origin">￥' + fp(pd.originalPrice) + '</div></div><div class="dp-sales">已售 ' + (120 + Math.floor(Math.random() * 800)) + ' 件</div></div>' +
        '<div class="detail-info"><div class="di-name">' + esc(pd.name) + '</div>' +
        '<div class="di-brief">' + esc(pd.brief) + '</div><div class="di-tags">' + tags + '</div></div>' +
        '<div class="card spec-card"><div class="spec-row"><span class="spec-label">规格</span><span class="spec-value">' + pd.spec + '</span></div>' +
        '<div class="spec-row"><span class="spec-label">数量</span><div class="qty-ctrl">' +
        '<div class="qty-btn" data-action="decQty">−</div><span class="qty-num" id="detailQtyNum">1</span>' +
        '<div class="qty-btn plus" data-action="incQty">+</div></div></div></div>' +
        '<div class="card param-card"><div class="param-title">商品参数</div>' +
        '<div class="param-row"><span>产地</span><span>' + pd.origin + '</span></div>' +
        '<div class="param-row"><span>净含量</span><span>' + pd.weight + '</span></div>' +
        '<div class="param-row"><span>保质期</span><span>' + pd.shelfLife + '</span></div>' +
        '<div class="param-row"><span>储存方式</span><span>' + pd.storage + '</span></div></div>' +
        '<div class="card desc-card"><div class="param-title">商品详情</div><div class="desc-text">' + esc(pd.desc) + '</div></div>' +
        '<div class="recipe-tip" data-action="goRecipes"><span class="rt-icon">✦</span>' +
        '<div class="rt-body"><div class="rt-title">买回去怎么做？</div>' +
        '<div class="rt-sub">附赠 10 道家常菜谱，酸辣粉、炖菜、包子全都有</div></div><span class="rt-arrow">›</span></div>' +
        '<div class="footer-actions"><div class="fa-icon" data-action="goCart"><span class="fa-cart">▤</span><span>购物车</span></div>' +
        '<div class="fa-icon" data-action="shareProduct"><span class="fa-cart">⇗</span><span>分享</span></div>' +
        '<div class="fa-icon" data-action="toggleFav" data-id="' + pd.id + '"><span class="fa-cart ' + (fav ? 'faved' : '') + '">' + (fav ? '♥' : '♡') + '</span><span>收藏</span></div>' +
        '<button class="fa-btn add" data-action="addToCart">加入购物车</button>' +
        '<button class="fa-btn buy" data-action="buyNow">立即购买</button></div></div>';
    }
  };

  PAGES.cart = {
    title: '购物车',
    render: function () {
      var raw = S.cart.list();
      if (!raw.length) {
        return '<div class="page cart-page"><div class="empty-box"><div class="empty-icon">▤</div>' +
          '<div class="empty-text">购物车还是空的</div><button class="btn-primary go-shop" data-action="goShop">去逛逛</button></div></div>';
      }
      var items = raw.map(function (i) {
        return '<div class="cart-item"><span class="ci-check ' + (i.selected ? 'checked' : '') + '" data-action="cartToggle" data-key="' + i.key + '">✓</span>' +
          '<div class="ci-thumb tone-' + i.tone + '"><div class="ci-line"></div><div class="ci-line"></div><div class="ci-line"></div></div>' +
          '<div class="ci-body"><div class="ci-name">' + esc(i.name) + '</div><div class="ci-spec">' + esc(i.spec) + '</div>' +
          '<div class="ci-bottom"><span class="ci-price">￥' + fp(i.price) + '</span><div class="qty-ctrl">' +
          '<div class="qty-btn" data-action="cartQty" data-key="' + i.key + '" data-value="dec">−</div>' +
          '<span class="qty-num">' + i.qty + '</span>' +
          '<div class="qty-btn plus" data-action="cartQty" data-key="' + i.key + '" data-value="inc">+</div></div></div></div>' +
          '<span class="ci-del" data-action="cartRemove" data-key="' + i.key + '">×</span></div>';
      }).join('');
      var selected = raw.filter(function (i) { return i.selected; });
      var total = selected.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
      var all = raw.length > 0 && selected.length === raw.length;
      var count = selected.reduce(function (s, i) { return s + i.qty; }, 0);
      return '<div class="page cart-page"><div class="cart-tip">钰洛禾农业园 · 纯手工红薯粉条</div>' + items +
        '<div class="cart-note">满 99 元包邮 · 陕西蒲城产地直发</div>' +
        '<div class="cart-footer"><span class="cf-check ' + (all ? 'checked' : '') + '" data-action="cartToggleAll">✓</span>' +
        '<span class="cf-all" data-action="cartToggleAll">全选</span>' +
        '<div class="cf-total"><div>合计：<span class="cf-price">￥' + fp(total) + '</span></div></div>' +
        '<button class="cf-btn" data-action="checkout">去结算(' + count + ')</button></div></div>';
    }
  };

  PAGES.checkout = {
    title: '确认订单',
    after: function () {
      // 自提点：静态兑底先给，云端可用时拉最新覆盖
      if (!pageState.stations) pageState.stations = STATIONS.filter(function (s) { return s.status === 'active'; });
      if (PAY.isConfigured()) {
        PAY.getStations().then(function (list) {
          if (Array.isArray(list) && list.length) { pageState.stations = list; }
        }).catch(function () {});
      }
    },
    render: function (params) {
      pageState.remark = pageState.remark || '';
      pageState.payMethod = pageState.payMethod || 'wechat';
      pageState.deliveryMode = pageState.deliveryMode || 'express';
      if (!pageState.stations) pageState.stations = STATIONS.filter(function (s) { return s.status === 'active'; });
      var pickup = pageState.deliveryMode === 'pickup';
      var addr = pageState.checkoutAddress || S.addresses.getDefault();
      // 自提免运费、无需收货地址；快递满 99 包邮、否则 8 元
      var items = S.cart.list().filter(function (i) { return i.selected; });
      var goods = items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
      var freight = pickup ? 0 : (goods >= 9900 ? 0 : (items.length ? 800 : 0));
      var addrHtml = pickup ? '' : (addr
        ? '<div class="addr-card" data-action="chooseAddress"><span class="addr-icon">◎</span><div class="addr-body">' +
          '<div class="addr-top"><span class="addr-name">' + esc(addr.name) + '</span><span class="addr-phone">' + esc(addr.phone) + '</span>' +
          (addr.isDefault ? '<span class="addr-default">默认</span>' : '') + '</div>' +
          '<div class="addr-detail">' + esc(addr.region) + ' ' + esc(addr.detail) + '</div></div><span class="addr-arrow">›</span></div>'
        : '<div class="addr-card addr-empty" data-action="chooseAddress"><span class="addr-icon">◎</span>' +
          '<div class="addr-body"><div class="addr-add">＋ 请选择/新增收货地址</div></div><span class="addr-arrow">›</span></div>');
      var stationHtml = '';
      if (pickup) {
        var st = pageState.station;
        stationHtml = '<div class="station-select" data-action="pickStation">' +
          (st
            ? '<div class="ss-body"><div class="ss-name">' + esc(st.name) + '</div><div class="ss-addr">' + esc(st.address) + '</div>' +
              (st.hours ? '<div class="ss-hours">营业时间：' + esc(st.hours) + '</div>' : '') + '</div>'
            : '<div class="ss-body ss-empty"><div class="ss-name">＋ 请选择自提点</div></div>') +
          '<span class="addr-arrow">›</span></div>';
      }
      var rows = items.map(function (i) {
        return '<div class="oc-item"><div class="oc-thumb tone-' + i.tone + '"><div class="oc-line"></div><div class="oc-line"></div><div class="oc-line"></div></div>' +
          '<div class="oc-info"><div class="oc-name">' + esc(i.name) + '</div><div class="oc-spec">' + esc(i.spec) + '</div></div>' +
          '<div class="oc-right"><div class="oc-price">￥' + fp(i.price) + '</div><div class="oc-qty">×' + i.qty + '</div></div></div>';
      }).join('');
      var payNote = PAY.isConfigured()
        ? '<div class="pay-note">微信内/手机浏览器完成支付后自动回跳确认</div>'
        : '<div class="pay-note">在线支付通道开通后可直接微信支付；当前下单后由客服确认收款，请保持电话畅通。</div>';
      return '<div class="page checkout-page">' + addrHtml +
        '<div class="pay-card delivery-card"><div class="pay-title">配送方式</div>' +
        '<div class="pay-row" data-action="setDelivery" data-value="express"><span class="pay-ico express">递</span>' +
        '<span class="pay-name">快递配送<small class="dm-sub">产地直发 · 满99包邮</small></span>' +
        '<span class="pay-check ' + (!pickup ? 'checked' : '') + '" data-value="express">✓</span></div>' +
        '<div class="pay-row" data-action="setDelivery" data-value="pickup"><span class="pay-ico pickup">驿</span>' +
        '<span class="pay-name">驿站自提<small class="dm-sub">免运费 · 到站自取</small></span>' +
        '<span class="pay-check ' + (pickup ? 'checked' : '') + '" data-value="pickup">✓</span></div>' +
        stationHtml + '</div>' +
        '<div class="card order-card"><div class="oc-shop"><span class="oc-shop-mark">禾</span><span>钰洛禾农业园</span><span class="oc-shop-tag">产地直发</span></div>' +
        rows + '<div class="divider"></div>' +
        '<div class="oc-row"><span>商品金额</span><span>￥' + fp(goods) + '</span></div>' +
        '<div class="oc-row"><span>运费</span><span class="' + (freight === 0 ? 'free' : '') + '">' + (freight === 0 ? (pickup ? '自提免运费' : '包邮') : '￥' + fp(freight)) + '</span></div>' +
        '<div class="oc-row total"><span>实付款</span><span class="oc-total">￥' + fp(goods + freight) + '</span></div></div>' +
        '<div class="card remark-card"><div class="rm-label">订单备注</div>' +
        '<input class="rm-input" id="remarkInput" placeholder="选填，如配送时间、口味需求等" maxlength="100" value="' + esc(pageState.remark) + '"></div>' +
        '<div class="pay-card"><div class="pay-title">支付方式</div>' +
        '<div class="pay-row" data-action="setPay" data-value="wechat"><span class="pay-ico wxpay">微</span><span class="pay-name">微信支付</span><span class="pay-check ' + (pageState.payMethod === 'wechat' ? 'checked' : '') + '" data-value="wechat">✓</span></div>' +
        '<div class="pay-row" data-action="setPay" data-value="cod"><span class="pay-ico cod">到</span><span class="pay-name">货到付款</span><span class="pay-check ' + (pageState.payMethod === 'cod' ? 'checked' : '') + '" data-value="cod">✓</span></div>' +
        payNote + '</div>' +
        '<div class="submit-bar"><div class="sb-total">合计 <span>￥' + fp(goods + freight) + '</span></div>' +
        '<button class="sb-btn" data-action="submitOrder">提交订单</button></div></div>';
    }
  };

  PAGES.address = {
    title: '收货地址',
    render: function (params) {
      var list = S.addresses.list();
      if (!list.length) {
        return '<div class="page address-page"><div class="empty-box"><div class="empty-icon">◎</div><div class="empty-text">还没有收货地址</div></div>' +
          '<div class="addr-footer"><button class="add-btn" data-action="addAddr">＋ 新增收货地址</button></div></div>';
      }
      var rows = list.map(function (a) {
        return '<div class="addr-item" data-action="' + (params.from === 'checkout' ? 'selectAddr' : 'editAddr') + '" data-id="' + a.id + '">' +
          '<div class="ai-body"><div class="ai-top"><span class="ai-name">' + esc(a.name) + '</span>' +
          '<span class="ai-phone">' + esc(a.phone) + '</span>' + (a.isDefault ? '<span class="ai-default">默认</span>' : '') + '</div>' +
          '<div class="ai-detail">' + esc(a.region) + ' ' + esc(a.detail) + '</div></div>' +
          '<span class="ai-edit" data-action="editAddr" data-id="' + a.id + '">编辑</span></div>';
      }).join('');
      return '<div class="page address-page">' + rows +
        '<div class="addr-footer"><button class="add-btn" data-action="addAddr">＋ 新增收货地址</button></div></div>';
    }
  };

  PAGES['address-edit'] = {
    title: function (p) { return p && p.id ? '编辑地址' : '新增地址'; },
    render: function (params) {
      var a = params.id ? S.addresses.get(params.id) : null;
      pageState.addrForm = a ? { name: a.name, phone: a.phone, region: a.region, detail: a.detail, isDefault: a.isDefault }
                             : { name: '', phone: '', region: '', detail: '', isDefault: false };
      var f = pageState.addrForm;
      return '<div class="page ae-page"><div class="form-card">' +
        '<div class="form-row"><span class="form-label">收货人</span><input class="form-input" placeholder="请输入姓名" maxlength="20" data-field="name" value="' + esc(f.name) + '"></div>' +
        '<div class="form-row"><span class="form-label">手机号</span><input class="form-input" type="number" placeholder="请输入手机号" maxlength="11" data-field="phone" value="' + esc(f.phone) + '"></div>' +
        '<div class="form-row"><span class="form-label">所在地区</span><input class="form-input" placeholder="如：陕西省渭南市蒲城县" maxlength="50" data-field="region" value="' + esc(f.region) + '"></div>' +
        '<div class="form-row textarea-row"><span class="form-label">详细地址</span><textarea class="form-textarea" placeholder="街道、门牌号、小区楼栋等" maxlength="100" data-field="detail">' + esc(f.detail) + '</textarea></div>' +
        '<div class="form-row switch-row"><span class="form-label">设为默认地址</span>' +
        '<div class="form-switch ' + (f.isDefault ? 'on' : '') + '" id="defaultSwitchWrap" data-action="toggleDefault" data-on="' + (f.isDefault ? '1' : '0') + '"><input type="checkbox" id="defaultSwitch" ' + (f.isDefault ? 'checked' : '') + ' style="display:none"></div></div></div>' +
        '<div class="ae-tip">地址信息仅用于订单配送，我们会妥善保护您的隐私。</div>' +
        '<button class="save-btn" data-action="saveAddr">保存地址</button>' +
        (params.id ? '<button class="del-btn" data-action="removeAddr">删除地址</button>' : '') + '</div>';
    }
  };

  PAGES['order-list'] = {
    title: '我的订单',
    render: function (params) {
      var tabs = [{ key: 'all', name: '全部' }, { key: 'unpaid', name: '待支付' }, { key: 'pending', name: '待发货' }, { key: 'done', name: '已完成' }, { key: 'cancelled', name: '已取消' }];
      var tab = params.status || 'all';
      var ST = { unpaid: '待支付', pending: '待发货', done: '已完成', cancelled: '已取消' };
      var list = S.orders.list();
      if (tab !== 'all') list = list.filter(function (o) { return o.status === tab; });
      if (!list.length) {
        return '<div class="page order-list-page"><div class="order-tabs">' +
          tabs.map(function (t) { return '<div class="otab ' + (t.key === tab ? 'active' : '') + '" data-action="orderTab" data-value="' + t.key + '">' + t.name + '</div>'; }).join('') +
          '</div><div class="empty-box"><div class="empty-icon">▤</div><div class="empty-text">暂无相关订单</div>' +
          '<button class="btn-primary go-shop" data-action="goShop">去逛逛</button></div></div>';
      }
      var cards = list.map(function (o) {
        var goods = o.items.map(function (g) {
          return '<div class="oc-item"><div class="oc-thumb tone-' + g.tone + '"><div class="oc-line"></div><div class="oc-line"></div><div class="oc-line"></div></div>' +
            '<div class="oc-info"><div class="oc-name">' + esc(g.name) + '</div><div class="oc-spec">' + esc(g.spec) + '</div></div>' +
            '<div class="oc-right"><div class="oc-price">￥' + fp(g.price) + '</div><div class="oc-qty">×' + g.qty + '</div></div></div>';
        }).join('');
        return '<div class="order-card"><div class="oc-hd"><span class="oc-no">订单号 ' + o.orderNo + '</span>' +
          '<span class="oc-status status-' + o.status + '">' + (ST[o.status] || '待发货') + '</span></div>' +
          '<div class="oc-body" data-action="orderDetail" data-id="' + o.id + '">' + goods + '</div>' +
          '<div class="oc-ft"><span class="oc-time">' + timeText(o.createdAt) + '</span><div class="oc-btns">' +
          (o.status === 'pending' ? '<span class="oc-btn" data-action="cancelOrder" data-id="' + o.id + '">取消订单</span>' : '') +
          '<span class="oc-btn primary" data-action="orderDetail" data-id="' + o.id + '">查看详情</span></div></div></div>';
      }).join('');
      return '<div class="page order-list-page"><div class="order-tabs">' +
        tabs.map(function (t) { return '<div class="otab ' + (t.key === tab ? 'active' : '') + '" data-action="orderTab" data-value="' + t.key + '">' + t.name + '</div>'; }).join('') +
        '</div>' + cards + '</div>';
    }
  };

  PAGES['order-detail'] = {
    title: '订单详情',
    render: function (params) {
      var o = S.orders.get(params.id);
      if (!o) return '<div class="page"><div class="empty-box"><div class="empty-text">订单不存在</div></div></div>';
      var STATUS = { unpaid: { text: '待支付', sub: '微信支付未完成，可继续支付或取消订单', ico: '◷' }, pending: { text: '待发货', sub: '商家正在为您备货，请耐心等待', ico: '◷' }, done: { text: '已完成', sub: '感谢您的购买，期待再次光临', ico: '✓' }, cancelled: { text: '已取消', sub: '该订单已取消', ico: '×' } };
      var st = STATUS[o.status] || STATUS.pending;
      var goodsTotal = o.items.reduce(function (s, g) { return s + g.price * g.qty; }, 0);
      var goods = o.items.map(function (g) {
        return '<div class="odg-item"><div class="odg-thumb tone-' + g.tone + '"><div class="odg-line"></div><div class="odg-line"></div><div class="odg-line"></div></div>' +
          '<div class="odg-info"><div class="odg-name">' + esc(g.name) + '</div><div class="odg-spec">' + esc(g.spec) + '</div></div>' +
          '<div class="odg-right"><div class="odg-price">￥' + fp(g.price) + '</div><div class="odg-qty">×' + g.qty + '</div></div></div>';
      }).join('');
      var a = o.address || {};
      var qrBlock = '';
      if (o.status === 'unpaid' && o.codeUrl) {
        var qrSvg = '';
        try {
          if (typeof qrcode === 'function') {
            var qr = qrcode(0, 'M');
            qr.addData(o.codeUrl);
            qr.make();
            qrSvg = qr.createSvgTag(6, 2);
          }
        } catch (e) { qrSvg = ''; }
        qrBlock = '<div class="card od-pay"><div class="odp-title">扫码支付 ￥' + fp(o.total) + '</div>' +
          '<div class="odp-qr">' + qrSvg + '</div>' +
          '<div class="odp-tip">打开微信「扫一扫」完成支付，支付成功后订单自动更新</div>' +
          '<div class="odp-wait">等待支付中…</div></div>';
      }
      return '<div class="page od-page"><div class="od-status status-bg-' + o.status + '">' +
        '<div class="ods-icon">' + st.ico + '</div><div class="ods-title">' + st.text + '</div><div class="ods-sub">' + st.sub + '</div></div>' +
        qrBlock +
        (o.address ? '<div class="card od-addr"><span class="oda-icon">◎</span><div class="oda-body">' +
          '<div class="oda-top"><span>' + esc(a.name) + '</span><span>' + esc(a.phone) + '</span></div>' +
          '<div class="oda-detail">' + esc(a.region) + ' ' + esc(a.detail) + '</div></div></div>' : '') +
        '<div class="card od-goods"><div class="odg-shop"><span class="odg-mark">禾</span><span>钰洛禾农业园</span></div>' + goods +
        '<div class="divider"></div><div class="odg-row"><span>商品金额</span><span>￥' + fp(goodsTotal) + '</span></div>' +
        '<div class="odg-row"><span>运费</span><span>' + (o.freight === 0 ? '包邮' : '￥' + fp(o.freight)) + '</span></div>' +
        '<div class="odg-row total"><span>实付款</span><span class="odg-total">￥' + fp(o.total) + '</span></div></div>' +
        '<div class="card od-info"><div class="odi-row"><span>订单编号</span><span>' + o.orderNo + '</span></div>' +
        '<div class="odi-row"><span>下单时间</span><span>' + timeText(o.createdAt) + '</span></div>' +
        '<div class="odi-row"><span>支付方式</span><span>' + (o.payMethod === 'cod' ? '货到付款' : '微信支付') + '</span></div>' +
        (o.remark ? '<div class="odi-row"><span>订单备注</span><span>' + esc(o.remark) + '</span></div>' : '') + '</div>' +
        '<div class="od-actions">' +
        (o.status === 'unpaid' ? '<button class="oda-btn" data-action="cancelOrder" data-id="' + o.id + '">取消订单</button>' +
          '<button class="oda-btn primary" data-action="confirmPaid" data-id="' + o.id + '">我已支付</button>' : '') +
        (o.status === 'pending' ? '<button class="oda-btn" data-action="cancelOrder" data-id="' + o.id + '">取消订单</button>' +
          '<button class="oda-btn primary" data-action="confirmOrder" data-id="' + o.id + '">确认收货</button>' : '') +
        '<button class="oda-btn primary" data-action="goShop">再逛逛</button></div></div>';
    },
    after: function (params) {
      var o = S.orders.get(params.id);
      if (o && o.status === 'unpaid' && o.server && o.orderNo) pollPay(o.id);
    }
  };

  PAGES.recipes = {
    title: '家常菜谱',
    render: function () {
      var list = RECIPES.map(function (r, i) {
        return '<div class="recipe-item" data-action="recipeDetail" data-id="' + r.id + '">' +
          '<div class="ri-index tone-' + r.tone + '">' + (i + 1) + '</div>' +
          '<div class="ri-body"><div class="ri-top"><span class="ri-name">' + esc(r.name) + '</span><span class="ri-tag">' + r.tag + '</span></div>' +
          '<div class="ri-intro">' + esc(r.intro) + '</div>' +
          '<div class="ri-meta"><span>◷ ' + r.minutes + '</span><span>✦ ' + r.steps.length + ' 步完成</span></div></div>' +
          '<div class="ri-arrow">›</div></div>';
      }).join('');
      var tips = D.TIPS.map(function (t) { return '<div class="tips-item">' + esc(t) + '</div>'; }).join('');
      return '<div class="page recipes-page"><div class="recipe-hero"><div class="rh-eyebrow">一粉十做</div>' +
        '<div class="rh-title">红薯粉条家常菜谱</div><div class="rh-sub">从酸辣粉到粉条包子，10 道地道做法</div>' +
        '<div class="rh-deco">粉</div></div><div class="recipe-list">' + list + '</div>' +
        '<div class="tips-card"><div class="tips-title">通用烹饪小贴士</div>' + tips + '</div></div>';
    }
  };

  PAGES['recipe-detail'] = {
    title: function (p) { var r = RECIPES.find(function (x) { return x.id === p.id; }); return r ? r.name : '菜谱详情'; },
    render: function (params) {
      var r = RECIPES.find(function (x) { return x.id === params.id; }) || RECIPES[0];
      var steps = r.steps.map(function (s, i) {
        return '<div class="rd-step"><span class="rds-num">' + (i + 1) + '</span><span class="rds-text">' + esc(s) + '</span></div>';
      }).join('');
      var img = r.image ? '<img class="rdh-img" src="' + r.image + '" alt="' + esc(r.name) + '">' : '';
      return '<div class="page rd-page"><div class="rd-hero tone-' + r.tone + '">' + img +
        '<span class="rdh-tag">' + r.tag + '</span><span class="rdh-name">' + esc(r.name) + '</span>' +
        '<div class="rdh-meta"><span>◷ ' + r.minutes + '</span><span>✦ ' + r.steps.length + ' 步完成</span></div></div>' +
        '<div class="card rd-intro-card"><div class="rd-h">这道菜</div><div class="rd-intro">' + esc(r.intro) + '</div></div>' +
        '<div class="card rd-ing-card"><div class="rd-h">所需食材</div><div class="rd-ing">' + esc(r.ingredients) + '</div></div>' +
        '<div class="card rd-steps-card"><div class="rd-h">制作步骤</div>' + steps + '</div>' +
        '<div class="rd-buy" data-action="goBuy"><span class="rdb-icon">禾</span>' +
        '<div class="rdb-body"><div class="rdb-title">用钰洛禾纯手工红薯粉条</div>' +
        '<div class="rdb-sub">北洛河沙地红薯 · 古法手工 · 产地直发</div></div><span class="rdb-btn">去选购</span></div></div>';
    }
  };

  PAGES.about = {
    title: '品牌故事',
    render: function () {
      var craft = D.CRAFT_STEPS.map(function (s) { return '<text>' + s + '</text>'; }).join('');
      var quals = ['营业执照（蒲城钰洛禾农业发展有限公司）', '仅销售预包装食品备案', '生产许可证（大荔县段家玉西粉条加工厂）', '产品检验报告'];
      var ql = quals.map(function (q) { return '<div class="qual-item"><span class="qi-check">✓</span><span>' + q + '</span></div>'; }).join('');
      return '<div class="page about-page"><div class="about-hero"><div class="ah-seal">钰洛禾</div>' +
        '<div class="ah-title">植根北洛河生态沃土</div><div class="ah-slogan">管理赋能实业 · 匠心守护本味</div></div>' +
        '<div class="card about-sec"><div class="as-title">企业简介</div>' +
        '<div class="as-text">蒲城钰洛禾农业发展有限公司植根陕西渭南北洛河的生态沃土与千年农艺传承，秉持"管理赋能实业，匠心守护本味"的核心使命，深耕特色农产品全产业链运营，成功打造"钰洛禾农业园"品牌，以纯手工红薯粉条主推核心产品，让传统美味在现代市场焕发新生。</div>' +
        '<div class="as-text">公司立足陕西渭南得天独厚的农业资源优势，将规范化管理体系贯穿种植、加工、品控全流程。"钰洛禾农业园"品牌承载着公司对传统技艺的坚守与对健康饮食的承诺，每一份产品都凝聚着陕西渭南农人的世代智慧。</div></div>' +
        '<div class="card about-sec"><div class="as-title">匠心工艺</div>' +
        '<div class="as-text">精选陕西渭南北洛河边沙质土壤孕育的高淀粉红薯，遵循四百余年传承的古法工艺，经清洗、粉碎、过滤、沉淀、打芡、漏丝、蒸煮、冷冻、晾晒等二十余道纯手工工序匠心制作。全程传统工艺、零食用胶，成就粉条晶莹剔透、筋道爽滑、久煮不烂的地道口感。</div>' +
        '<div class="craft-flow">' + craft + '</div></div>' +
        '<div class="card about-sec"><div class="as-title">经营模式</div><div class="mode-row">' +
        '<div class="mode-item"><div class="mi-mark">公</div><span>公司</span></div><span class="mode-plus">＋</span>' +
        '<div class="mode-item"><div class="mi-mark">基</div><span>基地</span></div><span class="mode-plus">＋</span>' +
        '<div class="mode-item"><div class="mi-mark">社</div><span>合作社</span></div></div>' +
        '<div class="as-text">联动当地农户标准化种植，以管理创新激活传统产业活力，让农家作坊的匠心好物走向规模化、品牌化发展。</div></div>' +
        '<div class="card about-sec"><div class="as-title">企业资质</div>' + ql +
        '<div class="qual-imgs"><img src="images/license.jpg" alt="营业执照" data-action="preview" data-value="images/license.jpg">' +
        '<img src="images/permit.jpg" alt="生产许可证" data-action="preview" data-value="images/permit.jpg"></div></div>' +
        '<div class="about-contact"><div class="ac-line">蒲城钰洛禾农业发展有限公司</div>' +
        '<div class="ac-line">地址：陕西省渭南市蒲城县</div>' +
        '<div class="ac-line" data-action="callPhone">电话：155 7327 7327　1806 675 9707</div>' +
        '<div class="ac-brand">钰洛禾农业园 · 三秦大地的自然馈赠</div></div></div>';
    }
  };

  var PROMO_STATUS_TEXT = { pending: '待确认', confirmed: '已确认', settled: '已结算', cancelled: '已取消' };

  PAGES.promo = {
    title: '我的推广',
    after: function () {
      var self = S.promoter.getSelf();
      if (!self) return;
      if (!PAY.isConfigured()) {
        toast('订单服务未配置，暂无法查看佣金');
        return;
      }
      // 每次进入都以云端会话为准，本地缓存不作为身份依据
      PAY.promoterSelf(self.token).catch(function (err) {
        S.promoter.unbindSelf();
        render();
        toast((err && err.message) || '登录已失效，请重新登录');
        return null;
      }).then(function (r) {
        if (!r) return;
        if (r.profile) {
          S.promoter.bindSelf({
            code: r.profile.code, token: self.token,
            profile: r.profile, expiresAt: r.expiresAt
          });
        }
        return PAY.queryCommissions(self.token).then(function (d) {
          var s = d.summary || {};
          var el = $('promoStats');
          if (el) {
            el.innerHTML =
              '<div class="ps-item"><div class="ps-num">￥' + fp(s.pending || 0) + '</div><div class="ps-label">待确认</div></div>' +
              '<div class="ps-item"><div class="ps-num">￥' + fp(s.confirmed || 0) + '</div><div class="ps-label">已确认</div></div>' +
              '<div class="ps-item"><div class="ps-num">￥' + fp(s.settled || 0) + '</div><div class="ps-label">已结算</div></div>';
          }
          var ov = $('promoOverview');
          if (ov) {
            ov.innerHTML =
              '<div class="po-item"><div class="po-num">￥' + fp(d.salesTotal || 0) + '</div><div class="po-label">累计销售额</div></div>' +
              '<div class="po-item"><div class="po-num">' + (d.orderCount || 0) + '</div><div class="po-label">成交订单数</div></div>';
          }
          var box = $('promoRecords');
          if (box) {
            var list = d.list || [];
            if (!list.length) {
              box.innerHTML = '<div class="pr-empty">暂无推广订单明细</div>';
            } else {
              box.innerHTML = list.map(function (x) {
                var st = x.status || 'pending';
                return '<div class="pr-row"><div class="pr-main"><div class="pr-no">订单尾号 ' + esc(x.orderNo || '') + '</div>' +
                  '<div class="pr-time">' + esc(String(x.createdAt || '').slice(0, 10)) + ' · 实付 ￥' + fp(x.orderTotal || 0) + '</div></div>' +
                  '<div class="pr-right"><div class="pr-comm">+￥' + fp(x.commission || 0) + '</div>' +
                  '<div class="pr-status st-' + esc(st) + '">' + (PROMO_STATUS_TEXT[st] || st) + '</div></div></div>';
              }).join('');
            }
          }
        });
      }).catch(function (err) {
        toast((err && err.message) || '数据加载失败，请稍后重试');
      });
    },
    render: function () {
      var self = S.promoter.getSelf();
      if (!self) {
        return '<div class="page promo-page"><div class="p-hero"><div class="p-hero-mark">推</div>' +
          '<div class="p-hero-title">达人 · 驿站推广中心</div>' +
          '<div class="p-hero-sub">登录后查看自己的销售额、订单与佣金明细</div></div>' +
          '<div class="card bind-card">' +
          '<div class="login-field"><label>推广码</label><input id="promoCodeInput" type="text" maxlength="8" placeholder="如 Y8234" autocomplete="off"></div>' +
          '<div class="login-field"><label>H5 访问口令</label><input id="promoPassInput" type="password" maxlength="32" placeholder="管理员分配的访问口令" autocomplete="off"></div>' +
          '<button class="promo-btn" data-action="promoLogin">登录查看</button>' +
          '<div class="bind-tip">推广码与 H5 访问口令由管理员分配，未开通 H5 访问请联系客服：155 7327 7327。<br>小程序端已绑定微信的推广码，也需设置 H5 口令后方可在此登录。<br>佣金按《推广合作协议》约定，公司人工对账后结算。</div></div></div>';
      }
      var prof = self.profile || {};
      return '<div class="page promo-page"><div class="p-hero bound"><div class="p-code-label">我的推广码' +
        (prof.name ? ' · ' + esc(prof.name) : '') + '</div>' +
        '<div class="p-code">' + esc(self.code) + '</div>' +
        '<div class="p-hero-sub">好友通过推广链接下单，佣金按订单实付计入明细</div></div>' +
        '<div class="card stat-card"><div class="po-row" id="promoOverview">' +
        '<div class="po-item"><div class="po-num">—</div><div class="po-label">累计销售额</div></div>' +
        '<div class="po-item"><div class="po-num">—</div><div class="po-label">成交订单数</div></div></div>' +
        '<div class="stat-row" id="promoStats">' +
        '<div class="ps-item"><div class="ps-num">—</div><div class="ps-label">待确认</div></div>' +
        '<div class="ps-item"><div class="ps-num">—</div><div class="ps-label">已确认</div></div>' +
        '<div class="ps-item"><div class="ps-num">—</div><div class="ps-label">已结算</div></div></div>' +
        '<div class="stat-tip">待确认＝已下单未对账；已确认＝公司对账完成；已结算＝佣金已发放</div></div>' +
        '<div class="card share-card"><button class="promo-btn" data-action="promoCopy">复制推广链接</button>' +
        '<div class="share-tip">把链接发给好友/微信群，从链接下单的订单会计入你的佣金</div></div>' +
        '<div class="card share-card"><button class="promo-btn" data-action="goScreen">驿站联盟推广屏</button>' +
        '<div class="share-tip">全屏轮动展示本驿站引流商品，新客扫码即归因到本店</div></div>' +
        '<div class="card list-card"><div class="list-title">推广订单明细</div><div id="promoRecords"><div class="pr-empty">加载中…</div></div></div>' +
        '<div class="card share-card"><div class="odp-title">佣金提现与微信零钱到账</div>' +
        '<div class="share-tip">需在微信中打开小程序「我的 → 达人 / 驿站中心」申请提现并确认收款；<br>本 H5 页仅用于查看销售与佣金明细。</div></div>' +
        '<div class="unbind-row" data-action="promoUnbind">退出登录</div></div>';
    }
  };

  PAGES.mine = {
    title: '我的',
    render: function () {
      var u = S.user.get() || {};
      var signed = pageState.signedIn || !!u.nickname;
      var initial = u.nickname ? u.nickname.charAt(0) : (signed ? '禾' : '?');
      var stats = { orders: S.orders.list().length, favorites: S.favorites.list().length, cart: S.cart.count() };
      var entries = [{ name: '待发货', icon: '◷', status: 'pending' }, { name: '已完成', icon: '✓', status: 'done' },
        { name: '已取消', icon: '×', status: 'cancelled' }, { name: '全部订单', icon: '▤', status: 'all' }];
      var eg = entries.map(function (e) {
        return '<div class="menu-gitem" data-action="orderTab" data-value="' + e.status + '"><div class="mgi-icon">' + e.icon + '</div><span>' + e.name + '</span></div>';
      }).join('');
      return '<div class="page mine-page"><div class="mine-hero"><div class="mh-deco"></div>' +
        '<div class="mh-user" data-action="userTap"><div class="mh-avatar">' + initial + '</div>' +
        '<div class="mh-info"><div class="mh-name">' + (u.nickname || '点击登录') + '</div>' +
        '<div class="mh-desc">' + (u.nickname ? '欢迎回来，' + esc(u.nickname) : '登录享受更多服务') + '</div></div>' +
        '<span class="mh-arrow">›</span></div>' +
        '<div class="mh-stats"><div class="mhs-item" data-action="goOrders"><div class="mhs-num">' + stats.orders + '</div><div class="mhs-label">订单</div></div>' +
        '<div class="mhs-item" data-action="goFavorites"><div class="mhs-num">' + stats.favorites + '</div><div class="mhs-label">收藏</div></div>' +
        '<div class="mhs-item" data-action="goCart"><div class="mhs-num">' + stats.cart + '</div><div class="mhs-label">购物车</div></div></div></div>' +
        '<div class="card menu-card"><div class="menu-title">我的订单</div><div class="menu-grid">' + eg + '</div></div>' +
        '<div class="card list-card">' +
        '<div class="list-item" data-action="goPromo"><div class="li-icon a2">推</div><span>我的推广</span><span class="li-arrow">›</span></div>' +
        '<div class="list-item" data-action="goCoupon"><div class="li-icon a6">券</div><span>优惠券</span><span class="li-arrow">›</span></div>' +
        '<div class="list-item" data-action="goActivity"><div class="li-icon a7">秒</div><span>限时秒杀</span><span class="li-arrow">›</span></div>' +
        '<div class="list-item" data-action="goAddress"><div class="li-icon a1">◎</div><span>收货地址</span><span class="li-arrow">›</span></div>' +
        '<div class="list-item" data-action="goFavorites"><div class="li-icon a2">♥</div><span>我的收藏</span><span class="li-arrow">›</span></div>' +
        '<div class="list-item" data-action="goRecipes"><div class="li-icon a3">✦</div><span>家常菜谱</span><span class="li-arrow">›</span></div>' +
        '<div class="list-item" data-action="goAbout"><div class="li-icon a4">禾</div><span>品牌故事</span><span class="li-arrow">›</span></div>' +
        '<div class="list-item" data-action="callPhone"><div class="li-icon a5">☎</div><span>联系客服</span><span class="li-arrow">›</span></div></div>' +
        '<div class="mine-footer">钰洛禾农业园 · 匠心守护本味</div></div>';
    }
  };

  /* H5 优惠券页 */
  PAGES.coupon = {
    title: '领优惠券',
    render: function () {
      return '<div class="page coupon-page"><div class="section-title">可领取优惠券</div>' +
        '<div class="coupon-list" id="h5CouponList"><div class="empty-tip">加载中…</div></div>' +
        '<div class="section-title">我的优惠券</div>' +
        '<div class="coupon-list" id="h5MyCoupons"><div class="empty-tip">加载中…</div></div></div>';
    },
    after: function () {
      loadH5Coupons();
    }
  };

  /* H5 秒杀活动页 */
  PAGES.activity = {
    title: '限时秒杀',
    render: function () {
      return '<div class="page activity-page"><div class="act-hero"><div class="act-title">限时秒杀</div><div class="act-sub">手慢无 · 产地直供</div></div>' +
        '<div class="act-list" id="h5ActivityList"><div class="empty-tip">加载中…</div></div></div>';
    },
    after: function () {
      loadH5Activities();
    }
  };

  /* H5 驿站联盟推广屏（全屏轮动引流商品） */
  var _screenTimer = null;
  PAGES.screen = {
    title: '驿站联盟推广屏',
    render: function (params) {
      return '<div class="screen-page" id="screenPage">' +
        '<div class="ps-head"><div class="ps-station" id="psStation">驿站联盟</div>' +
        '<div class="ps-sub">新客扫码下单 · 归因到本店 · 享联盟佣金</div></div>' +
        '<div class="ps-stage" id="psStage"><div class="ps-loading">加载中…</div></div>' +
        '<div class="ps-dots" id="psDots"></div></div>';
    },
    after: function (params) {
      var code = params.code || '';
      if (_screenTimer) { clearInterval(_screenTimer); _screenTimer = null; }
      if (!code) { document.getElementById('psStage').innerHTML = '<div class="ps-empty">缺少驿站码</div>'; return; }
      fetch(PAY.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'getStationDrain', code: code }) })
        .then(function (r) { return r.json(); })
        .then(function (r) {
          if (!r || !r.success || !r.data) { document.getElementById('psStage').innerHTML = '<div class="ps-empty">加载失败</div>'; return; }
          var st = r.data.station || {};
          var ps = r.data.products || [];
          if (!ps.length) { document.getElementById('psStation').textContent = st.name || '驿站联盟'; document.getElementById('psStage').innerHTML = '<div class="ps-empty">该驿站暂未配置引流商品</div>'; return; }
          document.getElementById('psStation').textContent = st.name || '驿站联盟';
          var idx = 0;
          function money(fen) { return (Number(fen || 0) / 100).toFixed(2); }
          function draw() {
            var p = ps[idx];
            document.getElementById('psStage').innerHTML =
              '<div class="ps-card">' +
                '<div class="ps-img" style="background:' + (p.tone === 'green' ? '#EAF3E6' : (p.tone === 'red' ? '#F7E9E6' : (p.tone === 'coral' ? '#FBEAE3' : '#F8F0DD'))) + '"><span class="ps-img-mark">' + (p.badge || '好物') + '</span></div>' +
                '<div class="ps-body">' +
                  '<div class="ps-name">' + p.name + '</div>' +
                  '<div class="ps-spec">' + (p.spec || '') + '</div>' +
                  '<div class="ps-brief">' + (p.brief || '') + '</div>' +
                  '<div class="ps-tags">' + (p.tags || []).map(function (t) { return '<span class="ps-tag">' + t + '</span>'; }).join('') + '</div>' +
                  '<div class="ps-price"><span class="ps-now">￥' + money(p.price) + '</span>' +
                  (p.originalPrice > p.price ? '<span class="ps-origin">￥' + money(p.originalPrice) + '</span>' : '') +
                  '<span class="ps-go">立即抢购 ›</span></div>' +
                '</div></div>';
            document.getElementById('psDots').innerHTML = ps.map(function (_, i) { return '<span class="ps-dot' + (i === idx ? ' on' : '') + '"></span>'; }).join('');
          }
          draw();
          _screenTimer = setInterval(function () { idx = (idx + 1) % ps.length; draw(); }, 3200);
        })
        .catch(function () { document.getElementById('psStage').innerHTML = '<div class="ps-empty">加载失败</div>'; });
    }
  };

  /* H5 优惠券/秒杀数据加载 */
  function loadH5Coupons() {
    if (!PAY.isConfigured()) {
      document.getElementById('h5CouponList').innerHTML = '<div class="empty-tip">云服务未配置，请用小程序领券</div>';
      document.getElementById('h5MyCoupons').innerHTML = '';
      return;
    }
    fetch(PAY.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'listTemplates' }) })
      .then(function (r) { return r.json(); })
      .then(function (r) {
        if (!r.success) return;
        var html = r.data.map(function (t) {
          return '<div class="coupon-card"><div class="cc-left"><div class="cc-amount">￥' + (t.discount / 100).toFixed(2) + '</div><div class="cc-threshold">' + (t.threshold > 0 ? '满' + (t.threshold / 100).toFixed(0) + '元' : '无门槛') + '</div></div>' +
            '<div class="cc-right"><div class="cc-name">' + esc(t.name) + '</div><div class="cc-info">' + (t.total > 0 ? '已领' + t.claimed + '/' + t.total : '限量发放') + '</div>' +
            '<div class="cc-btn" data-action="claimCoupon" data-id="' + t.id + '">立即领取</div></div></div>';
        }).join('') || '<div class="empty-tip">暂无可领取优惠券</div>';
        document.getElementById('h5CouponList').innerHTML = html;
      }).catch(function () {
        document.getElementById('h5CouponList').innerHTML = '<div class="empty-tip">加载失败</div>';
      });
  }

  function loadH5Activities() {
    if (!PAY.isConfigured()) {
      document.getElementById('h5ActivityList').innerHTML = '<div class="empty-tip">云服务未配置，请用小程序参与秒杀</div>';
      return;
    }
    fetch(PAY.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'listActive' }) })
      .then(function (r) { return r.json(); })
      .then(function (r) {
        if (!r.success || !r.data.length) {
          document.getElementById('h5ActivityList').innerHTML = '<div class="empty-tip">暂无秒杀活动</div>';
          return;
        }
        var html = r.data.map(function (a) {
          return '<div class="act-card"><img class="act-img" src="' + (a.productImage || '') + '" mode="aspectFill" />' +
            '<div class="act-body"><div class="act-name">' + esc(a.productName) + '</div>' +
            '<div class="act-price-row"><span class="act-seckill">￥' + (a.seckillPrice / 100).toFixed(2) + '</span><span class="act-original">￥' + (a.originalPrice / 100).toFixed(2) + '</span></div>' +
            '<div class="act-meta">仅剩 ' + a.stock + ' 件</div>' +
            '<div class="act-btn" data-action="joinActivity" data-id="' + a.id + '">立即抢购</div></div></div>';
        }).join('');
        document.getElementById('h5ActivityList').innerHTML = html;
      }).catch(function () {
        document.getElementById('h5ActivityList').innerHTML = '<div class="empty-tip">加载失败</div>';
      });
  }

  function claimH5Coupon(templateId) {
    if (!PAY.isConfigured()) { toast('请用小程序领券'); return; }
    fetch(PAY.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'claim', templateId: templateId }) })
      .then(function (r) { return r.json(); })
      .then(function (r) {
        if (r.success) { toast('领取成功'); loadH5Coupons(); }
        else { toast(r.error || '领取失败'); }
      }).catch(function () { toast('网络异常'); });
  }

  function joinH5Activity(activityId) {
    if (!PAY.isConfigured()) { toast('请用小程序参与秒杀'); return; }
    fetch(PAY.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'join', activityId: activityId }) })
      .then(function (r) { return r.json(); })
      .then(function (r) {
        if (r.success) { toast('抢购成功！'); loadH5Activities(); }
        else { toast(r.error || '抢购失败'); }
      }).catch(function () { toast('网络异常'); });
  }

  /* 补充动作：分类筛选、默认地址开关 */
  var _baseHandle = handleAction;
  handleAction = function (act, ctx) {
    if (act === 'catFilter') { navigate('category', { cat: ctx.value }, 'replace'); return; }
    if (act === 'claimCoupon') { claimH5Coupon(ctx.value); return; }
    if (act === 'joinActivity') { joinH5Activity(ctx.value); return; }
    if (act === 'goCoupon') { navigate('coupon'); return; }
    if (act === 'goActivity') { navigate('activity'); return; }
    if (act === 'toggleDefault') {
      var wrap = ctx.el, on = wrap.getAttribute('data-on') !== '1';
      wrap.setAttribute('data-on', on ? '1' : '0');
      wrap.classList.toggle('on', on);
      if (pageState.addrForm) pageState.addrForm.isDefault = on;
      return;
    }
    _baseHandle(act, ctx);
  };

  /* ---------------- 启动 ---------------- */
  /* 小程序后台维护的云端商品同步到 H5（云端优先，失败保留静态种子） */
  function syncProductsFromCloud() {
    try {
      if (!PAY.isConfigured || !PAY.isConfigured()) return;
      fetch(PAY.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'listProducts' }) })
        .then(function (r) { return r.json(); })
        .then(function (r) {
          if (!r || !r.success || !Array.isArray(r.data) || r.data.length === 0) return;
          var list = r.data.map(function (p) {
            var q = Object.assign({}, p);
            if (q.image) q.image = String(q.image).replace(/^\/+/, ''); // 云图字段 /images/x -> images/x
            return q;
          });
          // 云端若无虚拟补差商品，保留静态种子的 0.01 测试商品，避免 H5 支付测试失效
          var hasVirtual = list.some(function (p) { return p.virtual === true; });
          if (!hasVirtual) {
            var seedVirtual = D.PRODUCTS.find(function (p) { return p.virtual === true; });
            if (seedVirtual) list.push(Object.assign({}, seedVirtual));
          }
          // 原地替换 PRODUCTS（各渲染器共用同一引用），随后重渲染当前页
          Array.prototype.splice.apply(PRODUCTS, [0, PRODUCTS.length].concat(list));
          render();
        })
        .catch(function () {});
    } catch (e) {}
  }

  function init() {
    // 推广归因：分享链接 ?p=CODE（路径参数或 hash 参数），本地归因 30 天
    try {
      var m = (location.search || '').match(/[?&]p=([^&]+)/);
      if (m && m[1]) S.promoter.save(decodeURIComponent(m[1]));
    } catch (e) {}
    var h0 = parseHash();
    try { if (h0.params && h0.params.p) S.promoter.save(h0.params.p); } catch (e) {}
    if (!location.hash) history.replaceState(null, '', '#/home');
    if (TAB_PAGES[h0.path]) {
      stack = [{ path: h0.path, params: h0.params, title: TAB_TITLE[h0.path] }];
    } else {
      stack = [{ path: 'home', params: {}, title: TAB_TITLE.home },
               { path: h0.path, params: h0.params, title: '钰洛禾农业园' }];
    }
    current = stack[stack.length - 1];
    render();
    syncProductsFromCloud();
    // 状态栏时间
    try {
      var d = new Date();
      $('sbTime').textContent = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    } catch (e) {}
  }
  init();

})(window);

