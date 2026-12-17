// 只读探针：摸「思考模型」是界面限制还是后端限制。
// 只调用只读接口，绝不调用 refresh_auth_token（会挤掉设备插件）。
import fs from 'node:fs';
import { apiPost } from '../lib/api.mjs';

const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const phone = Object.keys(all)[0];
const acc = { ...all[phone] };
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };

const READ = [
  ['/weaver/api/v1/npc/workspace/chat_model_list', {}],
  ['/weaver/api/v1/wallet/query_wallet_v2', { user_id: acc.uid, coin_types: [1], page_size: 1, page_index: 0 }],
  ['/weaver/api/v1/wallet/vip/get_status', {}],
  ['/weaver/api/v1/wallet/npc_vip/get_status', {}],
  ['/weaver/api/v1/payment/product/list', {}],
  ['/weaver/api/v1/payment/subscription/list_v2', {}],
];

for (const [p, body] of READ) {
  try {
    const r = await apiPost(p, body, auth);
    const j = r.json || {};
    console.log('\n### ' + p + ' http=' + r.status + ' code=' + j?.base_resp?.status_code + ' msg=' + (j?.base_resp?.status_msg ?? ''));
    console.log(JSON.stringify(j).slice(0, 3000));
  } catch (e) {
    console.log('\n### ' + p + ' ERR ' + (e?.message || e));
  }
}
