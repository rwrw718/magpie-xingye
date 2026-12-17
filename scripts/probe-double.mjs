// 只读探针：验证 v16 的签到代码路径（不执行签到、不领奖、不抽宝石）
import fs from 'node:fs';
import path from 'node:path';
import { fetchStatus, fetchDiamonds, _double } from '../lib/checkin.mjs';

const HOME = String(process.env.HOME || '');
const accFile = path.join(HOME, '.cache', 'magpie', 'xingye-accounts.json');
const all = JSON.parse(fs.readFileSync(accFile, 'utf8'));
const phone = Object.keys(all)[0];
const st = all[phone];
const auth = { token: st.token, userId: st.uid, deviceId: st.deviceId, phone };

console.log('ACCOUNT', phone, 'uid', st.uid);

const s = await fetchStatus(auth);
console.log('STATUS signedToday=', s.signedToday, 'days=', s.consecutiveDays,
  'base=', s.todayBaseReward, 'max=', s.todayMaxReward,
  'video=', s.videoWatchedCount + '/' + s.videoMaxCount);

const w = await fetchDiamonds(auth);
console.log('DIAMONDS', w.balance);

// 用 120 的返回形状验证纯函数（样本已脱敏；不联网、不发奖）
const real120 = {
  consecutive_days: 2, cycle_day: 2, reward_amount: 4, reward_pending: true, err_code: 0,
  double_popup: { base_amount: 4, bonus_amount: 4,
    double_token: 'synthetic-double-token-0001',
    max_bonus_amount: 12, multiplier: 2.2, show: true },
};
const plan = _double.planSignClaim(real120);
const res = _double.summarizeSign(plan, { is_double: true, reward_amount: 8, err_code: 0 });
console.log('PLAN claimInput=', JSON.stringify(plan.claimInput));
console.log('SUMMARIZE reward=', res.reward, 'base=', res.baseReward,
  'double=', res.doubleReward, 'applied=', res.doubleApplied);
console.log('PROBE OK');
