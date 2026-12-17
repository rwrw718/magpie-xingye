// 账号级设备指纹：一人一机一指纹，插件不内置任何真机参数 —— 2026-12-17
//
// 约束（用户拍板）：
//   1. 指纹是**账号凭据的一部分**：登录时填写（可留空自动生成），存进该账号状态。
//   2. 源代码里不允许出现任何真实抓包值（OAID / device_id / 机型 / 时区）。
//   3. 同一账号重复登录复用同一套；换机器才换指纹。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  generateDevice, normalizeDevice, parseDeviceInput, deviceOf,
  randomId15, PROFILE_DEFAULTS,
} from '../lib/device.mjs';

test('generateDevice：字段齐全且格式合法', () => {
  const d = generateDevice();
  assert.match(d.oaid, /^[0-9a-f]{64}$/, 'oaid 应为 64 位 hex');
  assert.match(String(d.deviceId), /^\d{15}$/, 'deviceId 应为 15 位数字');
  assert.match(String(d.anonUserId), /^\d{15}$/, 'anonUserId 应为 15 位数字');
  assert.ok(d.smDeviceId.length >= 40, 'smDeviceId 应为 base64 串');
  assert.equal(d.urlSignature, '', 'urlSignature 默认空（多数接口可省略）');
  assert.equal(d.timezoneId, PROFILE_DEFAULTS.timezoneId);
  assert.equal(d.msyncDevModel, d.brand + d.model, 'msync 用「品牌+机型」');
});

test('每次生成都不一样（证明没有内置指纹）', () => {
  const a = generateDevice(), b = generateDevice();
  assert.notEqual(a.oaid, b.oaid);
  assert.notEqual(String(a.deviceId), String(b.deviceId));
  assert.notEqual(a.smDeviceId, b.smDeviceId);
});

test('默认画像只有中性值，源码里没有凭据形态的硬编码', () => {
  const src = fs.readFileSync(new URL('../lib/device.mjs', import.meta.url), 'utf8');
  // OAID 形态（64 位 hex）不许硬编码；randomBytes 生成的是运行时值，不算
  assert.ok(!/[0-9a-fA-F]{64}/.test(src), '源码里不能出现 64 位 hex 常量');
  assert.ok(!/(oaid|urlSignature)\s*[:=]\s*['"][0-9a-fA-F]{16,}/.test(src), '不许在源码里写死指纹值');
  assert.equal(PROFILE_DEFAULTS.brand, 'Android');
  assert.ok(/generic/i.test(PROFILE_DEFAULTS.model), '默认机型必须标注为 generic');
});

test('randomId15：15 位且首位非 0', () => {
  for (let i = 0; i < 50; i++) {
    const v = randomId15();
    assert.match(v, /^\d{15}$/);
    assert.notEqual(v[0], '0');
  }
});

test('normalizeDevice：非法值要报错，不静默吞掉', () => {
  assert.throws(() => normalizeDevice({ oaid: 'zz' }), /oaid/);
  assert.throws(() => normalizeDevice({ deviceId: '123' }), /deviceId/);
  assert.throws(() => normalizeDevice({ urlSignature: 'xyz' }), /urlSignature/);
  assert.throws(() => normalizeDevice({ timezoneId: 'nope' }), /timezoneId/);
  assert.throws(() => normalizeDevice({ model: '' }), /model/);
});

test('normalizeDevice：字符串数字会被归一成 number', () => {
  const d = normalizeDevice({ deviceId: '123456789012345', anonUserId: '123456789012346' });
  assert.equal(typeof d.deviceId, 'number');
  assert.equal(d.deviceId, 123456789012345);
});

test('normalizeDevice：base 提供缺省值，raw 覆盖指定字段', () => {
  const prev = generateDevice({ model: 'Pixel 7' });
  const d = normalizeDevice({ resolution: '1440*3120' }, { base: prev });
  assert.equal(d.model, 'Pixel 7', '没写的字段沿用账号已有指纹');
  assert.equal(d.resolution, '1440*3120', '写了的字段覆盖');
  assert.equal(d.oaid, prev.oaid);
});

test('parseDeviceInput：空 → {}，JSON 与 k=v 都能解，坏输入报错', () => {
  assert.deepEqual(parseDeviceInput(''), {});
  assert.deepEqual(parseDeviceInput('   '), {});
  assert.deepEqual(parseDeviceInput('{"brand":"google","model":"Pixel 7"}'), { brand: 'google', model: 'Pixel 7' });
  assert.deepEqual(parseDeviceInput('brand=google; model=Pixel 7'), { brand: 'google', model: 'Pixel 7' });
  assert.throws(() => parseDeviceInput('{bad json'), /JSON/);
  assert.throws(() => parseDeviceInput('oops'), /无法识别/);
});

test('deviceOf：auth.device 优先，没有就临时生成（不落盘）', () => {
  const fp = generateDevice();
  assert.equal(deviceOf({ device: fp }), fp);
  const tmp = deviceOf({});
  assert.match(tmp.oaid, /^[0-9a-f]{64}$/);
});

// ── 落盘与隔离：一个账号一套，互不串台 ────────────────────────────────
test('state：两个账号各自一套指纹，重复登录复用', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-dev-'));
  const old = process.env.HOME;
  process.env.HOME = home;
  try {
    const { save, get, ensureDevice, resolveAuth } = await import('../lib/state.mjs');
    const A = generateDevice(), B = generateDevice();
    save('acct-a', { phone: 'acct-a', device: A });
    save('acct-b', { phone: 'acct-b', device: B });

    assert.equal(get('acct-a').device.oaid, A.oaid);
    assert.equal(get('acct-b').device.oaid, B.oaid);
    assert.notEqual(A.oaid, B.oaid);

    // 已有指纹的账号：ensureDevice 不重新生成
    assert.equal(ensureDevice('acct-a').oaid, A.oaid);

    // 老账号（升级前没有 device 字段）：自动补一套并落盘
    const d3 = ensureDevice('acct-c');
    assert.match(d3.oaid, /^[0-9a-f]{64}$/);
    assert.equal(get('acct-c').device.oaid, d3.oaid);

    // resolveAuth 必须把该账号的指纹带出来
    const auth = resolveAuth({ email: 'acct-b', access: 'x' });
    assert.equal(auth.device.oaid, B.oaid);
  } finally {
    process.env.HOME = old;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('api.buildParams：公共参数取账号指纹，不再是全局常量', async () => {
  const { buildParams } = await import('../lib/api.mjs');
  const fp = generateDevice({ brand: 'google', model: 'Pixel 7', resolution: '1080*2400' });
  const p = buildParams({ device: fp, userId: 123 });
  assert.equal(p.device_type, 'Pixel 7');
  assert.equal(p.brand, 'google');
  assert.equal(p.device_brand, 'google');
  assert.equal(p.resolution, '1080*2400');
  assert.equal(p.oaid, fp.oaid);
  assert.equal(p.device_id, fp.deviceId);
  assert.equal(p.channel, fp.channel);
});

test('api.buildParams：两个账号的请求参数不同（设备维度隔离）', async () => {
  const { buildParams } = await import('../lib/api.mjs');
  const a = buildParams({ device: generateDevice() });
  const b = buildParams({ device: generateDevice() });
  assert.notEqual(a.oaid, b.oaid);
  assert.notEqual(String(a.device_id), String(b.device_id));
});

test('msync：鉴权帧的 f12 用账号的 msyncDevModel', async () => {
  const { buildAuth } = await import('../lib/msync.mjs');
  const { decode, get } = await import('../lib/pb.mjs');
  const fp = generateDevice({ brand: 'google', model: 'Pixel 7' });
  const frame = buildAuth('u___1', null, fp);
  const payload = frame.slice(4);
  const t = decode(payload);
  const f9 = get(t, 9);
  const inner = decode(f9.val);
  const f12 = get(inner, 12);
  assert.equal(f12.val.toString('utf8'), 'googlePixel 7');
});
