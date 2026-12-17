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

const tools = [
  { name:'search_web', description:'搜索互联网实时信息', parameters:{ type:'object', properties:{ query:{type:'string',description:'搜索词'} }, required:['query'] } },
];
const base = [
 '[工具调用协议]',
 '客户端为你提供了以下工具，每行一个 JSON：',
 ...tools.map(t=>JSON.stringify(t)),
 '需要工具时，整条回复只能输出这一块，不要有其它文字、不要代码块：',
 '<tool_call>{"name":"工具名","arguments":{}}</tool_call>',
 '这些工具由客户端执行，结果下一轮以「工具结果：」开头给你。',
];
const variants = {
  A_强禁自带: [...base, '⚠️ 你自带的联网/搜索功能【不可用】，禁止使用。需要搜索时只能调用上面的 search_web 工具。', '不要说无法联网，发出调用即可。'].join('\n'),
  B_极简强制: [...base, '禁止使用你自带的搜索功能。必须调用 search_web，不要直接回答。'].join('\n'),
};
for (const [name, contract] of Object.entries(variants)) {
  await apiPost('/weaver/api/v1/conversation/restart_conversation', { npc_id: 1000 }, auth);
  const r = await sess.ask({ npc:'n___1000', text: contract + '\n\n【问题】帮我搜一下今天台北的天气。', timeoutMs: 60000 });
  console.log(`\n=== ${name}`);
  console.log(JSON.stringify(r).slice(0,400));
  console.log('tool_call:', /<tool_call>/i.test(r));
  await new Promise(x=>setTimeout(x,2200));
}
sess.close(); process.exit(0);
