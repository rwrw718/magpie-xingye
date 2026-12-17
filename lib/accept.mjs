// 星野「发消息」的 HTTP 通道：POST /weaver/api/v1/conversation/accept_msg
//
// 🔴 2026-12-05 新增。为什么必须补这条通道：
//   §12.6 ③ 早就记过「msync 通道不支持思考档」—— 用 TCP 12012 发 model_id=2 的消息，
//   **180 秒零帧**，正文和 think_process 都是空。但 session.mjs 一直只走 msync
//   （sendMessage），于是：
//     · 思考档：消息确实发到了服务端（角色回了正文），但**服务端不推 think_process**
//       ⇒ 客户端只看到正文，思考块永远是空的（用户报障「没有返回 think 的内容」）。
//     · 默认档：msync 能正常拿正文，所以一直没暴露。
//   新版 App（2.64.006）发消息本来就走 HTTP accept_msg（2026-12-04 抓包实证），
//   思考档必须走它。
//
// 抓包实证（2026-12-04，子档案 §12.3）：
//   POST /weaver/api/v1/conversation/accept_msg
//   {"business_id":<npc_id>,"chat_scene":0,
//    "payload":{"from":"u___<uid>","to":["n___<npc_id>"],"type":"chat",
//      "bodies":[{"msg":"…","type":"txt","customEvent":"text","customExts":{"msg":"…"}}],
//      "ext":{"version":3,"version_name":"2.64.006","did":<deviceId>,"version_code":2640006,
//        "ip_region":"cn","client_send_time":<ms>,"chat_scene":0,"npc_agent_type":1,
//        "disable_pre_generate_voice":true,"page":"home_page","reply_for":"…",
//        "reply_for_custom_id":""}}}
//   → {"pass":true,"custom_mid":"…"}
//
// 注意：body 里**没有任何 model 字段** —— 用哪个档位仍由服务端按角色记的选择状态决定，
// 所以切档（lib/tier.mjs 的 ensureTier）依然必须在发送之前完成。
import { authedCall } from './api.mjs';
import { pollExtra } from './poll.mjs';
import { buildAttachmentJson } from './image.mjs';

const APP_VERSION_NAME = '2.64.006';
const APP_VERSION_CODE = 2640006;

// 把 uid / npc 归一成 IM 前缀形式
function asIm(id, prefix) {
  const s = String(id ?? '').trim();
  if (!s) return '';
  return s.startsWith(prefix) ? s : prefix + s;
}

export function buildAcceptMsgBody({ userId, npcId, text, deviceId, replyFor, npcAgentType = 1, chatScene = 0 }) {
  const uid = asIm(userId, 'u___');
  const npc = asIm(npcId, 'n___');
  const body = String(text ?? '');
  return {
    business_id: Number(npcId),
    chat_scene: chatScene,
    payload: {
      from: uid,
      to: [npc],
      type: 'chat',
      // 🔴 2026-12-05：bodies[0] 必须带 `from`（App 真实抓包有）。
      //   缺了它服务端仍会回正文，但**不推 think_process** —— 就是「思考块永远空」的根因之一。
      bodies: [{
        msg: body,
        from: uid,
        type: 'txt',
        customEvent: 'text',
        customExts: { msg: body },
      }],
      ext: {
        version: 3,
        version_name: APP_VERSION_NAME,
        did: deviceId,
        version_code: APP_VERSION_CODE,
        ip_region: 'cn',
        client_send_time: Date.now(),
        chat_scene: chatScene,
        npc_agent_type: npcAgentType,
        disable_pre_generate_voice: true,
        // App 真实抓包是 secondary_page（从聊天页进入），home_page 是首页入口。
        // 实测思考档要用 secondary_page 才和 App 一致。
        page: 'secondary_page',
        reply_for: replyFor || '',
        reply_for_custom_id: '',
      },
    },
  };
}

// ── 图片消息体（2026-12-10 真机抓包还原，npc 1000 发「这是什么」那次）──
// App 真实请求：
//   bodies:[{from,type:"custom",customEvent:"attachment",
//            customExts:{msg:"这是什么",
//                        attachment:"{\"image\":{url,local_path,width,height,desc,from}}"}}]
//   ext.npc_agent_type = 4（图片回合），page = secondary_page
// 之前按 type:"img"/"image" 试了 12 种组合全是「服务器繁忙」—— 真值是 type:"custom"。
export function buildAttachmentBody({ userId, npcId, text, deviceId, replyFor, image, npcAgentType = 4, chatScene = 0 }) {
  const uid = asIm(userId, 'u___');
  const npc = asIm(npcId, 'n___');
  const body = String(text ?? '');
  const base = buildAcceptMsgBody({ userId, npcId, text: body, deviceId, replyFor, npcAgentType, chatScene });
  // 图片消息体是 2.65 才有的（抓包就是 2.65.205）。文字消息仍保留 2.64.006 ——
  // 那是思考档推 think_process 的已验证组合（query 的 version 由 pollExtra 固定，别动）。
  base.payload.ext.version_name = '2.65.205';
  base.payload.ext.version_code = 2650205;
  base.payload.bodies = [{
    from: uid,
    type: 'custom',
    customEvent: 'attachment',
    customExts: {
      msg: body,
      attachment: buildAttachmentJson({ ...(image || {}), from: '' }),
    },
  }];
  return base;
}

// 发送一条消息。成功返回 { ok, mid, raw }。
// 服务端用 pass:true + custom_mid 表示已受理；没有 pass 字段时按 base_resp 判断。
export async function acceptMsg(auth, { npcId, text, replyFor, npcAgentType, image } = {}) {
  // image 存在 ⇒ 走原生图片消息体（type:"custom" + customEvent:"attachment"，npc_agent_type=4）
  const body = image
    ? buildAttachmentBody({
      userId: auth.userId,
      npcId,
      text,
      deviceId: auth.deviceId,
      replyFor,
      image,
      npcAgentType: npcAgentType || 4,
    })
    : buildAcceptMsgBody({
      userId: auth.userId,
      npcId,
      text,
      deviceId: auth.deviceId,
      replyFor,
      npcAgentType,
    });
  // 🔴 2026-12-05：query 必须和 App 一致（带 client_sys_ts / version_code=2640006 等）。
  //   只用基础 buildParams（version_code=2090400）时服务端照常回正文，但不推 think_process。
  const r = await authedCall('/weaver/api/v1/conversation/accept_msg', body, auth, { extra: pollExtra(auth) });
  const j = r?.json || {};
  const code = j?.base_resp?.status_code;
  // 🔴 2026-12-11：旧判据 `Object.keys(j).length > 0` 会把**被服务端拒绝**的响应也当成功，
  //   表现就是 session 日志里 `mid=0`、然后干等 12 秒判沉默（用户看到「角色没接话」）。
  //   现在要求 pass:true，或者至少给了一个真正的 custom_mid。
  const mid = Number(j.custom_mid) || 0;
  const ok = r.status === 200
    && (code === undefined || code === 0)
    && (j.pass === true || mid > 0);
  if (!ok) {
    const msg = j?.error_info || j?.base_resp?.status_msg || JSON.stringify(j).slice(0, 200);
    throw new Error(`accept_msg 被拒：${msg}（pass=${j.pass}, mid=${j.custom_mid}, code=${code}, http=${r.status}）`);
  }
  return { ok: true, mid, raw: j };
}
