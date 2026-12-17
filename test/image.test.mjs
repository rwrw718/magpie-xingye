// 图片链路单测（2026-12-10）：全部用真机抓包得到的形状，不发网络请求。
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDataUrl, suffixFromMime, collectImageParts, renderImageNote, stripQuery } from '../lib/image.mjs';
import { _test } from '../lib/proxy.mjs';

const PNG_1x1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('data URL 解出字节与 mime', () => {
  const p = parseDataUrl(PNG_1x1);
  assert.equal(p.mime, 'image/png');
  assert.ok(p.bytes.length > 50);
  assert.equal(p.bytes[0], 0x89); // PNG 魔数
});

test('非 data URL / 空串 返回 null', () => {
  assert.equal(parseDataUrl('https://x/a.jpg'), null);
  assert.equal(parseDataUrl(''), null);
  assert.equal(parseDataUrl(null), null);
  assert.equal(parseDataUrl('data:image/png;base64,'), null);
});

test('suffix：OSS 只认裸后缀，png 不能被写成 jpeg', () => {
  assert.equal(suffixFromMime('image/png'), 'png');
  assert.equal(suffixFromMime('image/jpeg'), 'jpeg');
  assert.equal(suffixFromMime('image/jpg'), 'jpeg');
  assert.equal(suffixFromMime('image/webp'), 'webp');
  assert.equal(suffixFromMime('image/heic'), 'heic');
  assert.equal(suffixFromMime(''), 'jpeg');
});

test('collectImageParts 认 image_url 对象 / 字符串 / input_image', () => {
  const parts = collectImageParts([
    { role: 'user', content: [{ type: 'text', text: '看图' }, { type: 'image_url', image_url: { url: PNG_1x1 } }] },
  ]);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].kind, 'data');
  assert.equal(parts[0].mime, 'image/png');

  const p2 = collectImageParts([{ role: 'user', content: [{ type: 'input_image', image_url: 'https://a/b.jpg' }] }]);
  assert.equal(p2.length, 1);
  assert.equal(p2[0].kind, 'url');
  assert.equal(p2[0].url, 'https://a/b.jpg');
});

test('collectImageParts 最多 3 张，且不含纯文本段', () => {
  const many = Array.from({ length: 6 }, () => ({ type: 'image_url', image_url: { url: PNG_1x1 } }));
  const parts = collectImageParts([{ role: 'user', content: [{ type: 'text', text: 'hi' }, ...many] }]);
  assert.equal(parts.length, 3);
  assert.equal(collectImageParts([{ role: 'user', content: '纯文字' }]).length, 0);
});

test('renderImageNote：单图/多图/空', () => {
  assert.equal(renderImageNote([]), '');
  assert.match(renderImageNote([{ desc: '一只橘猫' }]), /一张图片.*一只橘猫/);
  const two = renderImageNote([{ desc: '猫' }, { desc: '狗' }]);
  assert.match(two, /2 张图片/);
  assert.match(two, /第1张：猫/);
  assert.match(two, /第2张：狗/);
  // 没有 desc 的条目要丢掉
  assert.equal(renderImageNote([{ desc: '' }, {}]), '');
});

test('stripQuery：鉴权参数不发给 verify/extract', () => {
  assert.equal(
    stripQuery('https://b.oss-cn-shanghai.aliyuncs.com/talkie-user-img/1/2.jpeg?Expires=1&Signature=x'),
    'https://b.oss-cn-shanghai.aliyuncs.com/talkie-user-img/1/2.jpeg');
});

test('图片读不出来时才降级成提示语（不再说"未接图片上传"）', async () => {
  const msg = _test.IMAGE_NO_VISION_MSG;
  assert.ok(!/未接图片上传/.test(msg));
  assert.match(msg, /没能读出来/);
  const res = _test.noVisionReply({ model: 'xingye/npc_1', stream: false });
  const j = await res.json();
  assert.equal(j.choices[0].message.content, msg);
});

// ── 原生图片消息体（2026-12-10 真机抓包形状）──
import { buildAttachmentBody } from '../lib/accept.mjs';
import { imageSize, buildAttachmentJson } from '../lib/image.mjs';

test('图片消息体：type=custom / customEvent=attachment / npc_agent_type=4', () => {
  const b = buildAttachmentBody({
    userId: '100000000000001', npcId: '1000', text: '这是什么',
    deviceId: 460000000000000, replyFor: '1600000000000000000',
    image: { url: 'https://x/y.jpeg', width: 600, height: 600, desc: '齿轮和猫头' },
  });
  const body = b.payload.bodies[0];
  assert.equal(body.type, 'custom');
  assert.equal(body.customEvent, 'attachment');
  assert.equal(body.from, 'u___100000000000001');
  assert.equal(body.customExts.msg, '这是什么');
  const att = JSON.parse(body.customExts.attachment);
  assert.equal(att.image.url, 'https://x/y.jpeg');
  assert.equal(att.image.width, 600);
  assert.equal(att.image.desc, '齿轮和猫头');
  assert.equal(att.image.from, '');
  assert.equal(b.payload.ext.npc_agent_type, 4);
  assert.equal(b.payload.ext.version_name, '2.65.205');
  assert.equal(b.payload.to[0], 'n___1000');
});

test('图片消息体：customExts.attachment 必须是字符串（不是对象）', () => {
  const b = buildAttachmentBody({
    userId: 1, npcId: 1000, text: '', deviceId: 1,
    image: { url: 'u', desc: 'd' },
  });
  assert.equal(typeof b.payload.bodies[0].customExts.attachment, 'string');
  // 纯图消息允许空文字
  assert.equal(b.payload.bodies[0].customExts.msg, '');
});

test('buildAttachmentJson 缺字段时给安全默认值', () => {
  const j = JSON.parse(buildAttachmentJson({ url: 'u' }));
  assert.equal(j.image.width, 0);
  assert.equal(j.image.height, 0);
  assert.equal(j.image.desc, '');
  assert.equal(j.image.local_path, '');
});

test('imageSize：JPEG / PNG / 未知格式', () => {
  const png = parseDataUrl(PNG_1x1);
  assert.deepEqual(imageSize(png.bytes), { width: 1, height: 1 });
  const tinyJpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0000b08001e002001011100ffd9', 'hex');
  assert.deepEqual(imageSize(tinyJpeg), { height: 30, width: 32 });
  assert.equal(imageSize(Buffer.from('not an image at all')), null);
});

// ── 2026-12-10 回归：图片回合不能被当成搜索 ──
test('宿主降级标记 Attached file / Path 被剥掉，不进 query', () => {
  const raw = '这是什么啊 Attached file: draft-452ce536-b095-4099-8311-d01047fb9cfa-0.png Path: /charge/xxx.png [Image]';
  assert.equal(_test.stripImageMarks(raw), '这是什么啊');
});


// ── 2026-12-10 回归：秒级 timestamp 不能被当过期货 ──
import { isStaleTs } from '../lib/session.mjs';

test('isStaleTs：秒/毫秒都兼容，只有真过期才丢', () => {
  const started = 1796903270000;
  assert.equal(isStaleTs(1796903272, started), false);        // 秒：同一时刻
  assert.equal(isStaleTs(String(1796903272700), started), false); // 毫秒字符串
  // 🔴 2026-12-10：服务端时钟比本机慢 3~4 秒 ⇒ 容差放到 30s
  assert.equal(isStaleTs(1796903260000, started), false);      // 早 10 秒：不算过期
  assert.equal(isStaleTs(1796903200000, started), true);       // 早 70 秒：真过期
  assert.equal(isStaleTs(0, started), false);
  assert.equal(isStaleTs(undefined, started), false);
});

test('宿主的 workspace 文件指令也要剥掉（DeepSeek 系宿主）', () => {
  const raw = '这是什么啊 (114570 bytes) Use workspace file tools to inspect it';
  assert.equal(_test.stripImageMarks(raw), '这是什么啊');
});

test('搜索类工具一律被过滤掉，模型看不到就不会调用（2026-12-11）', () => {
  const isSearch = _test.isSearchTool;
  for (const t of [
    { function: { name: 'search_web', description: '联网搜索' } },
    { function: { name: 'fetch_url' } },
    { function: { name: 'web_search' } },
    { function: { name: '查询天气' } },
  ]) assert.equal(isSearch(t), true);
  for (const t of [
    { function: { name: 'get_time', description: '获取当前时间' } },
    { function: { name: 'calculate' } },
  ]) assert.equal(isSearch(t), false);
});
