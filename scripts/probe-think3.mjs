// 实测思考模型：切换 + 扣费观测。只做一次，最小成本。
import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };

const bal = async () => {
  const r = await apiPost('/weaver/api/v1/wallet/query_wallet_v2', { user_id: acc.uid, coin_types: [1], page_size: 1, page_index: 0 }, auth);
  return r.json?.avaliable_coins?.[1];
};
const sel = async () => {
  const r = await apiPost('/weaver/api/v1/memories/get_model_selections', {}, auth);
  return r.json;
};

console.log('余额(前) =', await bal());
const s0 = await sel();
console.log('selected 前 =', s0.model_selections.map(m => `${m.model_id}:${m.selected}`).join(' '));

// 尝试切换：先试最小 body
for (const body of [{ model_id: 2 }, { model_id: 2, npc_id: 1000 }]) {
  const r = await apiPost('/weaver/api/v1/memories/select_chat_model', body, auth);
  console.log('\nselect_chat_model', JSON.stringify(body), 'http=' + r.status);
  console.log(JSON.stringify(r.json).slice(0, 800));
  if (r.json?.base_resp?.status_code === 0) break;
}

const s1 = await sel();
console.log('\nselected 后 =', s1.model_selections.map(m => `${m.model_id}:${m.selected}`).join(' '));
console.log('余额(后) =', await bal());
console.log('余额未扣 =', (await bal()) === 109);
