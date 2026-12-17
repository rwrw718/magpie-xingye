// 把 Magpie 的 OpenAI 兼容请求翻译成「msync 发消息 + 持久 WS 收回复」
// 支持客户端注入的 tools：提示词合同 → 解析 <tool_call> → 回 tool_calls。
import { fetchModels, modelToNpc, parseModel, THINK_SUFFIX } from './npcs.mjs';
import { ensureTier } from './tier.mjs';
import { getEasemobToken } from './easemob.mjs';
import { AGORA_VID, AGORA_CID } from './constants.mjs';
import { resolveAuth, save } from './state.mjs';
import { refreshAuthToken } from './api.mjs';
import { XingyeSession } from './session.mjs';
import { toolsToPrompt, splitToolMarkup, renderAssistantCalls } from './tools.mjs';
import { collectImageParts, describeParts, renderImageNote } from './image.mjs';

const SESSIONS = new Map(); // key=phone/token -> XingyeSession

function stripProvider(model) { return String(model || '').replace(/^xingye\//, ''); }

function textOf(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map((p) => (typeof p === 'string' ? p : p?.text ?? p?.content ?? '')).join('');
  }
  if (value && typeof value.text === 'string') return value.text;
  if (value && typeof value.content === 'string') return value.content;
  return '';
}

function diag(line) {
  try {
    import('node:fs').then((fs) => {
      import('node:path').then((path) => {
        fs.appendFileSync(path.join(String(process.env.HOME || ''), '.config', 'magpie', 'xingye-diag.log'),
          `${new Date().toISOString()} ${line}\n`);
      });
    });
  } catch { /* ignore */ }
}

// 取本轮要发给星野的那一段（星野服务端自己记得历史，只发增量）
function buildTurnText(req) {
  const msgs = Array.isArray(req.messages) ? req.messages : [];
  const trailingTool = [];
  let i = msgs.length - 1;
  while (i >= 0 && msgs[i]?.role === 'tool') { trailingTool.unshift(msgs[i]); i -= 1; }
  if (trailingTool.length) {
    return trailingTool.map((m) => {
      const name = m?.name ? `（${m.name}）` : '';
      return `工具结果${name}：${textOf(m.content) || '{}'}`;
    }).join('\n\n');
  }
  // 最后一条 user（剥掉 `[Image]` 之类的附件标记：星野通道传不上图，标记只会污染上下文）
  let userText = '';
  for (let j = msgs.length - 1; j >= 0; j -= 1) {
    if (msgs[j]?.role === 'user') { userText = stripImageMarks(textOf(msgs[j].content)); break; }
  }
  // 首轮才带 system（星野会记忆，后面重复塞只会污染）
  const isFirst = !msgs.some((m) => m?.role === 'assistant' || m?.role === 'tool');
  const sys = msgs.filter((m) => m?.role === 'system' || m?.role === 'developer').map((m) => textOf(m.content)).join('\n\n').trim();
  const parts = [];
  if (isFirst && sys) parts.push(sys.slice(0, 4000));
  parts.push(userText);
  return parts.join('\n\n');
}

// ── 工具策略（2026-12-11 用户拍板：联网搜索是累赘，整块删掉）──
// 做法不是「判了意图再强推」，而是**根本不给**：搜索/联网类工具在插件侧一律过滤掉，
// 模型看不到这些工具，就不会调用，也不会出现「联网检索」徽章和一屏无关网页。
// 保留非搜索类工具（时间/计算等），用 TOOL_INTENT 决定要不要把工具合同塞进本轮文本。
const SEARCH_HINT = /search|web|browse|lookup|google|bing|tavily|serp|fetch|url|crawl|查询|搜索|联网|检索|查一下|找一下/i;

export function isSearchTool(t) {
  const fn = t?.function || t || {};
  return SEARCH_HINT.test(String(fn.name || '') + ' ' + String(fn.description || ''));
}

// 非搜索类工具的需求信号：只有命中才注入工具合同，避免污染普通聊天
const TOOL_INTENT = /几点|时间|日期|星期|几号|计算|算一下|换算|定时|提醒/i;

// 工具合同要不要塞进本轮文本：要工具 / 正在回填工具结果 / 宿主强制调工具
function shouldInjectContract({ toolsActive, toolWanted, lastIsTool, toolChoice }) {
  if (!toolsActive) return false;
  const forced = toolChoice === 'required'
    || (toolChoice && typeof toolChoice === 'object' && !!toolChoice.function?.name);
  return !!(toolWanted || lastIsTool || forced);
}

function lastUserText(req) {
  const msgs = Array.isArray(req.messages) ? req.messages : [];
  for (let j = msgs.length - 1; j >= 0; j -= 1) if (msgs[j]?.role === 'user') return textOf(msgs[j].content);
  return '';
}




function trailingToolText(req) {
  const msgs = Array.isArray(req.messages) ? req.messages : [];
  const out = [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i]?.role !== 'tool') break;
    out.unshift(textOf(msgs[i].content));
  }
  return out;
}

// ── 图片标记 ──
// 宿主对不支持 vision 的模型会把图片降级成 `[Image]` 之类的文字标记；
// 这些标记既不能进搜索 query，也不能当作「用户真的问了这句话」。
const IMAGE_MARK_RE = /\[(?:image|img|picture|photo|attachment|图片|图像|照片|附件)\]/gi;
// 🔴 2026-12-10：宿主把图片降级成文件引用时，正文会多出这两段 ——
//   「这是什么啊 Attached file: draft-452ce536….png Path: /ch…」
//   它既不是用户说的话，也绝不能当搜索 query（实测被原样丢去联网检索）。
const ATTACH_MARK_RE = /\bAttached file:\s*\S+/gi;
const PATH_MARK_RE = /\bPath:\s*\/\S+/gi;
// 2026-12-10 第三种降级形态：DeepSeek 系宿主把附件当工作区文件，正文变成
//   「这是什么啊 (114570 bytes) Use workspace file tools to inspect it」
// 这句英文指令会直接被角色读进去（实测角色的内心戏开始念叨 workspace 文件）。
const BYTES_MARK_RE = /\(\s*\d+\s*bytes\s*\)/gi;
const WS_FILE_MARK_RE = /\bUse (?:the )?workspace file tools to inspect it\.?/gi;
const IMAGE_MARK_TEST = /\[(?:image|img|picture|photo|attachment|图片|图像|照片|附件)\]/i;

function countImageParts(req) {
  const msgs = Array.isArray(req.messages) ? req.messages : [];
  let n = 0;
  for (const m of msgs) {
    const c = m?.content;
    if (Array.isArray(c)) {
      for (const p of c) if (p && typeof p === 'object' && /image/i.test(String(p.type || ''))) n += 1;
    } else if (typeof c === 'string') {
      n += (c.match(IMAGE_MARK_RE) || []).length;
    }
  }
  return n;
}

function stripImageMarks(s) {
  return String(s || '')
    .replace(IMAGE_MARK_RE, ' ')
    .replace(ATTACH_MARK_RE, ' ')
    .replace(PATH_MARK_RE, ' ')
    .replace(BYTES_MARK_RE, ' ')
    .replace(WS_FILE_MARK_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// 图片已经接了（lib/image.mjs），这条只在「上传/识图全失败且用户一个字都没写」时用。
const IMAGE_NO_VISION_MSG =
  '这张图我这边没能读出来（上传或识别失败，网络/图片格式都可能，日志里是 IMG_FAIL）。\n'
  + '你把图里的关键内容用文字说一下，我照样能接着聊。';

// 从工具结果里抽出可读摘要（星若对实时主题会沉默，只能自兜底）。
// 🔴 2026-12-04 修：旧版把整个 JSON 原样吐出去，用户看到的是一大堆 `{"answer":null,"items":[…]}`。
//    根因是 `answer` 键存在但为 null → 递归没往下走 → 拼出空串 → 落到 `return text` 兜底。
const ITEM_TITLE_KEYS = ['title', 'name', 'heading', 'site'];
const ITEM_BODY_KEYS = ['text', 'snippet', 'snippets', 'description', 'abstract', 'content', 'summary', 'digest', 'answer', 'result'];
const ITEM_URL_KEYS = ['url', 'link', 'href'];

function firstString(node, keys) {
  for (const k of keys) {
    const v = node?.[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (Array.isArray(v)) {
      const s = v.filter((x) => typeof x === 'string' && x.trim()).join(' ');
      if (s) return s.trim();
    }
  }
  return '';
}

function collectResultItems(node, out, depth = 0) {
  if (!node || depth > 5 || out.length >= 24) return;
  if (Array.isArray(node)) { for (const x of node) collectResultItems(x, out, depth + 1); return; }
  if (typeof node !== 'object') return;
  const title = firstString(node, ITEM_TITLE_KEYS);
  const body = firstString(node, ITEM_BODY_KEYS);
  const url = firstString(node, ITEM_URL_KEYS);
  if (title || body) { out.push({ title, body, url }); return; }
  for (const k of Object.keys(node)) collectResultItems(node[k], out, depth + 1);
}

function clip(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

function digestOneResult(text) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  let parsed;
  try { parsed = JSON.parse(raw); } catch { parsed = null; }
  if (parsed === null || parsed === undefined) return clip(raw, 900);
  if (typeof parsed === 'string') return clip(parsed, 900);
  const items = [];
  collectResultItems(parsed, items);
  if (!items.length) return '';
  const lines = items.slice(0, 5).map((it, i) => {
    const head = it.title || `结果 ${i + 1}`;
    const body = it.body ? '：' + clip(it.body, 110) : '';
    const url = it.url ? `（${clip(it.url, 80)}）` : '';
    return `${i + 1}. ${clip(head, 60)}${body}${url}`;
  });
  return lines.join('\n');
}

function synthesizeFromToolResults(req) {
  const parts = trailingToolText(req).map(digestOneResult).filter(Boolean);
  if (!parts.length) return '';
  const body = parts.join('\n\n');
  return `我按你的问题查了一下，摘到这些：\n\n${body}\n\n（这是工具结果的摘要，不是模型的复述；想深入哪条我可以接着展开。）`.slice(0, 2000);
}

function getSession(auth, { user, deviceId }) {
  const key = String(auth.phone || user || auth.token || '').slice(-12) || 'default';
  let sess = SESSIONS.get(key);
  if (sess && sess.token === (auth.refreshToken || auth.token) && sess.user === user) return sess;
  if (sess) { try { sess.close(); } catch { /* ignore */ } }
  sess = new XingyeSession({
    token: auth.refreshToken || auth.token,
    user,
    deviceId,
    device: auth.device,
    onLog: (...a) => diag('SESSION ' + a.join(' ')),
    agoraProvider: async () => {
      const eaTok = await getEasemobToken(auth.imAccount || user, auth.imPassword);
      return JSON.stringify({ vid: AGORA_VID, cid: AGORA_CID, token: eaTok });
    },
    refresh: async () => {
      const fresh = await refreshAuthToken(auth);
      if (auth.phone) save(auth.phone, { token: fresh.token, refreshToken: fresh.refreshToken });
      diag('WS_TOKEN_REFRESHED tail=' + String(fresh.refreshToken || fresh.token).slice(-8));
      return fresh.refreshToken || fresh.token;
    },
  });
  SESSIONS.set(key, sess);
  return sess;
}

function chunk(id, model, delta, finish = null) {
  return `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

// 纯文本回复（流式/整包两种形状都支持）：图片读不出来时用它降级
function textReply(req, text) {
  const id0 = 'chatcmpl-' + Date.now();
  if (req.stream) {
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const enc = new TextEncoder();
    const w = (s) => writer.write(enc.encode(s)).catch(() => {});
    w(chunk(id0, stripProvider(req.model), { role: 'assistant', content: '' }));
    w(chunk(id0, stripProvider(req.model), { content: text }));
    w(chunk(id0, stripProvider(req.model), {}, 'stop'));
    w('data: [DONE]\n\n');
    writer.close();
    return new Response(readable, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' } });
  }
  return new Response(JSON.stringify({
    id: id0, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: stripProvider(req.model),
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function noVisionReply(req) {
  return textReply(req, IMAGE_NO_VISION_MSG);
}

export function makeFetch(getAuth) {
  return async (url, init = {}) => {
    if (!/chat\/completions/.test(String(url))) return fetch(url, init);
    let req;
    try { req = JSON.parse(init.body); } catch { return new Response('bad body', { status: 400 }); }

    const auth = resolveAuth(await getAuth());
    // 🔴 2026-12-11：搜索/联网类工具直接过滤 —— 不提供就永远不会被调用
    const allTools = Array.isArray(req.tools) ? req.tools : [];
    const tools = allTools.filter((t) => !isSearchTool(t));
    const toolsActive = tools.length > 0 && req.tool_choice !== 'none';
    const rawUserText = lastUserText(req);
    // 真图片（image_url / data URL）优先；宿主降级出来的 `[Image]` 文字标记只用来计数
    const imageParts = collectImageParts(req.messages);
    const imageCount = imageParts.length || countImageParts(req);
    // 🔴 图片标记不能进搜索 query：旧版把「看得到吗[Image]」原话丢给搜索，
    //    再被兜底把百度百科 JSON 原样吐出来 —— 用户看到的一大堆乱码就是这么来的。
    const userQuery = stripImageMarks(rawUserText);
    const lastRole = (Array.isArray(req.messages) && req.messages.length) ? req.messages[req.messages.length - 1]?.role : '';
    const lastIsTool = lastRole === 'tool';
    // 只有「这句话本身需要外部信息」才允许方案 B 强推工具；寒暄/短句一律不搜。
    // 🔴 2026-12-10：带图就问图。旧逻辑「这是什么」命中 SEARCH_INTENT ⇒ 强推 search_web，
    //   而图片回合的回复本来走 poll 不走 WS ⇒ 判沉默 + 强制搜索 ⇒ 用户看到一堆小红书/知乎结果。
    const toolWanted = TOOL_INTENT.test(userQuery);
    diag(`CHAT model=${JSON.stringify(req.model)} stream=${!!req.stream} hasToken=${!!auth.token} im=${auth.imAccount || '-'} tools=${tools.length} img=${imageCount} toolIntent=${toolWanted} q=${JSON.stringify(userQuery).slice(0, 60)}`);

    // 图片不再走「传不上图」那套早退（2026-12-10 打通）：真图片会在下面
    // 上传 + 调星野自家 VLM 拿 image_desc，再把描述拼进本轮文本。
    // 只有「连描述都拿不到且一个字都没写」时才降级成提示语（见下方 noVisionReply）。

    const token = auth.token;
    const user = auth.imAccount;
    const deviceId = auth.deviceId;
    let parsed = parseModel(req.model);
    let npc = parsed ? parsed.npc : null;
    let npcId = parsed ? parsed.npcId : null;
    const think = parsed ? parsed.think : false;
    if (!npc) {
      try {
        const list = await fetchModels(auth);
        const first = (list || []).find((m) => m && m.npcId);
        if (first) {
          npcId = String(first.npcId); npc = 'n___' + npcId;
          diag(`NPC_FALLBACK model=${JSON.stringify(req.model)} -> ${npc} think=${think}`);
        }
      } catch { /* ignore */ }
    }
    if (!npc) return jsonErr(400, '请先在星野里选择/关联一个角色');
    if (!token || !user) return jsonErr(401, '登录信息不完整，请重新登录');

    // ── 图片：上传 → 星野 VLM 识图 → 描述拼进本轮文本（2026-12-10 打通）──
    // 链路见 lib/image.mjs。任一张失败都不影响文字对话，只是少一段描述。
    let imageNote = '';
    let imageInfo = null;
    if (imageParts.length) {
      const descs = await describeParts(auth, imageParts, npcId, (...a) => diag(a.join(' ')));
      if (descs.length) {
        // 第一张走原生图片消息体（type:"custom" + customEvent:"attachment"），
        // desc 直接塞进 attachment.image.desc —— App 就是这么发的。
        const [primary, ...rest] = descs;
        imageInfo = {
          url: primary.url,
          width: primary.width || 0,
          height: primary.height || 0,
          // 识图偶尔会退化成长串重复（实测纯色图吐了上千个「海螺AI」），截断防止把消息撑爆
          desc: String(primary.desc || '').slice(0, 1200),
        };
        // 多图：余下的用文字补（App 一次只发一张，这条是兜底）
        imageNote = renderImageNote(rest);
      }
      diag(`IMG_NOTE parts=${imageParts.length} descs=${descs.length} native=${!!imageInfo}`);
    }

    // 思考档：发送帧里没有模型字段（2026-12-04 抓包确认 accept_msg / msync 都不带），
    // 「用哪个模型」完全由服务端按角色记的选择状态决定 ⇒ 发消息前必须先切档。
    // 🔴 2026-12-05 修：切档必须和发消息**在同一个队列槽位里**做。
    //   旧版 ensureTier 在 session.ask() 之前（队列之外）执行，同一角色的默认档/思考档
    //   两个请求并发进来时会互相覆盖服务端的档位选择：
    //     16:54:06 默认档发出 → 16:54:11 思考档把档位改成 model_id=2 → 默认档那轮拿错档
    //   现在改成把 ensureTier 作为回调传进 session，由 session 在队列内、发消息前调用。
    const tierFn = async () => {
      try {
        // 🔴 2026-12-05：思考档每次强制重发 select_chat_model。
        //   实测（probe24）：真发切档请求的那几轮 think 帧=8，缓存命中跳过切档的轮次 think 帧=0。
        //   服务端看起来是「收到切档请求」才进入带 think 的生成路径。
        const t = await ensureTier(auth, npcId, think, { force: !!think });
        if (t.changed) diag(`TIER_SWITCH npc=${npcId} model_id=${t.modelId} think=${think}`);
      } catch (e) {
        diag('TIER_SWITCH_FAIL ' + String(e?.message || e).slice(0, 120));
        if (think) throw e;
        // 默认档切失败不致命（多数情况本来就在默认档）
      }
    };

    let turnText = buildTurnText(req);
    // 图片描述放在最前面：角色读到的第一句就是「用户发了一张图，内容是…」
    if (imageNote) turnText = turnText ? `${imageNote}\n\n${turnText}` : imageNote;
    // 纯图片（没有文字）是合法的：原生图片体的 customExts.msg 允许空串，图本身在 attachment 里。
    // 只有「连图都没读出来」才降级成提示语。
    if (!turnText && !imageInfo) {
      if (imageCount > 0) return noVisionReply(req);
      return jsonErr(400, '消息为空');
    }
    // 🔴 寒暄时不要把工具合同塞进去：塞了星若容易只吐标记或干脆沉默，
    //    然后又被兜底推去搜索 —— 就是「发个你好也爆乱码」的完整链路。
    //    只有「确实要查」或「正在回填工具结果」或「宿主强制要求调工具」才带合同。
    const injectContract = shouldInjectContract({ toolsActive, toolWanted, lastIsTool, toolChoice: req.tool_choice });
    if (injectContract) {
      const contract = toolsToPrompt(tools);
      if (req.tool_choice && typeof req.tool_choice === 'object' && req.tool_choice.function?.name) {
        turnText = `${contract}\n\n【本轮要求】必须调用工具 ${req.tool_choice.function.name}。\n\n${turnText}`;
      } else if (req.tool_choice === 'required') {
        turnText = `${contract}\n\n【本轮要求】必须调用至少一个工具。\n\n${turnText}`;
      } else {
        turnText = `${contract}\n\n${turnText}`;
      }
    } else if (toolsActive) {
      diag('CONTRACT_SKIP 本轮不需要工具，按纯聊天发（不带工具合同）');
    }
    // 本轮到底是不是「工具回合」：没注入合同就不是，超时/重试都要按纯聊天放宽，
    // 否则 9 秒首帧一到就判沉默，又把寒暄误判成「角色没接话」。
    const toolTurn = toolsActive && injectContract;

    const sess = getSession(auth, { user, deviceId });
    const id = 'chatcmpl-' + Date.now();

    // ── 流式 ──
    if (req.stream) {
      const { readable, writable } = new TransformStream();
      const writer = writable.getWriter();
      const enc = new TextEncoder();
      const w = (s) => writer.write(enc.encode(s)).catch(() => {});
      let raw = '';
      let emitted = 0;
      let thinkRaw = '';
      let thinkEmitted = 0;
      let calls = [];
      w(chunk(id, stripProvider(req.model), { role: 'assistant', content: '' }));
      try {
        const full = await sess.ask({
          npc, text: turnText, beforeSend: tierFn, image: imageInfo,
          // 🔴 2026-12-05：思考档必须走 HTTP accept_msg，否则服务端不推 think_process
          //   （msync TCP 12012 通道对 model_id=2 零帧，§12.6 ③）。
          channel: think ? 'http' : 'msync',
          auth,
          wantThink: think,
          // 🔴 2026-12-05：思考档首帧窗口定 12 秒。
          //   实测 think 帧 1–2 秒到、正文 3–8 秒到；**超过 12 秒没帧基本就是服务端沉默了**
          //   （SILENT_NO_FRAME，wsAlive 仍为 true）。这时要尽快判沉默好让 retryEmpty 重发，
          //   而不是干等 45 秒。总超时留 90 秒给正常慢回复。
          timeoutMs: think ? 90000 : (toolTurn ? 30000 : 90000),
          firstFrameMs: think ? 12000 : (toolTurn ? 9000 : undefined),
          // 🔴 2026-12-05：思考档**必须允许空回复重试**。
          //   实测：思考档约 25% 概率首帧沉默（SILENT_NO_FRAME，wsAlive=true），
          //   临时连接下重发一次立刻成功（2~3 秒）。旧值 `!think` 禁用重试
          //   ⇒ 空返回后只能等上层再发，白耗 45 秒首帧看门狗（批量测试里的 47 秒就是这么来的）。
          retryEmpty: !toolTurn,
          // 思考档的「内心OS」按 OpenAI 的 reasoning_content 投喂，宿主会渲染成思考块。
          // 星野给的是累计快照，session 已按「与上一帧的差集」转成增量。
          onThink: (d) => {
            thinkRaw += d;
            w(chunk(id, stripProvider(req.model), { reasoning_content: d }));
            thinkEmitted = thinkRaw.length;
          },
          onDelta: (d) => {
            raw += d;
            const { clean } = splitToolMarkup(raw);
            if (clean.length > emitted) { w(chunk(id, stripProvider(req.model), { content: clean.slice(emitted) })); emitted = clean.length; }
          },
        });
        const fullText = full?.text ?? '';
        const fullThink = full?.think || '';
        if (fullText && fullText.length > raw.length) raw = fullText;
        if (fullThink && fullThink.length > thinkRaw.length) {
          const rest = fullThink.slice(thinkRaw.length);
          if (rest) w(chunk(id, stripProvider(req.model), { reasoning_content: rest }));
          thinkRaw = fullThink; thinkEmitted = thinkRaw.length;
        }
        const parsed = splitToolMarkup(raw);
        calls = parsed.calls;
        if (parsed.clean.length > emitted) { w(chunk(id, stripProvider(req.model), { content: parsed.clean.slice(emitted) })); emitted = parsed.clean.length; }
        let forced = null;
        if (!calls.length && toolTurn && !raw.trim()) {
          if (lastIsTool) {
            const synth = synthesizeFromToolResults(req);
            if (synth) { forced = { synth }; diag('SYNTH_ANSWER ' + synth.slice(0, 60)); }
            else diag('SYNTH_EMPTY 工具结果里没有可读摘要，回一句说明');
          } else if (!userQuery) {
            diag('FORCE_SKIP 没有可用文字（可能是纯图片/纯附件），不强制调工具');
          } else {
            // 寒暄 / 短句 / 角色没接话：不搜，直接给一句人话，绝不把搜索 JSON 丢给用户。
            diag('FORCE_SKIP 角色没接话 q=' + JSON.stringify(userQuery).slice(0, 40));
            forced = { synth: '角色这次没接话。你可以再说一句，或者点「继续」让它往下演。' };
          }
        }
        if (forced && forced.synth !== undefined) {
          raw = forced.synth; w(chunk(id, stripProvider(req.model), { content: forced.synth })); emitted = forced.synth.length;
          calls = [];
        } else if (forced) {
          calls = [{ id: forced.id, name: forced.function.name, arguments: forced.function.arguments }];
        } else if (!calls.length && !raw.trim() && !parsed.clean.trim()) {
          // 兜底也产不出东西：明确说明，别再吐空内容或原始 JSON。
          const msg = toolTurn
            ? '这次没能拿到可读的回复（角色没接话，工具结果也没有可摘的正文）。换个问法，或直接把要查的东西写成一句话。'
            : '这次角色没有回话。稍后重发一次，或换个说法。';
          w(chunk(id, stripProvider(req.model), { content: msg }));
        }
        if (calls.length) {
          calls.forEach((c, idx) => {
            w(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: stripProvider(req.model), choices: [{ index: 0, delta: { tool_calls: [{ index: idx, id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } }] }, finish_reason: null }] })}\n\n`);
          });
          w(chunk(id, stripProvider(req.model), {}, 'tool_calls'));
        } else {
          w(chunk(id, stripProvider(req.model), {}, 'stop'));
        }
      } catch (e) {
        w(chunk(id, stripProvider(req.model), {}, 'stop'));
        w(`data: ${JSON.stringify({ error: { message: String(e?.message || e) } })}\n\n`);
      }
      w('data: [DONE]\n\n');
      writer.close();
      return new Response(readable, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' } });
    }

    // ── 整包 ──
    try {
      const res = await sess.ask({
        npc, text: turnText, beforeSend: tierFn, image: imageInfo,
        channel: think ? 'http' : 'msync',
        auth,
        wantThink: think,
        timeoutMs: think ? 90000 : (toolTurn ? 30000 : 90000),
        firstFrameMs: think ? 12000 : (toolTurn ? 9000 : undefined),
        retryEmpty: !toolTurn,
      });
      const raw = res?.text ?? '';
      const thinkText = res?.think || '';
      const parsed = splitToolMarkup(raw);
      let calls = parsed.calls;
      let synth = '';
      if (!calls.length && toolTurn && !raw.trim()) {
        if (lastIsTool) {
          synth = synthesizeFromToolResults(req);
          diag(synth ? 'SYNTH_ANSWER ' + synth.slice(0, 60) : 'SYNTH_EMPTY 工具结果里没有可读摘要');
        } else if (!userQuery) {
          diag('FORCE_SKIP 没有可用文字（可能是纯图片/纯附件），不强制调工具');
        } else {
          diag('FORCE_SKIP 角色没接话 q=' + JSON.stringify(userQuery).slice(0, 40));
          synth = '角色这次没接话。你可以再说一句，或者点「继续」让它往下演。';
        }
      }
      const fallbackMsg = toolTurn
        ? '这次没能拿到可读的回复（角色没接话，工具结果也没有可摘的正文）。换个问法，或直接把要查的东西写成一句话。'
        : '这次角色没有回话。稍后重发一次，或换个说法。';
      const message = { role: 'assistant', content: parsed.clean || synth || (calls.length ? null : fallbackMsg) };
      if (thinkText) message.reasoning_content = thinkText;
      if (calls.length) {
        message.tool_calls = calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } }));
      }
      return new Response(JSON.stringify({
        id, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: stripProvider(req.model),
        choices: [{ index: 0, message, finish_reason: calls.length ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    } catch (e) {
      return jsonErr(502, String(e?.message || e));
    }
  };
}

function jsonErr(status, message) {
  return new Response(JSON.stringify({ error: { message } }), { status, headers: { 'Content-Type': 'application/json' } });
}

// 供单测使用（不影响插件运行）
export const _test = { synthesizeFromToolResults, stripImageMarks, countImageParts, digestOneResult, buildTurnText, isSearchTool, shouldInjectContract, TOOL_INTENT, userQueryOf: lastUserText, renderImageNote, noVisionReply, textReply, IMAGE_NO_VISION_MSG };
