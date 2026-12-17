// 宿主契约回归：usage / checkin 必须挂在 auth 下（2026-12-05 修复）
//
// 背景：这两个钩子曾误挂在 server 顶层，导致
//   ① 账号行「暂无额度数据」 ② 签到按钮和自动签到全无
// 宿主只认 auth.usage / auth.checkin（见 newapi-magpie-plugin-guide.md §43、§7、§8）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { XingyePlugin } from '../index.mjs';

const server = await XingyePlugin({});

test('usage 必须挂在 auth 下，不能挂顶层', () => {
  assert.equal(typeof server.auth?.usage, 'function', 'auth.usage 必须是函数');
  assert.equal(server.usage, undefined, '顶层不该有 usage');
});

test('checkin 必须挂在 auth 下，不能挂顶层', () => {
  assert.equal(typeof server.auth?.checkin, 'function', 'auth.checkin 必须是函数');
  assert.equal(server.checkin, undefined, '顶层不该有 checkin');
});

test('auth 必备字段齐全（provider/methods/loader/maxConcurrency）', () => {
  for (const k of ['provider', 'methods', 'loader']) {
    assert.ok(server.auth[k], `auth.${k} 缺失`);
  }
  assert.equal(server.auth.maxConcurrency, 1, 'maxConcurrency 应为 1（按账号计）');
});

test('provider.models 存在且是函数', () => {
  assert.equal(typeof server.provider?.models, 'function');
});
