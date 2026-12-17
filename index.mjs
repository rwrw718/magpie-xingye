// Magpie 插件入口：只导出 default = { id, server }
import { PROVIDER, PROVIDER_NAME } from './lib/constants.mjs';
import { METHODS } from './lib/signin.mjs';
import { makeFetch } from './lib/proxy.mjs';
import { fetchModels, toModelMap } from './lib/npcs.mjs';
import { resolveAuth } from './lib/state.mjs';
import { runAll, fetchDiamonds, fetchStatus, fetchProfile } from './lib/checkin.mjs';
import fs from 'node:fs';
import path from 'node:path';
// 加载探针：确认宿主加载了哪一版代码
try {
  const home = String(process.env.HOME || '');
  fs.appendFileSync(path.join(home, '.config', 'magpie', 'xingye-diag.log'),
    `${new Date().toISOString()} LOAD v29-accountdevice methods=${METHODS.length} labels=${METHODS.map(m => m.label).join('/')}\n`);
} catch { /* ignore */ }

const NPM = '@ai-sdk/openai-compatible';
const FAKE_BASE = 'https://xingye.local/v1'; // 真实请求由 makeFetch 拦截，不会发出

// 种子模型（登录前占位）。
// ⚠️ config() 钩子里的 `rate` 会被宿主归零（runninghub 实测），只有 provider.models()
//    返回的对象才带倍率 ⇒ 登录前只能在名字里标，登录后换成实时清单、名字恢复干净。
//    `free` 字段在 config 清单里是有效的，所以绿标不用靠命名。
const CONFIG_MODELS = {
  'npc_default': {
    name: '星野（登录后自动列出你的角色）',
    api: { id: 'npc_default', url: FAKE_BASE, npm: NPM },
    status: 'active',
    limit: { context: 32768, output: 4096 },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    free: true,
    rate: 0,
    variants: { price: '免费' },
    capabilities: {
      temperature: true, reasoning: false, attachment: false, toolcall: true,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
  },
};

export const XingyePlugin = async (input = {}) => {
  return {
    config: async (cfg) => {
      cfg.provider ??= {};
      const was = cfg.provider[PROVIDER] ?? {};
      cfg.provider[PROVIDER] = {
        name: PROVIDER_NAME,
        npm: NPM,
        api: FAKE_BASE,
        ...was,
        models: { ...CONFIG_MODELS, ...(was.models ?? {}) },
      };
    },

    auth: {
      provider: PROVIDER,
      // 星野是「单账号单会话」：同一账号一次只能有一条消息在飞，第二条会顶掉第一条的回复。
      // Magpie 的 maxConcurrency 是**按账号**计的（每个账号各自限流，不是全局总数），
      // 所以声明 1 就等于「每个账号 1 并发」，多账号会各自独立并行 —— 正是要的语义。
      // Magpie 读 `auth.maxConcurrency`（优先级高于 package.json 的 magpie.maxConcurrency，
      // 范围 1-1000；用户手设的值会覆盖它）。
      maxConcurrency: 1,
      methods: METHODS,
      async loader(getAuth) {
        let auth = null;
        try { auth = await getAuth(); } catch { return {}; }
        // oauth 型：令牌在 auth.access；api 型：auth.key
        const token = auth?.access || auth?.key || auth?.metadata?.token;
        if (!token) return {};
        return { baseURL: FAKE_BASE, apiKey: token, fetch: makeFetch(getAuth) };
      },
      // 账号行：昵称 + 钻石余额 + 签到进度
      //
      // 🔴 2026-12-05 修：三个 bug 一起治
      //   ① 昵称：宿主账号行显示 `usage().user`；不返回就用 accountId（登录时写死的
      //      「星野 195****5607」）。现在返回星野真实昵称。
      //   ② 额度：旧代码给的是 `{text:true, display:"117 钻"}`，宿主只画**前两个窗口**、
      //      且 `display` 常被忽略 ⇒ 界面上就是「暂无额度数据」。改成宿主认的进度条窗口
      //      （used 百分比 + amount/limit/unit），钻石是**余额型**货币：没有「满额」，
      //      所以用「已用 0 / 累计余额」的口径，配合 balance 字段走纯文本行更稳。
      //      实际做法：钻石给 `{name:'钻石', display:'117 钻', balance:117, text:true}`
      //      —— `balance` 存在即判纯文本行，`display` 一定会渲染。
      //   ③ 签到：钩子原先挂在顶层（宿主只认 auth.checkin）⇒ 签到按钮/自动签到全无。
      //      已搬进 auth。
      async usage(getAuth, provider, opts = {}) {
        let auth = null;
        try { auth = await getAuth(); } catch { return { error: '读不到这个账号的登录信息' }; }
        const a = resolveAuth(auth);
        if (!a.token) return { error: '还没有登录星野账号' };

        const [prof, wal, st] = await Promise.all([
          fetchProfile(a).catch((e) => ({ error: String(e?.message || e) })),
          fetchDiamonds(a).catch((e) => ({ error: String(e?.message || e) })),
          fetchStatus(a).catch((e) => ({ error: String(e?.message || e) })),
        ]);

        const windows = [];
        if (wal && !wal.error) {
          windows.push({
            name: '钻石',
            text: true,
            balance: wal.balance,
            display: `${wal.balance} 钻`,
          });
        }
        if (st && !st.error) {
          const signPart = st.signedToday ? '今日已签' : '今日未签';
          const reward = st.todayBaseReward ? `（今日基础 ${st.todayBaseReward} 钻）` : '';
          windows.push({
            name: '签到',
            text: true,
            display: `${signPart}${reward} · 连签 ${st.consecutiveDays} 天 · 视频 ${st.videoWatchedCount}/${st.videoMaxCount}`,
          });
        }
        if (!windows.length) {
          return { error: wal?.error || st?.error || '读不到星野账号数据' };
        }

        // 昵称：优先星野昵称，其次手机号，最后 accountId
        const nickname = String(prof?.nickname || '').trim();
        const who = nickname || a.phone || '';
        return {
          user: who || undefined,
          plan: prof?.isDefaultNickname ? '星野（默认昵称）' : '星野',
          windows,
        };
      },

      // 每日签到（Magpie 原生自动签到钩子）
      // 一键跑完：每日签到 → 3 个视频任务领奖 → 10 次抽宝石
      // 宿主按 settings.json 的 checkinAt 每天跑一次，结果写 plugin-checkin.json。
      // 「今天已签」是幂等终态，返回 outcome:"done"，不当故障。
      async checkin(getAuth, provider, opts = {}) {
        let auth = null;
        try { auth = await getAuth(); } catch { /* 下面统一处理 */ }
        const a = resolveAuth(auth);
        if (!a.token) {
          return { outcome: 'inactive', message: '还没有登录星野账号' };
        }
        if (!a.userId) {
          return { outcome: 'failed', message: '登录状态缺 user_id，请重新登录' };
        }

        try {
          const res = await runAll(a, { gems: opts.gems !== false });
          const credit = res.gained;
          const signedAlready = res.sign?.alreadySigned;

          // 全部都没得领（签到已签 + 视频次数用完 + 宝石次数用完）→ done
          const nothingLeft =
            signedAlready &&
            (res.video.claims.length === 0) &&
            (res.gem.results.length === 0);

          if (nothingLeft) {
            return {
              outcome: 'done',
              credit: 0,
              streak: res.sign?.consecutiveDays || 0,
              message: `今天已经领完了（${res.summary}）`,
            };
          }

          if (credit <= 0) {
            return {
              outcome: 'failed',
              credit: 0,
              message: `没有领到奖励：${res.summary}`,
            };
          }

          return {
            outcome: 'claimed',
            credit,
            streak: res.sign?.consecutiveDays || 0,
            message: res.summary,
          };
        } catch (e) {
          return {
            outcome: 'failed',
            message: `签到失败：${String(e?.message || e).slice(0, 160)}`,
          };
        }
      },
    },

    provider: {
      id: PROVIDER,
      // 🔴 2026-12-05：必须返回 **对象 map**，不能返回数组。
      // 返回数组时宿主用 `Object.keys()` 拿 "0","1","2"… 当模型 id，真实 id 退进 apiId；
      // 于是「奶蛙 · 思考」在界面上是 xingye/1，实际发出去却是 xingye/22（史莱姆娘）。
      // 详见 lib/npcs.mjs 的 toModelMap 注释与 newapi-magpie-plugin-guide.md §14 坑 12。
      async models(provider, { auth } = {}) {
        try {
          const list = await fetchModels(auth);
          const map = toModelMap(list);
          if (Object.keys(map).length) return map;
        } catch { /* 回退 */ }
        return toModelMap([{
          id: 'npc_default', name: '星野', context: 32768, output: 4096,
          free: true, rate: 0, variants: { price: '免费' },
        }]);
      },
    },

  };
};

export default { id: PROVIDER, server: XingyePlugin };
export const _internal = { PROVIDER };
