import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const r = await apiPost('/weaver/api/v1/wallet/query_history', { page_size: 30, page_index: 0 }, auth);
const recs = r.json?.records || [];
console.log('总记录', recs.length);
for (const x of recs) {
  const t = new Date(x.create_time).toISOString().replace('T',' ').slice(5,19);
  console.log(`${t} ${String(x.amount).padStart(5)} ${x.change_title||''} | ${x.comment||''} | scene=${x.transfer_scene} type=${x.transfer_type}`);
}
