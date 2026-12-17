// 实验：version_code 是否影响 think_process 下发
import fs from 'node:fs';
import crypto from 'node:crypto';
import { generateDevice } from '../lib/device.mjs';
const sha1 = s => crypto.createHash('sha1').update(s).digest('hex');
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const FP = acc.device || generateDevice();

const VC = Number(process.argv[2] || 2640006);
const VN = process.argv[3] || '2.64.006';

function params(userId, deviceId) {
  return {
    app_id: 600, device_platform: 'android', device_type: FP.model, brand: FP.brand, device_brand: FP.brand,
    resolution: FP.resolution, os_version: FP.osVersion, channel: FP.channel,
    version_code: VC, version_name: VN, sys_region: 'CN', sys_language: 'zh',
    oaid: FP.oaid,
    user_id: userId, device_id: deviceId, os: 2, user_mode: 0,
    is_anonymous: false, license_status: 0, emulator: 'false', network_type: '',
    timezone_offset: 28800, ip_region: 'cn',
  };
}
async function call(path, body, p) {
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
const p = params(acc.uid, acc.deviceId);
const r = await call('/weaver/api/v1/memories/get_model_selections', { npc_id: 100000000000002 }, p);
console.log('version', VC, 'http=', r.status, 'code=', r.json?.base_resp?.status_code, r.json?.base_resp?.status_msg);
console.log(JSON.stringify(r.json).slice(0, 300));
