// 回归：思考档必须 (1) 声明 reasoning:true，(2) 走 HTTP accept_msg 通道
// 2026-12-05
//
// 用户报障「没有返回 think 的内容」，两个独立原因叠在一起：
//   ① capabilities.reasoning=false → 宿主 /v1/models 透出 reasoning:false
//      → 客户端不解析 reasoning_content，直接丢弃思考增量。
//   ② session 只走 msync（TCP 12012），而 msync 对 model_id=2 不推 think_process
//      （子档案 §12.6 ③，实测 180 秒零帧）⇒ 插件手里根本没有思考文本。
// 本文件把这两条都钉住。
import test from 'node:test';
import assert from 'node:assert/strict';
import { modelsForNpc, THINK_SUFFIX } from '../lib/npcs.mjs';
import { buildAcceptMsgBody } from '../lib/accept.mjs';

const [freeModel, thinkModel] = modelsForNpc('100000000000002', '奶蛙');

test('思考档必须声明 capabilities.reasoning = true', () => {
  assert.equal(thinkModel.capabilities.reasoning, true, '思考档 reasoning 必须 true');
});

test('默认档不能声明 reasoning（免费档不吐思考）', () => {
  assert.equal(freeModel.capabilities.reasoning, false, '默认档 reasoning 应为 false');
});

test('思考档 id 用 #think 后缀，且 api.id 与 id 一致', () => {
  assert.equal(thinkModel.id, 'npc_100000000000002' + THINK_SUFFIX);
  assert.equal(thinkModel.api.id, thinkModel.id);
});

test('buildAcceptMsgBody：结构与真机抓包一致', () => {
  const b = buildAcceptMsgBody({
    userId: '100000000000001',
    npcId: '100000000000002',
    text: '你好',
    deviceId: 'DEV',
  });
  assert.equal(b.business_id, 100000000000002);
  assert.equal(b.chat_scene, 0);
  assert.equal(b.payload.from, 'u___100000000000001');
  assert.deepEqual(b.payload.to, ['n___100000000000002']);
  assert.equal(b.payload.type, 'chat');
  assert.equal(b.payload.bodies[0].msg, '你好');
  assert.equal(b.payload.bodies[0].type, 'txt');
  assert.equal(b.payload.bodies[0].customEvent, 'text');
  assert.equal(b.payload.bodies[0].customExts.msg, '你好');
  // 🔴 bodies[0].from 必须存在（缺了服务端不推 think_process）
  assert.equal(b.payload.bodies[0].from, 'u___100000000000001');
  const ext = b.payload.ext;
  assert.equal(ext.version, 3);
  assert.equal(ext.version_name, '2.64.006');
  assert.equal(ext.version_code, 2640006);
  assert.equal(ext.did, 'DEV');
  assert.equal(ext.disable_pre_generate_voice, true);
  // 🔴 2026-12-05：page 必须是 secondary_page（App 真实抓包值）。
  //   用 home_page 时服务端照常回正文但不推 think_process。
  assert.equal(ext.page, 'secondary_page');
  assert.equal(ext.npc_agent_type, 1);
  assert.equal(typeof ext.client_send_time, 'number');
});

test('buildAcceptMsgBody：已带前缀的 uid/npc 不会重复加前缀', () => {
  const b = buildAcceptMsgBody({ userId: 'u___1', npcId: 'n___2', text: 'x', deviceId: 'D' });
  assert.equal(b.payload.from, 'u___1');
  assert.deepEqual(b.payload.to, ['n___2']);
});

test('buildAcceptMsgBody：body 里绝不能有 model 字段（档位由服务端记）', () => {
  const b = buildAcceptMsgBody({ userId: '1', npcId: '2', text: 'x', deviceId: 'D' });
  const flat = JSON.stringify(b);
  assert.ok(!/"model"/.test(flat), 'accept_msg body 不该带 model 字段');
  assert.ok(!/"model_id"/.test(flat), 'accept_msg body 不该带 model_id 字段');
});
