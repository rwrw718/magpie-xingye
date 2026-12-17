import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
for (const [p,b] of [
  ['/weaver/api/v1/wallet/query_wallet', { user_id: acc.uid }],
  ['/weaver/api/v1/wallet/query_wallet', { user_id: acc.uid, coin_types: [1] }],
  ['/weaver/api/v1/wallet/query_wallet_v2', { user_id: acc.uid, coin_types: [1,2,3,4,5], page_size: 5, page_index: 0 }],
]) {
  const r = await apiPost(p, b, auth);
  console.log('###', p, JSON.stringify(b));
  console.log(JSON.stringify(r.json).slice(0,900), '\n');
}
