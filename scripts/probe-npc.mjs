// 只读探针：确认令牌可用 + 摸清「我的角色 / 建角色」接口的真实形状。
// 用法：node scripts/probe-npc.mjs [--create]   （--create 才写，默认全只读）
// 账号状态从 $XY_ACCOUNTS 指向的 JSON 读（默认 ./accounts.json，不进仓库）。
import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';

const acc = (() => {
  const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
  const first = Object.values(all)[0];
  return { ...first, phone: Object.keys(all)[0] };
})();
if (!acc?.token) { console.error('没有 token'); process.exit(1); }

const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };

const READ = [
  ['/weaver/api/v1/user/get_user_profile', {}],
  ['/weaver/api/v1/npc/get_my_create_npc', {}],
  ['/weaver/api/v1/npc/get_user_update_npc_times', {}],
  ['/weaver/api/v1/npc/workspace/chat_model_list', {}],
  ['/weaver/api/v1/relation/get_user_linking', {}],
];

for (const [p, body] of READ) {
  try {
    const r = await apiPost(p, body, auth);
    const j = r.json || {};
    const code = j?.base_resp?.status_code;
    console.log('\n### ' + p + '  http=' + r.status + ' code=' + code + ' msg=' + (j?.base_resp?.status_msg ?? ''));
    console.log(JSON.stringify(j).slice(0, 1600));
  } catch (e) {
    console.log('\n### ' + p + '  ERR ' + (e?.message || e));
  }
}
