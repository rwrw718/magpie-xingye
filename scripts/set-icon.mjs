// 把一张 PNG 注入 package.json 的 magpie.icon（data URI）。
// 用法：node scripts/set-icon.mjs [icon.png]
// 仓库里不存 PNG 与超长 base64：本地需要图标时跑一次即可。
import fs from 'node:fs';
import path from 'node:path';

const str = 'data:image/png;base64,';
const src = process.argv[2] || 'assets/icon.png';
const pkgPath = path.join(process.cwd(), 'package.json');

if (!fs.existsSync(src)) {
  console.error(`找不到 PNG：${src}\n先放一张 128×128 的图，再运行本脚本。`);
  process.exit(1);
}
const png = fs.readFileSync(src);
if (png.subarray(1, 4).toString() !== 'PNG') {
  console.error('不是 PNG 文件');
  process.exit(1);
}
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
pkg.magpie = pkg.magpie || {};
pkg.magpie.icon = str + png.toString('base64');
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
console.log(`已注入 ${src}（${png.length} 字节 PNG，base64 ${pkg.magpie.icon.length} 字符）`);
