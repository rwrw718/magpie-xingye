// 端到端：走新代码（tier.mjs + session.ask 返回 {text,think}）
import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
import { ensureTier, getTier } from '../lib/tier.mjs';
import { XingyeSession } from '../lib/session.mjs';
import { getEasemobToken } from '../lib/easemob.mjs';
import { AGORA_VID, AGORA_CID } from '../lib/constants.mjs';

const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const NPC = process.argv[2] || '100000000000004';
const think = process.argv[3] === 'think';
const bal = async () => (await apiPost('/weaver/api/v1/wallet/query_wallet_v2', { user_id: acc.uid, coin_types: [1], page_size: 1, page_index: 0 }, auth)).json?.avaliable_coins?.[1];

console.log('模式 =', think ? '思考档 2x' : '默认档 Free', ' NPC =', NPC);
console.log('档位(前) =', JSON.stringify(await getTier(auth, NPC)).slice(0,140));
const b0 = await bal();
console.log('余额前 =', b0);

const t = await ensureTier(auth, NPC, think);
console.log('ensureTier =>', JSON.stringify(t));
console.log('档位(后) =', (await getTier(auth, NPC))?.name);

const s = new XingyeSession({
  token: acc.refreshToken, user: acc.imAccount, deviceId: acc.deviceId,
  agoraProvider: async () => JSON.stringify({ vid: AGORA_VID, cid: AGORA_CID, token: await getEasemobToken(acc.imAccount, acc.imPassword) }),
});
let thinkChunks = 0, thinkChars = 0;
const t0 = Date.now();
try {
  const r = await s.ask({
    npc: 'n___' + NPC, text: '你好呀',
    timeoutMs: think ? 240000 : 90000,
    firstFrameMs: think ? 180000 : undefined,
    retryEmpty: !think,
    onThink: (d) => { thinkChunks++; thinkChars += d.length; },
  });
  console.log('耗时', ((Date.now()-t0)/1000).toFixed(1)+'s');
  console.log('正文:', JSON.stringify(r.text).slice(0,300));
  console.log('内心OS:', JSON.stringify(r.think).slice(0,400));
  console.log('思考增量帧数 =', thinkChunks, ' 字符 =', thinkChars);
} catch (e) { console.log('ERR', e.message); }
s.close();
console.log('余额后 =', await bal(), ' 差额 =', b0 - await bal());
