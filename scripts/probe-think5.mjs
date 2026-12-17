// 实测：思考模型 selected 时真实发送，观察扣费 + 思考内容
import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
import { XingyeSession } from '../lib/session.mjs';
import { getEasemobToken } from '../lib/easemob.mjs';
import { AGORA_VID, AGORA_CID } from '../lib/constants.mjs';

const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const bal = async () => (await apiPost('/weaver/api/v1/wallet/query_wallet_v2', { user_id: acc.uid, coin_types: [1], page_size: 1, page_index: 0 }, auth)).json?.avaliable_coins?.[1];

console.log('余额(前) =', await bal());
const s = new XingyeSession({
  token: acc.refreshToken, user: acc.imAccount, deviceId: acc.deviceId,
  agoraProvider: async () => JSON.stringify({ vid: AGORA_VID, cid: AGORA_CID, token: await getEasemobToken(acc.imAccount, acc.imPassword) }),
});
const t0 = Date.now();
try {
  const text = await s.ask({ npc: 'n___1000', text: '一句话：你是谁？', timeoutMs: 150000, firstFrameMs: 90000, retryEmpty: false });
  console.log('耗时', ((Date.now() - t0) / 1000).toFixed(1) + 's');
  console.log('回复:', JSON.stringify(text).slice(0, 800));
} catch (e) { console.log('ERR', e.message); }
s.close();
console.log('余额(后) =', await bal());
