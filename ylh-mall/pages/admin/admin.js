/**
 * 商品管理后台页面
 * 进入需管理员口令（与云函数 manageProducts 的 ADMIN_TOKEN 一致）。
 * 口令验证通过后本地记住（storage），本次登录期免重复输入。
 */
const productCloud = require('../../utils/product-cloud');
const { CATEGORIES } = require('../../utils/data');

const TOKEN_KEY = 'ylh_admin_token';
// 与云函数 ADMIN_TOKEN 保持一致；用户可在云函数里改口令后同步改这里
const DEFAULT_TOKEN = 'ylh-admin-2026';

Page({
  data: {
    authed: false,
    tokenInput: '',
    products: [],
    loading: false,
    categories: CATEGORIES.filter(function (c) { return c.id !== 'all'; }),
    // 经营待办与运营方案
    todos: [],
    todoLoading: false,
    plan: null,
    // 编辑弹层
    editing: false,
    editIndex: -1,
    form: {},
    uploading: false,
    saving: false,
    // 优惠券管理
    showCoupon: false,
    coupons: [],
    couponForm: null,
    couponSaving: false,
    // 秒杀活动管理
    showActivity: false,
    activities: [],
    activityForm: null,
    activitySaving: false,
    // 新手引导
    showGuide: false
  },

  onLoad() {
    const token = wx.getStorageSync(TOKEN_KEY);
    if (token) {
      this.setData({ authed: true });
      this.loadProducts();
      this.loadTodos();
      // 首次进入显示新手引导
      const guideKey = 'ylh_admin_guide_shown';
      if (!wx.getStorageSync(guideKey)) {
        this.setData({ showGuide: true });
        wx.setStorageSync(guideKey, true);
      }
    }
  },

  // ---------- 口令验证 ----------
  onTokenInput(e) {
    this.setData({ tokenInput: e.detail.value });
  },

  doAuth() {
    const token = (this.data.tokenInput || '').trim();
    if (!token) {
      wx.showToast({ title: '请输入管理口令', icon: 'none' });
      return;
    }
    const self = this;
    wx.showLoading({ title: '验证中' });
    wx.cloud.callFunction({
      name: 'manageProducts',
      data: { action: 'auth', token: token },
      success: function (res) {
        wx.hideLoading();
        const r = res && res.result;
        if (r && r.success && r.data && r.data.authed) {
          try { wx.setStorageSync(TOKEN_KEY, token); } catch (e) {}
          self.setData({ authed: true, tokenInput: '' });
          self.loadProducts();
          self.loadTodos();
        } else {
          wx.showToast({ title: '口令不正确', icon: 'none' });
        }
      },
      fail: function () {
        wx.hideLoading();
        wx.showToast({ title: '云函数未部署或网络异常', icon: 'none' });
      }
    });
  },

  changeToken() {
    const self = this;
    wx.showModal({
      title: '管理口令',
      content: '当前口令已保存，输入新口令可替换（需与云函数一致）',
      editable: true,
      placeholderText: '输入新的管理口令',
      success(res) {
        if (res.confirm && res.content && res.content.trim()) {
          try { wx.setStorageSync(TOKEN_KEY, res.content.trim()); } catch (e) {}
          wx.showToast({ title: '已更新本地口令', icon: 'success' });
        }
      }
    });
  },

  /** 进入推广管理后台（达人/驿站推广码 + 佣金对账，同一口令） */
  goPromoterAdmin() {
    wx.navigateTo({ url: '/pages/admin-promoter/admin-promoter' });
  },

  /** 进入客户管理工作台（客户档案 + 标签备注，同一口令） */
  goCustomerAdmin() {
    wx.navigateTo({ url: '/pages/admin-customer/admin-customer' });
  },

  /** 自动待办：先生成（幂等）再读取，失败静默不打扰主流程 */
  loadTodos() {
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    if (!token) return;
    const self = this;
    this.setData({ todoLoading: true });
    wx.cloud.callFunction({
      name: 'workbench',
      data: { action: 'buildTasks', token: token },
      success: function () {
        wx.cloud.callFunction({
          name: 'workbench',
          data: { action: 'listTasks', token: token, status: 'pending' },
          success: function (res) {
            const r = res && res.result;
            const list = (r && r.success && r.data && r.data.list) || [];
            self.setData({ todos: list.slice(0, 8), todoLoading: false });
          },
          fail: function () { self.setData({ todoLoading: false }); }
        });
      },
      fail: function () { self.setData({ todoLoading: false }); }
    });
  },

  /** 把一条待办标记为已处理 */
  markTask(e) {
    const key = e.currentTarget.dataset.key;
    if (!key) return;
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    const self = this;
    wx.cloud.callFunction({
      name: 'workbench',
      data: { action: 'updateTask', token: token, taskKey: key, status: 'done' },
      success: function (res) {
        const r = res && res.result;
        if (r && r.success) {
          self.setData({
            todos: self.data.todos.filter(function (t) { return t.taskKey !== key; })
          });
          wx.showToast({ title: '已处理', icon: 'success' });
        } else {
          wx.showToast({ title: (r && r.error) || '操作失败', icon: 'none' });
        }
      },
      fail: function () { wx.showToast({ title: '网络异常', icon: 'none' }); }
    });
  },

  /** 生成本周运营方案（有 AI 密钥走 AI，否则规则模板） */
  genPlan() {
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    if (!token) return;
    const self = this;
    wx.showLoading({ title: '生成中' });
    wx.cloud.callFunction({
      name: 'workbench',
      data: { action: 'generatePlan', token: token },
      success: function (res) {
        wx.hideLoading();
        const r = res && res.result;
        if (r && r.success && r.data) {
          self.setData({ plan: r.data });
        } else {
          wx.showToast({ title: (r && r.error) || '生成失败', icon: 'none' });
        }
      },
      fail: function () {
        wx.hideLoading();
        wx.showToast({ title: '网络异常', icon: 'none' });
      }
    });
  },

  closePlan() {
    this.setData({ plan: null });
  },

  /** 导出订单为 CSV（复制到剪贴板，可粘贴到 Excel） */
  exportOrders() {
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    const self = this;
    wx.showLoading({ title: '导出中' });
    wx.cloud.callFunction({
      name: 'workbench',
      data: { action: 'exportOrders', token: token },
      success(res) {
        wx.hideLoading();
        const r = res && res.result;
        if (r && r.success && r.data && r.data.csv) {
          wx.setClipboardData({
            data: r.data.csv,
            success() {
              wx.showModal({
                title: '导出成功',
                content: '已复制 ' + r.data.count + ' 条订单到剪贴板，可粘贴到 Excel。',
                showCancel: false
              });
            }
          });
        } else {
          wx.showToast({ title: (r && r.error) || '导出失败', icon: 'none' });
        }
      },
      fail() {
        wx.hideLoading();
        wx.showToast({ title: '网络异常', icon: 'none' });
      }
    });
  },

  /* ---------- 优惠券管理 ---------- */
  goCouponAdmin() {
    this.setData({ showCoupon: true });
    this.loadCoupons();
  },
  closeCoupon() {
    this.setData({ showCoupon: false });
  },
  loadCoupons() {
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    const self = this;
    wx.cloud.callFunction({
      name: 'coupon',
      data: { action: 'listTemplatesAdmin', token: token },
      success(res) {
        const r = res && res.result;
        if (r && r.success && Array.isArray(r.data)) {
          const TYPE_TEXT = { fullcut: '满减券', newuser: '新人券', festival: '节日券' };
          const list = r.data.map(function (c) {
            return Object.assign({}, c, {
              typeText: TYPE_TEXT[c.type] || c.type,
              thresholdText: c.threshold > 0 ? '满' + (c.threshold / 100).toFixed(0) + '元' : '无门槛',
              discountText: '减' + (c.discount / 100).toFixed(2) + '元'
            });
          });
          self.setData({ coupons: list });
        }
      },
      fail() {}
    });
  },
  addCoupon() {
    this.setData({
      couponForm: { name: '', type: 'fullcut', threshold: '', discount: '', total: '', perUserLimit: '1' }
    });
  },
  editCoupon(e) {
    const id = e.currentTarget.dataset.id;
    const c = this.data.coupons.find(function (x) { return x.id === id; });
    if (!c) return;
    this.setData({
      couponForm: {
        id: c.id, name: c.name, type: c.type,
        threshold: c.threshold > 0 ? String(c.threshold / 100) : '',
        discount: String(c.discount / 100),
        total: c.total > 0 ? String(c.total) : '',
        perUserLimit: String(c.perUserLimit || 1)
      }
    });
  },
  closeCouponForm() {
    this.setData({ couponForm: null });
  },
  onCouponInput(e) {
    const patch = {};
    patch['couponForm.' + e.currentTarget.dataset.field] = e.detail.value;
    this.setData(patch);
  },
  pickCouponType(e) {
    this.setData({ 'couponForm.type': e.currentTarget.dataset.type });
  },
  saveCoupon() {
    if (this.data.couponSaving) return;
    const f = this.data.couponForm;
    if (!f || !f.name || !f.name.trim()) { wx.showToast({ title: '请填券名称', icon: 'none' }); return; }
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    const self = this;
    this.setData({ couponSaving: true });
    wx.cloud.callFunction({
      name: 'coupon',
      data: {
        action: 'saveTemplate', token: token,
        template: {
          id: f.id || undefined,
          name: f.name.trim(), type: f.type,
          threshold: Math.round((parseFloat(f.threshold) || 0) * 100),
          discount: Math.round((parseFloat(f.discount) || 0) * 100),
          total: parseInt(f.total) || 0,
          perUserLimit: parseInt(f.perUserLimit) || 1,
          status: 'active'
        }
      },
      success(res) {
        self.setData({ couponSaving: false, couponForm: null });
        const r = res && res.result;
        if (r && r.success) {
          wx.showToast({ title: '已保存', icon: 'success' });
          self.loadCoupons();
        } else {
          wx.showToast({ title: (r && r.error) || '保存失败', icon: 'none' });
        }
      },
      fail() {
        self.setData({ couponSaving: false });
        wx.showToast({ title: '网络异常', icon: 'none' });
      }
    });
  },
  deleteCoupon(e) {
    const id = e.currentTarget.dataset.id;
    const self = this;
    wx.showModal({
      title: '删除优惠券', content: '确定删除？', success(res) {
        if (!res.confirm) return;
        const token = wx.getStorageSync(TOKEN_KEY) || '';
        wx.cloud.callFunction({
          name: 'coupon', data: { action: 'deleteTemplate', token: token, id: id },
          success(r) {
            if (r && r.success) { wx.showToast({ title: '已删除', icon: 'success' }); self.loadCoupons(); }
            else { wx.showToast({ title: (r && r.error) || '删除失败', icon: 'none' }); }
          }
        });
      }
    });
  },

  /* ---------- 秒杀活动管理 ---------- */
  goActivityAdmin() {
    this.setData({ showActivity: true });
    this.loadActivities();
  },
  closeActivity() {
    this.setData({ showActivity: false });
  },
  loadActivities() {
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    const self = this;
    wx.cloud.callFunction({
      name: 'activity',
      data: { action: 'listAdmin', token: token },
      success(res) {
        const r = res && res.result;
        if (r && r.success && Array.isArray(r.data)) {
          const STATUS_TEXT = { active: '进行中', inactive: '未开始/已结束' };
          const list = r.data.map(function (a) {
            return Object.assign({}, a, {
              seckillPriceText: (a.seckillPrice / 100).toFixed(2),
              originalPriceText: (a.originalPrice / 100).toFixed(2),
              statusText: STATUS_TEXT[a.status] || a.status,
              productName: a.productName || ''
            });
          });
          self.setData({ activities: list });
        }
      },
      fail() {}
    });
  },
  addActivity() {
    this.setData({
      activityForm: { title: '', productId: '', productName: '', originalPrice: '', seckillPrice: '', stock: '', sort: '0', startAt: '', endAt: '' }
    });
  },
  editActivity(e) {
    const id = e.currentTarget.dataset.id;
    const a = this.data.activities.find(function (x) { return x.id === id; });
    if (!a) return;
    this.setData({
      activityForm: {
        id: a.id, title: a.title, productId: a.productId, productName: a.productName || '',
        originalPrice: String(a.originalPrice / 100), seckillPrice: String(a.seckillPrice / 100),
        stock: String(a.stock), sort: String(a.sort || 0),
        startAt: a.startAt || '', endAt: a.endAt || ''
      }
    });
  },
  closeActivityForm() {
    this.setData({ activityForm: null });
  },
  onActivityInput(e) {
    const patch = {};
    patch['activityForm.' + e.currentTarget.dataset.field] = e.detail.value;
    this.setData(patch);
  },
  onActivityProductPick(e) {
    const idx = e.detail.value;
    const p = this.data.products[idx];
    if (!p) return;
    this.setData({
      'activityForm.productId': p.id,
      'activityForm.productName': p.name,
      'activityForm.originalPrice': String(p.price / 100)
    });
  },
  saveActivity() {
    if (this.data.activitySaving) return;
    const f = this.data.activityForm;
    if (!f || !f.title || !f.title.trim()) { wx.showToast({ title: '请填活动名称', icon: 'none' }); return; }
    if (!f.productId) { wx.showToast({ title: '请选择商品', icon: 'none' }); return; }
    if (!f.seckillPrice) { wx.showToast({ title: '请填秒杀价', icon: 'none' }); return; }
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    const self = this;
    this.setData({ activitySaving: true });
    wx.cloud.callFunction({
      name: 'activity',
      data: {
        action: 'save', token: token,
        activity: {
          id: f.id || undefined, title: f.title.trim(), productId: f.productId,
          productName: f.productName, originalPrice: Math.round((parseFloat(f.originalPrice) || 0) * 100),
          seckillPrice: Math.round((parseFloat(f.seckillPrice) || 0) * 100),
          stock: Math.max(1, parseInt(f.stock) || 1),
          startAt: f.startAt || '', endAt: f.endAt || '',
          sort: parseInt(f.sort) || 0, status: 'active'
        }
      },
      success(res) {
        self.setData({ activitySaving: false, activityForm: null });
        const r = res && res.result;
        if (r && r.success) { wx.showToast({ title: '已保存', icon: 'success' }); self.loadActivities(); }
        else { wx.showToast({ title: (r && r.error) || '保存失败', icon: 'none' }); }
      },
      fail() { self.setData({ activitySaving: false }); wx.showToast({ title: '网络异常', icon: 'none' }); }
    });
  },
  deleteActivity(e) {
    const id = e.currentTarget.dataset.id;
    const self = this;
    wx.showModal({
      title: '删除活动', content: '确定删除？', success(res) {
        if (!res.confirm) return;
        const token = wx.getStorageSync(TOKEN_KEY) || '';
        wx.cloud.callFunction({
          name: 'activity', data: { action: 'delete', token: token, id: id },
          success(r) {
            if (r && r.success) { wx.showToast({ title: '已删除', icon: 'success' }); self.loadActivities(); }
            else { wx.showToast({ title: (r && r.error) || '删除失败', icon: 'none' }); }
          }
        });
      }
    });
  },

  /** 进入驿站管理专用页 */
  goStationAdmin() {
    wx.navigateTo({ url: '/pages/admin-station/admin-station' });
  },

  /** 进入订单发货管理页 */
  goOrderAdmin() {
    wx.navigateTo({ url: '/pages/admin-orders/admin-orders' });
  },

  closeGuide() {
    this.setData({ showGuide: false });
  },

  /** 进入素材管理（复用 material 云函数的 listAdmin） */
  goMaterialAdmin() {
    wx.showToast({ title: '素材管理请在后台 Web 端操作', icon: 'none' });
  },

  logout() {
    const self = this;
    wx.showModal({
      title: '退出管理',
      content: '退出后需重新输入口令',
      success(res) {
        if (res.confirm) {
          try { wx.removeStorageSync(TOKEN_KEY); } catch (e) {}
          self.setData({ authed: false, products: [] });
        }
      }
    });
  },

  /**
   * 后台改动后的统一收尾：清缓存 → 拉云端最新 → 同步内存 PRODUCTS → 重载列表。
   * 这样顾客端下次进入任意页面（onShow 重新读取 PRODUCTS）即可看到改动，无需重启小程序。
   */
  applyAndReload() {
    const self = this;
    productCloud.clearCache();
    productCloud.refresh().then(function () {
      self.loadProducts();
      if (getApp && getApp().refreshProducts) getApp().refreshProducts(true);
    }).catch(function () {
      self.loadProducts();
    });
  },

  // ---------- 商品列表 ----------
  loadProducts() {
    const self = this;
    this.setData({ loading: true });
    wx.cloud.callFunction({
      name: 'manageProducts',
      data: { action: 'list' },
      success: function (res) {
        self.setData({ loading: false });
        const r = res && res.result;
        if (r && r.success && Array.isArray(r.data)) {
          const cats = self.data.categories;
          const products = r.data.map(function (p) {
            const cat = cats.find(function (c) { return c.id === p.category; });
            const hasStock = p.stock !== undefined && p.stock !== null;
            return Object.assign({}, p, {
              categoryName: cat ? cat.name : (p.category || ''),
              stockText: hasStock ? (p.stock + ' 件') : '未设库存',
              saleText: p.onSale === false ? '已下架' : '在售',
              lowStock: hasStock && Number(p.stock) <= 10
            });
          });
          self.setData({ products: products });
        } else {
          wx.showToast({ title: '读取商品失败', icon: 'none' });
        }
      },
      fail: function () {
        self.setData({ loading: false });
        wx.showToast({ title: '云函数未部署', icon: 'none' });
      }
    });
  },

  // ---------- 新增 / 编辑 ----------
  addProduct() {
    this.setData({
      editing: true,
      editIndex: -1,
      form: {
        id: 'p' + Date.now(),
        name: '', spec: '200g / 袋', price: '', originalPrice: '',
        category: 'single', categoryName: '小袋装', badge: '', tags: [], brief: '', desc: '',
        weight: '', shelfLife: '18个月', storage: '阴凉干燥处存放',
        origin: '陕西 · 渭南 · 蒲城', tone: 'amber',
        image: '/images/product-200a.jpg', sort: this.data.products.length,
        stock: '', onSale: true
      }
    });
  },

  editProduct(e) {
    const idx = e.currentTarget.dataset.index;
    const p = this.data.products[idx];
    const form = Object.assign({}, p);
    const cat = this.data.categories.find(function (c) { return c.id === p.category; });
    form.categoryName = cat ? cat.name : (p.category || '');
    form.tags = Array.isArray(p.tags) ? p.tags.join('、') : (p.tags || '');
    // 云端存的是「分」，表单填的是「元」：编辑时先换算回元，避免保存时价格放大 100 倍
    form.price = p.price ? String(p.price / 100) : '';
    form.originalPrice = p.originalPrice ? String(p.originalPrice / 100) : '';
    // 库存：云端可能是未设置，转成空字符串便于输入
    form.stock = (p.stock === undefined || p.stock === null) ? '' : String(p.stock);
    form.onSale = p.onSale !== false;
    this.setData({ editing: true, editIndex: idx, form: form });
  },

  onFormInput(e) {
    const field = e.currentTarget.dataset.field;
    const patch = {};
    patch['form.' + field] = e.detail.value;
    this.setData(patch);
  },

  onCategoryPick(e) {
    // picker 的 range 是过滤后的 categories（不含"全部"），必须按同一个数组取索引，
    // 否则选"小袋装"会错存成"全部"。
    const picked = this.data.categories[e.detail.value];
    if (!picked) return;
    this.setData({ 'form.category': picked.id, 'form.categoryName': picked.name });
  },

  onSaleChange(e) {
    this.setData({ 'form.onSale': !!e.detail.value });
  },

  /**
   * 选择本地图片并上传到微信云存储，成功后把返回的 fileID 写入表单 image 字段。
   * 顾客端 <image src="cloud://..."> 原生支持云存储 fileID，无需额外转换。
   */
  chooseImage() {
    const self = this;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: function (res) {
        const file = res.tempFiles && res.tempFiles[0];
        if (!file) return;
        self.uploadImage(file.tempFilePath);
      },
      fail: function (err) {
        // 用户取消选择不提示
        if (err && err.errMsg && err.errMsg.indexOf('cancel') === -1) {
          wx.showToast({ title: '选择图片失败', icon: 'none' });
        }
      }
    });
  },

  uploadImage(filePath) {
    const self = this;
    if (!wx.cloud || !wx.cloud.uploadFile) {
      wx.showToast({ title: '云开发不可用', icon: 'none' });
      return;
    }
    this.setData({ uploading: true });
    wx.showLoading({ title: '上传中' });
    // 云存储路径：product-images/时间戳-随机数.扩展名
    const ext = (filePath.match(/\.([a-zA-Z0-9]+)$/) || [])[1] || 'jpg';
    const cloudPath = 'product-images/' + Date.now() + '-' + Math.floor(Math.random() * 100000) + '.' + ext;
    wx.cloud.uploadFile({
      cloudPath: cloudPath,
      filePath: filePath,
      success: function (res) {
        wx.hideLoading();
        self.setData({ uploading: false });
        if (res && res.fileID) {
          self.setData({ 'form.image': res.fileID });
          wx.showToast({ title: '图片已上传', icon: 'success' });
        } else {
          wx.showToast({ title: '上传未返回地址', icon: 'none' });
        }
      },
      fail: function () {
        wx.hideLoading();
        self.setData({ uploading: false });
        wx.showToast({ title: '上传失败，请重试', icon: 'none' });
      }
    });
  },

  // 弹层内部的 catchtap：吃掉冒泡，避免点弹层内任何地方都触发遮罩的 cancelEdit
  onModalTap() {},

  cancelEdit() {
    if (this.data.saving) return; // 保存中不允许关闭，避免误触丢数据
    this.setData({ editing: false, editIndex: -1, form: {} });
  },

  // 把用户输入的「元」安全解析为「分」：去掉非数字/小数点字符，再四舍五入。
  // 这样即使输入了空格、中文全角符号也不会得到 NaN 或 0。
  toFen(value) {
    if (value === null || value === undefined) return 0;
    const cleaned = String(value).replace(/[^0-9.]/g, '');
    const num = parseFloat(cleaned);
    if (!isFinite(num) || num < 0) return 0;
    return Math.round(num * 100);
  },

  saveProduct() {
    if (this.data.saving) return; // 防重复点击
    const f = this.data.form;
    if (!f.name || !f.name.trim()) {
      wx.showToast({ title: '请填商品名称', icon: 'none' });
      return;
    }
    const product = Object.assign({}, f, {
      name: f.name.trim(),
      price: this.toFen(f.price),               // 元 → 分（健壮解析）
      originalPrice: this.toFen(f.originalPrice),
      tags: typeof f.tags === 'string'
        ? f.tags.split(/[、,，\s]+/).filter(Boolean)
        : (f.tags || [])
    });
    // 库存：留空表示不参与预警，不写成 0
    if (f.stock !== undefined && String(f.stock).trim() !== '') {
      product.stock = Math.max(0, Math.floor(Number(f.stock) || 0));
    } else {
      delete product.stock;
    }
    product.onSale = f.onSale !== false;
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    const self = this;
    this.setData({ saving: true });
    wx.showLoading({ title: '保存中', mask: true });
    wx.cloud.callFunction({
      name: 'manageProducts',
      data: { action: 'save', token: token, product: product },
      success: function (res) {
        wx.hideLoading();
        self.setData({ saving: false });
        const r = res && res.result;
        if (r && r.success) {
          wx.showToast({ title: '已保存', icon: 'success' });
          self.setData({ editing: false, editIndex: -1, form: {} });
          self.applyAndReload();
        } else {
          wx.showToast({ title: (r && r.error) || '保存失败', icon: 'none' });
        }
      },
      fail: function (err) {
        wx.hideLoading();
        self.setData({ saving: false });
        wx.showToast({ title: '保存失败：' + ((err && err.errMsg) || '网络异常'), icon: 'none' });
      }
    });
  },

  removeProduct(e) {
    const idx = e.currentTarget.dataset.index;
    const p = this.data.products[idx];
    const self = this;
    wx.showModal({
      title: '删除商品',
      content: '确定删除「' + p.name + '」？此操作不可恢复。',
      success(res) {
        if (!res.confirm) return;
        const token = wx.getStorageSync(TOKEN_KEY) || '';
        wx.showLoading({ title: '删除中' });
        wx.cloud.callFunction({
          name: 'manageProducts',
          data: { action: 'remove', token: token, id: p.id },
          success: function (r2) {
            wx.hideLoading();
            const r = r2 && r2.result;
            if (r && r.success) {
              wx.showToast({ title: '已删除', icon: 'success' });
              self.applyAndReload();
            } else {
              wx.showToast({ title: (r && r.error) || '删除失败', icon: 'none' });
            }
          },
          fail: function () {
            wx.hideLoading();
            wx.showToast({ title: '云函数未部署', icon: 'none' });
          }
        });
      }
    });
  },

  /** 幂等加入虚拟补差商品：云端没有则以 0.01 元创建，已存在则保留管理员改过的价格 */
  addVirtualProduct() {
    const self = this;
    wx.showModal({
      title: '补差商品',
      content: '加入一个 0.01 元的虚拟商品：免运费、支付后无需发货。已在云端存在时会保留你改过的价格，不会覆盖。',
      success(res) {
        if (!res.confirm) return;
        const token = wx.getStorageSync(TOKEN_KEY) || '';
        wx.showLoading({ title: '处理中' });
        wx.cloud.callFunction({
          name: 'manageProducts',
          data: { action: 'addVirtual', token: token },
          success: function (r2) {
            wx.hideLoading();
            const r = r2 && r2.result;
            if (r && r.success) {
              wx.showToast({ title: '补差商品已就绪', icon: 'success' });
              self.applyAndReload();
            } else {
              wx.showToast({ title: (r && r.error) || '操作失败', icon: 'none' });
            }
          },
          fail: function () {
            wx.hideLoading();
            wx.showToast({ title: '云函数未部署', icon: 'none' });
          }
        });
      }
    });
  },

  seedProducts() {
    const self = this;
    wx.showModal({
      title: '初始化商品',
      content: '把 4 款初始粉条写入云端。已存在的会被覆盖为初始数据，确定继续？',
      success(res) {
        if (!res.confirm) return;
        const token = wx.getStorageSync(TOKEN_KEY) || '';
        wx.showLoading({ title: '初始化中' });
        wx.cloud.callFunction({
          name: 'manageProducts',
          data: { action: 'seed', token: token },
          success: function (r2) {
            wx.hideLoading();
            const r = r2 && r2.result;
            if (r && r.success) {
              wx.showToast({ title: '已初始化', icon: 'success' });
              self.applyAndReload();
            } else {
              wx.showToast({ title: (r && r.error) || '初始化失败', icon: 'none' });
            }
          },
          fail: function () {
            wx.hideLoading();
            wx.showToast({ title: '云函数未部署', icon: 'none' });
          }
        });
      }
    });
  }
});
