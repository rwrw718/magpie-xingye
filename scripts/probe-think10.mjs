// 对照实验：默认模型 vs 思考模型，同一角色星遥
import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
import { XingyeSession } from '../lib/session.mjs';
import { getEasemobToken } from '../lib/easemob.mjs';
import { AGORA_VID, AGORA_CID } from '../lib/constants.mjs';

const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const bal = async () => (await apiPost('/weaver/api/v1/wallet/query_wallet_v2', { user_id: acc.uid, coin_types: [1], page_size: 1, page_index: 0 }, auth)).json?.avaliable_coins?.[1];
const pick = async (id) => apiPost('/weaver/api/v1/memories/select_chat_model', { model_id: id }, auth);

const NPC = '100000000000004'; // 星遥
const modelId = Number(process.argv[2] || 1);
const label = modelId === 2 ? '思考模型' : '默认模型';

const b0 = await bal();
console.log(`[${label}] 余额前=${b0}`);
await pick(modelId);
console.log(`[${label}] 已切换 model_id=${modelId}`);

const s = new XingyeSession({
  token: acc.refreshToken, user: acc.imAccount, deviceId: acc.deviceId,
  agoraProvider: async () => JSON.stringify({ vid: AGORA_VID, cid: AGORA_CID, token: await getEasemobToken(acc.imAccount, acc.imPassword) }),
});
const t0 = Date.now();
try {
  const text = await s.ask({ npc: 'n___' + NPC, text: '（抬头看向舷窗）你还在吗？', timeoutMs: 240000, firstFrameMs: 180000, retryEmpty: false });
  console.log(`[${label}] 耗时 ${((Date.now()-t0)/1000).toFixed(1)}s 字数=${text.length}`);
  console.log(`[${label}] 回复:`, JSON.stringify(text).slice(0, 400));
} catch (e) { console.log(`[${label}] ERR`, e.message); }
s.close();
const b1 = await bal();
console.log(`[${label}] 余额后=${b1} 差额=${b0-b1}`);
