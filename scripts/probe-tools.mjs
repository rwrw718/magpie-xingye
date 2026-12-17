// 协议可行性探针：给星野 NPC 注入工具合同，看它肯不肯回 <tool_call>。
// 只发一条消息（不改任何设置）；用 refresh_token 连 WS，不轮换令牌。
// 用法：node scripts/probe-tools.mjs [npcId] [agentType] [--second]
import fs from 'node:fs';
import { sendMessage } from '../lib/msync.mjs';
import { receiveReply } from '../lib/ws.mjs';
import { getEasemobToken } from '../lib/easemob.mjs';
import { AGORA_VID, AGORA_CID } from '../lib/constants.mjs';

const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const flags = process.argv.slice(2).filter(a => a.startsWith('--'));
const NPC_ID = args[0] || '100000000000004'; // 星遥
const AGENT_TYPE = Number(args[1] || 1);
if (flags.includes('--agent')) {
  // 通过环境变量覆盖 msync 的 npc_agent_type（buildMessage 里写死 1）
}

const all = JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8'));
const acc = Object.values(all)[0];
if (!acc?.imAccount) { console.error('no account'); process.exit(1); }

const TOOLS = [
  { name: 'get_time', description: '获取当前时间', parameters: { type: 'object', properties: {} } },
  { name: 'search_web', description: '搜索互联网上的实时信息', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
];

function contract(tools) {
  return [
    '[工具调用协议]',
    '你是一个可以调用工具的助手。客户端为你提供了下面的工具，每个工具一行 JSON：',
    ...tools.map(t => JSON.stringify(t)),
    '当你需要工具帮你查东西时，你的整条回复只能是下面这一块，前后不要有任何其它文字、不要用代码块包起来：',
    '<tool_call>{"name":"工具名","arguments":{}}</tool_call>',
    '这些工具由客户端执行，结果会在下一轮以「工具结果：」开头交给你。',
    '不要说「我无法联网」「我无法获取实时信息」——你不必自己查，发出调用就行。',
    '如果不需要工具，就正常回答。',
  ].join('\n');
}

const question = '现在几点了？请用 get_time 查一下再告诉我。';

const text = `${contract(TOOLS)}\n\n【现在的问题】\n${question}`;

const agora = JSON.stringify({
  vid: AGORA_VID, cid: AGORA_CID,
  token: await getEasemobToken(acc.imAccount, acc.imPassword),
});

const npc = 'n___' + NPC_ID;
const t0 = Date.now();
console.error(`[probe] npc=${npc} agent=${AGENT_TYPE} chars=${text.length}`);

const reply = await receiveReply({
  token: acc.refreshToken,
  npc,
  sendFn: () => sendMessage({ user: acc.imAccount, npc, text, replyFor: '0', deviceId: acc.deviceId, agora, agentType: AGENT_TYPE }),
  timeoutMs: 90000,
});

console.error(`[probe] ${Date.now() - t0}ms`);
console.log('--- REPLY ---');
console.log(reply);
console.log('--- HAS_TOOL_CALL:', /<tool_call>/i.test(reply));
