// 思考档帧序列回归测试（用 2026-12-04 真机抓到的真实帧序，不含网络）
// 帧序：think idx=1..3（无 msg）→ msg idx=1..3 → voice 重发帧
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { XingyeSession } from '../lib/session.mjs';

const NPC = 'n___100000000000002';

function frame({ think, msg, index, finish, voice }) {
  const ce = {};
  if (msg) ce.msg = msg;
  if (think) ce.think_process = think;
  if (voice) ce.voice_duration_ms = '1153';
  const o = {
    from_im_id: NPC, to_im_id: 'u___1', chat_id: NPC, index, is_finish: !!finish,
    ext: { custom_mid: 'M1' }, 'v2:customExts': ce,
  };
  if (msg) o.msg = msg;
  if (voice) o.custom_event = 'voice';
  return o;
}

// 从 session 里抠出 _onMessage 需要的 waiter，直接驱动它
function makeHarness() {
  const s = Object.create(XingyeSession.prototype);
  s.readyAt = 0;
  const deltas = [], thinks = [];
  let finished = null;
  const w = {
    npc: NPC, startedAt: Date.now(), texts: new Map(), lastIndex: new Map(),
    thinkText: '', gotAny: false, firstTimer: null,
    onDelta: (d) => deltas.push(d),
    onThink: (d) => thinks.push(d),
    resolve: (v) => { finished = v; }, reject: () => {},
  };
  s.waiter = w;
  return { s, w, deltas, thinks, getFinished: () => finished };
}

test('思考帧（无 msg）不被丢弃，且按增量吐给 onThink', () => {
  const h = makeHarness();
  h.s._onMessage(frame({ think: '这家伙一见面', index: 1 }));
  h.s._onMessage(frame({ think: '这家伙一见面就反复说你好呀', index: 2 }));
  assert.equal(h.thinks.length, 2);
  assert.equal(h.thinks.join(''), '这家伙一见面就反复说你好呀');
  assert.equal(h.w.thinkText, '这家伙一见面就反复说你好呀');
});

test('正文 index 独立计数：think 到 5 后 msg 从 1 开始不能被当倒退丢弃', () => {
  const h = makeHarness();
  // 思考先涨到 index=5
  for (let i = 1; i <= 5; i++) h.s._onMessage(frame({ think: 'T'.repeat(i * 3), index: i }));
  // 正文从 index=1 开始（真实帧序就是这样）
  h.s._onMessage(frame({ msg: '嘎嘎嘎', index: 1 }));
  h.s._onMessage(frame({ msg: '嘎嘎嘎，你老说', index: 2 }));
  assert.equal(h.deltas.join(''), '嘎嘎嘎，你老说');
});

test('语音重发帧必须忽略（否则串到下一轮）', () => {
  const h = makeHarness();
  h.s._onMessage(frame({ msg: '正文', index: 1, finish: true }));
  const before = h.deltas.length;
  h.s._onMessage(frame({ msg: '正文', think: '思考', index: 0, finish: true, voice: true }));
  assert.equal(h.deltas.length, before);
});

test('think 与 msg 同帧时两者都要收，且 finish 带出完整 think', () => {
  const h = makeHarness();
  h.s._onMessage(frame({ think: '完整思考内容', msg: '完整正文', index: 1, finish: true }));
  const f = h.getFinished();
  assert.equal(f.text, '完整正文');
  assert.equal(f.think, '完整思考内容');
});

test('倒退的 think 快照不能覆盖已有更长文本', () => {
  const h = makeHarness();
  h.s._onMessage(frame({ think: '这是一段比较长的思考', index: 3 }));
  h.s._onMessage(frame({ think: '这是一段', index: 1 }));
  assert.equal(h.w.thinkText, '这是一段比较长的思考');
});
