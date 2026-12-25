// Node 16 compat
require('./polyfill');

/**
 * 临时清理函数：删除云端测试用的云函数。
 * 用 @cloudbase/node-sdk 的管理 API 删除，依赖函数运行时的内置凭证。
 */
const cloudbase = require('@cloudbase/node-sdk');

const app = cloudbase.init({
  env: 'wnoracle-d4gpnz6jw73489cae'
});

const TO_DELETE = [
  'big-1mb', 'big-3mb', 'big-6mb',
  'console-test',
  'file-1000', 'file-1500',
  'hello-dep-test', 'hello-require-test',
  'hello-sdk-mini', 'hello-sdk-test',
  'hello-test',
  'probe-sdk'
];

exports.main = async () => {
  const results = [];
  for (const name of TO_DELETE) {
    try {
      await app.deleteFunction({ funcName: name });
      results.push({ name: name, deleted: true });
    } catch (e) {
      results.push({ name: name, deleted: false, error: (e && e.message || String(e)).slice(0, 120) });
    }
  }
  return { total: TO_DELETE.length, results: results };
};
