import fs from 'node:fs';
const acc = Object.values(JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'),'utf8')))[0];
const { XingyeWS } = await import('../lib/ws.mjs');
const { sendMessage } = await import('../lib/msync.mjs');
const { getEasemobToken } = await import('../lib/easemob.mjs');
const { AGORA_VID, AGORA_CID } = await import('../lib/constants.mjs');
const NPC='n___1000';
const agora = JSON.stringify({ vid: AGORA_VID, cid: AGORA_CID, token: await getEasemobToken(acc.imAccount, acc.imPassword) });
const ws = new XingyeWS({ token: acc.refreshToken });
let accText='', waiter=null;
ws.onMessage=(o)=>{ if(o.msg){ accText+=o.msg; } if(o.is_finish && waiter){ const w=waiter; waiter=null; w(accText); } };
await ws.connect();
async function send(label, text, replyFor){
  accText='';
  const p=new Promise(r=>{waiter=r;});
  const s=await sendMessage({ user:acc.imAccount, npc:NPC, text, replyFor, deviceId:acc.deviceId, agora });
  console.log(`${label} sent msgId=${s.msgId} reply_for=${replyFor}`);
  const r=await Promise.race([p, new Promise(res=>setTimeout(()=>res('【超时】'),30000))]);
  console.log(`  -> reply: ${JSON.stringify(String(r).slice(0,80))}`);
  return s.msgId;
}
const idA = await send('A(reply0)', '甲标记：请只回复“甲好”。', '0');
await new Promise(r=>setTimeout(r,2500));
const idB = await send('B(replyA)', '乙标记：请只回复“乙好”。', idA);
ws.close(); process.exit(0);
