// 完整工具循环验证：①发问题→期望 tool_call ②回工具结果→期望自然回答 ③无需工具的问题→期望不误发调用
import fs from 'node:fs';
import { sendMessage } from '../lib/msync.mjs';
import { receiveReply } from '../lib/ws.mjs';
import { getEasemobToken } from '../lib/easemob.mjs';
import { AGORA_VID, AGORA_CID } from '../lib/constants.mjs';

const acc = Object.values(JSON.parse(fs.readFileSync((process.env.XY_ACCOUNTS || 'accounts.json'), 'utf8')))[0];
const NPC = 'n___' + (process.argv[2] || '1000');
const agora = JSON.stringify({ vid: AGORA_VID, cid: AGORA_CID, token: await getEasemobToken(acc.imAccount, acc.imPassword) });

const TOOLS = [
  { name: 'get_time', description: '获取当前时间', parameters: { type: 'object', properties: {} } },
  { name: 'search_web', description: '搜索互联网实时信息', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
];

const contract = [
  '[工具调用协议]',
  '客户端提供了下面的工具，每行一个 JSON：',
  ...TOOLS.map(t => JSON.stringify(t)),
  '需要工具时，整条回复只能是这一块，前后不要有其它文字，不要包代码块：',
  '<tool_call>{"name":"工具名","arguments":{}}</tool_call>',
  '工具由客户端执行，结果会在下一轮以「工具结果：」开头交给你。不要说自己无法联网。',
  '不需要工具就正常回答。',
].join('\n');

async function turn(label, text) {
  const t0 = Date.now();
  let chunks = 0;
  const reply = await receiveReply({
    token: acc.refreshToken, npc: NPC,
    sendFn: () => sendMessage({ user: acc.imAccount, npc: NPC, text, replyFor: '0', deviceId: acc.deviceId, agora }),
    timeoutMs: 90000,
    onDelta: () => { chunks++; },
  });
  console.log(`\n=== ${label}  (${Date.now() - t0}ms, ${chunks} chunks)`);
  console.log(reply);
  console.log('  tool_call:', /<tool_call>/i.test(reply));
  return reply;
}

await turn('① 需要工具', `${contract}\n\n【问题】现在几点了？用 get_time 查。`);
await turn('② 回工具结果', '工具结果：get_time 返回 {"time":"2026-12-04T17:12:00+08:00","tz":"Asia/Shanghai"}\n\n现在几点了？');
await turn('③ 不需要工具', `${contract}\n\n【问题】你好，用一句话介绍你自己。`);
