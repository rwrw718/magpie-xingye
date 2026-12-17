// 宿主契约回归：provider.models() 必须返回 **对象 map**，不能返回数组（2026-12-05 修复）
//
// 背景：返回数组时宿主用 `Object.keys()` 拿 "0","1","2"… 当模型 id，真实 id 退进 apiId。
// 实测后果（设备 plugin-providers.json + RikkaHub datastore）：
//   id "1"  = 奶蛙 · 思考     apiId "npc_100000000000002#think"
//   id "22" = 史莱姆娘        apiId "npc_100000000000003"
//   客户端存 {"modelId":"xingye/22","displayName":"xingye/1"}
//   ⇒ 界面点「奶蛙 · 思考」，实际发出去的是史莱姆娘。
// 参见 newapi-magpie-plugin-guide.md §14 坑 12。
import test from 'node:test';
import assert from 'node:assert/strict';
import { toModelMap, modelsForNpc, parseModel, THINK_SUFFIX } from '../lib/npcs.mjs';

test('toModelMap：数组 → 以模型真实 id 为 key 的 map', () => {
  const list = modelsForNpc('100000000000002', '奶蛙');
  const map = toModelMap(list);
  const keys = Object.keys(map);
  assert.deepEqual(keys, ['npc_100000000000002', 'npc_100000000000002' + THINK_SUFFIX]);
  assert.equal(map['npc_100000000000002'].name, '奶蛙');
  assert.equal(map['npc_100000000000002' + THINK_SUFFIX].rate, 2);
});

test('toModelMap：key 与 value.id 必须一致（宿主拿 key 当 id）', () => {
  const map = toModelMap(modelsForNpc('1000', '星若'));
  for (const [k, v] of Object.entries(map)) assert.equal(k, v.id);
});

test('toModelMap：绝不产生纯数字 key（就是这次 bug 的形态）', () => {
  const map = toModelMap([...modelsForNpc('1', 'A'), ...modelsForNpc('2', 'B')]);
  for (const k of Object.keys(map)) {
    assert.ok(!/^\d+$/.test(k), `出现纯数字 id：${k}`);
  }
});

test('toModelMap：空 / 脏输入不炸，返回空对象', () => {
  assert.deepEqual(toModelMap(undefined), {});
  assert.deepEqual(toModelMap([]), {});
  assert.deepEqual(toModelMap([null, { name: 'no-id' }]), {});
});

test('toModelMap 后 parseModel 仍能还原出正确角色（id 稳定）', () => {
  const map = toModelMap([...modelsForNpc('100000000000003', '史莱姆娘'), ...modelsForNpc('100000000000002', '奶蛙')]);
  const think = parseModel('npc_100000000000003' + THINK_SUFFIX);
  assert.deepEqual(think, { npc: 'n___100000000000003', npcId: '100000000000003', think: true });
  assert.ok(map['npc_100000000000003' + THINK_SUFFIX], 'map 里必须能按真实 id 取到');
  // 关键：同一个 id 永远指同一个角色，与列表顺序无关
  const reversed = toModelMap([...modelsForNpc('100000000000002', '奶蛙'), ...modelsForNpc('100000000000003', '史莱姆娘')]);
  assert.equal(reversed['npc_100000000000003'].name, map['npc_100000000000003'].name);
});
