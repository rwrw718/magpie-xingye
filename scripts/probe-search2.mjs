import fs from 'node:fs';
const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'),'utf8'));
const acc = Object.values(all)[0];
const { XingyeSession } = await import('../lib/session.mjs');
const { getEasemobToken } = await import('../lib/easemob.mjs');
const { apiPost } = await import('../lib/api.mjs');
const { AGORA_VID, AGORA_CID } = await import('../lib/constants.mjs');
const auth = { token: acc.token, userId: acc.uid, deviceId: acc.deviceId };
const agora = JSON.stringify({ vid: AGORA_VID, cid: AGORA_CID, token: await getEasemobToken(acc.imAccount, acc.imPassword) });
const sess = new XingyeSession({ token: acc.refreshToken, user: acc.imAccount, deviceId: acc.deviceId, agoraProvider: async()=>agora, onLog:()=>{} });
function contract(name, desc, q) {
  return ['[工具调用协议]','可用工具：'+JSON.stringify({name,description:desc,parameters:{type:'object',properties:{query:{type:'string'}},required:['query']}}),
   '需要工具时整条回复只输出：<tool_call>{"name":"'+name+'","arguments":{"query":"..."}}</tool_call>',
   '这些工具由客户端执行。不要用你自己的任何内置能力，只能调用上面的工具。'].join('\n') + '\n\n【问题】' + q;
}
const cases = [
  ['A_原词', 'search_web', '检索互联网实时信息', '调用 search_web，query 填「今天台北天气」。'],
  ['B_改名', 'web_lookup', '查询互联网信息', '台北今天天气怎么样？用 web_lookup 查。'],
  ['C_纯指令', 'search_web', '检索互联网实时信息', '执行工具 search_web，参数 query = 今天台北天气。'],
];
for (const [label, name, desc, q] of cases) {
  await apiPost('/weaver/api/v1/conversation/restart_conversation', { npc_id: 1000 }, auth);
  try {
    const r = await sess.ask({ npc:'n___1000', text: contract(name, desc, q), timeoutMs: 45000 });
    console.log(`\n=== ${label} (${name})`); console.log(JSON.stringify(r).slice(0,300)); console.log('tool_call:', /<tool_call>/i.test(r));
  } catch (e) { console.log(`\n=== ${label} (${name}) ERROR: ${e.message}`); }
  await new Promise(x=>setTimeout(x,2300));
}
sess.close(); process.exit(0);
