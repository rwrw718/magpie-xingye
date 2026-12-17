import test from 'node:test';
import assert from 'node:assert';
import { toolsToPrompt, splitToolMarkup, parseToolCalls } from '../lib/tools.mjs';

test('toolsToPrompt：空工具返回空串', () => {
  assert.equal(toolsToPrompt([]), '');
  assert.equal(toolsToPrompt(undefined), '');
});

test('toolsToPrompt：压缩 schema 且带协议', () => {
  const p = toolsToPrompt([{ type: 'function', function: { name: 'search', description: '搜', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } } }]);
  assert.match(p, /<tool_call>/);
  assert.match(p, /"name":"search"/);
  assert.match(p, /"parameters"/);
});

test('解析：单个标准调用', () => {
  const calls = parseToolCalls('好的<tool_call>{"name":"get_time","arguments":{}}</tool_call>');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'get_time');
  assert.equal(calls[0].arguments, '{}');
});

test('解析：多个并行调用', () => {
  const s = '<tool_call>{"name":"a","arguments":{"x":1}}</tool_call><tool_call>{"name":"b","arguments":{}}</tool_call>';
  const calls = parseToolCalls(s);
  assert.deepEqual(calls.map((c) => c.name), ['a', 'b']);
});

test('解析：只有正文时调用为空且 clean 保留', () => {
  const { clean, calls } = splitToolMarkup('你好，我是星若。');
  assert.equal(calls.length, 0);
  assert.equal(clean, '你好，我是星若。');
});

test('清洗：正文 + 调用，调用被剥掉', () => {
  const { clean, calls } = splitToolMarkup('我查一下。<tool_call>{"name":"get_time","arguments":{}}</tool_call>');
  assert.equal(calls.length, 1);
  assert.equal(clean, '我查一下。');
});

test('清洗：未闭合开标记 -> pending，且不该把半截标记当正文', () => {
  const { clean, pendingOpen, calls } = splitToolMarkup('先说明：<tool_call>{"name":"get_ti');
  assert.equal(calls.length, 0);
  assert.equal(pendingOpen, true);
  assert.equal(clean, '先说明：');
});

test('解析：容忍代码块包裹', () => {
  const calls = parseToolCalls('<tool_call>```json\n{"name":"x","arguments":{"a":1}}\n```</tool_call>');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'x');
});

test('解析：DSML 变体', () => {
  const s = '<｜｜DSML｜｜tool_calls><｜｜DSML｜｜invoke name="exec"><｜｜DSML｜｜parameter name="cmd" string="true">ls</｜｜DSML｜｜parameter></｜｜DSML｜｜invoke></｜｜DSML｜｜tool_calls>';
  const calls = parseToolCalls(s);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'exec');
  assert.match(calls[0].arguments, /"cmd":"ls"/);
});

test('解析：容忍 OpenAI 整包形状', () => {
  const calls = parseToolCalls('<tool_call>{"function":{"name":"f","arguments":"{\\"k\\":2}"}}</tool_call>');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'f');
});
