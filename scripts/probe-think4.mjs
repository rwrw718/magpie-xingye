// 实测：思考模型 selected=true 时发一条消息，观察扣费与回复是否带思考
import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
import { XingyeSession } from '../lib/session.mjs';


const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const bal = async () => (await apiPost('/weaver/api/v1/wallet/query_wallet_v2', { user_id: acc.uid, coin_types: [1], page_size: 1, page_index: 0 }, auth)).json?.avaliable_coins?.[1];

console.log('余额(前) =', await bal());
const s = new XingyeSession({ token: acc.refreshToken, user: acc.imAccount, deviceId: acc.deviceId });
const t0 = Date.now();
const text = await s.ask({ npc: 'n___1000', text: '用一句话说明你为什么是思考模型。', timeoutMs: 120000, firstFrameMs: 60000 });
console.log('耗时', ((Date.now() - t0) / 1000).toFixed(1) + 's');
console.log('回复:', JSON.stringify(text).slice(0, 600));
s.close();
console.log('余额(后) =', await bal());
