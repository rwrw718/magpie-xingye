import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const r = await apiPost('/weaver/api/v1/relation/get_user_linking', {}, auth);
const list = r.json?.npc_list || [];
console.log('共', list.length);
for (const n of list.slice(0, 40)) {
  console.log(n.npc_id, '|', n.npc_name || n.name, '| agent_type=', n.npc_agent_type);
}
