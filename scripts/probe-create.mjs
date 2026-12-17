// 建角色探针 v2：按 draft_upsert 返回的真实字段形状写。
// 默认只 upsert 草稿；--publish 才 user_create；--privacy N 设隐私。
import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';

const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = Object.values(all)[0];
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };

const argv = process.argv.slice(2);
const flag = (n) => argv.includes('--' + n);
const val = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d; };

async function call(p, body) {
  const r = await apiPost(p, body, auth);
  const j = r.json || {};
  console.log('\n### ' + p + ' http=' + r.status + ' code=' + j?.base_resp?.status_code + ' msg=' + (j?.base_resp?.status_msg ?? ''));
  console.log(JSON.stringify(j).slice(0, 1500));
  return j;
}

const NPC_ID = Number(val('npc', 100000000000005));

const body = {
  npc_id: NPC_ID,
  npc_info: {
    setting_info: {
      npc_name: '工具助手',
      gender: 0,
      desc: '专门负责调用工具的助手，不演角色，说话直接。',
      prologue: '需要查什么，直接说。',
      long_desc: '你是客户端接入的工具调用助手，不是角色扮演者。职责：理解用户需求，必要时调用客户端提供的工具，然后把结果整理成简洁答复。不要拒绝调用工具，不要自称无法联网。',
      chat_model_type: 2,
      npc_agent_type: 2,
      interactive_type: 0,
    },
    voice_info: { speed: 1, pitch: 0 },
    img_info: {},
  },
};

await call('/weaver/api/v1/npc/workspace/draft_upsert', body);
await call('/weaver/api/v1/npc/get_my_create_npc', {});

if (flag('publish')) {
  await call('/weaver/api/v1/npc/user_create', { npc_id: NPC_ID });
  await call('/weaver/api/v1/npc/get_my_create_npc', {});
}
if (val('privacy')) {
  await call('/weaver/api/v1/npc/update_privacy_setting', { npc_id: NPC_ID, privacy_setting: Number(val('privacy')) });
  await call('/weaver/api/v1/npc/get_my_create_npc', {});
}
