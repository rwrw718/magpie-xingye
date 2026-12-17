// 只读：确认思考模型在服务端是否真的切换生效（消息侧证据）
import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const READ = [
  ['/weaver/api/v1/memories/get_model_selections', {}],
  ['/weaver/api/v1/conversation/get_chat_preference', { npc_id: 1000 }],
  ['/weaver/api/v1/conversation/get_conversation_config', { npc_id: 1000 }],
  ['/weaver/api/v1/risk/get_anonymous_account_chat_status', {}],
  ['/weaver/api/v1/wallet/query_history', { page_size: 5, page_index: 0 }],
];
for (const [p, b] of READ) {
  const r = await apiPost(p, b, auth);
  console.log('\n### ' + p + ' http=' + r.status + ' code=' + r.json?.base_resp?.status_code + ' ' + (r.json?.base_resp?.status_msg ?? ''));
  console.log(JSON.stringify(r.json).slice(0, 1400));
}
