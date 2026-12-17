// 令牌续期回归（2026-12-12）
//
// 背景：auth_token 只有 7 天，refresh_token 92 天，且**续期不轮换 refresh_token**
// （真机实测：refresh 前后 refresh_token 的 iat/exp 完全一致）。
// 旧代码只在 WS 握手失败时刷新，HTTP 全裸 ⇒ 第 7 天起插件全线 401，
// 界面表现为「钻石 0」「请先关联角色」。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// HOME 指向临时目录：续期会把新 token 写进 $HOME/.cache/magpie/xingye-accounts.json
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-auth-'));
process.env.HOME = HOME;

const api = await import('../lib/api.mjs');

function jwt(payload) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b({ alg: 'HS256' })}.${b({ iss: 'weaver_account', ...payload })}.sig`;
}

const soon = Math.floor(Date.now() / 1000) + 60;        // 快过期
const later = Math.floor(Date.now() / 1000) + 7 * 86400; // 7 天后

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
}

let calls = [];
function stubFetch(handler) {
  calls = [];
  globalThis.fetch = async (url, opts) => {
    const rec = { url: String(url), body: opts?.body ? JSON.parse(opts.body) : null, headers: opts?.headers || {} };
    calls.push(rec);
    return handler(rec);
  };
}

test('jwtExp：能解出 exp（毫秒），坏串返回 0', () => {
  const exp = 1900000000;
  assert.equal(api.jwtExp(jwt({ exp })), exp * 1000);
  assert.equal(api.jwtExp('not-a-jwt'), 0);
  assert.equal(api.jwtExp(''), 0);
});

test('authErrCode：只认鉴权类错误码', () => {
  assert.equal(api.authErrCode({ json: { base_resp: { status_code: 1101010121 } } }), 1101010121);
  assert.equal(api.authErrCode({ json: { base_resp: { status_code: 1118010010 } } }), 1118010010);
  assert.equal(api.authErrCode({ json: { base_resp: { status_code: 0 } } }), 0);
  assert.equal(api.authErrCode({ json: {} }), 0);
});

test('ensureFresh：快过期就续期，refresh_token 不轮换（实测行为）', async () => {
  const oldTok = jwt({ exp: soon });
  const rt = jwt({ exp: Math.floor(Date.now() / 1000) + 90 * 86400 });
  const newTok = jwt({ exp: later });
  const auth = { token: oldTok, refreshToken: rt, userId: 1, phone: '10000000000' };

  stubFetch((rec) => {
    assert.match(rec.url, /refresh_auth_token/);
    assert.equal(rec.headers['x-token'], rt, 'x-token 必须是 refresh_token');
    assert.equal(rec.body.refresh_token, rt);
    return jsonResponse({ auth_token: newTok, base_resp: { status_code: 0 } });
  });

  const out = await api.ensureFresh(auth);
  assert.equal(out.token, newTok);
  assert.equal(out.refreshToken, rt, 'refresh_token 不应被换掉');
  assert.equal(calls.length, 1);

  // 落盘
  const saved = JSON.parse(fs.readFileSync(path.join(HOME, '.cache/magpie/xingye-accounts.json'), 'utf8'));
  assert.equal(saved['10000000000'].token, newTok);
});

test('ensureFresh：还没到期就不打接口', async () => {
  const auth = { token: jwt({ exp: later }), refreshToken: jwt({ exp: later }), userId: 2 };
  stubFetch(() => { throw new Error('不该请求'); });
  const out = await api.ensureFresh(auth);
  assert.equal(out.token, auth.token);
  assert.equal(calls.length, 0);
});

test('ensureFresh：并发只续一次', async () => {
  const auth = { token: jwt({ exp: soon }), refreshToken: jwt({ exp: later }), userId: 3 };
  let n = 0;
  stubFetch(() => {
    n++;
    return jsonResponse({ auth_token: jwt({ exp: later }), base_resp: { status_code: 0 } });
  });
  await Promise.all([api.ensureFresh(auth), api.ensureFresh(auth), api.ensureFresh(auth)]);
  assert.equal(n, 1, '同一账号同时只能有一次 refresh');
});

test('authedCall：遇到 1101010121 自动续期并重试一次', async () => {
  const auth = { token: jwt({ exp: later }), refreshToken: jwt({ exp: later }), userId: 4 };
  const newTok = jwt({ exp: later });
  let guess = 0;
  stubFetch((rec) => {
    if (/refresh_auth_token/.test(rec.url)) return jsonResponse({ auth_token: newTok, base_resp: { status_code: 0 } });
    guess++;
    if (guess === 1) return jsonResponse({ base_resp: { status_code: 1101010121, status_msg: 'Auth token expired' } }, 401);
    assert.equal(rec.headers['x-token'], newTok, '重试必须用新 token');
    return jsonResponse({ base_resp: { status_code: 0 }, avaliable_coins: { 1: 547 } });
  });

  const r = await api.authedCall('/weaver/api/v1/wallet/query_wallet_v2', { user_id: 4 }, auth);
  assert.equal(r.json.avaliable_coins['1'], 547);
  assert.equal(guess, 2);
});

test('authedCall：普通响应不触发续期', async () => {
  const auth = { token: jwt({ exp: later }), refreshToken: jwt({ exp: later }), userId: 5 };
  stubFetch(() => jsonResponse({ base_resp: { status_code: 0 }, ok: 1 }));
  const r = await api.authedCall('/weaver/api/v1/x', {}, auth);
  assert.equal(r.json.ok, 1);
  assert.equal(calls.length, 1);
});
