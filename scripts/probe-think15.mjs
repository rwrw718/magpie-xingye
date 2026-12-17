import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const r = await apiPost('/weaver/api/v1/wallet/query_history', { page_size: 50, page_index: 0 }, auth);
const recs = r.json?.records || [];
console.log('记录数', recs.length, 'has_more', r.json?.has_more);
const neg = recs.filter(x => x.transfer_type === 2 || x.amount < 0);
console.log('扣费类记录', neg.length);
for (const x of neg) console.log(' ', new Date(x.create_time).toISOString().slice(5,19), x.amount, x.change_title, x.comment);
// 试其他 coin_type
for (const ct of [2,3]) {
  const q = await apiPost('/weaver/api/v1/wallet/query_wallet_v2', { user_id: acc.uid, coin_types: [ct], page_size: 1, page_index: 0 }, auth);
  console.log('coin_type', ct, JSON.stringify(q.json?.avaliable_coins));
}
