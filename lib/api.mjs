// 星野 HTTP API：公共参数 + x-sign 签名 + 手机验证码登录
import crypto from 'node:crypto';
import { API_BASE, APP_ID, SIGN_SALT, VERSION_CODE, VERSION_NAME } from './constants.mjs';
import { deviceOf } from './device.mjs';

const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');

// 公共 query 参数（键值按字典序参与签名）
export function buildParams(ctx) {
  ctx = ctx || {};
  // 设备指纹是账号级的（lib/device.mjs）；没有账号上下文时用一套临时中性画像
  const d = deviceOf(ctx);
  const base = {
    app_id: APP_ID,
    device_platform: 'android',
    device_type: d.model,
    brand: d.brand,
    device_brand: d.brand,
    resolution: d.resolution,
    os_version: d.osVersion,
    channel: d.channel,
    version_code: VERSION_CODE,
    version_name: VERSION_NAME,
    sys_region: 'CN',
    sys_language: 'zh',
    oaid: d.oaid,
    user_id: ctx.userId || d.anonUserId,
    device_id: ctx.deviceId || d.deviceId,
    os: 2,
    user_mode: 0,
    is_anonymous: ctx.isAnonymous !== undefined ? ctx.isAnonymous : !ctx.userId,
    license_status: 0,
    emulator: 'false',
    network_type: '',
    timezone_offset: 28800,
    ip_region: 'cn',
    // URL 上的 signature：由这组设备参数决定，多数接口可省略；账号指纹里没有就留空
    signature: d.urlSignature || '',
  };
  // extra 追加参数（poll_message 的 sm_device_id / tx_world_* 等）
  return ctx.extra ? { ...base, ...ctx.extra } : base;
}

// x-sign = sha1( sorted(k=v&...) + body + "x-timestamp=" + ts + "salt=..." )
export function xsign(params, bodyStr, ts) {
  const q = Object.keys(params).sort().map(k => `${k}=${params[k]}`).join('&');
  return sha1(q + (bodyStr || '') + 'x-timestamp=' + ts + 'salt=' + SIGN_SALT);
}

export async function apiCall(pathname, bodyObj, ctx) {
  const params = buildParams(ctx);
  // poll_message 这类接口还要 client_sys_ts（时间戳游标），每次请求都要新值
  if (ctx?.extraLive) Object.assign(params, ctx.extraLive());
  const bodyStr = JSON.stringify(bodyObj || {});
  const ts = String(Date.now());
  const sign = xsign(params, bodyStr, ts);
  const qs = Object.keys(params).map(k => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`).join('&');
  const url = `${API_BASE}${pathname}?${qs}`;
  const headers = {
    'x-timestamp': ts,
    'x-sign': sign,
    'x-is-push': 'false',
    'lone-timeout': '1',
    'Content-Type': 'application/json; charset=UTF-8',
    'User-Agent': 'okhttp/4.10.0',
    'Accept-Encoding': 'gzip',
  };
  if (ctx?.token) headers['x-token'] = ctx.token;
  const res = await fetch(url, { method: 'POST', headers, body: bodyStr });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { _raw: text }; }
  return { status: res.status, json };
}

function checkOk(r, what) {
  const code = r?.json?.base_resp?.status_code;
  if (r.status !== 200 || (code !== undefined && code !== 0)) {
    const msg = r?.json?.base_resp?.status_msg || JSON.stringify(r.json).slice(0, 200);
    throw new Error(`${what}失败：${msg}（code=${code}, http=${r.status}）`);
  }
  return r.json;
}

// ① 发送短信验证码
export async function sendVerificationCode(phone, device, ctx) {
  const mask = String(phone).replace(/^(\d{3})\d+(\d{4})$/, '$1****$2');
  const r = await apiCall('/weaver/api/v1/account/send_verification_code', { target: String(phone) }, { ...(ctx || {}), device });
  // 诊断：写进独立文件（宿主不一定收集 stdout）
  try {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const home = String(process.env.HOME || '');
    const line = `${new Date().toISOString()} send_code ${mask} http=${r.status} resp=${JSON.stringify(r.json).slice(0, 300)}\n`;
    fs.appendFileSync(path.join(home, '.config', 'magpie', 'xingye-diag.log'), line);
  } catch { /* ignore */ }
  return checkOk(r, '发送验证码');
}

// ② 验证码登录 → 返回 {userId, token(auth_token), refreshToken, imAccount, imPassword, deviceId, uniqueId}
export async function loginWithCode(phone, code, device) {
  const r = await apiCall('/weaver/api/v1/account/login',
    { login_type: 2, phone_number: String(phone), verification_code: String(code) }, { device });
  const j = checkOk(r, '登录');
  if (!j.auth_token) throw new Error('登录未返回 auth_token');
  return {
    userId: j.user_id,
    token: j.auth_token,          // x-token 头用它；WS 用的是 refreshToken（见 ws.mjs）
    refreshToken: j.refresh_token,
    imAccount: j.im_account_info?.account,
    imPassword: j.im_account_info?.password,
    deviceId: j.device_id,
    uniqueId: j.unique_id,
    isAnonymous: !!j.is_anonymous,
  };
}

// ③ 用 refresh_token 换新的 auth_token
//    实测（2026-12-03）：x-token 必须传 refresh_token，body 也要带 refresh_token；
//    传 auth_token 会回 1101010111「账号信息过期」。
export async function refreshAuthToken(auth) {
  const rt = auth.refreshToken;
  if (!rt) throw new Error('没有 refresh_token，请重新登录');
  const r = await apiCall('/weaver/api/v1/account/refresh_auth_token',
    { refresh_token: rt }, { token: rt, userId: auth.userId, deviceId: auth.deviceId });
  const j = r?.json || {};
  const tok = j.auth_token || j.authToken;
  if (!tok) throw new Error(`刷新令牌失败：${JSON.stringify(j).slice(0, 160)}（http=${r.status}）`);
  return { token: tok, refreshToken: j.refresh_token || rt };
}

// ── 令牌续期 ────────────────────────────────────────────────────────────
// 2026-12-12 实测（真机）：POST refresh_auth_token 只换 auth_token，
// refresh_token **不变**（iat/exp 一模一样），有效期 92 天；
// auth_token 只有 7 天 ⇒ 不续期的话，登录第 7 天起插件全线 401。
//
// 触发点两个：① 发请求前发现快过期（提前 10 分钟）；② 收到 1101010121 等鉴权码后重试一次。
// 并发去重：同一个账号同时只跑一次 refresh，其余请求等它。
const AUTH_ERR_CODES = new Set([1101010121, 1118010010, 1101010111]);
const REFRESH_SKEW_MS = 10 * 60 * 1000;
const INFLIGHT = new Map();

export function jwtExp(token) {
  try {
    const p = String(token || '').split('.')[1];
    if (!p) return 0;
    const b = Buffer.from(p.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    return (JSON.parse(b).exp || 0) * 1000;
  } catch { return 0; }
}

export function authErrCode(r) {
  const c = Number(r?.json?.base_resp?.status_code ?? r?.json?.status_code);
  return AUTH_ERR_CODES.has(c) ? c : 0;
}

async function persistToken(auth, fresh) {
  try {
    const { save } = await import('./state.mjs');
    if (auth.phone) save(auth.phone, { token: fresh.token, refreshToken: fresh.refreshToken || auth.refreshToken });
  } catch { /* ignore */ }
  try {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const home = String(process.env.HOME || '');
    fs.appendFileSync(path.join(home, '.config', 'magpie', 'xingye-diag.log'),
      `${new Date().toISOString()} TOKEN_REFRESH uid=${auth.userId || '-'} oldExp=${new Date(jwtExp(auth.token)).toISOString()} newExp=${new Date(jwtExp(fresh.token)).toISOString()} rtRotated=${!!(fresh.refreshToken && fresh.refreshToken !== auth.refreshToken)}\n`);
  } catch { /* ignore */ }
}

// 需要就续期（force=true 无视剩余时间）
export function ensureFresh(auth, { force = false } = {}) {
  if (!auth || !auth.refreshToken) return Promise.resolve(auth);
  const exp = jwtExp(auth.token);
  const need = force || !auth.token || (exp > 0 && exp - Date.now() < REFRESH_SKEW_MS);
  if (!need) return Promise.resolve(auth);
  const key = String(auth.phone || auth.userId || 'default');
  if (INFLIGHT.has(key)) return INFLIGHT.get(key);
  const job = (async () => {
    const fresh = await refreshAuthToken(auth);
    await persistToken(auth, fresh);
    auth.token = fresh.token;
    if (fresh.refreshToken) auth.refreshToken = fresh.refreshToken;
    return auth;
  })().finally(() => INFLIGHT.delete(key));
  INFLIGHT.set(key, job);
  return job;
}

// 带自动续期的调用：先补 token，鉴权失败再续一次并重试
export async function authedCall(pathname, body, auth, extra) {
  try { await ensureFresh(auth); } catch { /* 续期失败就先按原 token 试 */ }
  const ctx = (token) => ({ token, userId: auth.userId, deviceId: auth.deviceId, device: auth.device, ...(extra || {}) });
  let r = await apiCall(pathname, body, ctx(auth.token));
  if (authErrCode(r) && auth.refreshToken) {
    try {
      await ensureFresh(auth, { force: true });
      r = await apiCall(pathname, body, ctx(auth.token));
    } catch { /* 续不动就把原始错误往上抛 */ }
  }
  return r;
}

// 通用 GET-ish 调用（用 token，带自动续期）
export async function apiPost(pathname, body, auth) {
  return authedCall(pathname, body, auth);
}
