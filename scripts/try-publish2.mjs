import fs from 'node:fs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'),'utf8'));
const acc = Object.values(all)[0];
const { apiPost } = await import('../lib/api.mjs');
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const ID = 100000000000005;
const p=async(u,b,l)=>{ const r=await apiPost(u,b,auth); const j=r.json||{}; console.log('\n###',l,'code=',j?.base_resp?.status_code,j?.base_resp?.status_msg, '| keys:', Object.keys(j).join(',')); return j; };

// 1) 头像
const pv = await p('/weaver/api/v1/npc_editor/preview/avatar', { npc_id: ID, avatar_style_id: 27 }, 'preview');
const img = pv.img_list?.[0] || {};
console.log('  img url:', String(img.img_url||'').slice(0,70), 'biz len', String(img.biz_extra||'').length);
// 1b) save_npc_img 完整返回
const sv = await p('/weaver/api/v1/npc_editor/save_npc_img', { npc_id: ID, img_url: img.img_url, biz_extra: img.biz_extra, keywords: img.keywords, avatar_style_id: 27 }, 'save_npc_img');
console.log('  save resp:', JSON.stringify(sv).slice(0,300));

// 2) 全量 upsert（含音色 tone_id + 头像）
const up = await p('/weaver/api/v1/npc/workspace/draft_upsert', {
  npc_id: ID,
  setting_info: { npc_name:'工具助手', gender:0, desc:'专门负责调用工具的助手，不演角色，说话直接。', prologue:'需要查什么，直接说。', long_desc:'工具助手', chat_model_type:2, npc_agent_type:2, interactive_type:0, npc_source_type:1 },
  voice_info: { tone_id:'Pengyu_Xingye', tone_name:'科技学者', speed:1, pitch:0 },
  img_info: { base_img_url: img.img_url, face_img_url: img.img_url },
}, 'upsert full');
console.log('  draft voice:', JSON.stringify(up.npc_info?.voice_info), 'img:', JSON.stringify(up.npc_info?.img_info));

// 3) 过审
await p('/weaver/api/v1/npc/workspace/draft_moderation', { npc_id: ID }, 'draft_moderation');

// 4) 发布
const c = await p('/weaver/api/v1/npc/user_create', { npc_id: ID }, 'user_create');
