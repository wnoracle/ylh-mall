#!/usr/bin/env node
/**
 * 钰洛禾商城 · 线上版本号自动同步脚本（零第三方依赖）
 *
 * 背景：
 *   utils/wxpay.js 的 APP_VERSION 已改为运行时读取
 *   wx.getAccountInfoSync().miniProgram.version，线上发布后会自动显示真实版本；
 *   仅当开发版/体验版拿不到 version 时才使用 getAppVersion() 内的兜底版本号。
 *   本脚本用于在 1.3.5 及后续版本发布后，自动把兜底版本号与 VERSION.json
 *   台账同步为线上版本，避免再次出现「客户端版本显示旧号」的问题。
 *
 * 用法：
 *   node scripts/sync-version.js                     查看当前版本与用法（不改动）
 *   node scripts/sync-version.js --version 1.3.5     同步指定版本到兜底值与台账
 *   node scripts/sync-version.js --auto              从微信公众平台后台读取线上版本并同步
 *   node scripts/sync-version.js --watch 300         每 300 秒自动检查后台，发布后自动同步
 *   node scripts/sync-version.js --save-session <token> "<cookie>"  保存后台登录态
 *   node scripts/sync-version.js --version 1.3.5 --dry-run          仅预览改动
 *   node scripts/sync-version.js --version 1.3.5 --commit --push    同步后自动提交推送
 *
 * 获取后台登录态（用于 --auto / --watch）：
 *   1. 浏览器登录 mp.weixin.qq.com 并打开「版本管理」页；
 *   2. F12 -> Network -> 刷新 -> 点击 getcodepage 请求；
 *   3. 从 Request URL 取 token= 后面的数字，从 Request Headers 复制整条 Cookie；
 *   4. 执行 --save-session <token> "<cookie>"（保存于 scripts/.mp-session.json，不入库）。
 *
 * 注意：本脚本只同步本地版本常量与台账，不调用 cli.bat upload，不会触发新一轮审核。
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const WXPAY_FILE = path.join(ROOT, 'utils', 'wxpay.js');
const VERSION_FILE = path.join(ROOT, 'VERSION.json');
const SESSION_FILE = path.join(__dirname, '.mp-session.json');
const VER_RE = /^\d+\.\d+\.\d+$/;
const FALLBACK_RE = /(function getAppVersion\(\)[\s\S]*?return\s+')(\d+\.\d+\.\d+)(')/;

function log(msg) {
  console.log('[sync-version] ' + msg);
}

function die(msg) {
  console.error('[sync-version] 错误：' + msg);
  process.exit(1);
}

function cmpVer(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

function getLocalVersion() {
  if (!fs.existsSync(WXPAY_FILE)) die('找不到 ' + WXPAY_FILE);
  const src = fs.readFileSync(WXPAY_FILE, 'utf8');
  const m = src.match(FALLBACK_RE);
  return m ? m[2] : null;
}

function getSession() {
  if (fs.existsSync(SESSION_FILE)) {
    try {
      const s = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
      if (s.token && s.cookie) return s;
    } catch (e) {}
  }
  if (process.env.MP_TOKEN && process.env.MP_COOKIE) {
    return { token: process.env.MP_TOKEN, cookie: process.env.MP_COOKIE };
  }
  return null;
}

function saveSession(token, cookie) {
  fs.writeFileSync(SESSION_FILE, JSON.stringify({ token, cookie, savedAt: new Date().toISOString() }, null, 2), 'utf8');
  try { fs.chmodSync(SESSION_FILE, 0o600); } catch (e) {}
  log('后台登录态已保存到 ' + SESSION_FILE + '（该文件已加入 .gitignore）');
}

function stripTags(html) {
  return html.replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|\s+/g, ' ')
    .trim();
}

function parseOnlineVersion(html) {
  if (!html || /登录超时|登录已过期|请重新登录|扫码登录/.test(html) && !/线上版本/.test(html)) {
    return { error: '后台登录态已失效，请重新执行 --save-session <token> "<cookie>"' };
  }
  const text = stripTags(html);
  const anchors = ['线上版本', '版本号'];
  for (const a of anchors) {
    const idx = text.indexOf(a);
    if (idx < 0) continue;
    const m = text.slice(idx, idx + 220).match(/\b(\d+\.\d+\.\d+)\b/);
    if (m) return { version: m[1] };
  }
  // 兜底：从页面内嵌 JSON 中查找线上版本字段
  const m = html.match(/online[_-]?version["'\s:=]+["']?(\d+\.\d+\.\d+)/i);
  if (m) return { version: m[1] };
  return { error: '未能从后台页面解析出线上版本号（登录态可能已失效或页面结构变化），请重新执行 --save-session，或直接用 --version 1.3.5 显式同步' };
}

function fetchOnlineVersion(session) {
  const url = 'https://mp.weixin.qq.com/wxamp/wacodepage/getcodepage?token='
    + encodeURIComponent(session.token) + '&lang=zh_CN';
  return new Promise(function (resolve, reject) {
    const req = https.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36',
        'Cookie': session.cookie,
        'Accept': 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8'
      },
      timeout: 15000
    }, function (res) {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', function (c) { body += c; });
      res.on('end', function () {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          resolve({ error: '后台重定向到 ' + res.headers.location + '，登录态可能已失效' });
          return;
        }
        resolve(parseOnlineVersion(body));
      });
    });
    req.on('timeout', function () { req.destroy(new Error('请求超时')); });
    req.on('error', reject);
  });
}

function syncVersion(target, opts) {
  const local = getLocalVersion();
  log('本地兜底版本：' + (local || '未识别') + ' -> 目标版本：' + target);
  if (local && cmpVer(target, local) < 0) {
    log('目标版本低于当前兜底版本，已跳过（避免回退）');
    return false;
  }
  if (opts.dryRun) {
    log('dry-run：将更新 utils/wxpay.js 兜底版本号与 VERSION.json，未写入文件');
    return true;
  }
  const src = fs.readFileSync(WXPAY_FILE, 'utf8');
  if (!FALLBACK_RE.test(src)) die('无法在 utils/wxpay.js 中定位 getAppVersion() 的兜底版本号');
  const updated = src.replace(FALLBACK_RE, function (_, p1, old, p3) {
    return p1 + target + p3;
  });
  fs.writeFileSync(WXPAY_FILE, updated, 'utf8');

  let ledger = {};
  if (fs.existsSync(VERSION_FILE)) {
    try { ledger = JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8')); } catch (e) {}
  }
  ledger.onlineVersion = target;
  ledger.previousVersion = local || ledger.onlineVersion || '';
  ledger.syncedAt = new Date(Date.now() + 8 * 3600 * 1000).toISOString().replace('Z', '+08:00');
  ledger.source = opts.source || 'manual';
  ledger.note = 'APP_VERSION 运行时动态读取 wx.getAccountInfoSync().miniProgram.version，此处仅记录兜底值与发布台账';
  fs.writeFileSync(VERSION_FILE, JSON.stringify(ledger, null, 2) + '\n', 'utf8');

  // 语法校验
  execFileSync(process.execPath, ['--check', WXPAY_FILE], { stdio: 'pipe' });
  log('已更新 utils/wxpay.js 兜底版本号与 VERSION.json，语法校验通过');

  if (opts.commit || opts.push) {
    execFileSync('git', ['add', WXPAY_FILE, path.join(ROOT, 'VERSION.json')], { cwd: ROOT, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', '同步线上版本号至 ' + target], { cwd: ROOT, stdio: 'pipe' });
    log('已提交：同步线上版本号至 ' + target);
    if (opts.push) {
      execFileSync('git', ['-c', 'http.sslVerify=false', 'push', 'origin', 'HEAD'], { cwd: ROOT, stdio: 'pipe' });
      log('已推送到 origin');
    }
  }
  log('完成。无需重新上传小程序包，发布 ' + target + ' 后线上弹窗即自动显示该版本号。');
  return true;
}

async function autoSync(opts) {
  const s = getSession();
  if (!s) {
    die('未找到后台登录态，请先执行：node scripts/sync-version.js --save-session <token> "<cookie>"');
  }
  const r = await fetchOnlineVersion(s);
  if (r.error) die(r.error);
  log('检测到后台线上版本：' + r.version + '（本地兜底：' + getLocalVersion() + '）');
  const local = getLocalVersion();
  if (local && cmpVer(r.version, local) <= 0) {
    log('已是最新，无需同步');
    return false;
  }
  return syncVersion(r.version, Object.assign({ source: 'mp-auto' }, opts));
}

async function main() {
  const args = process.argv.slice(2);
  const opts = {};
  let cmd = 'help';
  let cmdArgs = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--version' || a === '-v') {
      cmd = 'version';
      cmdArgs = [args[++i]];
    } else if (a === '--auto') {
      cmd = 'auto';
    } else if (a === '--watch') {
      cmd = 'watch';
      const next = args[i + 1];
      if (next && /^\d+$/.test(next)) { opts.interval = Number(next); i++; }
    } else if (a === '--save-session') {
      cmd = 'session';
      cmdArgs = [args[++i], args[++i]];
    } else if (a === '--dry-run') {
      opts.dryRun = true;
    } else if (a === '--commit') {
      opts.commit = true;
    } else if (a === '--push') {
      opts.commit = true;
      opts.push = true;
    } else if (a === '--help' || a === '-h') {
      cmd = 'help';
    }
  }

  if (cmd === 'session') {
    if (!cmdArgs[0] || !cmdArgs[1]) die('用法：--save-session <token> "<cookie>"');
    saveSession(cmdArgs[0], cmdArgs[1]);
    return;
  }
  if (cmd === 'version') {
    const v = cmdArgs[0];
    if (!v || !VER_RE.test(v)) die('版本号格式应为 x.y.z，例如 1.3.5');
    syncVersion(v, opts);
    return;
  }
  if (cmd === 'auto') {
    await autoSync(opts);
    return;
  }
  if (cmd === 'watch') {
    const interval = opts.interval || 300;
    log('开始轮询后台线上版本，每 ' + interval + ' 秒一次（Ctrl+C 退出）');
    for (;;) {
      try { await autoSync(opts); }
      catch (e) { log('本次检查失败：' + e.message); }
      await new Promise(function (r) { setTimeout(r, interval * 1000); });
    }
  }
  log('当前本地兜底版本：' + getLocalVersion());
  log('用法：node scripts/sync-version.js --version 1.3.5 | --auto | --watch 300 | --save-session <token> "<cookie>"');
}

main().catch(function (e) { die(e.message || String(e)); });
