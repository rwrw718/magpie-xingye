import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const r = await apiPost('/weaver/api/v1/memories/get_model_selections', {}, auth);
const j = r.json;
console.log('余额 =', j.diamond_balance, ' is_vip =', j.is_vip);
for (const m of j.model_selections) {
  console.log(`  id=${m.model_id} ${m.model_name} selected=${m.selected} unit=${m.unit_price} vipFree=${m.vip_free_times_per_day} used=${m.vip_free_times_used} limitTo=${new Date(m.limited_free_time_to||0).toISOString().slice(0,10)} remain=${m.remaining_limited_free_time}`);
}
// 按 npc 查
const r2 = await apiPost('/weaver/api/v1/memories/get_model_selections', { npc_id: 100000000000002 }, auth);
const j2 = r2.json;
console.log('\n[npc 100000000000002]');
for (const m of (j2.model_selections||[])) console.log(`  id=${m.model_id} selected=${m.selected} used=${m.vip_free_times_used}`);
const r3 = await apiPost('/weaver/api/v1/memories/get_model_selections', { npc_id: 100000000000004 }, auth);
console.log('\n[npc 100000000000004 星遥]');
for (const m of (r3.json?.model_selections||[])) console.log(`  id=${m.model_id} selected=${m.selected} used=${m.vip_free_times_used}`);
