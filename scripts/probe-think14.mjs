// 实测：HTTP accept_msg 发一条思考模型消息，观察是否扣费
import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = { ...all[Object.keys(all)[0]] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const NPC = 100000000000002;
const bal = async () => (await apiPost('/weaver/api/v1/wallet/query_wallet_v2', { user_id: acc.uid, coin_types: [1], page_size: 1, page_index: 0 }, auth)).json?.avaliable_coins?.[1];

console.log('余额前 =', await bal());
const body = {
  business_id: NPC, chat_scene: 0,
  payload: {
    from: acc.imAccount, to: ['n___' + NPC], type: 'chat',
    bodies: [{ msg: '在吗', from: acc.imAccount, type: 'txt', customEvent: 'text', customExts: { msg: '在吗' } }],
    ext: { version: 3, version_name: '2.64.006', did: Number(acc.deviceId), version_code: 2640006,
      ip_region: 'cn', client_send_time: Date.now(), chat_scene: 0, npc_agent_type: 1,
      disable_pre_generate_voice: true, page: 'home_page', reply_for: '0', reply_for_custom_id: '' },
  },
};
const r = await apiPost('/weaver/api/v1/conversation/accept_msg', body, auth);
console.log('accept_msg http=' + r.status, JSON.stringify(r.json));
await new Promise(r2 => setTimeout(r2, 12000));
console.log('余额后 =', await bal());
