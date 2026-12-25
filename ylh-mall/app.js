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

    /** 恢复会话；未登录则自动微信登录（静默），登录后以云端数据为准 */
    async initCloud() {
        try {
            let session = await auth.getSession();
            if (!session) {
                const result = await auth.signInWithWechat();
                session = result && result.data ? result.data : null;
            }
            if (!session || !session.user || !session.user.id) {
                // 预览环境 / 登录开关未开：保持本地可用，不阻塞商城浏览
                return;
            }
            store.setSession(session);
            this.globalData.signedIn = true;
            await store.syncFromCloud();
            this.globalData.cloudReady = true;
            this.refreshCartBadge();
        } catch (e) {
            // 云端初始化失败不影响本地浏览，用户仍可下单（数据本地暂存）
        }
    },

    /** 手动登录入口（个人中心调用），返回是否成功 */
    async login() {
        const result = await auth.signInWithWechat();
        const session = result && result.data ? result.data : null;
        if (session && session.user && session.user.id) {
            store.setSession(session);
            this.globalData.signedIn = true;
            await store.syncFromCloud();
            this.globalData.cloudReady = true;
            this.refreshCartBadge();
            return { success: true, user: session.user };
        }
        return { success: false, error: result && result.error };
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
