// 星遥 + 思考模型实测：观测耗时、扣费、回复
import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
import { XingyeSession } from '../lib/session.mjs';
import { getEasemobToken } from '../lib/easemob.mjs';
import { AGORA_VID, AGORA_CID } from '../lib/constants.mjs';

const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const bal = async () => (await apiPost('/weaver/api/v1/wallet/query_wallet_v2', { user_id: acc.uid, coin_types: [1], page_size: 1, page_index: 0 }, auth)).json?.avaliable_coins?.[1];
const sel = async () => (await apiPost('/weaver/api/v1/memories/get_model_selections', {}, auth)).json;

const NPC = process.argv[2] || '100000000000004'; // 星遥
const before = await bal();
const s0 = await sel();
console.log('余额(前)=', before, 'selected=', s0.model_selections.find(m=>m.selected)?.model_name);
console.log('is_vip=', s0.is_vip, 'vip_free_used=', s0.model_selections[1]?.vip_free_times_used);

const s = new XingyeSession({
  token: acc.refreshToken, user: acc.imAccount, deviceId: acc.deviceId,
  agoraProvider: async () => JSON.stringify({ vid: AGORA_VID, cid: AGORA_CID, token: await getEasemobToken(acc.imAccount, acc.imPassword) }),
});
const t0 = Date.now();
try {
  const text = await s.ask({ npc: 'n___' + NPC, text: '你好，今天心情怎么样？', timeoutMs: 180000, firstFrameMs: 120000, retryEmpty: false });
  console.log('耗时', ((Date.now()-t0)/1000).toFixed(1)+'s');
  console.log('回复:', JSON.stringify(text).slice(0, 700));
} catch (e) { console.log('ERR', e.message); }
s.close();
const after = await bal();
const s1 = await sel();
console.log('余额(后)=', after, ' 差额=', before - after);
console.log('vip_free_used 后=', s1.model_selections[1]?.vip_free_times_used, ' remaining_limited=', s1.model_selections[1]?.remaining_limited_free_time);
