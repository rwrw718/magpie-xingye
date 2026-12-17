// 环信(Easemob) 登录：用 im_account_info 的账号密码换 access_token（'YWMt...'），
// 该 token 就是 msync 鉴权 f18 里需要的 token。带内存缓存。
import { APPKEY, EASEMOB_BASE } from './constants.mjs';

const cache = new Map(); // account -> {token, exp}

export async function getEasemobToken(account, password, { force = false } = {}) {
  if (!account || !password) throw new Error('缺少环信账号/密码（请重新登录）');
  const now = Date.now();
  const c = cache.get(account);
  if (!force && c && c.exp > now + 60000) return c.token;
  const [org, app] = APPKEY.split('#');
  const url = `${EASEMOB_BASE}/${org}/${app}/token`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'password', username: account, password }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) {
    throw new Error(`环信登录失败：${j.error_description || j.error || res.status}`);
  }
  const exp = now + (Number(j.expires_in || 3600) * 1000);
  cache.set(account, { token: j.access_token, exp });
  return j.access_token;
}
