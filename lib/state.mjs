// 账号侧状态：oauth 型登录不会把自定义 metadata 存回来，
// 而 msync 发消息必须要 imAccount / imPassword / deviceId。
//
// 落盘位置：$HOME/.cache/magpie/xingye-accounts.json
// ⚠️ 绝不能写进插件自己的目录（宿主 pathsStamp 含纳秒 mtime → 触发重启死循环）。
import fs from 'node:fs';
import path from 'node:path';
import { generateDevice, normalizeDevice } from './device.mjs';

const file = () => path.join(String(process.env.HOME || ''), '.cache', 'magpie', 'xingye-accounts.json');

export function loadAll() {
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch { return {}; }
}

export function save(phone, data) {
  const all = loadAll();
  all[phone] = { ...(all[phone] || {}), ...data, updatedAt: Date.now() };
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), JSON.stringify(all, null, 2));
  } catch { /* ignore */ }
  return all[phone];
}

export function get(phone) {
  if (!phone) return null;
  return loadAll()[phone] || null;
}

export function findByToken(token) {
  if (!token) return null;
  for (const v of Object.values(loadAll())) if (v && v.token === token) return v;
  return null;
}

// 取账号指纹；老账号（升级前登录的）没有就生成一套并落盘，保证「一个账号一套指纹」
export function ensureDevice(phone, base) {
  if (!phone) return null;
  const st = get(phone) || {};
  if (st.device) return st.device;
  const d = base ? normalizeDevice(base) : generateDevice();
  save(phone, { device: d });
  return d;
}

// 把宿主给的 auth 归一成 {token, userId, deviceId, device, imAccount, imPassword, phone}
export function resolveAuth(auth) {
  const token = auth?.access || auth?.key || auth?.metadata?.token || '';
  const phone = auth?.email || auth?.metadata?.phone || '';
  const st = get(phone) || findByToken(token) || {};
  const device = st.device || (phone ? ensureDevice(phone) : null);
  return {
    // 令牌以本地状态为准：刷新会轮换 token，宿主持有的是登录时那一枚，会过期
    token: st.token || token,
    phone: st.phone || phone,
    userId: st.uid || auth?.uid || auth?.metadata?.userId,
    deviceId: st.deviceId || auth?.metadata?.deviceId,
    device,
    imAccount: st.imAccount,
    imPassword: st.imPassword,
    refreshToken: st.refreshToken || '',
  };
}
