/* 构建脚本：把 src/ 打包进 resources/app.asar，并与原版 exe + Electron 20.0.3 运行时组装成可运行目录 */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const SRC = path.join(ROOT, 'src');
const RUNTIME = path.join(ROOT, 'work', 'electron_runtime');
const DIST = path.join(ROOT, 'dist', '数字阅片软件');
const ORIG_EXE = process.env.ORIG_EXE || 'C:/Users/33797/Documents/WXWork/1688854544892837/Cache/File/2026-12/数字阅片软件.exe';
const asar = require(path.join(ROOT, 'work', 'pack', 'node_modules', '@electron', 'asar'));

// 只保留需要的语言包（Electron 会按系统语言加载，缺失时回退 en-US）
const KEEP_LOCALES = new Set(['zh-CN.pak', 'en-US.pak', 'en-GB.pak']);

function rmrf(p) { fs.rmSync(p, { recursive: true, force: true }); }

/* 注意：不要用 fs.cpSync 复制到中文目录 —— Node 22 在 Windows 上会静默失败（目录建了但内容不复制）。
   这里手写递归复制，并对文件数做校验。 */
function copyTree(src, dst, filter) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src)) {
      if (filter && !filter(name, path.join(src, name))) continue;
      copyTree(path.join(src, name), path.join(dst, name), filter);
    }
  } else {
    fs.copyFileSync(src, dst);
  }
}

function countFiles(dir) {
  let n = 0;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    n += fs.statSync(p).isDirectory() ? countFiles(p) : 1;
  }
  return n;
}

(async () => {
  rmrf(DIST);
  fs.mkdirSync(path.join(DIST, 'resources'), { recursive: true });

  // 1) Electron 运行时（不含 electron.exe / resources / version；原版 exe 作外壳）
  let copied = 0;
  for (const name of fs.readdirSync(RUNTIME)) {
    if (name === 'electron.exe' || name === 'resources' || name === 'version') continue;
    const src = path.join(RUNTIME, name);
    const dst = path.join(DIST, name);
    if (name === 'locales') {
      copyTree(src, dst, (f) => KEEP_LOCALES.has(f));
      const n = countFiles(dst);
      if (n !== KEEP_LOCALES.size) throw new Error(`locales 复制不完整: ${n}/${KEEP_LOCALES.size}`);
      copied += n;
    } else {
      copyTree(src, dst);
      copied += fs.statSync(src).isDirectory() ? countFiles(dst) : 1;
    }
  }

  // 2) 原版 exe
  fs.copyFileSync(ORIG_EXE, path.join(DIST, '数字阅片软件.exe'));

  // 3) 业务代码 → app.asar
  await asar.createPackage(SRC, path.join(DIST, 'resources', 'app.asar'));

  // 4) 使用说明（随目录分发）
  const readme = path.join(ROOT, '资料', '使用说明.txt');
  if (fs.existsSync(readme)) fs.copyFileSync(readme, path.join(DIST, '使用说明.txt'));

  const sz = fs.statSync(path.join(DIST, 'resources', 'app.asar')).size;
  console.log('built:', DIST);
  console.log('app.asar:', (sz / 1024).toFixed(1), 'KB');
  console.log('runtime files copied:', copied, '| locales:', fs.readdirSync(path.join(DIST, 'locales')).join(', '));
  console.log('files:', fs.readdirSync(DIST).join(', '));
})().catch((e) => { console.error(e); process.exit(1); });
