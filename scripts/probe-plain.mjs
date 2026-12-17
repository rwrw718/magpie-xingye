import fs from 'node:fs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'),'utf8'));
const acc = Object.values(all)[0];
const { XingyeWS } = await import('../lib/ws.mjs');
const { sendMessage } = await import('../lib/msync.mjs');
const { getEasemobToken } = await import('../lib/easemob.mjs');
const { apiPost } = await import('../lib/api.mjs');
const { AGORA_VID, AGORA_CID } = await import('../lib/constants.mjs');
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const agora = JSON.stringify({ vid: AGORA_VID, cid: AGORA_CID, token: await getEasemobToken(acc.imAccount, acc.imPassword) });
for (const q of ['今天台北天气怎么样？', '帮我搜一下今天台北天气。']) {
  await apiPost('/weaver/api/v1/conversation/restart_conversation', { npc_id: 1000 }, auth);
  const ws = new XingyeWS({ token: acc.refreshToken });
  let got=''; const t0=Date.now();
  ws.onMessage=(o)=>{ if(o.msg) got+=o.msg; console.log(`  +${Math.round((Date.now()-t0)/1000)}s ev=${o.custom_event||'-'} fin=${o.is_finish} st=${JSON.stringify(o.extra_state||{})} len=${(o.msg||'').length} ${JSON.stringify((o.msg||'').slice(0,60))}`); };
  await ws.connect();
  console.log('=== Q:', q);
  await sendMessage({ user: acc.imAccount, npc:'n___1000', text: q, replyFor:'0', deviceId: acc.deviceId, agora });
  await new Promise(r=>setTimeout(r,35000));
  ws.close();
  console.log('  FINAL:', JSON.stringify(got.slice(0,200)));
}
process.exit(0);
