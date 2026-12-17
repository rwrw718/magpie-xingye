import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const r = await apiPost('/weaver/api/v1/wallet/query_history', { page_size: 10, page_index: 0 }, auth);
for (const x of (r.json?.records||[]).slice(0,10)) {
  const t=new Date(x.create_time).toISOString().replace('T',' ').slice(5,19);
  console.log(`${t} ${String(x.amount).padStart(5)} ${x.change_title||''} | ${x.comment||''}`);
}
