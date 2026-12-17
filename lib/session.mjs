// 持久 WS 会话（单账号单连接）
//
// 为什么必须持久：每次请求新建 WS 时，上一轮那条「语音重发」帧还没到，
// 会残留下来漏进下一次连接 → 表现为「这次的回答是上一次的问题」（2026-12-04 实测）。
// 保持一条长连接，没有活动请求时收到的帧一律丢弃，就不会串轮。
//
// 消息语义（2026-12-04 实测三次，稳定）：
//   同一轮回复会推多帧，每帧 msg 都是「截至当前的完整文本」（累计快照），
//   index 递增，最后一帧 is_finish=true；随后还会来一条 custom_event="voice"
//   的同文重发（index 归 0）。所以：
//     · 绝不能用「拼接」，否则整段吐 N 遍；
//     · 只取非 voice 帧里 index 最大的那帧作为最终文本；
//     · 对客户端按「与上一帧的差集」喂 onDelta。
import { XingyeWS } from './ws.mjs';
import { sendMessage } from './msync.mjs';
import { acceptMsg } from './accept.mjs';
import { pollMessages, thinkOf } from './poll.mjs';

// 两条消息之间必须留的间隔：等上一轮的 voice 重发帧到齐，否则下一条会拿到空回复。
const TURN_GAP_MS = 2200;

// 帧时间戳单位兼容：秒（10 位）与毫秒（13 位）都见过。
// 只有「确实比本轮开始还早 2 秒以上」才算过期残留（2026-12-10 修）。
export function isStaleTs(ts, startedAt) {
  const n = Number(ts);
  if (!n || !startedAt) return false;
  const ms = n > 1e12 ? n : (n > 1e9 ? n * 1000 : 0);
  if (!ms) return false;
  // 🔴 2026-12-10 二次修：容差从 2s 放到 30s。
  //   实测（v24 日志）服务端帧时间戳比本机时钟**稳定慢 3~4 秒**：
  //     DROP_STALE ts=1796902914969 start=1796902918094   ← 只差 3.1s 就被判过期货
  //   帧本身的 ts 是「服务端生成时刻」，拿它跟本机 Date.now() 比天生不可靠。
  //   真正的「上一轮残留」由 `if (!w) return`（没有活动请求就丢弃）兜住，
  //   这里只防**明显陈旧**的帧（换号/重连后的历史推送）。
  return ms < startedAt - 30000;
}

// 从帧里取 npc id（只用于日志）
function npcOf(o) {
  return String(o?.chat_id || o?.from_im_id || '-');
}

export class XingyeSession {
  constructor({ token, refresh, user, deviceId, device, agoraProvider, onLog } = {}) {
    this.token = token;
    this.refresh = refresh;              // async () => 新 token（被 400 拒时用）
    this.user = user;
    this.deviceId = deviceId;
    this.device = device;                // 账号级设备指纹（lib/device.mjs）
    this.agoraProvider = agoraProvider;  // async () => agoraJson
    this.onLog = onLog || (() => {});
    this.ws = null;
    this.connecting = null;
    this.waiter = null;
    this.readyAt = 0;
    // ── 每账号 1 并发（2026-12-05 用户定稿）──────────────────────────────
    // XingyeSession 的实例是**按账号**建的（proxy.mjs 的 SESSIONS，key = 手机号/uid），
    // 所以这条队列天然是「每个账号一条」，不同账号各走各的、可以真并发。
    //
    // 为什么必须排队：星野是单账号单会话，一次只能有一条消息在飞。
    // `this.waiter` 只有一个槽位，并发进来时后到的会覆盖前一个，
    // 被覆盖的 Promise 一直 pending 到超时 ⇒ 界面上就是一片红叉。
    // 宿主那边 `maxConcurrency` 放开（允许多账号并行），账号内的串行由这里保证。
    this.queue = Promise.resolve();
    this.queueDepth = 0;
  }

  _log(...a) { try { this.onLog(a.join(' ')); } catch { /* ignore */ } }

  // 连接是否真的活着：socket 在、未关闭，且最近 60s 内收到过字节
  // （服务端 15s 一次心跳；超过 60s 全无数据 ⇒ 半死连接，发什么都收不到）
  _alive() {
    return !!(this.ws && typeof this.ws.isAlive === 'function' ? this.ws.isAlive(60000) : (this.ws && !this.ws.closed));
  }

  // 🔴 2026-12-04 修：旧版 `if (this.ws) return` 从不检查连接是否已死。
  //   WS 断开后 ws.closed=true，但 this.ws 还在 ⇒ 后续每一轮都往死连接上发 msync，
  //   永远收不到帧，表现就是「消息发出去了、模型一直不回、90 秒后超时」。
  //   日志特征：第一轮有 WS_CONNECTED，之后几轮**连 WS_CONNECT 都没有**。
  async ensure() {
    if (this._alive()) return;
    if (this.ws) { this._log('WS_STALE_CLOSE 连接已死/静默过久，重建'); this.close(); }
    if (this.connecting) return this.connecting;
    this.connecting = this._connect().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  async _connect() {
    for (let attempt = 0; attempt < 2; attempt++) {
      const ws = new XingyeWS({ token: this.token });
      ws.onMessage = (o) => this._onMessage(o, ws);
      ws.onError = (e) => this._log('WS_ERR', String(e?.message || e).slice(0, 80));
      try {
        await ws.connect();
        this.ws = ws;
        this._log('WS_CONNECTED', 'attempt=' + attempt);
        return;
      } catch (e) {
        const msg = String(e?.message || e);
        if (attempt === 0 && this.refresh && /auth|40[01]|握手失败/i.test(msg)) {
          this._log('WS_REFRESH_RETRY', msg.slice(0, 60));
          this.token = await this.refresh();
          continue;
        }
        throw e;
      }
    }
  }

  _onMessage(o, fromWs) {
    const w = this.waiter;
    if (!w) return;                                  // 无活动请求：丢弃残留帧
    if (!o) return;
    // 临时连接只喂给它自己那一轮，避免和共享连接的帧串台
    if (w.wsRef && fromWs && w.wsRef !== fromWs) return;
    // 🔴 2026-12-04 修：旧版无条件 `if (custom_event==='voice') return;` 把所有 voice 帧丢掉。
    //   实测（WS_FRAME 帧级日志）：
    //     · 星若 npc_1000：先来正文帧（msgLen=16），再来一条**同文** voice 重发 ⇒ 丢 voice 正确
    //     · 剧情角色（史莱姆娘/死神/green…）：**只推 voice 帧**（msgLen=31, is_finish=true），
    //       没有正文帧 ⇒ voice 帧就是唯一回复，丢掉等于「模型永远不回」
    //   新规则：还没收到过任何正文时，voice 帧按正文收下；已有正文且内容相同才是重复。
    const isVoice = o.custom_event === 'voice';
    if (isVoice && w.gotAny) {
      const prevSame = String(o.msg || '') === String([...w.texts.values()].pop() || '');
      if (prevSame) { this._log('VOICE_DUP_SKIP', 'npc=' + npcOf(o)); return; }
    }
    if (o.chat_id && w.npc && o.chat_id !== w.npc && o.from_im_id !== w.npc) {
      this._log('DROP_CHAT', 'npc=' + w.npc, 'chat=' + o.chat_id, 'from=' + o.from_im_id);
      return;
    }

    // ── 思考模型（内心OS）───────────────────────────────────────────
    // customExts.think_process 是「累计快照」。2026-12-04 抓包实测（model_id=2）：
    //   帧序：think idx=1..5（**没有 msg 字段**）→ msg idx=1..3 → voice 重发帧
    //   think_process 逐帧增长，is_finish 帧里才是完整文本。
    // 两个坑（都真炸过）：
    //   ① 思考帧不带 msg ⇒ 不能把「有 msg」当前置条件，否则思考内容全丢；
    //   ② 思考帧和正文帧各有自己的 index 序列（都从 1 开始）⇒ **必须分开记 index**，
    //      共用一个 lastIndex 会让正文被误判成「倒退快照」而整段丢弃。
    const ce = o['v2:customExts'] || o.customExts || {};
    const think = typeof ce.think_process === 'string' ? ce.think_process : '';
    if (think) {
      if (!w.thinkLogged) { w.thinkLogged = true; this._log('THINK_FRAME', 'npc=' + npcOf(o), 'len=' + think.length, 'hasOnThink=' + !!w.onThink); }
      const prevThink = w.thinkText || '';
      const thinkDelta = think.startsWith(prevThink) ? think.slice(prevThink.length) : think;
      if (think.length >= prevThink.length) w.thinkText = think;   // 只接受增长，防倒退
      if (thinkDelta && w.onThink) { try { w.onThink(thinkDelta); } catch { /* ignore */ } }
    }

    if (typeof o.msg !== 'string' || !o.msg) {
      // 纯思考帧（无正文）到此为止；空 finish 才算收尾
      if (o.is_finish && !think) this._finish(w, '');
      return;
    }
    // 🔴 2026-12-10 修：旧写法 `o.timestamp < w.startedAt - 2000` 直接把帧扔了。
    //   2.65 服务端这轮推的 timestamp 是**秒**（10 位），一比值必然 < startedAt(毫秒)
    //   ⇒ 正文帧全被当「过期残留」丢掉，只剩思考帧（思考在过滤之前处理）。
    //   表现就是：思考块有内容、正文永远空、12 秒后判沉默。
    if (o.timestamp && isStaleTs(o.timestamp, w.startedAt)) {
      this._log('DROP_STALE', 'npc=' + npcOf(o), 'ts=' + o.timestamp, 'start=' + w.startedAt);
      return;
    }

    const key = String(o.ext?.custom_mid || o.msg_id || '');
    const idx = Number.isFinite(o.index) ? o.index : 0;
    const prevIdx = w.lastIndex.get(key);
    // 正文 index 序列独立；思考帧走 w.thinkIndex，互不干扰
    if (prevIdx !== undefined && idx < prevIdx) {
      this._log('DROP_REGRESS', 'npc=' + npcOf(o), 'idx=' + idx, 'prev=' + prevIdx);
      return;
    }

    const prev = w.texts.get(key) || '';
    const delta = o.msg.startsWith(prev) ? o.msg.slice(prev.length) : o.msg;
    w.lastIndex.set(key, idx);
    w.texts.set(key, o.msg);
    w.gotAny = true;
    if (w.firstTimer) { clearTimeout(w.firstTimer); w.firstTimer = null; }
    if (delta && w.onDelta) { try { w.onDelta(delta); } catch { /* ignore */ } }
    if (o.is_finish) this._finish(w, o.msg);
  }

  _finish(w, text) {
    if (this.waiter !== w) return;
    this.waiter = null;
    // 🔴 2026-12-05 修（模型测试红绿混杂的根因）：
    //   旧版在这里挂起 30 秒等 poll_message 补 think，导致
    //   ① 每轮思考档多花 30 秒 → 宿主 provider_test 超时判红（no answer in 21s/37s）
    //   ② 队列深度 7 时累计超时 → 大量红点，且偶发 host 崩溃（exit status 1）
    //   但实测 WS 帧**本来就带 think_process**（THINK_FRAME 日志已确认），
    //   轮询纯属多余 ⇒ 直接 resolve，think 用已经收到的 w.thinkText。
    this._stopPoll(w);
    // 服务端在文本帧之后约 1.5–2.4s 还会推一条 voice 重发帧，那才是「这一轮真正收尾」。
    // 太早发下一条会拿到空回复（2026-12-04 实测），所以把「可发下一条」时间往后推。
    this.readyAt = Math.max(this.readyAt || 0, Date.now() + TURN_GAP_MS);
    try { w.resolve({ text, think: w.thinkText || '' }); } catch { /* ignore */ }
  }

  async _waitReady() {
    for (;;) {
      const wait = (this.readyAt || 0) - Date.now();
      if (wait <= 0) return;
      await new Promise((r) => setTimeout(r, Math.min(wait, 300)));
    }
  }

  // 确保通道可用。
  // 🔴 2026-12-05 修：旧版每条消息都 probe(4000)，队列里 6 个模型光探活就要 24 秒，
  //   而且服务端本来 15 秒就有心跳，静默判断已经够用。
  //   改成：只在「连接看着可疑」时才主动探活，正常情况直接发。
  async _ensureLive() {
    await this.ensure();
    if (!this.ws) return false;
    // 连接刚建好、或最近 40 秒内收到过字节 ⇒ 健康，不用探
    if (this._alive() && this.ws.lastRxAt && Date.now() - this.ws.lastRxAt < 40000) return true;
    if (typeof this.ws.probe !== 'function') return true;
    // 静默较久：探一次，失败才重建
    const ok = await this.ws.probe(2500);
    if (ok) return true;
    this._log('WS_PROBE_DEAD', '静默过久且探活失败，重建连接');
    this.close();
    await this.ensure();
    return !!this.ws;
  }

  async _askOnce({ npc, text, timeoutMs, onDelta, onThink, firstFrameMs, channel = 'msync', auth = null, wantThink = false, wsOverride = null, image = null }) {
    if (wsOverride) { this._log('USE_TMP_WS', npc); }
    else await this._ensureLive();
    await this._waitReady();
    const agora = this.agoraProvider ? await this.agoraProvider() : undefined;
    const socketAliveAtSend = this._alive();
    return new Promise((resolve, reject) => {
      const startedAt = Date.now();
      const w = { npc, startedAt, texts: new Map(), lastIndex: new Map(), onDelta, onThink, thinkText: '', resolve, reject, gotAny: false, firstTimer: null, wantThink, polling: false, pollTimer: null, pollDone: false, pollDeadline: 0, wsRef: wsOverride };
      const timer = setTimeout(() => {
        if (this.waiter === w) { this.waiter = null; this._stopPoll(w); if (w.firstTimer) clearTimeout(w.firstTimer); reject(new Error('等待回复超时')); }
      }, timeoutMs);
      // 首帧看门狗：若在 firstFrameMs 内一帧正文都没收到，判为「沉默」提前返回空串
      if (firstFrameMs) {
        w.firstTimer = setTimeout(() => {
          if (this.waiter === w && !w.gotAny) {
            this.waiter = null; clearTimeout(timer); this._stopPoll(w);
            this._log('SILENT_NO_FRAME', npc, 'wsAlive=' + this._alive());
            // 沉默且连接已死 ⇒ 这一轮的 msync 极可能打在死连接上，标记重建，让上层重试
            if (!this._alive()) this._log('SILENT_WS_DEAD', '本轮作废，下轮重建连接');
            resolve({ text: '', think: w.thinkText || '' });
          }
        }, firstFrameMs);
      }
      w.resolve = (v) => { clearTimeout(timer); if (w.firstTimer) clearTimeout(w.firstTimer); resolve(v); };
      this.waiter = w;
      // 🔴 2026-12-10：图片回合（npc_agent_type=4）的回复**不走 WS**，只在 poll_message 里。
      //   日志实证：HTTP_SENT_IMG 之后 WS 只有 op=2 心跳，12 秒零帧 → 判沉默 → 方案 B 去搜索。
      //   修法：带图那一轮同时开轮询，把帧喂回同一条处理链路。
      if (image && auth) {
        const want = String(npc);
        w.pollTimer = setInterval(() => {
          if (this.waiter !== w) { this._stopPoll(w); return; }
          pollMessages(auth, { size: 10 })
            .then((frames) => {
              if (this.waiter !== w) return;
              for (const f of frames) {
                const from = String(f.from_im_id || '');
                if (from && from !== want) continue;
                const ts = Number(f.timestamp || 0);
                if (ts && ts < w.startedAt - 2000) continue;
                this._log('IMG_POLL_FRAME', npc, 'len=' + String(f.msg || '').length, 'finish=' + !!f.is_finish);
                this._onMessage(f);
                // poll 里的 payload 是完整消息（不是累计快照），且通常不带 is_finish，
                // 所以收到就收尾，别等 WS 那条永远不来的收尾帧。
                if (this.waiter === w && String(f.msg || '')) this._finish(w, String(f.msg || ''));
                break;
              }
            })
            .catch((e) => this._log('IMG_POLL_ERR', String(e?.message || e).slice(0, 80)));
        }, 1500);
      }
      // 🔴 2026-12-05：思考档必须走 HTTP accept_msg。
      //   msync（TCP 12012）发思考档消息时服务端**不推 think_process**（§12.6 ③），
      //   表现为「正文有、思考块永远空」。默认档继续走 msync（已验证稳定）。
      // 🔴 2026-12-10：带图片时必须走 HTTP accept_msg —— msync 通道载不了 attachment，
      //   而且原生图片体就是 HTTP 的 type:"custom" + customEvent:"attachment"。
      const useHttp = channel === 'http' || !!image;
      const sendPromise = useHttp
        ? acceptMsg(auth, { npcId: String(npc).replace(/^n___/, ''), text, image })
            .then((r) => {
              this._log(image ? 'HTTP_SENT_IMG' : 'HTTP_SENT', npc,
                'mid=' + (r.mid || '-'),
                'pass=' + (r.raw?.pass),
                'err=' + JSON.stringify(r.raw?.error_info || ''),
                'wsAliveAtSend=' + socketAliveAtSend);
            })
        : sendMessage({ user: this.user, npc, text, replyFor: '0', deviceId: this.deviceId, device: this.device, agora })
            .then(() => { this._log('MSYNC_SENT', npc, 'wsAliveAtSend=' + socketAliveAtSend); });
      sendPromise
        .catch((e) => { if (this.waiter === w) { this.waiter = null; clearTimeout(timer); if (w.firstTimer) clearTimeout(w.firstTimer); reject(e); } });
    });
  }

  _stopPoll(w) {
    if (w?.pollTimer) { clearTimeout(w.pollTimer); w.pollTimer = null; }
  }

  // 返回 { text, think }：think 是思考档的「内心OS」（customExts.think_process 累计快照）。
  // 兼容老调用方：askText() 只取正文。
  // 账号内串行入口：并发调用会排队，保证同一账号同一时刻只有一条消息在飞。
  // 多账号 = 多个 XingyeSession 实例 = 多条独立队列 ⇒ 账号之间可以并发。
  async ask(opts) {
    this.queueDepth += 1;
    const run = this.queue.then(() => this._askSerial(opts));
    // 队列不因单条失败而中断
    this.queue = run.then(() => {}, () => {});
    try {
      return await run;
    } finally {
      this.queueDepth -= 1;
    }
  }

  async _askSerial({ npc, text, timeoutMs = 90000, onDelta, onThink, retryEmpty = true, firstFrameMs, beforeSend, channel, auth, wantThink, image }) {
    if (this.queueDepth > 1) this._log('QUEUED', 'npc=' + npc, 'depth=' + this.queueDepth, 'acct=' + String(this.user || '').slice(-6));
    // 🔴 切档必须在队列内、发消息前做：服务端的档位是「按角色」记的单值，
    //   并发切档会让同一角色的默认档/思考档互相覆盖（2026-12-05 实测）。
    // 🔴 2026-12-05 关键发现（probe23/probe24 实测）：
    //   服务端**只在 WS 连接刚建立后**推 think_process（同一条连接第二条起 think 帧=0）。
    //   顺序必须是「先建连接 → 再切档 → 再发消息」。
    //
    // 🔴 2026-12-05 修（模型测试红绿混杂的根因）：
    //   旧版用 `this.close()` 关掉**共享**的长连接来换新，副作用是：
    //   同一账号并发跑的其它请求（宿主批量测模型时会有 6~7 个并发）全被掐断
    //   ⇒ 一半红一半绿，还偶发 `the plugin host quit: exit status 1`。
    //   现在改成：思考档开一条**独立临时连接**，只服务这一轮，用完即关；
    //   共享长连接原样保留给默认档和其它请求。
    let tmpWs = null;
    if (wantThink) {
      this._log('THINK_TMP_WS', npc);
      tmpWs = new XingyeWS({ token: this.token });
      tmpWs.onMessage = (o) => this._onMessage(o);
      tmpWs.onError = (e) => this._log('TMP_WS_ERR', String(e?.message || e).slice(0, 60));
      try { await tmpWs.connect(); }
      catch (e) { this._log('TMP_WS_FAIL', String(e?.message || e).slice(0, 60)); tmpWs = null; }
    }
    if (beforeSend) await beforeSend();
    let first;
    try {
      first = await this._askOnce({ npc, text, timeoutMs, onDelta, onThink, firstFrameMs, channel, auth, wantThink, image, wsOverride: tmpWs });
    } finally {
      // 临时连接用完即关，不碰共享长连接
      if (tmpWs) { try { tmpWs.close(); } catch { /* ignore */ } this._log('THINK_TMP_WS_CLOSED', npc); }
    }
    if ((first.text || '') !== '' || !retryEmpty) return first;
    // 偶发空回复：等服务端收尾后重发一次（onDelta 已可能被调用，重试仅在全空时安全）
    this._log('EMPTY_RETRY', 'npc=' + npc, 'wsAlive=' + this._alive() + (image ? ' (image already sent, retry as text)' : ''));
    // 🔴 空回复时强制重建连接：死连接上重发只会再空一次（2026-12-04 修）
    this.close();
    await new Promise((r) => setTimeout(r, TURN_GAP_MS));
    // 重试只重发文字：图片在第一轮已经发出去了，再发等于连发两张
    return this._askOnce({ npc, text, timeoutMs, onDelta, onThink, firstFrameMs, channel, auth, wantThink, image: null });
  }

  // 老接口：只要正文
  async askText(opts) { const r = await this.ask(opts); return r?.text ?? ''; }

  close() { try { this.ws && this.ws.close(); } catch { /* ignore */ } this.ws = null; }
}
