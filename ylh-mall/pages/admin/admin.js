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
    // 编辑弹层
    editing: false,
    editIndex: -1,
    form: {},
    uploading: false,
    saving: false
  },

  onLoad() {
    const token = wx.getStorageSync(TOKEN_KEY);
    if (token) {
      this.setData({ authed: true });
      this.loadProducts();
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
            return Object.assign({}, p, { categoryName: cat ? cat.name : (p.category || '') });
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
        image: '/images/product-200a.jpg', sort: this.data.products.length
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
