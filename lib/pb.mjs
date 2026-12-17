// 最小 protobuf 编解码（星野 msync / connection 都用）
export function vint(n) {
  n = BigInt(n);
  const o = [];
  while (n > 127n) { o.push(Number(n & 0x7fn) | 0x80); n >>= 7n; }
  o.push(Number(n));
  return Buffer.from(o);
}
export function tag(f, w) { return vint((BigInt(f) << 3n) | BigInt(w)); }
export function v(f, n) { return Buffer.concat([tag(f, 0), vint(n)]); }
export function ld(f, b) { return Buffer.concat([tag(f, 2), vint(b.length), b]); }
export function str(f, s) { return ld(f, Buffer.from(String(s), 'utf8')); }
export function frame(p) { const l = Buffer.alloc(4); l.writeUInt32BE(p.length, 0); return Buffer.concat([l, p]); }

export function readVint(b, i) {
  let val = 0n, s = 0n;
  while (i < b.length) { const x = b[i++]; val |= BigInt(x & 0x7f) << s; s += 7n; if (!(x & 0x80)) return [val, i]; }
  throw new Error('varint truncated');
}
export function decode(b) {
  const out = [];
  let i = 0;
  while (i < b.length) {
    let k; [k, i] = readVint(b, i);
    const f = Number(k >> 3n), w = Number(k & 7n);
    if (f === 0) break;
    if (w === 0) { let val; [val, i] = readVint(b, i); out.push({ f, w, val }); }
    else if (w === 2) { let l; [l, i] = readVint(b, i); l = Number(l); out.push({ f, w, val: b.slice(i, i + l) }); i += l; }
    else if (w === 5) { out.push({ f, w, val: b.slice(i, i + 4) }); i += 4; }
    else if (w === 1) { out.push({ f, w, val: b.slice(i, i + 8) }); i += 8; }
    else break;
  }
  return out;
}
export function get(o, f) { return o.find(x => x.f === f); }

// 从一段含二进制头 + JSON 的帧里抽出 JSON 对象
export function extractJson(buf) {
  const s = buf.toString('utf8');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}
