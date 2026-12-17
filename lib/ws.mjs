// 星野回复接收：wss://connection.xingyeai.com/connection/ws?token=<JWT>&app_id=600
// 手写 TLS+WebSocket（node:tls，Bun 亦兼容），不请求 permessage-deflate。
import tls from 'node:tls';
import fs from 'node:fs';
import nodePath from 'node:path';
import crypto from 'node:crypto';
import { WS_HOST, WS_PATH, APP_ID } from './constants.mjs';
import { extractJson } from './pb.mjs';

export class XingyeWS {
  constructor({ token, onMessage, onError } = {}) {
    this.token = token; this.onMessage = onMessage || (() => {}); this.onError = onError || (() => {});
    this.sock = null; this.raw = Buffer.alloc(0); this.closed = false; this.pingTimer = null;
    // 最后一次收到任何字节的时间：用来判「连接是不是半死」（TCP 还在，但服务端已不理）
    this.lastRxAt = 0;
  }
  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const reqPath = `${WS_PATH}?token=${encodeURIComponent(this.token)}&app_id=${APP_ID}`;
      try {
        fs.appendFileSync(nodePath.join(String(process.env.HOME || ''), '.config', 'magpie', 'xingye-diag.log'),
          `${new Date().toISOString()} WS_CONNECT tokTail=${String(this.token).slice(-10)} len=${String(this.token).length}\n`);
      } catch { /* ignore */ }
      const sock = tls.connect({ host: WS_HOST, port: 443, servername: WS_HOST, rejectUnauthorized: false }, () => {
        sock.write(
          `GET ${reqPath} HTTP/1.1\r\nHost: ${WS_HOST}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nx-is-push: false\r\n` +
          `User-Agent: okhttp/4.10.0\r\n\r\n`
        );
      });
      this.sock = sock;
      let handshook = false, headbuf = Buffer.alloc(0);
      sock.on('data', (d) => {
        this.lastRxAt = Date.now();
        if (!handshook) {
          headbuf = Buffer.concat([headbuf, d]);
          const idx = headbuf.indexOf('\r\n\r\n');
          if (idx < 0) return;
          const head = headbuf.slice(0, idx).toString('latin1');
          const status = head.split('\r\n')[0];
          if (!/101/.test(status)) {
            const bodyBuf = headbuf.slice(idx + 4).toString('utf8');
            let detail = '';
            try {
              fs.appendFileSync(nodePath.join(String(process.env.HOME || ''), '.config', 'magpie', 'xingye-diag.log'),
                `${new Date().toISOString()} WS_400 status=${status} head=${head.replace(/\r\n/g, ' | ').slice(0, 400)} body=${bodyBuf.slice(0, 300)}\n`);
            } catch { /* ignore */ }
            try { sock.destroy(); } catch {}
            return reject(new Error('WS 握手失败: ' + status + (bodyBuf ? ' · ' + bodyBuf.slice(0, 120) : '')));
          }
          handshook = true;
          this.lastRxAt = Date.now();
          const rest = headbuf.slice(idx + 4);
          if (rest.length) this._feed(rest);
          this.pingTimer = setInterval(() => this._ping(), 15000);
          resolve(this);
          return;
        }
        this._feed(d);
      });
      sock.on('error', (e) => { this.onError(e); if (!handshook) reject(e); });
      sock.on('close', () => { this.closed = true; if (this.pingTimer) clearInterval(this.pingTimer); });
    });
  }
  _ping() { try { this.sock.write(Buffer.from([0x89, 0x80, 0, 0, 0, 0])); } catch {} }

  // 主动探活：发一个 ping，等最多 waitMs 看有没有任何字节回来。
  // 用于「发消息前确认通道真的通」——TCP 半死时 write 不报错，只能靠等回包判断。
  async probe(waitMs = 4000) {
    if (this.closed || !this.sock || this.sock.destroyed) return false;
    const before = this.lastRxAt;
    try { this._ping(); } catch { return false; }
    const t0 = Date.now();
    while (Date.now() - t0 < waitMs) {
      if (this.closed || !this.sock || this.sock.destroyed) return false;
      if (this.lastRxAt && this.lastRxAt !== before) return true;
      await new Promise((r) => setTimeout(r, 120));
    }
    // 没有新字节：如果之前很久也没收到过，判死
    return !!(this.lastRxAt && Date.now() - this.lastRxAt < 45000);
  }
  _feed(d) {
    this.raw = Buffer.concat([this.raw, d]);
    for (;;) {
      const b = this.raw;
      if (b.length < 2) return;
      const opcode = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      let mask = null;
      if (masked) { if (b.length < off + 4) return; mask = b.slice(off, off + 4); off += 4; }
      if (b.length < off + len) return;
      let payload = b.slice(off, off + len);
      this.raw = b.slice(off + len);
      if (masked && mask) payload = Buffer.from(payload.map((x, i) => x ^ mask[i % 4]));
      if (opcode === 8) { try { this.sock.destroy(); } catch {} return; }
      if (opcode === 9) { try { this.sock.write(Buffer.from([0x8a, 0x80, 0, 0, 0, 0])); } catch {} continue; }
      if (opcode === 1 || opcode === 2) {
        const obj = extractJson(payload);
        // 帧级诊断：确认服务端到底有没有回、回了什么形状
        try {
          const keys = obj ? Object.keys(obj).join(',') : '(no json)';
          const brief = obj ? JSON.stringify({
            from: obj.from_im_id, to: obj.to_im_id, chat: obj.chat_id,
            idx: obj.index, fin: obj.is_finish, ce: obj.custom_event,
            msgLen: typeof obj.msg === 'string' ? obj.msg.length : null,
          }) : '';
          fs.appendFileSync(nodePath.join(String(process.env.HOME || ''), '.config', 'magpie', 'xingye-diag.log'),
            `${new Date().toISOString()} WS_FRAME op=${opcode} len=${payload.length} keys=${keys.slice(0, 200)} ${brief}\n`);
        } catch { /* ignore */ }
        if (obj) this.onMessage(obj);
      }
    }
  }
  // 连接是否可用：未关闭、socket 未销毁、且最近 quietMs 内收到过字节（服务端 15s 一次心跳）
  isAlive(quietMs = 60000) {
    if (this.closed) return false;
    if (!this.sock || this.sock.destroyed) return false;
    if (!this.lastRxAt) return true;              // 刚连上还没收到过，先按活处理
    return Date.now() - this.lastRxAt < quietMs;
  }

  close() { this.closed = true; if (this.pingTimer) clearInterval(this.pingTimer); try { this.sock.destroy(); } catch {} }
}

// 连上 WS → 调用 sendFn 发消息 → 收集该会话回复；onDelta 逐段回调，返回完整文本
// token 必须是 refresh_token（实测 2026-12-03：传 auth_token 会被服务端回 400 auth failed）
export async function receiveReply({ token, npc, sendFn, timeoutMs = 90000, onDelta, refresh }) {
  let tok = token;
  let acc = '';
  let timer = null;
  let ws = null;
  let settled = false;

  const makeWs = () => {
    const w = new XingyeWS({ token: tok });
    w.onMessage = (o) => {
      if (o.chat_id !== npc && o.from_im_id !== npc) return;
      if (typeof o.msg !== 'string') return;
      if (o.msg) { acc += o.msg; if (onDelta) onDelta(o.msg); }
      if (o.is_finish && !settled) { settled = true; clearTimeout(timer); w.close(); resolveP(acc); }
    };
    return w;
  };

  let resolveP, rejectP;
  const p = new Promise((res, rej) => { resolveP = res; rejectP = rej; });
  timer = setTimeout(() => { if (!settled) { settled = true; try { ws && ws.close(); } catch {} rejectP(new Error('等待回复超时')); } }, timeoutMs);

  try {
    ws = makeWs();
    try {
      await ws.connect();
    } catch (e) {
      const msg = String(e?.message || e);
      // 令牌被拒 → 刷新一次再重连（refresh 由调用方提供，返回新的 ws token）
      if (!refresh || !/auth|40[01]/i.test(msg)) throw e;
      try {
        const fd = await import('node:fs'); const np = await import('node:path');
        fd.appendFileSync(np.join(String(process.env.HOME || ''), '.config', 'magpie', 'xingye-diag.log'),
          `${new Date().toISOString()} WS_RETRY_AFTER_REFRESH ${msg.slice(0, 80)}\n`);
      } catch { /* ignore */ }
      tok = await refresh();
      ws = makeWs();
      await ws.connect();
    }
    if (sendFn) await sendFn();
    return await p;
  } catch (e) {
    if (!settled) { settled = true; clearTimeout(timer); }
    throw e;
  }
}
