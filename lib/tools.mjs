// 工具调用（文本层桥接）
//
// 星野 msync 帧里没有 tools 字段，上游也不会原生回 function_call，
// 所以「客户端注入的工具」只能靠提示词合同实现：
//   1. 把 OpenAI tools[] 压成一行一个 JSON 的紧凑清单，塞进本轮文本；
//   2. 模型用 <tool_call>{"name":..,"arguments":..}</tool_call> 发起调用；
//   3. 从回复正文里剥掉这些块，转成 OpenAI 的 tool_calls；
//   4. 下一轮把工具结果以「工具结果：」开头发回去。
//
// 实测（2026-12-04）：星野官方助手「星若」(npc 1000) 能稳定照做；
// 剧情角色会把人设压过合同（不吐标记），那种情况按普通文本降级即可。

export const TOOL_OPEN = '<tool_call>';
export const TOOL_CLOSE = '</tool_call>';

const str = (v) => (typeof v === 'string' ? v : '');

/** tools[]（OpenAI 形状）→ 紧凑提示词块。没工具返回 ''。 */
export function toolsToPrompt(tools, { maxTools = 32, descLimit = 180 } = {}) {
  const list = [];
  for (const tool of Array.isArray(tools) ? tools : []) {
    const fn = tool?.function ?? tool;
    const name = str(fn?.name).trim();
    if (!name) continue;
    const desc = str(fn?.description).trim();
    list.push(JSON.stringify({
      name,
      description: desc.length > descLimit ? desc.slice(0, descLimit) + '…' : desc,
      parameters: fn?.parameters ?? fn?.input_schema ?? { type: 'object', properties: {} },
    }));
    if (list.length >= maxTools) break;
  }
  if (!list.length) return '';
  return [
    '[工具调用协议]',
    '客户端为你提供了以下工具，每行一个 JSON：',
    ...list,
    '当你需要工具时，整条回复只能输出下面这一块，前后不要有任何其它文字，也不要用代码块包起来：',
    `${TOOL_OPEN}{"name":"工具名","arguments":{}}${TOOL_CLOSE}`,
    '这些工具由客户端执行，结果会在下一轮以「工具结果：」开头交给你。',
    '不要说「我无法联网」「我无法获取实时信息」——你不必自己查，发出调用就行。',
    '不需要工具时，就正常回答，不要输出任何调用块。',
  ].join('\n');
}

const OPEN_RE = /<\s*tool_calls?\s*(?::[^>\s]*)?\s*>/i;
const CLOSE_RE = /<\/\s*tool_calls?\s*(?::[^>\s]*)?\s*>/i;
// DSML（DeepSeek 系原始标记）：<｜｜DSML｜｜tool_calls> … </｜｜DSML｜｜tool_calls>
const DSML_OPEN_RE = /<\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*tool_calls\s*>/i;
const DSML_CLOSE_RE = /<\/\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*tool_calls\s*>/i;

function newId() { return 'call_' + Math.random().toString(36).slice(2, 12); }

function unfence(text) {
  const m = String(text ?? '').match(/^```[a-zA-Z]*\s*\n?([\s\S]*?)\n?\s*```$/);
  return m ? m[1].trim() : String(text ?? '').trim();
}

function normalizeCall(value) {
  if (!value || typeof value !== 'object') return null;
  const fn = value.function && typeof value.function === 'object' ? value.function : value;
  const name = str(fn?.name).trim();
  if (!name) return null;
  const args = fn?.arguments ?? fn?.parameters ?? {};
  return { id: newId(), name, arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) };
}

/** 读一段块内文本成调用数组（JSON / 多行 JSON / 只有名字）。 */
function callsFromInner(inner) {
  const raw = unfence(inner);
  if (!raw) return [];
  const out = [];
  try { const one = normalizeCall(JSON.parse(raw)); if (one) return [one]; } catch { /* 非单 JSON */ }
  for (const line of raw.split(/\r?\n/)) {
    const t = unfence(line.trim());
    if (!t.startsWith('{')) continue;
    try { const c = normalizeCall(JSON.parse(t)); if (c) out.push(c); } catch { /* 跳过 */ }
  }
  if (out.length) return out;
  if (/^[A-Za-z_][A-Za-z0-9_.\-]{0,63}$/.test(raw)) return [{ id: newId(), name: raw, arguments: '{}' }];
  return [];
}

/** DSML 块 → 调用（best-effort）。 */
function callsFromDsml(raw) {
  const calls = [];
  const invokeRe = /<\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*invoke\s+name="([^"]+)"\s*>([\s\S]*?)(?:<\/\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*invoke\s*>|$)/gi;
  for (const m of raw.matchAll(invokeRe)) {
    const name = m[1].trim();
    const args = {};
    const paramRe = /<\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*parameter\s+name="([^"]+)"[^>]*>([\s\S]*?)(?:<\/\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*parameter\s*>|$)/gi;
    for (const p of m[2].matchAll(paramRe)) {
      const key = p[1].trim();
      if (!key) continue;
      let val = p[2].trim();
      if (!/string\s*=\s*"true"/i.test(p[0])) { try { val = JSON.parse(val); } catch { /* 保留字符串 */ } }
      args[key] = val;
    }
    if (name) calls.push({ id: newId(), name, arguments: JSON.stringify(args) });
  }
  return calls;
}

/**
 * 切断所有完整工具块，返回 { clean, calls, pendingOpen }。
 * pendingOpen=true 表示末尾有「未闭合的开标记」——流式时这一段要压住不发。
 */
export function splitToolMarkup(full) {
  let text = String(full ?? '');
  const calls = [];
  let pendingOpen = false;

  // 先处理 <tool_call> 块
  for (;;) {
    const o = text.match(OPEN_RE);
    if (!o) break;
    const afterOpen = o.index + o[0].length;
    const rest = text.slice(afterOpen);
    const c = rest.match(CLOSE_RE);
    if (!c) { // 未闭合：其余都算 pending
      text = text.slice(0, o.index);
      pendingOpen = true;
      break;
    }
    const inner = rest.slice(0, c.index);
    const end = afterOpen + c.index + c[0].length;
    calls.push(...callsFromInner(inner));
    text = text.slice(0, o.index) + text.slice(end);
  }

  // DSML 块
  for (;;) {
    const o = text.match(DSML_OPEN_RE);
    if (!o) break;
    const afterOpen = o.index + o[0].length;
    const rest = text.slice(afterOpen);
    const c = rest.match(DSML_CLOSE_RE);
    const end = c ? afterOpen + c.index + c[0].length : text.length;
    const inner = c ? rest.slice(0, c.index) : rest;
    calls.push(...callsFromDsml(o[0] + inner + (c ? c[0] : '')));
    if (!c) { text = text.slice(0, o.index); pendingOpen = true; break; }
    text = text.slice(0, o.index) + text.slice(end);
  }

  return { clean: text, calls, pendingOpen };
}

/** 只取调用（完整块），用于最终解析。 */
export function parseToolCalls(full) { return splitToolMarkup(full).calls; }

/** 把历史里的 assistant tool_calls / tool 结果渲染成模型看得懂的文本。 */
export function renderAssistantCalls(calls) {
  if (!Array.isArray(calls) || !calls.length) return '';
  return calls.map((c) => {
    const name = str(c?.function?.name) || str(c?.name) || '工具';
    const args = str(c?.function?.arguments) ?? str(c?.arguments) ?? '{}';
    return `${TOOL_OPEN}{"name":${JSON.stringify(name)},"arguments":${args || '{}'}}${TOOL_CLOSE}`;
  }).join('\n');
}
