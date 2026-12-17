// 手机号验证码登录（单一方式，两段式挑战）
//
// 宿主对 oauth 型方法支持「挑战式」登录：
//   authorize 里先把短信发出去，返回 { url:"", method:"code", instructions, callback(code) }
// 宿主弹原生验证码输入框，用户填完回调 callback(code)。
// 一条方式即完成：填手机号 → 发短信 → 填验证码 → 登录。
//
// 参考：@magpie-community/opencode-autoclaw-auth、magpie-plugin-loomy-auth、
//       today-for-magpie、magpie-chatbox-ai（四个都用同一套 method:"code"）。
//
// 两个坑：
// 1) 必须 type:"oauth"。api 型只接受 {type:"success"|"failed"}，返回挑战会被报 "the sign-in failed"。
// 2) oauth 型里 authorize 返回 {type:"failed"} 会被宿主当 auto 分支、无参调 callback()；
//    所以校验失败一律 throw，只有 callback 里才返回 failed。
import { sendVerificationCode, loginWithCode } from './api.mjs';
import { fetchProfile } from './checkin.mjs';
import { PROVIDER_NAME } from './constants.mjs';
import { save, get } from './state.mjs';
import { generateDevice, normalizeDevice, parseDeviceInput, describeDevice } from './device.mjs';

const DIAG = async (line) => {
  try {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const home = String(process.env.HOME || '');
    fs.appendFileSync(path.join(home, '.config', 'magpie', 'xingye-diag.log'),
      `${new Date().toISOString()} ${line}\n`);
  } catch { /* ignore */ }
};

const maskPhone = (p) => String(p || '').replace(/^(\d{3})\d+(\d{4})$/, '$1****$2');

const phoneProblem = (v) => {
  const s = String(v || '').trim();
  if (!s) return '请填写手机号';
  if (!/^\d{11}$/.test(s)) return '手机号应为 11 位数字';
  return undefined;
};

// 同一手机号 60 秒内不重复发短信，避免连点造成风控
const SENT = new Map(); // phone -> ts
const RESEND_MS = 60_000;

export const METHODS = [
  {
    type: 'oauth',
    label: '手机号 + 短信验证码',
    hints: [
      '用插件时请关闭星野 App：单账号单会话，App 一开就会把插件顶掉。',
      '设备参数留空 = 自动生成一套中性指纹；每个手机号各自一套，登录后固定复用。',
      '点「登录」即发短信；收到后在同一页填验证码再提交。',
    ],
    prompts: [
      {
        type: 'text', key: 'phone', message: '手机号',
        placeholder: '11 位手机号', validate: phoneProblem,
      },
      {
        // 🔴 设备指纹属于账号凭据：插件不内置任何真机参数。
        //    留空自动生成；也可以粘贴自己抓到的 JSON（oauth/deviceId/anonUserId/smDeviceId/urlSignature/机型）
        type: 'text', key: 'device', message: '设备参数（可留空，自动生成）',
        placeholder: '留空即可；或 {"brand":"...","model":"...","oaid":"64位hex","deviceId":15位数字}',
        validate: (v) => {
          try { parseDeviceInput(v); return undefined; } catch (e) { return String(e.message || e); }
        },
      },
    ],
    async authorize(inputs) {
      const phone = String(inputs?.phone || '').trim();
      await DIAG(`AUTH_ENTER ph=${maskPhone(phone)} len=${phone.length}`);

      const bad = phoneProblem(phone);
      if (bad) throw new Error(bad);

      // ── 账号级指纹：已有就复用，这次填了就覆盖对应字段 ──────────────────
      let fingerprint;
      try {
        const raw = parseDeviceInput(inputs?.device);
        const prev = get(phone)?.device;
        fingerprint = prev ? normalizeDevice({ ...prev, ...raw }) : generateDevice(raw);
      } catch (e) {
        throw new Error(`设备参数：${e.message || e}`);
      }
      save(phone, { phone, device: fingerprint });
      await DIAG(`DEVICE ph=${maskPhone(phone)} ${describeDevice(fingerprint)}`);

      const now = Date.now();
      const last = SENT.get(phone) || 0;
      const recent = now - last < RESEND_MS;
      const wait = Math.ceil((RESEND_MS - (now - last)) / 1000);

      if (!recent) {
        await sendVerificationCode(phone, fingerprint);
        SENT.set(phone, now);
      }

      return {
        url: '',
        method: 'code',
        instructions: recent
          ? `验证码 ${wait} 秒前刚发过，请查收短信并填入验证码。`
          : `验证码已发送至 ${maskPhone(phone)}，填入收到的验证码完成登录。`,
        callback: async (code) => {
          const c = String(code ?? '').trim();
          await DIAG(`CODE_SUBMIT ph=${maskPhone(phone)} codelen=${c.length}`);
          if (!/^\d{4,8}$/.test(c)) return { type: 'failed', error: '验证码应为 4-8 位数字' };
          try {
            const r = await loginWithCode(phone, c, fingerprint);
            // oauth 不保留自定义 metadata ⇒ 自己落盘，msync 时再取出来
            save(phone, {
              phone,
              uid: r.userId,
              imAccount: r.imAccount,
              imPassword: r.imPassword,
              deviceId: r.deviceId,
              uniqueId: r.uniqueId,
              token: r.token,
              refreshToken: r.refreshToken,
              device: fingerprint,
            });
            SENT.delete(phone);

            // 登录后立刻取一次昵称，作为账号槽显示名。
            // 🔴 2026-12-05：以前 accountId 写死「星野 195****5607」，用户在账号行
            // 看到的就是这个而不是自己设置的名字。现在优先用星野真实昵称。
            let nickname = '';
            let isDefault = false;
            try {
              const p = await fetchProfile({ token: r.token, userId: r.userId, deviceId: r.deviceId });
              nickname = p.nickname || '';
              isDefault = p.isDefaultNickname;
              if (nickname) save(phone, { nickname });
            } catch { /* 取不到昵称不影响登录 */ }

            const accountId = nickname || `${PROVIDER_NAME} ${maskPhone(phone)}`;
            await DIAG(`LOGIN_OK uid=${r.userId} im=${r.imAccount || '-'} nick=${nickname || '-'} default=${isDefault}`);
            return {
              type: 'success',
              access: r.token,      // JWT：既作 x-token 也作 WS token
              refresh: '',          // 星野没有续期接口，空串 = 不伪造
              expires: Date.now() + 30 * 86400_000,
              accountId,
              name: accountId,
              email: phone,
              uid: r.userId,
            };
          } catch (e) {
            const msg = String(e?.message || e);
            await DIAG(`LOGIN_ERR ${msg.slice(0, 200)}`);
            return { type: 'failed', error: msg };
          }
        },
      };
    },
  },
];
