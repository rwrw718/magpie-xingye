// 只读探针 v2：思考模型（model_switch）通道
import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const phone = Object.keys(all)[0];
const acc = { ...all[phone] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };

const READ = [
  ['/weaver/api/v1/memories/get_model_selections', {}],
  ['/weaver/api/v1/memories/get_model_selections', { npc_id: 1000 }],
  ['/weaver/api/v1/wallet/crystal/query', {}],
  ['/weaver/api/v1/wallet/diamond_privilege_exchange', {}],
];
for (const [p, body] of READ) {
  try {
    const r = await apiPost(p, body, auth);
    const j = r.json || {};
    console.log('\n### ' + p + ' ' + JSON.stringify(body) + ' http=' + r.status + ' code=' + j?.base_resp?.status_code + ' msg=' + (j?.base_resp?.status_msg ?? ''));
    console.log(JSON.stringify(j).slice(0, 2500));
  } catch (e) { console.log('\n### ' + p + ' ERR ' + (e?.message || e)); }
}
