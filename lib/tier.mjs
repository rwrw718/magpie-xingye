// 星野「对话模型档位」切换。
//
// 服务端把选择记在账号下、**按角色（npc_id）独立**：
//   POST /weaver/api/v1/memories/select_chat_model  { npc_id, model_id }
//   POST /weaver/api/v1/memories/switch_to_default_chat_model
//
// 实测（2026-12-04）：
//   · 切换本身不扣费、不消耗次数，返回 {base_resp:{status_code:0}} 即生效。
//   · get_model_selections 带 npc_id 查才是该角色的真实档位；不带 npc_id 查的是全局默认。
//   · model_id=1 默认档（永久免费，unit_price 0）
//     model_id=2 思考档（unit_price 2 钻/条，vip_free_times_per_day 20）
//
// 发送帧里没有模型字段（HTTP accept_msg / msync 都没有），
// 所以「用哪个模型」完全由服务端的这个选择状态决定 —— 发消息前必须先切好。
import { apiPost } from './api.mjs';
import { MODEL_DEFAULT, MODEL_THINK } from './npcs.mjs';

// 每个账号记住「该角色当前档位」，避免每条消息都打一次切换请求。
// key = `${uid}:${npcId}` → model_id
const current = new Map();

function keyOf(auth, npcId) {
  return `${auth?.userId || ''}:${npcId}`;
}

// 读取某角色当前档位（只读，带 npc_id）
export async function getTier(auth, npcId) {
  const r = await apiPost('/weaver/api/v1/memories/get_model_selections', { npc_id: Number(npcId) }, auth);
  const list = r?.json?.model_selections || [];
  const hit = list.find((m) => m && m.selected);
  if (!hit) return null;
  return {
    modelId: Number(hit.model_id),
    name: hit.model_name,
    unitPrice: Number(hit.unit_price || 0),
    vipFreePerDay: Number(hit.vip_free_times_per_day || 0),
    vipFreeUsed: Number(hit.vip_free_times_used || 0),
    limitedFreeTo: Number(hit.limited_free_time_to || 0),
    remainingLimited: Number(hit.remaining_limited_free_time || 0),
    diamondBalance: Number(r?.json?.diamond_balance || 0),
    isVip: !!r?.json?.is_vip,
  };
}

// 切到指定档位；已在该档位则跳过（force 可强制重发）
export async function selectTier(auth, npcId, modelId, { force = false } = {}) {
  const k = keyOf(auth, npcId);
  if (!force && current.get(k) === modelId) return { changed: false, modelId };
  const r = await apiPost('/weaver/api/v1/memories/select_chat_model',
    { npc_id: Number(npcId), model_id: Number(modelId) }, auth);
  const code = r?.json?.base_resp?.status_code;
  if (r.status !== 200 || (code !== undefined && code !== 0)) {
    const msg = r?.json?.base_resp?.status_msg || JSON.stringify(r?.json || {}).slice(0, 160);
    throw new Error(`切换对话模型失败：${msg}（http=${r.status}）`);
  }
  current.set(k, Number(modelId));
  return { changed: true, modelId: Number(modelId) };
}

// 按「是否思考档」切档，供 proxy 调用
export async function ensureTier(auth, npcId, think, opts = {}) {
  const want = think ? MODEL_THINK : MODEL_DEFAULT;
  return selectTier(auth, npcId, want, opts);
}

// 清缓存（重新登录 / 换账号时用）
export function resetTierCache() { current.clear(); }
