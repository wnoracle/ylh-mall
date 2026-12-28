const store = require('./utils/store');
const auth = require('./utils/auth');
const cbase = require('./utils/cloudbase-config');
const productCloud = require('./utils/product-cloud');
const promoter = require('./utils/promoter');

App({
    globalData: {
        appName: '钰洛禾农业园',
        cloudReady: false,
        signedIn: false
    },

    onLaunch(options) {
        // 启动链路整体兜底：真机上任一初始化步骤意外抛错都不应阻断 App 启动，
        // 首页是纯本地渲染，只要 App 注册成功就一定能打开。
        try {
            // 推广归因：冷启动携带推广码参数（options.query）时本地归因 30 天
            promoter.saveFromOptions(options);
        } catch (e) {}
        try {
            // 微信云开发支付：未配置时静默跳过，不影响本地浏览
            cbase.initCloud();
        } catch (e) {}
        try { this.refreshCartBadge(); } catch (e) {}
        try {
            // 云端登录/同步是可选增强，失败不影响本地浏览
            this.initCloud();
        } catch (e) {}
        try {
            // 云数据库集合 + 首次自动装货：云函数部署后自动初始化一次（带本地标记，不重复）
            this.initDatabase();
        } catch (e) {}
        try {
            // 商品数据：先用本地缓存秒开，再异步拉云端覆盖（原地更新 PRODUCTS 引用）
            this.refreshProducts();
        } catch (e) {}
    },

    /** 静默刷新云端商品；失败时保留本地商品，不影响浏览。force=true 忽略节流 */
    refreshProducts(force) {
        try {
            const now = Date.now();
            if (!force && this._lastProdRefresh && (now - this._lastProdRefresh) < 15000) return;
            this._lastProdRefresh = now;
            productCloud.refresh().then(function () {
                // 通知各页面重新取数（页面 onShow 会重新读取 PRODUCTS 引用）
            }).catch(function () {});
        } catch (e) {}
    },

    /** 静默初始化云数据库集合；云函数未部署或失败时不影响商城 */
    initDatabase() {
        try {
            if (!cbase.isCloudReady()) return;
            if (!wx.cloud || !wx.cloud.callFunction) return;
            // 已成功初始化过则跳过（版本号升级可强制再跑一次，例如新增了自动装货逻辑）
            // v4：新增客户档案 ylh_customers 与经营待办 ylh_tasks 两个集合
            // v5：新增优惠券 ylh_coupons / ylh_user_coupons 与秒杀活动 ylh_activities / ylh_activity_records
            const INIT_FLAG = 'ylh_db_init_v5';
            try {
                if (wx.getStorageSync(INIT_FLAG)) return;
            } catch (e) {}
            wx.cloud.callFunction({
                name: 'initDatabase',
                data: {},
                success: (res) => {
                    const result = res && res.result;
                    if (result && result.success) {
                        try { wx.setStorageSync(INIT_FLAG, Date.now()); } catch (e) {}
                        console.log('[钰洛禾] 云数据库集合已就绪', result.seed || '');
                        // 建库云函数可能刚装入种子商品，立即刷新一次让首页显示云端货
                        this.refreshProducts();
                    } else {
                        console.warn('[钰洛禾] 云数据库初始化未完全成功', result);
                    }
                },
                fail: () => {
                    // 云函数尚未上传部署时静默失败，不影响商城
                }
            });
        } catch (e) {
        }
    },

    onShow(options) {
        try { promoter.saveFromOptions(options); } catch (e) {}
        this.refreshCartBadge();
        // 回到前台时刷新商品，管理员在别处改价也能及时看到
        this.refreshProducts();
    },

    /** 已停用 WorkBuddy 云会话；数据走本地 + 微信云开发 wx.cloud，启动不再发起废弃登录 */
    async initCloud() {
        return;
    },

    /** 手动登录入口（个人中心调用）：使用本地会话 + 微信云开发，不再弹「云服务暂不可用」 */
    async login() {
        try { cbase.initCloud(); } catch (e) {}
        const user = store.user.get() || {};
        const session = {
            user: {
                id: 'wx-' + (user.nickname || 'local'),
                nickname: user.nickname || '微信用户'
            }
        };
        store.setSession(session);
        this.globalData.signedIn = true;
        this.globalData.cloudReady = !!(wx.cloud && wx.cloud.callFunction);
        this.refreshCartBadge();
        return { success: true, user: session.user };
    },

    async logout() {
        await auth.signOut();
        store.setSession(null);
        this.globalData.signedIn = false;
        this.globalData.cloudReady = false;
    },

    refreshCartBadge() {
        try {
            const count = store.cart.count();
            if (count > 0) {
                wx.setTabBarBadge({ index: 2, text: count > 99 ? '99+' : String(count) });
            } else {
                wx.removeTabBarBadge({ index: 2 });
            }
        } catch (e) {
        }
    }
});
