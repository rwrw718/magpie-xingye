// 用新版本号 + 精确复刻 App 的 accept_msg 请求，验证 think_process
import fs from 'node:fs';
import crypto from 'node:crypto';
import { XingyeWS } from '../lib/ws.mjs';
import { ensureTier } from '../lib/tier.mjs';
import { generateDevice } from '../lib/device.mjs';

const sha1 = s => crypto.createHash('sha1').update(s).digest('hex');
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const FP = acc.device || generateDevice();
const NPC = process.argv[2] || '100000000000002';
const VC = 2640006, VN = '2.64.006';

function params() {
  return {
    user_id: acc.uid, device_id: acc.deviceId, os: 2, user_mode: 0, is_anonymous: false,
    license_status: 0, emulator: 'false', network_type: '', timezone_offset: 28800,
    timezone_id: FP.timezoneId, client_sys_ts: Date.now(), ip_region: 'cn', os_version: FP.osVersion,
    channel: FP.channel, version_code: VC, device_type: FP.model, resolution: FP.resolution,
    sys_language: 'zh', version_name: VN, sys_region: 'CN', device_brand: FP.brand,
    device_platform: 'android', brand: FP.brand, app_id: 600,
    oaid: FP.oaid,
    signature: FP.urlSignature,
  };
}
async function call(path, body) {
  const p = params();
  const bodyStr = JSON.stringify(body || {});
  const ts = String(Date.now());
  const q = Object.keys(p).sort().map(k => `${k}=${p[k]}`).join('&');
  const sign = sha1(q + bodyStr + 'x-timestamp=' + ts + 'salt=987c331b');
  const qs = Object.keys(p).map(k => `${encodeURIComponent(k)}=${encodeURIComponent(p[k])}`).join('&');
  const res = await fetch(`https://api.xingyeai.com${path}?${qs}`, {
    method: 'POST',
    headers: { 'x-timestamp': ts, 'x-sign': sign, 'x-is-push': 'false', 'lone-timeout': '1',
      'Content-Type': 'application/json; charset=UTF-8', 'User-Agent': 'okhttp/4.10.0',
      'Accept-Encoding': 'gzip', 'x-token': acc.token },
    body: bodyStr,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

await ensureTier({ token: acc.token, userId: acc.uid, deviceId: acc.deviceId }, NPC, true);

const ws = new XingyeWS({ token: acc.refreshToken });
const frames = [];
ws.onMessage = o => frames.push(o);
await ws.connect();
await new Promise(r => setTimeout(r, 800));

const text = '你好呀';
const body = {
  business_id: Number(NPC), chat_scene: 0,
  payload: {
    from: acc.imAccount, to: ['n___' + NPC], type: 'chat',
    bodies: [{ msg: text, from: acc.imAccount, type: 'txt', customEvent: 'text', customExts: { msg: text } }],
    ext: { version: 3, version_name: VN, did: Number(acc.deviceId), version_code: VC,
      ip_region: 'cn', client_send_time: Date.now(), chat_scene: 0, npc_agent_type: 1,
      disable_pre_generate_voice: true, page: 'home_page', reply_for: '0', reply_for_custom_id: '' },
  },
};
const r = await call('/weaver/api/v1/conversation/accept_msg', body);
console.log('accept_msg', r.status, JSON.stringify(r.json));

for (let i = 0; i < 90; i++) {
  await new Promise(r2 => setTimeout(r2, 2000));
  if (frames.some(f => f && f.is_finish && typeof f.msg === 'string' && f.msg)) break;
}
console.log('帧数', frames.length);
for (const f of frames) {
  const ce = f?.['v2:customExts'] || {};
  if (ce.think_process) console.log(' [think] idx=' + f.index, JSON.stringify(ce.think_process).slice(0, 260));
  if (typeof f?.msg === 'string' && f.msg) console.log(' [msg]   idx=' + f.index, 'finish=' + f.is_finish, JSON.stringify(f.msg).slice(0, 160));
}
ws.close();
