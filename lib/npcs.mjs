// 模型列表：每个星野角色(NPC) = 一个 Magpie 模型。
//
// 2026-12-04 新增「思考模型」档位：
//   星野服务端给每个角色独立记一个 model 选择（memories/select_chat_model，带 npc_id）：
//     model_id=1 角色扮演模型（永久免费，unit_price 0）
//     model_id=2 角色扮演模型 — 思考模型（unit_price 2 钻/条，vip 每日 20 条免费）
//   所以一个角色会吐出**两个** Magpie 模型：
//     npc_<id>          默认档（免费）
//     npc_<id>#think    思考档（2 钻/条）
//   发送前由 proxy 调 select_chat_model 把该角色切到对应档，再发消息。
//
// 宿主原生标识（2026-12-04 对照 magpie-ima-local-auth / magpie-runninghub 修正）：
//   · `free: true`  —— 布尔字段，宿主直接打绿色「free」徽章，**不需要名字里带 free 字样**。
//                      （旧记录「只能靠命名拿标签」是错的：那是 namedFree 正则的兜底路径，
//                        字段才是正路；m.free || m.zero || namedFree(...) 是或链，
//                        字段给 true 就一定命中，且名字可以保持干净。）
//   · `rate: <number>` —— 倍率，宿主在模型卡片上单独一栏显示（如 `2×`），
//                      **同样不需要名字里带 2x**。参考 runninghub：
//                        runtimeModel 返回 `rate`，模型卡片自动出倍率栏。
//                      ⚠️ 只在 provider.models() 钩子返回的对象上生效；
//                         config() 种子清单里的 rate 会被宿主归零（runninghub 实测），
//                         所以未登录态只能把倍率写进名字（见 index.mjs 的 CONFIG_MODELS）。
//   · `cost` 是绝对美元价，星野用「钻」计费，不硬换算，保持 0。
//   ⇒ 默认档：free:true + rate:0，名字干净（不带 Free）。
//     思考档：free 不设 + rate:2，名字干净（不带 2x）。
import { apiPost } from './api.mjs';
import { resolveAuth } from './state.mjs';

const API = { url: 'https://xingye.local/v1', npm: '@ai-sdk/openai-compatible' };

// 思考档的 id 后缀。`#` 不会出现在 npc 数字里，也不会被宿主 namedFree 命中。
export const THINK_SUFFIX = '#think';

// 星野服务端的 model_id
export const MODEL_DEFAULT = 1;
export const MODEL_THINK = 2;

// 宿主认的是这套嵌套结构（见 loomy / autoclaw 的 models()）：
//   { id, name, api:{id,url,npm}, status:'active', limit:{context,output} }
// 只给扁平 {id,name,context} 的话，宿主拿不到 api.id，会把「数组索引」当 model 传给插件。
export function modelShape(id, name, extra = {}) {
  return {
    id,
    name,
    api: { id, url: API.url, npm: API.npm },
    status: 'active',
    limit: { context: 32768, output: 4096 },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      temperature: true,
      reasoning: false,
      // 2026-12-10：图片已接（上传 + 星野自家 VLM 识图 → 描述注入文本）
      attachment: true,
      toolcall: true,
      input: { text: true, image: true, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    ...extra,
  };
}

// 名字保持干净 —— 免费与倍率都走字段（free / rate），不靠命名。
export function freeModelName(npcName) {
  return String(npcName);
}

// 思考档名字只标「思考」，倍率交给 rate 字段渲染。
export function thinkModelName(npcName) {
  return `${npcName} · 思考`;
}

// 单角色 → 两个模型（默认档 + 思考档）
export function modelsForNpc(npcId, npcName) {
  const base = 'npc_' + npcId;
  return [
    modelShape(base, freeModelName(npcName), {
      npcId: String(npcId),
      // 宿主原生「free」绿标：布尔字段直接命中，名字不用带 free 字样
      free: true,
      // 倍率 0：免费档，宿主倍率栏显示 0×
      rate: 0,
      variants: { price: '免费' },
      // 额外字段：给代理层与工具用，不影响 magpie
      thinkTier: MODEL_DEFAULT,
    }),
    modelShape(base + THINK_SUFFIX, thinkModelName(npcName), {
      npcId: String(npcId),
      // 不设 free（付费档，不能拿绿标）
      // 倍率 2：宿主倍率栏显示 2×，名字里不用写 2x
      rate: 2,
      variants: { price: '2 钻/条' },
      thinkTier: MODEL_THINK,
      // 🔴 2026-12-05 修：必须声明 reasoning:true。
      //   旧注释写「能力位只影响 UI 折叠」——**错的**。宿主把 capabilities.reasoning 原样
      //   透到 /v1/models 的 reasoning 字段，客户端据此决定**要不要解析 reasoning_content**；
      //   声明 false 时客户端直接丢弃思考增量 ⇒ 表现就是「思考块永远是空的」。
      //   实测：修前 /v1/models 里思考档 reasoning:false。
      capabilities: {
        temperature: true,
        reasoning: true,
        // 2026-12-10：思考档同样支持（识图走同一条链路）
        attachment: true,
        toolcall: true,
        input: { text: true, image: true, audio: false, video: false, pdf: false },
        output: { text: true, image: false, audio: false, video: false, pdf: false },
        interleaved: false,
      },
    }),
  ];
}

const FALLBACK = [modelShape('npc_default', '星野（未选角色）', { free: true, rate: 0, variants: { price: '免费' }, thinkTier: MODEL_DEFAULT })];

// 🔴 2026-12-05：`provider.models()` 必须返回 **对象 map**（{ id: model }），不能返回数组。
//
// 宿主对 map 用 key 当模型 id；对数组会退化成 `Object.keys(arr)` ⇒ id 变成 "0","1","2"…
// 真实 id 只能塞进 apiId。后果不是「名字难看」，而是 **id 不再是稳定标识、只是位置**：
//   实测 plugin-providers.json 里 xingye 的 70 个模型 id 全是数字，
//   客户端存 {"modelId":"xingye/22","displayName":"xingye/1"} ⇒
//   界面显示「奶蛙 · 思考」(index 1)，实际发出去的是 index 22 的史莱姆娘。
// 角色列表顺序每次拉取都可能变，同一个下标会指到别的角色。
// 参考 newapi-magpie-plugin-guide.md §14 坑 12；runninghub / kemeng / xiaov 都是返回 map。
export function toModelMap(list) {
  const out = {};
  for (const m of Array.isArray(list) ? list : []) {
    if (!m) continue;
    const id = String(m.id ?? '').trim();
    if (!id) continue;
    out[id] = m;
  }
  return out;
}

// 深度查找响应里所有含 npc_id 的对象
function collectNpcs(node, acc) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const x of node) collectNpcs(x, acc); return; }
  const id = node.npc_id ?? node.npcId ?? node.id;
  if (id && (node.name || node.npc_name || node.nickname) && (node.npc_id || node.npcId || node.avatar || node.desc)) {
    const name = node.name || node.npc_name || node.nickname;
    acc.set(String(id), String(name));
  }
  for (const k of Object.keys(node)) collectNpcs(node[k], acc);
}

export async function fetchModels(rawAuth) {
  const auth = resolveAuth(rawAuth);
  const paths = [
    '/weaver/api/v1/relation/get_user_linking',
    '/weaver/api/v1/relation/get_chatted_item_list',
    '/weaver/api/v1/npc/user_batch_get',
  ];
  for (const p of paths) {
    try {
      const r = await apiPost(p, {}, auth);
      const code = r?.json?.base_resp?.status_code;
      try {
        const fs = await import('node:fs'); const path = await import('node:path');
        fs.appendFileSync(path.join(String(process.env.HOME || ''), '.config', 'magpie', 'xingye-diag.log'),
          `${new Date().toISOString()} NPC_TRY ${p} http=${r.status} code=${code} body=${JSON.stringify(r.json).slice(0, 700)}\n`);
      } catch { /* ignore */ }
      if (r.status !== 200 || (code !== undefined && code !== 0)) continue;
      const acc = new Map();
      collectNpcs(r.json, acc);
      if (acc.size) {
        const out = [];
        for (const [npcId, npcName] of acc) out.push(...modelsForNpc(npcId, npcName));
        try {
          const fs = await import('node:fs'); const path = await import('node:path');
          fs.appendFileSync(path.join(String(process.env.HOME || ''), '.config', 'magpie', 'xingye-diag.log'),
            `${new Date().toISOString()} NPC_HIT ${p} npcs=${acc.size} models=${out.length} ids=${out.map(x => x.id).join(',')}\n`);
        } catch { /* ignore */ }
        return out;
      }
    } catch { /* 忽略，试下一个 */ }
  }
  return FALLBACK;
}

// 模型 id → { npc: 'n___<id>', think: bool } ；解析不出来返回 null
export function parseModel(model) {
  const bare = String(model || '').replace(/^xingye\//, '');
  const m = /^npc_(\d+)(#think)?$/.exec(bare);
  if (!m) return null;
  return { npc: 'n___' + m[1], npcId: m[1], think: !!m[2] };
}

// 兼容旧调用：只要 npc 目标
export function modelToNpc(model) {
  const p = parseModel(model);
  return p ? p.npc : null;
}
