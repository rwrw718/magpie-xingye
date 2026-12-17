// 星野「收消息」的 HTTP 轮询通道：POST /weaver/api/v1/connection/poll_message
//
// 🔴 2026-12-05 新增。**这是 think_process（内心OS）唯一的来源。**
//
// 为什么之前拿不到思考内容：我们一直只订阅 WebSocket（connection/ws），
// 但抓包实测（ProxyPin，2026-12-04 19:26，用户提供的抓包）证明：
//   · WS 推的帧里 v2:customExts 只有 {msg, voice_duration_ms, custom_mid}
//     —— **没有 think_process**；
//   · 带 think_process 的完整消息只在 `poll_message` 的响应里出现，
//     且响应体是 base64 编码的 JSON（`messages[].payload`）。
//
// 解码后的样本（结构取自真机抓包，正文为合成示例）：
//   {
//     "msg": "你好呀，今天过得怎么样",
//     "custom_event": "voice",
//     "v2:customExts": {
//       "msg": "…",
//       "voice_duration_ms": "2030",
//       "custom_mid": "470000000000001",
//       "think_process": "用户先开口打了招呼……那就先回一句「你好」，别把话说得太满。",
//       "think_process_voice_duration_ms": "13246"
//     }
//   }
//
// 🔴 参数坑（2026-12-05 实测）：只带 buildParams 的基础 query 时，
//   poll_message 恒返回 `{"base_resp":{"status_code":0}}` —— **没有 messages**，
//   看起来像「队列空」，其实是参数不全。必须补：
//     client_sys_ts（每次新时间戳，关键项）
//     timezone_id / sm_device_id / tx_world_*
//   补齐后立刻能取到消息。
import { authedCall } from './api.mjs';
import { deviceOf } from './device.mjs';

// poll_message 的额外 query：账号指纹里的 timezone_id / sm_device_id + 每次现取的 client_sys_ts
// 参数可以是 auth（含 device）也可以直接是 device 对象。
export function pollExtra(authOrDevice) {
  const d = (authOrDevice && authOrDevice.smDeviceId) ? authOrDevice : deviceOf(authOrDevice);
  return {
    timezone_id: d.timezoneId,
    sm_device_id: d.smDeviceId,
    tx_world_layout_master_enabled: 'true',
    tx_world_groups_enabled: 'true',
    tx_world_moments_enabled: 'true',
    tx_world_proactive_enabled: 'true',
    client_sys_ts: String(Date.now()),
    version_code: '2640006',
    version_name: '2.64.006',
  };
}

// 把一条 poll_message 的 message 解成帧对象；解不出来返回 null
export function decodePolledMessage(m) {
  if (!m || typeof m !== 'object') return null;
  const p = m.payload;
  if (typeof p !== 'string' || !p) return null;
  let json;
  try {
    json = JSON.parse(Buffer.from(p, 'base64').toString('utf8'));
  } catch {
    return null;
  }
  if (!json || typeof json !== 'object') return null;
  // 只要聊天消息（biz_type 2）。其余（6 = 等级推送、10 = 其他）跳过。
  if (m.biz_type !== undefined && m.biz_type !== 2) return null;
  if (!json.from_im_id && !json.msg) return null;
  json.__seq = Number(m.seq_id || 0);
  return json;
}

// 拉一批消息。返回解码后的帧数组（按 seq_id 升序）。
export async function pollMessages(auth, { size = 20 } = {}) {
  const r = await authedCall('/weaver/api/v1/connection/poll_message', { size }, auth, { extra: pollExtra(auth) });
  const list = r?.json?.messages;
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const m of list) {
    const f = decodePolledMessage(m);
    if (f) out.push(f);
  }
  out.sort((a, b) => (a.__seq || 0) - (b.__seq || 0));
  return out;
}

// 从帧里取 think_process（累计快照）
export function thinkOf(frame) {
  const ce = frame?.['v2:customExts'] || frame?.customExts || {};
  return typeof ce.think_process === 'string' ? ce.think_process : '';
}
