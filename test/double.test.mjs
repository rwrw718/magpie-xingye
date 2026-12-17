// 签到翻倍（double_token）回归测试 —— 2026-12-05 §11.10 结案
// 数据形状取自真实抓包样本，字段值与 token 已替换为合成值：
//   120 → base 4 / bonus 4 / multiplier 2.2 / max_bonus 12 / reward_pending:true
//   121{token} → is_double:true / reward_amount:8
import test from 'node:test';
import assert from 'node:assert/strict';
import { _double } from '../lib/checkin.mjs';

const { planSignClaim, summarizeSign } = _double;

// 120 的返回结构（连签第 2 天；字段值取自样本，token 为合成值）
const SIGN_120 = {
  consecutive_days: 2, cycle_day: 2, reward_amount: 4, reward_pending: true, err_code: 0,
  double_popup: {
    base_amount: 4, bonus_amount: 4,
    double_token: 'synthetic-double-token-0001',
    max_bonus_amount: 12, multiplier: 2.2, show: true,
  },
};

test('有 double_token 时，领奖请求必须带上它（一次领翻倍）', () => {
  const plan = planSignClaim(SIGN_120);
  assert.equal(plan.doubleToken, 'synthetic-double-token-0001');
  assert.deepEqual(plan.claimInput, { double_token: 'synthetic-double-token-0001' },
    '121 的 input 必须带 double_token');
  assert.equal(plan.baseReward, 4);
});

test('show:false 时不带 token，input 为空对象', () => {
  const plan = planSignClaim({
    reward_amount: 1, err_code: 0,
    double_popup: { show: false, base_amount: 1, double_token: 'x' },
  });
  assert.equal(plan.doubleToken, null, 'show:false 不能拿 token');
  assert.deepEqual(plan.claimInput, {});
});

test('没有 double_popup 字段时也不带 token', () => {
  const plan = planSignClaim({ reward_amount: 1, err_code: 0 });
  assert.equal(plan.doubleToken, null);
  assert.deepEqual(plan.claimInput, {});
});

test('121 的 reward_amount 已含基础奖，不重复累加（8 不是 12）', () => {
  const plan = planSignClaim(SIGN_120);
  const res = summarizeSign(plan, { is_double: true, reward_amount: 8, err_code: 0 });
  assert.equal(res.reward, 8, '入账总数应为 8');
  assert.equal(res.baseReward, 4);
  assert.equal(res.doubleReward, 4, '翻倍增量 = 8 - 4 = 4');
  assert.equal(res.doubleApplied, true);
});

test('翻倍未生效时，只记基础奖', () => {
  const plan = planSignClaim(SIGN_120);
  const res = summarizeSign(plan, { reward_amount: 4, err_code: 0 });
  assert.equal(res.reward, 4);
  assert.equal(res.doubleApplied, false);
  assert.equal(res.doubleReward, 0);
});

test('121 没给金额时回退到 120 的 base', () => {
  const plan = planSignClaim(SIGN_120);
  const res = summarizeSign(plan, { err_code: 0 });
  assert.equal(res.reward, 4, '应回退到 120 的 reward_amount');
});

test('121 完全失败（err_code 非 0）时标记未翻倍，保留 base', () => {
  const plan = planSignClaim(SIGN_120);
  const res = summarizeSign(plan, { err_code: 2, err_msg: '今日已领取' });
  assert.equal(res.doubleApplied, false);
  assert.equal(res.reward, 4);
  assert.equal(res.error, '今日已领取');
});

test('base 为 0 时不会把翻倍增量算成负数', () => {
  const plan = planSignClaim({ reward_amount: 0, err_code: 0,
    double_popup: { show: true, base_amount: 0, double_token: 't' } });
  const res = summarizeSign(plan, { is_double: true, reward_amount: 0, err_code: 0 });
  assert.ok(res.doubleReward >= 0, 'doubleReward 不能为负');
});
