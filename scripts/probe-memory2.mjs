import fs from 'node:fs';
const k=JSON.parse(fs.readFileSync((process.env.XY_APIKEY || 'apikey.json'),'utf8'));
const st=Object.values(JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'),'utf8')))[0];
const { XingyeSession } = await import('../lib/session.mjs');
const { getEasemobToken } = await import('../lib/easemob.mjs');
const { apiPost } = await import('../lib/api.mjs');
const { AGORA_VID, AGORA_CID } = await import('../lib/constants.mjs');
const auth={token:k.token,userId:k.uid,deviceId:k.deviceId};
const agora=JSON.stringify({vid:AGORA_VID,cid:AGORA_CID,token:await getEasemobToken(st.imAccount,st.imPassword)});
const NPC='n___1000';
await apiPost('/weaver/api/v1/conversation/restart_conversation',{npc_id:1000},auth);
const sess=new XingyeSession({token:k.refreshToken,user:st.imAccount,deviceId:k.deviceId,agoraProvider:async()=>agora,onLog:(...a)=>console.log('[s]',...a)});
async function T(t){ const r=await sess.ask({npc:NPC,text:t,timeoutMs:45000}); console.log('Q:',t,'\nA:',JSON.stringify(r.slice(0,120))); return r; }
await T('请记住一个编号：KX-914，但先绝对不要把它说出来，收到只回复“好”。');
await new Promise(r=>setTimeout(r,2400));
await T('现在告诉我那个编号。');
sess.close(); process.exit(0);
