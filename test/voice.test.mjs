// voice 帧处理回归测试（2026-12-04 修「剧情角色永远不回」）
import test from 'node:test';
import assert from 'node:assert/strict';
import { XingyeSession } from '../lib/session.mjs';

function mkSession() {
  const s = new XingyeSession({ token: 't', user: 'u___1', onLog: () => {} });
  return s;
}

function mkWaiter(npc) {
  return {
    npc, startedAt: Date.now(), texts: new Map(), lastIndex: new Map(),
    onDelta: null, onThink: null, thinkText: '', gotAny: false,
    resolve: () => {}, reject: () => {}, firstTimer: null,
  };
}

test('只有 voice 帧时（剧情角色）必须当作正文收下', () => {
  const s = mkSession();
  const w = mkWaiter('n___100000000000099');
  s.waiter = w;
  const got = [];
  w.onDelta = (d) => got.push(d);
  let finished = null;
  w.resolve = (v) => { finished = v; };

  s._onMessage({
    from_im_id: 'n___100000000000099', to_im_id: 'u___1',
    chat_id: 'n___100000000000099', msg: '（她抬眼看你）你来啦。',
    index: 0, is_finish: true, custom_event: 'voice',
  });

  assert.deepEqual(got, ['（她抬眼看你）你来啦。'], 'voice 帧内容应作为正文投递');
  assert.ok(finished && finished.text.includes('你来啦'), '应正常收尾');
});

test('已有正文后同文 voice 帧要跳过（星若）', () => {
  const s = mkSession();
  const w = mkWaiter('n___1000');
  s.waiter = w;
  const got = [];
  w.onDelta = (d) => got.push(d);
  w.resolve = () => {};

  s._onMessage({
    from_im_id: 'n___1000', to_im_id: 'u___1', chat_id: 'n___1000',
    msg: '你好呀', index: 0, is_finish: true,
  });
  const afterBody = got.slice();

  s._onMessage({
    from_im_id: 'n___1000', to_im_id: 'u___1', chat_id: 'n___1000',
    msg: '你好呀', index: 0, is_finish: true, custom_event: 'voice',
  });

  assert.deepEqual(got, afterBody, '同文 voice 帧不应再投递');
});

test('voice 帧内容与正文不同时仍要收（服务端可能补全）', () => {
  const s = mkSession();
  const w = mkWaiter('n___1000');
  s.waiter = w;
  const got = [];
  w.onDelta = (d) => got.push(d);
  w.resolve = () => {};

  s._onMessage({ from_im_id: 'n___1000', chat_id: 'n___1000', msg: '你好', index: 0, is_finish: false });
  s._onMessage({ from_im_id: 'n___1000', chat_id: 'n___1000', msg: '你好，很高兴见到你。', index: 0, is_finish: true, custom_event: 'voice' });

  assert.ok(got.join('').includes('很高兴见到你'), '更长的 voice 内容应被采用');
});


// ── 每账号 1 并发（2026-12-05 定稿）──
test('同一账号内并发 ask 会排队，同一时刻只有一条在飞', async () => {
  const s = mkSession();
  let active = 0, maxActive = 0;
  s._askOnce = async ({ npc }) => {
    active += 1; maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 30));
    active -= 1;
    return { text: 'ok-' + npc, think: '' };
  };
  s._ensureLive = async () => true;

  const npcs = ['n___1', 'n___2', 'n___3', 'n___4'];
  const rs = await Promise.all(npcs.map((npc) => s.ask({ npc, text: 'hi', retryEmpty: false })));
  assert.equal(maxActive, 1, '单账号并发必须为 1，实际 ' + maxActive);
  rs.forEach((r, i) => assert.equal(r.text, 'ok-' + npcs[i]));
});

test('不同账号（不同 Session 实例）可以真并发', async () => {
  let active = 0, maxActive = 0;
  const mk = () => {
    const s = mkSession();
    s._askOnce = async ({ npc }) => {
      active += 1; maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 40));
      active -= 1;
      return { text: 'ok', think: '' };
    };
    s._ensureLive = async () => true;
    return s;
  };
  const a = mk(), b = mk(), c = mk();
  await Promise.all([
    a.ask({ npc: 'n___1', text: 'x', retryEmpty: false }),
    b.ask({ npc: 'n___2', text: 'x', retryEmpty: false }),
    c.ask({ npc: 'n___3', text: 'x', retryEmpty: false }),
  ]);
  assert.ok(maxActive >= 2, '多账号应能并行，实际最大并发 ' + maxActive);
});

test('队列中一条失败不影响后续', async () => {
  const s = mkSession();
  let n = 0;
  s._askOnce = async ({ npc }) => {
    n += 1;
    if (npc === 'n___2') throw new Error('boom');
    return { text: 'ok', think: '' };
  };
  s._ensureLive = async () => true;

  const a = s.ask({ npc: 'n___1', text: 'x', retryEmpty: false });
  const b = s.ask({ npc: 'n___2', text: 'x', retryEmpty: false });
  const c = s.ask({ npc: 'n___3', text: 'x', retryEmpty: false });
  assert.equal((await a).text, 'ok');
  await assert.rejects(b, /boom/);
  assert.equal((await c).text, 'ok');
});

// ── 切档必须排在队列内（2026-12-05 修档位竞争）──
test('beforeSend 在队列槽位内执行，不会与其他请求交错', async () => {
  const s = mkSession();
  const seq = [];
  let active = 0, maxActive = 0;
  s._askOnce = async ({ npc }) => {
    active += 1; maxActive = Math.max(maxActive, active);
    seq.push('send:' + npc);
    await new Promise((r) => setTimeout(r, 30));
    active -= 1;
    return { text: 'ok', think: '' };
  };
  s._ensureLive = async () => true;

  const mkBefore = (tag) => async () => { seq.push('tier:' + tag); };

  await Promise.all([
    s.ask({ npc: 'n___1', text: 'x', retryEmpty: false, beforeSend: mkBefore('default') }),
    s.ask({ npc: 'n___1', text: 'x', retryEmpty: false, beforeSend: mkBefore('think') }),
  ]);

  assert.equal(maxActive, 1, '并发必须为 1');
  // 顺序必须是 tier→send→tier→send，绝不能 tier→tier→send→send
  assert.deepEqual(seq, ['tier:default', 'send:n___1', 'tier:think', 'send:n___1'],
    '切档与发送必须成对串行，实际: ' + seq.join(','));
});
