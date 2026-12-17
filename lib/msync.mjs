// 星野 msync 发送：TCP msync-im1:12012，明文 protobuf。
// 流程：鉴权(f8=3) → 上线(f8=1) → 绑定聊天(f8=0) → 发消息(f8=0) → 等 ACK。
import net from 'node:net';
import crypto from 'node:crypto';
import { frame, v, ld, str, decode, get } from './pb.mjs';
import { APPKEY, MSYNC_HOST, MSYNC_PORT, VERSION_NAME } from './constants.mjs';
import { deviceOf } from './device.mjs';

const HEADER = 'com.xingye.app';

function uuid() { return crypto.randomUUID(); }

export function buildAuth(user, agoraJson, device) {
  const d = deviceOf({ device });
  const f2 = Buffer.concat([str(1, APPKEY), str(2, user), str(3, 'easemob.com'), str(4, 'mobile')]);
  const f9 = Buffer.concat([
    v(1, 1), str(2, '4.8.2'), str(9, uuid()), v(10, 0),
    str(12, d.msyncDevModel), str(15, HEADER), str(16, uuid()), str(17, 'v3.0'),
  ].concat(agoraJson ? [ld(18, Buffer.from(String(agoraJson), 'utf8'))] : []));
  return frame(Buffer.concat([v(1, 0), ld(2, f2), v(8, 3), ld(9, f9), v(11, 0)]));
}
export function buildOnline() { return frame(Buffer.concat([v(1, 0), v(8, 1), ld(9, Buffer.alloc(0)), v(11, 0)])); }
export function buildBind() { return frame(Buffer.concat([v(1, 0), v(8, 0), ld(9, ld(3, str(2, 'easemob_chat'))), v(11, 0)])); }

export function buildMessage({ user, npc, text, msgId, replyFor, deviceId, device, common, agentType }) {
  const d = deviceOf({ device, deviceId });
  const body = Buffer.concat([v(1, 0), str(2, text)]);
  function extE(key, type, vv, vs) {
    const p = [str(1, key), v(2, type)];
    if (vs !== undefined && vs !== null) p.push(str(6, String(vs))); else p.push(v(3, vv));
    return ld(5, Buffer.concat(p));
  }
  const cp = common || JSON.stringify({
    app_id: 600, device_platform: 'android', version_code: 2090400, version_name: VERSION_NAME,
    device_id: Number(deviceId), sys_language: 'zh', sys_region: 'CN',
    user_id: Number(String(user).replace('u___', '')), os: 2, is_anonymous: false,
    device_type: d.model, brand: d.brand, device_brand: d.brand, resolution: d.resolution,
    os_version: d.osVersion, oaid: d.oaid,
    ip_region: 'cn', channel: d.channel, timezone_offset: 28800,
  });
  const f6 = Buffer.concat([
    v(1, 1),
    ld(2, str(2, user)),
    ld(3, str(2, npc)),
    ld(4, body),
    extE('chat_scene', 4, 0), extE('common_param', 8, null, cp), extE('did', 4, Number(deviceId)),
    extE('disable_pre_generate_voice', 1, 1), extE('ip_region', 7, null, 'cn'), extE('npc_agent_type', 4, Number(agentType) || 1),
    extE('page', 7, null, 'home_page'), extE('reply_for', 7, null, String(replyFor || '0')),
    extE('version', 2, 3), extE('version_code', 2, 2090400), extE('version_name', 7, null, VERSION_NAME),
  ]);
  const env = Buffer.concat([v(1, msgId), ld(3, str(2, npc)), v(5, 1), ld(6, f6)]);
  return frame(Buffer.concat([v(1, 0), v(8, 0), ld(9, ld(1, env)), v(11, 0)]));
}

function authStatusOf(payload) {
  // f8=3 帧：f9 里 f8 = {f1:0} 成功 / {f1:3, f2:"no auth"} 失败
  let t; try { t = decode(payload); } catch { return null; }
  const f8 = get(t, 8); if (!f8 || Number(f8.val) !== 3) return null;
  const f9 = get(t, 9); if (!f9 || !f9.val) return { ok: false, msg: 'empty auth resp' };
  let inner; try { inner = decode(f9.val); } catch { return { ok: false, msg: 'bad auth resp' }; }
  const st = get(inner, 8);
  if (st && st.val && st.val.length) {
    const m = decode(st.val);
    const f1 = get(m, 1); const f2 = get(m, 2);
    if (f1 && Number(f1.val) === 0) return { ok: true };
    const msg = f2 ? f2.val.toString('utf8') : 'auth failed';
    if (/devices? is changed/i.test(msg)) return { ok: true, warn: msg }; // 设备号变更：服务端会自动登记新设备，可继续
    return { ok: false, msg };
  }
  return { ok: true }; // 有 token 的形态（f13/f18）视为成功
}

// 发送一条消息；成功后 resolve {msgId}
export function sendMessage({ user, npc, text, replyFor, deviceId, device, agora, agentType, timeoutMs = 15000 }) {
  return new Promise((resolve, reject) => {
    const sock = new net.Socket();
    let buf = Buffer.alloc(0), sent = false, done = false;
    const msgId = BigInt(Date.now()) * 10000n + BigInt(Math.floor(Math.random() * 9000) + 1000);
    const timer = setTimeout(() => { finish(new Error('msync 发送超时')); }, timeoutMs);
    function finish(err, val) { if (done) return; done = true; clearTimeout(timer); try { sock.destroy(); } catch {} err ? reject(err) : resolve(val); }
    sock.on('connect', () => { if(process.env.XYDBG)console.error('[xy send] connected'); try{ sock.write(buildAuth(user, agora, device)); if(process.env.XYDBG)console.error('[xy send] auth written'); }catch(e){ console.error('[xy send] auth build err',e); } });
    sock.on('error', (e) => finish(e));
    // 🔴 2026-12-04 修：星野服务端收完消息帧就直接断开 TCP（正常收尾），
    //   旧版把它当错误 ⇒ 用户看到「200 · msync 连接提前关闭」，实际消息已经发出去了。
    //   判据：消息帧已经 write 成功（sent=true）⇒ 关闭视为正常完成。
    sock.on('close', () => {
      if (done) return;
      if (sent) finish(null, { msgId: msgId.toString(), closedEarly: true });
      else finish(new Error('msync 连接提前关闭（消息未发出）'));
    });
    sock.on('data', (d) => {
      if(process.env.XYDBG)console.error('[xy send] data', d.length);
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4) {
        const ln = buf.readUInt32BE(0);
        if (buf.length < 4 + ln) break;
        const p = buf.slice(4, 4 + ln); buf = buf.slice(4 + ln);
        handle(p);
      }
    });
    function handle(p) {
      if (process.env.XYDBG) { let f8v=''; try{const t=decode(p);const f8=get(t,8);f8v=f8&&Number(f8.val);}catch{} console.error('[xy send] frame f8=',f8v,'len',p.length,'sent',sent); }
      const st = authStatusOf(p);
      if (st && !sent) {
        if (!st.ok) return finish(new Error('msync 鉴权失败：' + (st.msg || '')));
        sock.write(buildOnline());
        setTimeout(() => sock.write(buildBind()), 300);
        setTimeout(() => { try { const bf=buildMessage({ user, npc, text, msgId, replyFor, deviceId, device, agentType }); if(process.env.XYDBG)console.error('[xy send] writing message bytes',bf.length); sock.write(bf); sent = true; } catch(e){ if(process.env.XYDBG)console.error('[xy send] buildMsg err',e); } }, 900);
        return;
      }
      if (sent) {
        let t; try { t = decode(p); } catch { return; }
        const f8 = get(t, 8), f9 = get(t, 9);
        if (f8 && Number(f8.val) === 0 && f9 && f9.val) {
          try {
            const inner = decode(f9.val); const f2 = get(inner, 2);
            if (f2 && f2.val === msgId) finish(null, { msgId: msgId.toString() });
          } catch {}
        }
      }
    }
    sock.connect(MSYNC_PORT, MSYNC_HOST);
  });
}
