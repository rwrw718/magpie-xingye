import fs from 'node:fs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'),'utf8'));
const acc = Object.values(all)[0];
const { apiPost } = await import('../lib/api.mjs');
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const ID = 100000000000006;
const p=async(u,b,l)=>{ const r=await apiPost(u,b,auth); const j=r.json||{}; console.log('\n###',l,'code=',j?.base_resp?.status_code,j?.base_resp?.status_msg); console.log('  ', JSON.stringify(j).slice(0,350)); return j; };

const pv = await apiPost('/weaver/api/v1/npc_editor/preview/avatar', { npc_id: ID, avatar_style_id: 27 }, auth);
const img = pv.json?.img_list?.[0] || {};

await p('/weaver/api/v1/npc/workspace/draft_upsert', {
  npc_id: ID,
  setting_info: { npc_name:'工具助手', gender:0, desc:'专门负责调用工具的助手，不演角色，说话直接。', prologue:'需要查什么，直接说。', long_desc:'工具助手', chat_model_type:2, npc_agent_type:2, interactive_type:0, npc_source_type:1 },
  voice_info: { speed:1, pitch:0 },
  img_info: { base_img_url: img.img_url, face_img_url: img.img_url },
}, 'upsert');
await p('/weaver/api/v1/npc_editor/select_voice', { npc_id: ID, voice_id:'Pengyu_Xingye' }, 'select_voice');
await p('/weaver/api/v1/npc_editor/moderation_img', { npc_id: ID, img_url: img.img_url }, 'moderation_img');
await p('/weaver/api/v1/npc_editor/moderation_meta_info', { npc_id: ID }, 'moderation_meta_info');
await p('/weaver/api/v1/npc/workspace/draft_moderation', { npc_id: ID }, 'draft_moderation');
const c = await p('/weaver/api/v1/npc/user_create', { npc_id: ID }, 'user_create');
