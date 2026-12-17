// 走新版 HTTP accept_msg 发送 + WS 收（App 真实路径），验证思考档
import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
import { ensureTier, getTier } from '../lib/tier.mjs';
import { XingyeWS } from '../lib/ws.mjs';

const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const NPC = process.argv[2] || '100000000000004';
const think = process.argv[3] === 'think';

await ensureTier(auth, NPC, think);
console.log('档位 =', (await getTier(auth, NPC))?.name, ' think=', think);

const ws = new XingyeWS({ token: acc.refreshToken });
const frames = [];
ws.onMessage = (o) => { frames.push(o); };
await ws.connect();
console.log('WS 已连');
await new Promise(r => setTimeout(r, 800));

const mid = String(Date.now() * 10);
const body = {
  business_id: Number(NPC), chat_scene: 0,
  payload: {
    from: acc.imAccount, to: ['n___' + NPC], type: 'chat',
    bodies: [{ msg: '你好呀', from: acc.imAccount, type: 'txt', customEvent: 'text', customExts: { msg: '你好呀' } }],
    ext: { version: 3, version_name: '2.64.006', did: Number(acc.deviceId), version_code: 2640006,
      ip_region: 'cn', client_send_time: Date.now(), chat_scene: 0, npc_agent_type: 1,
      disable_pre_generate_voice: true, page: 'home_page', reply_for: '0', reply_for_custom_id: '' },
  },
};
const r = await apiPost('/weaver/api/v1/conversation/accept_msg', body, auth);
console.log('accept_msg', r.status, JSON.stringify(r.json));

// 等回复
for (let i = 0; i < 60; i++) {
  await new Promise(r2 => setTimeout(r2, 2000));
  if (frames.some(f => f && f.is_finish && typeof f.msg === 'string' && f.msg)) break;
}
console.log('\n收到帧数', frames.length);
for (const f of frames) {
  const ce = f?.['v2:customExts'] || {};
  if (ce.think_process) console.log('  [think] idx=', f.index, JSON.stringify(ce.think_process).slice(0, 200));
  if (typeof f?.msg === 'string' && f.msg) console.log('  [msg]   idx=', f.index, 'finish=', f.is_finish, JSON.stringify(f.msg).slice(0, 200));
}
ws.close();
