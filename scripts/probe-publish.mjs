import fs from 'node:fs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'),'utf8'));
const acc = Object.values(all)[0];
const { apiPost } = await import('../lib/api.mjs');
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const ID = 100000000000005;
const p=async(u,b,l)=>{ try{ const r=await apiPost(u,b,auth); const j=r.json||{}; console.log('\n###',l,'code=',j?.base_resp?.status_code, j?.base_resp?.status_msg); console.log(JSON.stringify(j).slice(0,700)); return j; }catch(e){ console.log('\n###',l,'ERR',e.message); } };

// 1) 建议设置（可能含完整 schema）
await p('/weaver/api/v1/npc_editor/suggest_npc_settings', { npc_id: ID, user_input_prompt: '工具助手' }, 'suggest_npc_settings');
// 2) 音色库
const v = await p('/weaver/api/v1/npc_editor/get_voice_repo_with_tag_v2', { npc_id: ID }, 'voice_repo');
// 3) 完整 upsert（含 hidden_desc 尝试）
await p('/weaver/api/v1/npc/workspace/draft_upsert', {
  npc_id: ID,
  setting_info: { npc_name:'工具助手', gender:0, desc:'专门负责调用工具的助手，不演角色，说话直接。', prologue:'需要查什么，直接说。', long_desc:'工具助手', chat_model_type:2, npc_agent_type:2, interactive_type:0, npc_source_type:1 },
  voice_info: { speed: 1, pitch: 0 },
}, 'upsert full');
