// 一次性迁移：把旧的「插件内置指纹」搬进账号状态（2026-12-17）
//
// 背景：v28 及以前，设备指纹写在 lib/device.local.json（不入库），所有账号共用一套。
// 现在改为「账号级指纹」——每个账号各有一套，存在 $HOME/.cache/magpie/xingye-accounts.json
// 的 `device` 字段里。升级后要跑一次本脚本，把原来的指纹落到每个已登录账号上，
// 否则插件会为账号生成新指纹，服务端会当成「换了台设备」（非致命，但会掉一次登录）。
//
// 用法：
//   node scripts/migrate-device-local.mjs            # 写入所有账号（已有指纹的跳过）
//   node scripts/migrate-device-local.mjs --dry      # 只看会写什么
//   node scripts/migrate-device-local.mjs --force    # 强制用旧指纹覆盖（账号已被自动生成过随机指纹时用）
//
// 安全：只读 lib/device.local.json（已 gitignore）；重复运行是幂等的（已有 device 的账号跳过）。
// 🔴 必须以 Magpie 的 uid 身份运行，否则账号状态文件会变成 root:root、App 读不到：
//      su 10829 -c "HOME=/data/data/ai.magpie.mobile/files/home node scripts/migrate-device-local.mjs"
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeDevice } from '../lib/device.mjs';
import { loadAll, save } from '../lib/state.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOCAL = path.join(HERE, '..', 'lib', 'device.local.json');
const DRY = process.argv.includes('--dry');
const FORCE = process.argv.includes('--force');

if (!fs.existsSync(LOCAL)) {
  console.log('没有 lib/device.local.json，跳过（账号会各自生成指纹）');
  process.exit(0);
}

const raw = JSON.parse(fs.readFileSync(LOCAL, 'utf8'));
const legacy = normalizeDevice({
  oaid: raw.oaid,
  deviceId: raw.deviceId,
  anonUserId: raw.anonUserId,
  smDeviceId: raw.smDeviceId,
  urlSignature: raw.urlSignature,
  timezoneId: raw.timezoneId,
  brand: raw.device?.brand,
  model: raw.device?.model,
  resolution: raw.device?.resolution,
  osVersion: raw.device?.os_version,
  channel: raw.device?.channel,
  msyncDevModel: raw.msyncDevModel,
});

const all = loadAll();
const phones = Object.keys(all);
if (!phones.length) {
  console.log('账号状态里还没有账号，什么都不用做');
  process.exit(0);
}

for (const phone of phones) {
  const st = all[phone] || {};
  if (st.device && !FORCE) {
    console.log(`SKIP  ${phone.slice(0, 3)}****${phone.slice(-4)}  已有账号级指纹（要覆盖用 --force）`);
    continue;
  }
  console.log(`${DRY ? 'DRY  ' : 'WRITE'} ${phone.slice(0, 3)}****${phone.slice(-4)}  ${legacy.brand}/${legacy.model} did尾${String(legacy.deviceId).slice(-4)}${st.device ? '  [覆盖]' : ''}`);
  if (!DRY) save(phone, { device: legacy });
}
console.log(DRY ? '（dry-run，未写入）' : '完成：已为每个账号写入同一套原有指纹');
