// 诊断：把 WS 收到的每一帧原样打出来，看②空的真实原因
import fs from 'node:fs';
import { sendMessage } from '../lib/msync.mjs';
import { XingyeWS } from '../lib/ws.mjs';
import { getEasemobToken } from '../lib/easemob.mjs';
import { AGORA_VID, AGORA_CID } from '../lib/constants.mjs';

const acc = Object.values(JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8')))[0];
const NPC = 'n___' + (process.argv[2] || '1000');
const text = process.argv[3] || '工具结果：get_time 返回 {"time":"2026-12-04T17:12:00+08:00"}\n\n现在几点了？';
const agora = JSON.stringify({ vid: AGORA_VID, cid: AGORA_CID, token: await getEasemobToken(acc.imAccount, acc.imPassword) });

const ws = new XingyeWS({ token: acc.refreshToken });
ws.onMessage = (o) => {
  console.log('[WS]', JSON.stringify(o).slice(0, 400));
  if (o.is_finish) { console.log('[WS] finish, closing'); ws.close(); setTimeout(() => process.exit(0), 300); }
};
await ws.connect();
console.log('[WS] connected, sending');
await sendMessage({ user: acc.imAccount, npc: NPC, text, replyFor: '0', deviceId: acc.deviceId, agora });
console.log('[WS] sent, waiting 45s');
setTimeout(() => { console.log('[WS] timeout'); process.exit(0); }, 45000);
