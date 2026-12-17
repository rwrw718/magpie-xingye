// 回归：think_process 只能从 poll_message 拿（WS 帧不带）—— 2026-12-05
//
// 用户报障「没有返回 think 的内容」。抓包（ProxyPin）证明：
//   · WS 帧的 v2:customExts 只有 {msg, voice_duration_ms, custom_mid}；
//   · 带 think_process 的消息只在 POST /connection/poll_message 的响应里，
//     且 payload 是 base64 JSON。
// 本文件锁住解码逻辑与「think 只在 poll 里」这个事实。
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodePolledMessage, thinkOf, pollExtra } from '../lib/poll.mjs';
import { generateDevice } from '../lib/device.mjs';

// 真机抓包样本（奶蛙，思考档，2026-12-05）
const REAL_PAYLOAD = 'eyJmcm9tX2ltX2lkIjoibl9fXzEwMDAwMDAwMDAwMDAwMiIsInRvX2ltX2lkIjoidV9fXzEwMDAwMDAwMDAwMDAwMSIsIm1zZyI6IuS9oOWlveWRgO+8jOS7iuWkqei/h+W+l+aAjuS5iOagtyIsInRpbWVzdGFtcCI6MTc5NjQxMjQxMTE2MCwiaW5kZXgiOjAsImlzX2ZpbmlzaCI6dHJ1ZSwiY2hhdF9pZCI6Im5fX18xMDAwMDAwMDAwMDAwMDIiLCJleHQiOnsidHJhY2VfaWQiOiIwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwYWJjZCIsInZlcnNpb24iOjEsIm5lZWRfbG9hZGluZyI6ZmFsc2UsImN1c3RvbV9taWQiOiI0NzAwMDAwMDAwMDAwMDEiLCJ1c2VyX21zZ19yZWNlaXZlX3RpbWUiOjE3OTY0MTI0MDg3NTIsInVzZXJfbXNnX3ByZV9jaGVja190aW1lIjoxNzk2NDEyNDA5MDMzLCJtc2dfc2VuZF90aW1lIjoxNzk2NDEyNDExMTYwLCJyZXBseV9mb3JfY3VzdG9tX2lkIjoiNDcwMDAwMDAwMDAwMDAwIiwiZGlzcGxheV9jb250cm9sIjp7ImVuYWJsZV90eXBld3JpdGVyIjp0cnVlfSwic2VydmVyX3RpbWVzdGFtcCI6MTc5NjQxMjQxMTE2MH0sInYyOmN1c3RvbUV4dHMiOnsibXNnIjoi5L2g5aW95ZGA77yM5LuK5aSp6L+H5b6X5oCO5LmI5qC3Iiwidm9pY2VfZHVyYXRpb25fbXMiOiIyMDMwIiwiY3VzdG9tX21pZCI6IjQ3MDAwMDAwMDAwMDAwMSIsInRoaW5rX3Byb2Nlc3MiOiLnlKjmiLflhYjlvIDlj6PmiZPkuobmi5vlkbzigKbigKbpgqPlsLHlhYjlm57kuIDlj6XjgIzkvaDlpb3jgI3vvIzliKvmioror53or7TlvpflpKrmu6HjgIIiLCJ0aGlua19wcm9jZXNzX3ZvaWNlX2R1cmF0aW9uX21zIjoiMTMyNDYifSwiY3VzdG9tX2V2ZW50Ijoidm9pY2UifQ==';

test('decodePolledMessage：真实抓包能解出 think_process', () => {
  const f = decodePolledMessage({ biz_type: 2, seq_id: 1700000000000001, payload: REAL_PAYLOAD });
  assert.ok(f, '应能解码');
  assert.equal(f.from_im_id, 'n___100000000000002');
  const t = thinkOf(f);
  assert.ok(t.length > 20, 'think_process 应有内容');
  assert.ok(t.includes('你好'), '样本里应含「你好」');
});

test('thinkOf：没有 think_process 时返回空串，不抛', () => {
  assert.equal(thinkOf({ 'v2:customExts': { msg: 'x' } }), '');
  assert.equal(thinkOf({}), '');
  assert.equal(thinkOf(null), '');
});

test('decodePolledMessage：非聊天 biz_type 一律跳过', () => {
  assert.equal(decodePolledMessage({ biz_type: 6, payload: REAL_PAYLOAD }), null);
  assert.equal(decodePolledMessage({ biz_type: 10, payload: REAL_PAYLOAD }), null);
});

test('decodePolledMessage：坏 payload / 缺字段返回 null', () => {
  assert.equal(decodePolledMessage(null), null);
  assert.equal(decodePolledMessage({}), null);
  assert.equal(decodePolledMessage({ payload: 'not-base64!!' }), null);
  assert.equal(decodePolledMessage({ payload: Buffer.from('{"x":1}').toString('base64') }), null);
});

test('pollExtra：必须带 client_sys_ts，且 sm_device_id/timezone_id 取自账号指纹', () => {
  const fp = generateDevice();
  const e = pollExtra({ device: fp });
  assert.ok(e.client_sys_ts, 'client_sys_ts 是必需项');
  assert.match(e.client_sys_ts, /^\d{13}$/);
  assert.equal(e.sm_device_id, fp.smDeviceId, 'sm_device_id 必须来自这账号的指纹');
  assert.equal(e.timezone_id, fp.timezoneId);
});
