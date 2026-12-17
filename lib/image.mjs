// 星野图片链路（2026-12-10 抓包还原，真机实测跑通）
//
//   ① POST /npc_editor/batch_presigned_upload_url
//        {user_id, file_suffix:"jpeg", folder_name:"chat_image_<ms>", file_type:1, count:1, privacy_setting:2}
//        → upload_list:[{upload_url, real_file_name}]
//   ② PUT 图片字节到 upload_url
//        🔴 绝对不能带 Content-Type 头：预签名时它是空的，OSS 会把它算进签名，
//           带上就 403 SignatureDoesNotMatch（真炸过）。
//   ③ POST /conversation/verify_attachment  {attachment_type:1, image:{url,from:""}, npc_id:<数字>}
//   ④ POST /conversation/extract_attachment 同上 → {result, reject_desc, image_desc}
//        image_desc 就是星野自家 VLM 的中文描述，插件把它拼进文本即可。
//
// 注意：`conversation/get_presigned_url` 不是这条路 —— 它默认发的是
// `audio/user_asr_audio/*.mp3`（语音转写位），`scene` 是 int64 且传任何值都落回音频。

import { apiPost } from './api.mjs';

const MAX_IMAGES = 3;
const MAX_BYTES = 12 * 1024 * 1024;

// data:image/jpeg;base64,xxxx
export function parseDataUrl(s) {
  const str = String(s || '');
  const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(str);
  if (!m) return null;
  const mime = (m[1] || 'image/jpeg').toLowerCase();
  const isB64 = !!m[2];
  let bytes;
  try {
    bytes = isB64
      ? Buffer.from(m[3], 'base64')
      : Buffer.from(decodeURIComponent(m[3]), 'binary');
  } catch { return null; }
  if (!bytes || !bytes.length) return null;
  return { mime, bytes };
}

// OSS 的 file_suffix 只要裸后缀（抓包里 jpeg 就是这么传的）
export function suffixFromMime(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('png')) return 'png';
  if (m.includes('webp')) return 'webp';
  if (m.includes('gif')) return 'gif';
  if (m.includes('heic') || m.includes('heif')) return 'heic';
  return 'jpeg';
}

// 从 OpenAI 兼容请求里抽出图片：既认 image_url 结构，也认宿主降级出来的 [Image] 标记
export function collectImageParts(messages, limit = MAX_IMAGES) {
  const out = [];
  const msgs = Array.isArray(messages) ? messages : [];
  for (let i = msgs.length - 1; i >= 0 && out.length < limit; i -= 1) {
    const c = msgs[i]?.content;
    if (!Array.isArray(c)) continue;
    for (const p of c) {
      if (!p || typeof p !== 'object') continue;
      const type = String(p.type || '');
      if (!/image/i.test(type)) continue;
      // {type:"image_url", image_url:{url}} / {type:"input_image", image_url:"..."}
      const raw = p.image_url?.url ?? p.image_url ?? p.url ?? p.image ?? '';
      const part = parseDataUrl(raw);
      if (part) { out.push({ kind: 'data', ...part }); }
      else if (/^https?:\/\//i.test(String(raw || ''))) { out.push({ kind: 'url', url: String(raw) }); }
      if (out.length >= limit) break;
    }
  }
  return out.reverse();
}

export function hasImageMarks(text) {
  return /\[(?:image|img|picture|photo|attachment|图片|图像|照片|附件)\]/i.test(String(text || ''));
}

// ① 预签名 + ② PUT
export async function uploadImage(auth, bytes, { suffix = 'jpeg' } = {}) {
  if (!bytes || !bytes.length) throw new Error('图片内容为空');
  if (bytes.length > MAX_BYTES) throw new Error(`图片过大（${Math.round(bytes.length / 1024 / 1024)}MB > ${MAX_BYTES / 1024 / 1024}MB）`);
  const body = {
    user_id: Number(auth.userId),
    file_suffix: suffix,
    folder_name: 'chat_image_' + Date.now(),
    file_type: 1,
    count: 1,
    privacy_setting: 2,
  };
  const r = await apiPost('/weaver/api/v1/npc_editor/batch_presigned_upload_url', body, auth);
  const item = r?.json?.upload_list?.[0];
  if (!item || !item.upload_url) {
    throw new Error('预签名失败：' + JSON.stringify(r?.json || {}).slice(0, 160) + `（http=${r?.status}）`);
  }
  // 🔴 不带 Content-Type，否则 OSS 签名校验不过
  const put = await fetch(item.upload_url, { method: 'PUT', body: bytes });
  if (!put.ok) {
    const t = await put.text().catch(() => '');
    throw new Error(`上传失败 http=${put.status} ${String(t).slice(0, 120)}`);
  }
  return { url: stripQuery(item.upload_url), realName: item.real_file_name || '' };
}

export function stripQuery(url) {
  return String(url || '').split('?')[0];
}

// ③ 校验 + ④ 识图
export async function describeImage(auth, url, npcId) {
  const body = {
    attachment_type: 1,
    image: { url: stripQuery(url), from: '' },
    npc_id: Number(npcId),
  };
  const e = await apiPost('/weaver/api/v1/conversation/extract_attachment', body, auth);
  const j = e?.json || {};
  const desc = typeof j.image_desc === 'string' ? j.image_desc.trim() : '';
  const reject = typeof j.reject_desc === 'string' ? j.reject_desc.trim() : '';
  const code = j?.base_resp?.status_code;
  const ok = e?.status === 200 && (code === undefined || code === 0) && !!desc;
  return { ok, desc, reject, result: j.result, status: e?.status, code };
}

// 一张图 → 一段话（注入到本轮文本里；角色只看得到文字）
export function renderImageNote(descs) {
  const list = (Array.isArray(descs) ? descs : []).filter((d) => d && d.desc);
  if (!list.length) return '';
  if (list.length === 1) return `（用户发来一张图片，内容是：${list[0].desc}）`;
  const body = list.map((d, i) => `第${i + 1}张：${d.desc}`).join('；');
  return `（用户发来 ${list.length} 张图片，内容分别是：${body}）`;
}

// 端到端：parts → 描述列表（失败不抛，交给上层降级）
export async function describeParts(auth, parts, npcId, onLog = () => {}) {
  const out = [];
  for (const part of parts) {
    try {
      let url = part.url;
      let size = null;
      if (part.kind === 'data') {
        size = imageSize(part.bytes);
        const up = await uploadImage(auth, part.bytes, { suffix: suffixFromMime(part.mime) });
        url = up.url;
      }
      if (!url) continue;
      const d = await describeImage(auth, url, npcId);
      onLog(`IMG_DESC ok=${d.ok} len=${(d.desc || '').length} reject=${JSON.stringify(d.reject || '').slice(0, 40)}`);
      if (d.ok) {
        out.push({
          desc: d.desc,
          url,
          width: size?.width || 0,
          height: size?.height || 0,
        });
      }
    } catch (e) {
      onLog('IMG_FAIL ' + String(e?.message || e).slice(0, 160));
    }
  }
  return out;
}

// ── 图片尺寸（App 的 attachment 里带 width/height，缺了也能发，但补上更接近真机）──
export function imageSize(bytes) {
  if (!bytes || bytes.length < 24) return null;
  const b = bytes;
  // PNG: 8 字节魔数 + IHDR，宽高在 16..24 大端
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  // JPEG: 扫 SOF0/1/2（C0-CF，跳过 C4/C8/CC）
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i += 1; continue; }
      const marker = b[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      }
      const len = b.readUInt16BE(i + 2);
      if (!len) break;
      i += 2 + len;
    }
  }
  return null;
}

// ── 原生图片消息体（2026-12-10 真机抓包，npc 1000 发图那次）──
// bodies[0] = {from, type:"custom", customEvent:"attachment",
//   customExts:{ msg:<用户文字>, attachment:"<JSON 字符串>"}}
// attachment = {image:{url, local_path, width, height, desc, from:""}}
export function buildAttachmentJson({ url, width = 0, height = 0, desc = '', localPath = '', from = '' } = {}) {
  return JSON.stringify({
    image: {
      url: String(url || ''),
      local_path: String(localPath || ''),
      width: Number(width) || 0,
      height: Number(height) || 0,
      desc: String(desc || ''),
      from: String(from || ''),
    },
  });
}
