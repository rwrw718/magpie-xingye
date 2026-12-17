// 兜底与图片标记回归测试（2026-12-04 修「吐一大堆 JSON 乱码」）
import test from 'node:test';
import assert from 'node:assert/strict';
import { _test } from '../lib/proxy.mjs';

const searchPayload = JSON.stringify({
  answer: null,
  items: [
    { title: '看（汉语文字）_百度百科', url: 'https://baike.baidu.com/item/x', text: '“看”的古字形一般认为是由手和目组合而成。', index: 1 },
    { title: '看 kàn - 汉典', url: 'https://www.zdic.net/hans/x', text: '观赏〔观看〕看棚。', index: 2 },
  ],
});

function reqWithToolResult(content) {
  return { messages: [
    { role: 'user', content: '看得到吗[Image]' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'search_web', arguments: '{"query":"看得到吗"}' } }] },
    { role: 'tool', name: 'search_web', content },
  ] };
}

test('answer:null 的搜索结果不再原样吐出 JSON', () => {
  const out = _test.synthesizeFromToolResults(reqWithToolResult(searchPayload));
  assert.ok(!out.includes('"answer"'), '不应包含原始 JSON 键');
  assert.ok(!out.includes('"items"'), '不应包含原始 JSON 键');
  assert.ok(out.includes('百度百科'), '应包含结果标题');
  assert.ok(out.includes('汉典'), '应包含第二条标题');
});

test('摘要长度受控，不会把十条结果全糊上去', () => {
  const many = JSON.stringify({ items: Array.from({ length: 20 }, (_, i) => ({ title: 'T' + i, text: 'x'.repeat(200), url: 'u' + i })) });
  const out = _test.synthesizeFromToolResults(reqWithToolResult(many));
  assert.ok(out.length <= 2000, '总长应被截断到 2000 以内，实际 ' + out.length);
  assert.ok((out.match(/^\d+\. /gm) || []).length <= 5, '最多列 5 条');
});

test('纯文本工具结果仍可用', () => {
  const out = _test.synthesizeFromToolResults(reqWithToolResult('台北今天多云，22-27℃。'));
  assert.ok(out.includes('台北今天多云'));
});

test('工具结果没有可读内容时返回空串（交给上层说人话）', () => {
  assert.equal(_test.synthesizeFromToolResults(reqWithToolResult('{}')), '');
  assert.equal(_test.synthesizeFromToolResults(reqWithToolResult('')), '');
});

test('[Image] 标记被剥掉，不进搜索 query', () => {
  assert.equal(_test.stripImageMarks('看得到吗[Image]'), '看得到吗');
  assert.equal(_test.stripImageMarks('[Image]'), '');
  assert.equal(_test.stripImageMarks('[图片]这是什么'), '这是什么');
});

test('图片计数：字符串标记与数组型 image part 都算', () => {
  assert.equal(_test.countImageParts({ messages: [{ role: 'user', content: '看图[Image]' }] }), 1);
  assert.equal(_test.countImageParts({ messages: [{ role: 'user', content: [{ type: 'image', image: 'x' }, { type: 'text', text: 'hi' }] }] }), 1);
  assert.equal(_test.countImageParts({ messages: [{ role: 'user', content: '纯文字' }] }), 0);
});

test('buildTurnText 不会把 [Image] 发给角色', () => {
  const t = _test.buildTurnText({ messages: [{ role: 'user', content: '这是什么[Image]' }] });
  assert.ok(!t.includes('[Image]'));
  assert.ok(t.includes('这是什么'));
});

// ── 意图门控：寒暄不该触发搜索（2026-12-04 用户报「发你好也爆乱码」）──



// ── 合同注入门控 ──
test('寒暄回合不注入工具合同', () => {
  const d = _test.shouldInjectContract;
  assert.equal(d({ toolsActive: true, toolWanted: false, lastIsTool: false, toolChoice: 'auto' }), false);
  assert.equal(d({ toolsActive: true, toolWanted: false, lastIsTool: false, toolChoice: undefined }), false);
});

test('要工具 / 回填工具结果 / 强制要求时才注入合同', () => {
  const d = _test.shouldInjectContract;
  assert.equal(d({ toolsActive: true, toolWanted: true, lastIsTool: false, toolChoice: 'auto' }), true);
  assert.equal(d({ toolsActive: true, toolWanted: false, lastIsTool: true, toolChoice: 'auto' }), true);
  assert.equal(d({ toolsActive: true, toolWanted: false, lastIsTool: false, toolChoice: 'required' }), true);
  assert.equal(d({ toolsActive: true, toolWanted: false, lastIsTool: false, toolChoice: { function: { name: 'search_web' } } }), true);
});

test('没有工具时永不注入', () => {
  assert.equal(_test.shouldInjectContract({ toolsActive: false, toolWanted: true, lastIsTool: true, toolChoice: 'required' }), false);
});
