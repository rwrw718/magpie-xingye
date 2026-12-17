// 星野每日签到 + 视频任务领奖 + 抽宝石
// 全部走 /weaver/api/v1/activity/exec_act 与 /weaver/api/v1/ad/*，纯 HTTP，无广告 SDK 依赖。
//
// 实测（2026-12-04）：
//   act_id 119 → 签到页状态（signed_today / video_watched_count / video_max_count）
//   act_id 120 → 执行签到（返回 double_popup，含 double_token）
//   act_id 121 → 领奖（签到奖 + 视频奖共用；靠服务端剩余次数区分）
//   ad/draw_gem → 抽宝石（pid_channel + ecpm，ecpm 传 0 也发奖）
//
// 关键：服务端不校验广告是否真的播放过 —— 直接调 act_id 121 即发 10 钻，
//       超出次数回 err_code:2「今日已领取视频奖励」。
import fs from 'node:fs';
import path from 'node:path';
import { apiPost } from './api.mjs';

export const ACT = { STATUS: 119, SIGN_IN: 120, CLAIM: 121 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 诊断日志（沿用 xingye-diag.log）
function diag(line) {
  try {
    const home = String(process.env.HOME || '');
    fs.appendFileSync(
      path.join(home, '.config', 'magpie', 'xingye-diag.log'),
      `${new Date().toISOString()} CHECKIN ${line}\n`,
    );
  } catch { /* ignore */ }
}

const out = (r) => r?.json?.output || {};
const okCode = (r) => r?.json?.base_resp?.status_code === 0;

async function execAct(auth, actId, input) {
  const r = await apiPost('/weaver/api/v1/activity/exec_act', { act_id: actId, input: input || {} }, auth);
  return r;
}

// 读签到页状态
export async function fetchStatus(auth) {
  const r = await execAct(auth, ACT.STATUS);
  const o = out(r);
  return {
    ok: okCode(r),
    signedToday: !!o.signed_today,
    consecutiveDays: o.consecutive_days || 0,
    videoWatched: !!o.video_watched,
    videoWatchedCount: o.video_watched_count || 0,
    videoMaxCount: o.video_max_count || 0,
    videoReward: o.video_reward || 0,
    todayBaseReward: o.today_base_reward || 0,
    todayMaxReward: o.today_max_reward || 0,
    cycleDay: o.cycle_day || 0,
    cycleProgress: o.cycle_progress || [],
    raw: o,
  };
}

// 执行签到：120 执行 → 121 领奖（**带 double_token 一次领翻倍**）
//
// 🔴 2026-12-05 抓包定案（§11.10 结案）：
//   翻倍**不需要播放广告**，也不需要任何广告 SDK 回执。App 真实时序是
//     120（执行，返回 double_popup.double_token）
//     → 119（刷新状态，可选）
//     → 121 input={"double_token":"<token>"}  → {"is_double":true,"reward_amount":8}
//   服务端在整个流程里**没有任何一处校验广告是否真的播过**（全量搜 double_token
//   只有 120 下发、121 上送两次出现；同时段 40+ 条 pangolin get_ads 全是广告 SDK
//   自己的日志，星野后端一次都没查）。
//
//   实测（2026-12-04 17:13，连签第 2 天）：
//     120 → base_amount 4, bonus_amount 4, multiplier 2.2, max_bonus 12,
//           reward_amount 4, **reward_pending:true**（待领，未入账）
//     121{token} → is_double true, reward_amount 8
//   ⇒ 121 的 8 = base 4 + bonus 4（bonus_amount 正好等于 base），**已经包含基础奖**；
//     120 那 4 是 pending 预览，不能重复累加。**实际入账以 121 的 reward_amount 为准。**
//     （用户口语「签到 4 钻 + 翻倍 8 钻」= 基础 4 / 翻倍后 8，总数 8，不是 12。）
//
//   旧实现的 bug：先发一次**不带 token** 的 121 领基础奖，把 double_token 白白作废。
//   现在一次带 token 领完；只有带 token 失败时才回退到裸 121 保底。
export async function doSignIn(auth) {
  const st = await fetchStatus(auth);
  if (st.signedToday) {
    diag('sign already today');
    return { alreadySigned: true, reward: 0, doubleToken: null };
  }

  const r1 = await execAct(auth, ACT.SIGN_IN);
  const o1 = out(r1);
  if (!okCode(r1) || (o1.err_code && o1.err_code !== 0)) {
    diag(`sign exec fail ${JSON.stringify(o1).slice(0, 160)}`);
    // 可能已经签过
    return { alreadySigned: true, reward: 0, doubleToken: null, error: o1.err_msg || o1.err_code };
  }

  const plan = planSignClaim(o1);

  // 领奖：有 double_token 就带上，一次领到翻倍（121 的 reward_amount 已含基础奖）
  let r2 = await execAct(auth, ACT.CLAIM, plan.claimInput);
  let o2 = out(r2);

  // 回退：带 token 没成功（token 过期/已被消耗/服务端不认）→ 裸 121 保底领基础奖
  if (plan.doubleToken && (!okCode(r2) || (o2.err_code && o2.err_code !== 0))) {
    diag(`double claim fail ${JSON.stringify(o2).slice(0, 160)} → fallback bare 121`);
    r2 = await execAct(auth, ACT.CLAIM);
    o2 = out(r2);
  }

  const res = summarizeSign(plan, o2);
  diag(`sign ok base=${res.baseReward} double=${res.doubleApplied ? '+' + res.doubleReward : 'no'}`
    + ` total=${res.reward} days=${o1.consecutive_days} mult=${plan.doubleMultiplier}`);
  return {
    alreadySigned: false,
    reward: res.reward,
    baseReward: res.baseReward,
    doubleReward: res.doubleReward,
    doubleApplied: res.doubleApplied,
    consecutiveDays: o1.consecutive_days || 0,
    doubleToken: plan.doubleToken,
    doubleBonus: plan.doubleBonus,
    doubleMultiplier: plan.doubleMultiplier,
    error: res.error,
  };
}

// ── 翻倍：纯函数（供 doSignIn 与单测共用） ──────────────────────────
// planSignClaim(120 的 output) → {doubleToken, claimInput, baseReward, doubleBonus, doubleMultiplier}
export function planSignClaim(o1) {
  const dp = (o1 && o1.double_popup) || {};
  const doubleToken = dp.show ? (dp.double_token || null) : null;
  return {
    doubleToken,
    claimInput: doubleToken ? { double_token: doubleToken } : {},
    baseReward: (o1 && o1.reward_amount) || dp.base_amount || 0,
    doubleBonus: dp.bonus_amount || 0,
    doubleMultiplier: dp.multiplier || 0,
  };
}

// summarizeSign(plan, 121 的 output) → {reward, baseReward, doubleReward, doubleApplied, error}
// 关键：121 的 reward_amount **已含基础奖**，不能再加 120 的 base（8 而不是 12）。
export function summarizeSign(plan, o2) {
  const o = o2 || {};
  const bad = o.err_code !== undefined && o.err_code !== 0;
  const doubleApplied = !!(plan.doubleToken && o.is_double && !bad);
  let reward = bad ? 0 : (o.reward_amount || 0);
  if (!reward) reward = plan.baseReward;            // 121 没给金额 → 回退 120 的 base
  const doubleReward = doubleApplied ? Math.max(0, reward - plan.baseReward) : 0;
  return {
    reward,
    baseReward: plan.baseReward,
    doubleReward,
    doubleApplied,
    error: bad ? (o.err_msg || o.err_code) : null,
  };
}

// 测试入口
export const _double = { planSignClaim, summarizeSign };

// 视频任务领奖：反复调 121，直到服务端说没有次数
// 返回 {claims:[reward...], total, error}
export async function claimVideoTasks(auth, maxRounds = 10) {
  const claims = [];
  let error = null;
  for (let i = 0; i < maxRounds; i++) {
    const r = await execAct(auth, ACT.CLAIM);
    const o = out(r);
    if (!okCode(r)) { error = r?.json?.base_resp?.status_msg || 'http fail'; break; }
    if (o.err_code === 2 || /已领取/.test(o.err_msg || '')) {
      error = o.err_msg || '今日已领取视频奖励';
      break;
    }
    if (o.err_code && o.err_code !== 0) { error = o.err_msg || String(o.err_code); break; }
    const amt = o.reward_amount || 0;
    if (!amt) { error = '未返回奖励金额'; break; }
    claims.push(amt);
    diag(`video claim +${amt} (${o.video_watched_count}/${o.video_max_count})`);
    // 服务端有轮次间隔，稍等再发下一条
    await sleep(1500);
  }
  return { claims, total: claims.reduce((a, b) => a + b, 0), error };
}

// 抽宝石：**只抽第一次**（第一次无冷却，后续每次要等 cooldown_seconds≈60s，太耗时）。
// 遇到冷却就立即停，不等待。用户 2026-12-04 拍板：省时间优先，只拿第一发。
export async function drawGems(auth, { maxRounds = 1 } = {}) {
  const results = [];
  let error = null;
  for (let i = 0; i < maxRounds; i++) {
    const p = await apiPost('/weaver/api/v1/ad/get_draw_gem_progress',
      { user_id: Number(auth.userId) }, auth);
    const pj = p?.json || {};
    if (pj.cooldown_seconds > 0) {
      error = `冷却中（${pj.cooldown_seconds}s），今日剩余 ${Math.max(0, (pj.draw_limit || 10) - (pj.draw_count || 0))} 次不抽`;
      break;
    }
    if (pj.draw_count >= pj.draw_limit) { error = '今日抽奖次数已用完'; break; }

    const r = await apiPost('/weaver/api/v1/ad/draw_gem',
      { user_id: Number(auth.userId), pid_channel: 'taku', ecpm: 0 }, auth);
    const j = r?.json || {};
    if (j.base_resp?.status_code !== 0) {
      error = j.base_resp?.status_msg || 'draw fail';
      break;
    }
    const gem = j.draw_gem_result || 0;
    results.push(gem);
    diag(`gem draw +${gem} (${j.draw_count}/${j.draw_limit})`);
    if (j.draw_count >= (j.draw_limit || 10)) break;
  }
  return { results, total: results.reduce((a, b) => a + b, 0), error };
}

// 读钻石余额（type 1 = 钻石）
export async function fetchDiamonds(auth) {
  const r = await apiPost('/weaver/api/v1/wallet/query_wallet_v2',
    { user_id: Number(auth.userId), coin_types: [1], page_size: 1, page_index: 0 }, auth);
  const j = r?.json || {};
  const code = j?.base_resp?.status_code;
  if (r.status !== 200 || (code !== undefined && code !== 0)) {
    // 2026-12-12：以前失败也返回 0，界面就显示「钻石 剩余 0」——看着像钻石没了。
    const msg = j?.base_resp?.status_msg || JSON.stringify(j).slice(0, 120);
    throw new Error(`查余额失败：${msg}（code=${code}, http=${r.status}）`);
  }
  return {
    balance: j.avaliable_coins?.['1'] ?? j.avaliable_coins?.[1] ?? 0,
    details: j.balance_details?.['1'] || [],
  };
}

// 读用户资料（昵称）—— 2026-12-05 新增，供账号行显示真实昵称
// 实测：`get_user_profile` 必须带 `user_id`，不带回 1106010011「参数不合法」。
// 返回的 `profile.is_default_nickname` 表示用户还没改过名（系统默认名）。
export async function fetchProfile(auth) {
  const r = await apiPost('/weaver/api/v1/user/get_user_profile',
    { user_id: Number(auth.userId) }, auth);
  const j = r?.json || {};
  if (j.base_resp && j.base_resp.status_code !== 0) {
    throw new Error(j.base_resp.status_msg || '读不到用户资料');
  }
  return {
    nickname: String(j.nickname || j.profile?.name || '').trim(),
    uniqueId: j.unique_id || '',
    avatar: j.avatar_url || '',
    isDefaultNickname: !!j.profile?.is_default_nickname,
  };
}

// 一键全跑：签到 → 视频任务 → 抽宝石
export async function runAll(auth, { gems = true } = {}) {
  const before = await fetchDiamonds(auth).catch(() => ({ balance: null }));

  const sign = await doSignIn(auth).catch((e) => ({ error: String(e.message || e) }));
  const video = await claimVideoTasks(auth).catch((e) => ({ claims: [], total: 0, error: String(e.message || e) }));
  const gem = gems
    ? await drawGems(auth).catch((e) => ({ results: [], total: 0, error: String(e.message || e) }))
    : { results: [], total: 0, error: 'skipped' };

  const after = await fetchDiamonds(auth).catch(() => ({ balance: null }));

  const gained = (sign.reward || 0) + video.total + gem.total;
  const summary = [
    sign.alreadySigned ? '签到：今日已签' : `签到：+${sign.reward}`,
    `视频：+${video.total}（${video.claims.length} 次）`,
    gems ? `宝石：+${gem.total}（${gem.results.length} 次）` : '宝石：跳过',
    `合计 +${gained}`,
    after.balance !== null ? `余额 ${after.balance}` : '',
  ].filter(Boolean).join('｜');

  diag(`runAll ${summary}`);
  return { sign, video, gem, before: before.balance, after: after.balance, gained, summary };
}
