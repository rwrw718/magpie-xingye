import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const NPC = process.argv[2] || '100000000000004';
const READ = [
  ['/weaver/api/v1/conversation/page_query_all_message', { npc_id: Number(NPC), conversation_id: 'n___' + NPC, page_size: 6, page_index: 0 }],
  ['/weaver/api/v1/feed/get_chat_data', { npc_id: Number(NPC), conversation_id: 'n___' + NPC }],
];
for (const [p, b] of READ) {
  const r = await apiPost(p, b, auth);
  console.log('\n### ' + p + ' http=' + r.status + ' code=' + r.json?.base_resp?.status_code + ' ' + (r.json?.base_resp?.status_msg ?? ''));
  const s = JSON.stringify(r.json);
  console.log(s.slice(0, 2200));
}
