// 账号级设备指纹（一人一机一指纹）
//
// 设计原则：
//   1. 插件**不内置任何真机指纹**——源码里只有中性默认画像，没有抓包得来的 OAID / device_id / 机型。
//   2. 指纹属于账号：登录时填写（可留空），落到该账号的状态里，之后所有请求都用这一套。
//   3. 同一账号重复登录**复用**已有指纹；只覆盖这次明确填写的字段（换机器才需要换指纹）。
//
// 字段（与星野 App 的公共参数一一对应）：
//   oaid          64 位 hex      —— 匿名设备标识
//   deviceId      15 位数字       —— 请求里的 device_id / msync 的 did
//   anonUserId    15 位数字       —— 匿名用户 id（登录前的 user_id）
//   smDeviceId    base64 串       —— poll_message 的 sm_device_id
//   urlSignature  40 位 hex 或空  —— URL 上的 signature（多数接口可省略，默认空）
//   timezoneId    时区 id         —— 只影响 poll_message 的 timezone_id 参数
//   brand/model/resolution/osVersion/channel —— 设备画像
//   msyncDevModel 厂商前缀+机型   —— msync 鉴权帧的 f12（vivo + 机型）
import crypto from 'node:crypto';

// 中性默认画像：不代表任何真实设备；用户填什么就是什么
export const PROFILE_DEFAULTS = {
  brand: 'Android',
  model: 'Android 14 generic',
  resolution: '1080*2400',
  osVersion: '14',
  channel: 'xy_bilibili',   // App 渠道常量（所有安装包一致），不是个人信息
  timezoneId: 'Asia/Shanghai',
};

const HEX64 = /^[0-9a-f]{64}$/i;
const HEX40 = /^[0-9a-f]{40}$/i;
const DIGITS15 = /^\d{15}$/;
const TZ = /^[A-Za-z][A-Za-z0-9_+-]*\/[A-Za-z][A-Za-z0-9_+-]*$/;

const randomHex = (bytes) => crypto.randomBytes(bytes).toString('hex');

// 15 位数字 id（首位非 0，避免被服务端当空值）
export function randomId15() {
  const head = String(crypto.randomInt(1, 10));
  let tail = '';
  while (tail.length < 14) tail += String(crypto.randomInt(0, 10));
  return head + tail;
}

// 生成一套完整指纹。overrides 里给的字段优先。
export function generateDevice(overrides = {}) {
  const base = {
    oaid: randomHex(32),
    deviceId: randomId15(),
    anonUserId: randomId15(),
    smDeviceId: crypto.randomBytes(48).toString('base64'),
    urlSignature: '',
    timezoneId: PROFILE_DEFAULTS.timezoneId,
    brand: PROFILE_DEFAULTS.brand,
    model: PROFILE_DEFAULTS.model,
    resolution: PROFILE_DEFAULTS.resolution,
    osVersion: PROFILE_DEFAULTS.osVersion,
    channel: PROFILE_DEFAULTS.channel,
  };
  const out = { ...base };
  for (const [k, v] of Object.entries(overrides || {})) {
    if (v !== undefined && v !== null && v !== '') out[k] = v;
  }
  out.msyncDevModel = String(out.msyncDevModel || (out.brand + out.model));
  return normalizeDevice(out);
}

// 校验并补全；base 用来填本次没写的字段（重复登录时传账号已有指纹）
export function normalizeDevice(raw = {}, { base } = {}) {
  const d = { ...PROFILE_DEFAULTS, ...(base || {}), ...(raw || {}) };
  const num = (v) => {
    const s = String(v ?? '').trim();
    return /^\d+$/.test(s) ? Number(s) : v;
  };

  d.deviceId = num(d.deviceId);
  d.anonUserId = num(d.anonUserId);
  d.smDeviceId = String(d.smDeviceId ?? '').trim();
  d.oaid = String(d.oaid ?? '').trim().toLowerCase();
  d.urlSignature = String(d.urlSignature ?? '').trim().toUpperCase();
  d.timezoneId = String(d.timezoneId ?? PROFILE_DEFAULTS.timezoneId).trim();
  d.brand = String(d.brand ?? PROFILE_DEFAULTS.brand).trim();
  d.model = String(d.model ?? PROFILE_DEFAULTS.model).trim();
  d.resolution = String(d.resolution ?? PROFILE_DEFAULTS.resolution).trim();
  d.osVersion = String(d.osVersion ?? PROFILE_DEFAULTS.osVersion).trim();
  d.channel = String(d.channel ?? PROFILE_DEFAULTS.channel).trim();
  d.msyncDevModel = String(d.msyncDevModel || (d.brand + d.model)).trim();

  const problems = [];
  if (d.oaid && !HEX64.test(d.oaid)) problems.push('oaid 应为 64 位 hex');
  if (!DIGITS15.test(String(d.deviceId))) problems.push('deviceId 应为 15 位数字');
  if (d.anonUserId && !DIGITS15.test(String(d.anonUserId))) problems.push('anonUserId 应为 15 位数字');
  if (d.urlSignature && !HEX40.test(d.urlSignature)) problems.push('urlSignature 应为 40 位 hex');
  if (d.timezoneId && !TZ.test(d.timezoneId)) problems.push('timezoneId 形如 Asia/Shanghai');
  if (!d.model) problems.push('model 不能为空');
  if (!d.brand) problems.push('brand 不能为空');
  if (problems.length) {
    const e = new Error('设备参数不合法：' + problems.join('；'));
    e.problems = problems;
    throw e;
  }
  return d;
}

// 解析登录表单里的「设备参数」文本：支持一行 JSON，也支持 k=v;k=v
export function parseDeviceInput(text) {
  const s = String(text ?? '').trim();
  if (!s) return {};
  if (s.startsWith('{')) {
    let j;
    try { j = JSON.parse(s); } catch { throw new Error('设备参数 JSON 解析失败'); }
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('设备参数应为 JSON 对象');
    return j;
  }
  const out = {};
  for (const seg of s.split(/[;\n]+/)) {
    const t = seg.trim();
    if (!t) continue;
    const i = t.indexOf('=');
    if (i <= 0) throw new Error(`设备参数片段无法识别：${t}`);
    out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return out;
}

// 给会话/发消息层用的「这账号的指纹」：auth.device 优先，其次现场生成一套（不落盘由调用方决定）
export function deviceOf(auth) {
  if (auth && auth.device) return auth.device;
  return generateDevice();
}

// 日志用摘要（不打印完整指纹）
export function describeDevice(d) {
  if (!d) return 'device=-';
  const tail = (v) => (v ? String(v).slice(-4) : '-');
  return `dev=${d.brand}/${d.model} did=…${tail(d.deviceId)} oaid=…${tail(d.oaid)} tz=${d.timezoneId}`;
}
