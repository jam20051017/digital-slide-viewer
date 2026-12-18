'use strict';

/*
 * 数字阅片软件 v2.0（塞维尔引擎增强版）主进程
 * ------------------------------------------------------------------
 * 逆向拆解结论（详见 RE报告_塞维尔逆向拆解.md）：
 *  - 塞维尔 Saiviewer 3.0.2 的区域计算由独立后端 aipathwell_cal.exe 完成（PyInstaller + FastAPI + OpenVINO 模型），
 *    默认监听 0.0.0.0:27831，接口 /OneSample 等（OpenAPI: /openapi.json）。
 *  - 本应用不再自研任何图像分析算法：主进程拉起塞维尔真实后端，渲染进程按逆向得到的协议
 *    （src/renderer/js/cal.js，对应塞维尔 useRegionMaskDialog.ts buildRequestParams）发送请求，
 *    并把后端返回的结果图与 dict_result 原样展示/导出。
 *  - 普通位图（jpg/png/bmp/webp/gif）后端不接受（Data_Slide_fluo 只支持 openslide/PIL 切片格式），
 *    因此打开位图时用塞维尔后端自带的 libvips 转成金字塔 TIFF（等价于塞维尔打开图片时的 SVS 转换），
 *    并按 mpp 写入 xres/yres，使后端 pix_area 与真实物理面积一致。
 */

const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const IS_SELFTEST = process.argv.includes('--selftest');
const BACKEND_PORT = 27831;
const RASTER_EXT = ['.jpg', '.jpeg', '.png', '.bmp', '.webp', '.gif'];
const SLIDE_EXT = ['.tif', '.tiff', '.svs', '.ndpi', '.scn', '.bif', '.vsi', '.dcm', '.czi', '.isyntax', '.vms', '.qpt', '.mrxs', '.kfb'];
const DEFAULT_MPP = 0.5476;
const TEMP_IMG_DIR = 'C:\\Users\\Public\\Documents\\temp_images';

app.disableHardwareAcceleration();

let win = null;
let backendChild = null;
let backendReady = false;
let backendError = '';
let backendInfo = { activation: null, spawned: false, dir: '', logPath: '', port: BACKEND_PORT };

/* ------------------------------ 路径解析 ------------------------------ */

function resolveBackendDir() {
  const cands = [];
  if (process.env.DSV_BACKEND_DIR) cands.push(process.env.DSV_BACKEND_DIR);
  cands.push(path.join(process.resourcesPath || '', 'backend', 'aipathwell_cal'));
  cands.push(path.join(__dirname, '..', 'work', 'saiviewer_installed', 'static', 'aipathwell_cal'));
  cands.push(path.join(__dirname, '..', '..', 'work', 'saiviewer_installed', 'static', 'aipathwell_cal'));
  for (const c of cands) {
    try {
      if (c && fs.existsSync(path.join(c, 'aipathwell_cal.exe'))) return c;
    } catch (_) { /* ignore */ }
  }
  return cands[0] || '';
}

function vipsBin(name) {
  const dir = path.join(backendInfo.dir || resolveBackendDir(), '_internal', 'vips-dev-8.16', 'bin');
  return path.join(dir, name);
}

function sampleDir() {
  const cands = [
    path.join(process.resourcesPath || '', '..', '资料', '示例图'),
    path.join(__dirname, '..', '..', '资料', '示例图'),
    path.join(__dirname, '..', '..', 'work', 'samples'),
    path.join(__dirname, '..', 'work', 'samples')
  ];
  for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch (_) { /* ignore */ } }
  return '';
}

function userDirs() {
  const base = app.getPath('userData');
  return {
    base,
    slides: path.join(base, 'slides'),
    previews: path.join(base, 'previews'),
    logs: path.join(base, 'logs'),
    history: path.join(base, 'history.json')
  };
}

function ensureDir(p) { try { fs.mkdirSync(p, { recursive: true }); } catch (_) { /* ignore */ } }

/* ------------------------------ 后端 HTTP ------------------------------ */

function httpRequest(method, urlPath, body, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const data = body === undefined || body === null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      host: '127.0.0.1', port: BACKEND_PORT, path: urlPath, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(buf.toString('utf8')); } catch (_) { /* not json */ }
        resolve({ status: res.statusCode, json, text: buf.toString('utf8') });
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => { req.destroy(new Error('timeout after ' + timeoutMs + 'ms')); });
    if (data) req.write(data);
    req.end();
  });
}

async function backendHealthy(timeoutMs = 2000) {
  try {
    const r = await httpRequest('GET', '/health', null, timeoutMs);
    return r.status === 200 && r.json && r.json.status === 'healthy';
  } catch (_) { return false; }
}

async function getActivation() {
  try {
    const r = await httpRequest('GET', '/api/activation/status', null, 8000);
    return r.json || null;
  } catch (_) { return null; }
}

async function activateTrialIfNeeded() {
  let act = await getActivation();
  if (act && act.is_ok) return act;
  try {
    const r = await httpRequest('POST', '/api/activation/trial', undefined, 30000);
    act = r.json || null;
  } catch (e) {
    backendError = '试用激活失败: ' + (e && e.message || e);
  }
  return act || (await getActivation());
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ensureBackend() {
  if (backendReady) return { ready: true, ...backendInfo };
  const dir = resolveBackendDir();
  backendInfo.dir = dir;
  const dirs = userDirs();
  ensureDir(dirs.logs);
  backendInfo.logPath = path.join(dirs.logs, 'backend.log');

  if (!dir || !fs.existsSync(path.join(dir, 'aipathwell_cal.exe'))) {
    backendError = '未找到塞维尔后端 aipathwell_cal.exe（' + dir + '）';
    return { ready: false, error: backendError, ...backendInfo };
  }

  // 已有可用后端（例如上次未退出或开发者手动启动）则直接复用
  if (await backendHealthy()) {
    backendInfo.spawned = false;
    backendReady = true;
    backendInfo.activation = await activateTrialIfNeeded();
    return { ready: true, ...backendInfo };
  }

  let logFd = 'ignore';
  try { logFd = fs.openSync(backendInfo.logPath, 'a'); } catch (_) { /* ignore */ }
  try {
    backendChild = spawn(path.join(dir, 'aipathwell_cal.exe'), [], {
      cwd: dir, windowsHide: true, detached: false,
      stdio: ['ignore', logFd, logFd]
    });
    backendInfo.spawned = true;
  } catch (e) {
    backendError = '启动塞维尔后端失败: ' + (e && e.message || e);
    return { ready: false, error: backendError, ...backendInfo };
  }
  backendChild.on('exit', (code) => {
    backendReady = false;
    backendInfo.exitCode = code;
  });

  // 等待 /health（首次加载 OpenVINO 模型需要数秒）
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    if (await backendHealthy(1500)) break;
    await sleep(400);
  }
  if (!(await backendHealthy(2000))) {
    backendError = '塞维尔后端启动超时（详见 ' + backendInfo.logPath + '）';
    return { ready: false, error: backendError, ...backendInfo };
  }
  backendReady = true;
  backendInfo.activation = await activateTrialIfNeeded();
  return { ready: true, ...backendInfo };
}

function stopBackend() {
  if (backendChild && backendInfo.spawned) {
    const pid = backendChild.pid;
    try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }); } catch (_) { /* ignore */ }
    backendChild = null;
    backendInfo.spawned = false;
  }
}

/* ------------------------------ 图像加载 ------------------------------ */

function md5File(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('md5');
    const s = fs.createReadStream(p);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

function runVips(args, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const exe = vipsBin('vips.exe');
    if (!fs.existsSync(exe)) { resolve({ ok: false, err: 'vips.exe 不存在: ' + exe }); return; }
    const p = spawn(exe, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', (e) => resolve({ ok: false, err: String(e && e.message || e) }));
    p.on('exit', (code) => resolve({ ok: code === 0, code, err }));
    setTimeout(() => { try { p.kill(); } catch (_) { /* ignore */ } }, timeoutMs);
  });
}

function vipsDims(p) {
  return new Promise((resolve) => {
    const exe = vipsBin('vipsheader.exe');
    if (!fs.existsSync(exe)) { resolve(null); return; }
    const out = spawnSync(exe, ['-f', 'width', '-f', 'height', p], { windowsHide: true, timeout: 20000 });
    const lines = String(out.stdout || '').trim().split(/\r?\n/).map((x) => parseInt(x, 10));
    if (lines.length >= 2 && lines[0] > 0 && lines[1] > 0) resolve({ w: lines[0], h: lines[1] });
    else resolve(null);
  });
}

function mimeOf(ext) {
  switch (ext) {
    case '.jpg': case '.jpeg': return 'image/jpeg';
    case '.png': return 'image/png';
    case '.bmp': return 'image/bmp';
    case '.webp': return 'image/webp';
    case '.gif': return 'image/gif';
    default: return 'application/octet-stream';
  }
}

async function loadImage(filePath) {
  const st = await fsp.stat(filePath);
  if (!st.isFile()) return { error: '不是文件: ' + filePath };
  const ext = path.extname(filePath).toLowerCase();
  const dirs = userDirs();
  ensureDir(dirs.slides); ensureDir(dirs.previews);
  const md5 = await md5File(filePath);
  const info = {
    path: filePath, name: path.basename(filePath), ext, size: st.size, md5,
    mpp: DEFAULT_MPP, isSlide: false, calPath: filePath
  };

  if (RASTER_EXT.includes(ext)) {
    // 位图：直接给渲染进程显示；后端用金字塔 TIFF 副本计算（等价塞维尔打开图片时的 SVS 转换）
    const dims = await vipsDims(filePath);
    if (!dims) return { error: '无法读取图像尺寸（vipsheader 失败）: ' + filePath };
    info.width = dims.w; info.height = dims.h;
    const buf = await fsp.readFile(filePath);
    info.displayDataUrl = 'data:' + mimeOf(ext) + ';base64,' + buf.toString('base64');
    info.previewWidth = dims.w; info.previewHeight = dims.h;
    const tif = path.join(dirs.slides, md5 + '.tif');
    if (!fs.existsSync(tif)) {
      const tmp = tif + '.tmp.tif';
      const xres = (1000 / info.mpp).toFixed(4);
      const r = await runVips(['tiffsave', filePath, tmp, '--tile', '--tile-width', '256', '--tile-height', '256',
        '--pyramid', '--compression', 'deflate', '--xres', xres, '--yres', xres]);
      if (!r.ok) return { error: '转换切片失败（vips tiffsave）: ' + (r.err || '').slice(0, 300) };
      try { fs.renameSync(tmp, tif); } catch (_) { /* 并发时忽略 */ }
    }
    info.calPath = tif;
    info.converted = true;
    return info;
  }

  if (SLIDE_EXT.includes(ext)) {
    const dims = await vipsDims(filePath);
    if (!dims) return { error: '无法读取切片尺寸: ' + filePath };
    info.width = dims.w; info.height = dims.h; info.isSlide = true; info.calPath = filePath;
    const prev = path.join(dirs.previews, md5 + '.png');
    if (!fs.existsSync(prev)) {
      const tmp = prev + '.tmp.png';
      const r = await runVips(['thumbnail', filePath, tmp, '2400']);
      if (!r.ok) return { error: '生成切片预览失败: ' + (r.err || '').slice(0, 300) };
      try { fs.renameSync(tmp, prev); } catch (_) { /* ignore */ }
    }
    const pd = await vipsDims(prev);
    const pbuf = await fsp.readFile(prev);
    info.displayDataUrl = 'data:image/png;base64,' + pbuf.toString('base64');
    info.previewWidth = pd ? pd.w : info.width;
    info.previewHeight = pd ? pd.h : info.height;
    return info;
  }

  return { error: '不支持的图像格式: ' + ext };
}

/* ------------------------------ 窗口 ------------------------------ */

function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 940, minWidth: 1180, minHeight: 720,
    backgroundColor: '#10141b', title: '数字阅片软件',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false
    }
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; });
}

/* ------------------------------ IPC ------------------------------ */

ipcMain.handle('image:openDialog', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '打开图像 / 数字切片',
    properties: ['openFile'],
    filters: [
      { name: '图像与切片', extensions: ['jpg', 'jpeg', 'png', 'bmp', 'webp', 'gif', 'tif', 'tiff', 'svs', 'ndpi', 'mrxs', 'scn', 'bif', 'kfb', 'vsi', 'dcm', 'czi'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths[0];
});

ipcMain.handle('image:load', async (e, p) => {
  try { return await loadImage(p); } catch (err) { return { error: String(err && err.message || err) }; }
});

ipcMain.handle('backend:status', async () => {
  if (!backendReady) {
    const ok = await backendHealthy(1500);
    if (ok) { backendReady = true; backendInfo.activation = await getActivation(); }
  }
  return { ready: backendReady, error: backendError, ...backendInfo };
});

ipcMain.handle('backend:ensure', async () => {
  try { return await ensureBackend(); } catch (e) { return { ready: false, error: String(e && e.message || e), ...backendInfo }; }
});

ipcMain.handle('cal:health', async () => {
  try { const r = await httpRequest('GET', '/health', null, 3000); return r.json || { status: 'unknown' }; }
  catch (e) { return { status: 'down', error: String(e && e.message || e) }; }
});

ipcMain.handle('cal:cancel', async () => {
  try { const r = await httpRequest('DELETE', '/cancel', undefined, 5000); return r.json || { ok: r.status === 200 }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('cal:oneSample', async (e, payload) => {
  try {
    const r = await httpRequest('POST', '/OneSample', payload.param, 300000);
    if (r.status !== 200 || !r.json) {
      return { ok: false, status: r.status, error: (r.json && (r.json.detail || r.json.message)) || r.text || ('HTTP ' + r.status) };
    }
    const data = r.json;
    const images = {};
    for (const key of ['ori_img_url', 'result_img_url', 'transparent_result_img_url']) {
      const u = data[key];
      if (!u) continue;
      try {
        const rr = await new Promise((resolve, reject) => {
          http.get({ host: '127.0.0.1', port: BACKEND_PORT, path: u }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ type: res.headers['content-type'] || 'image/png', buf: Buffer.concat(chunks) }));
          }).on('error', reject);
        });
        images[key] = 'data:' + rr.type + ';base64,' + rr.buf.toString('base64');
      } catch (_) { /* 单张结果图失败不影响主结果 */ }
    }
    return { ok: true, status: r.status, data, images };
  } catch (err) {
    return { ok: false, status: 0, error: String(err && err.message || err) };
  }
});

ipcMain.handle('temp:savePng', async (e, name, dataUrl) => {
  try {
    ensureDir(TEMP_IMG_DIR);
    const b64 = String(dataUrl || '').replace(/^data:image\/png;base64,/, '');
    const p = path.join(TEMP_IMG_DIR, name + '.png');
    await fsp.writeFile(p, Buffer.from(b64, 'base64'));
    return p;
  } catch (err) { return { error: String(err && err.message || err) }; }
});

ipcMain.handle('file:saveDialog', async (e, opts) => {
  const r = await dialog.showSaveDialog(win, {
    title: opts.title || '保存',
    defaultPath: opts.defaultName || 'output',
    filters: opts.filters || [{ name: '所有文件', extensions: ['*'] }]
  });
  if (r.canceled || !r.filePath) return null;
  try {
    let buf;
    if (opts.dataUrl) buf = Buffer.from(String(opts.dataUrl).replace(/^data:[^;]+;base64,/, ''), 'base64');
    else if (typeof opts.data === 'string') buf = Buffer.from(opts.data, 'utf8');
    else if (opts.data && opts.data.__b64) buf = Buffer.from(opts.data.__b64, 'base64');
    else buf = Buffer.from(opts.data || '');
    await fsp.writeFile(r.filePath, buf);
    return r.filePath;
  } catch (err) { return { error: String(err && err.message || err) }; }
});

ipcMain.handle('file:saveTo', async (e, p, data) => {
  try {
    await fsp.mkdir(path.dirname(p), { recursive: true });
    let buf;
    if (typeof data === 'string') buf = Buffer.from(data, 'utf8');
    else if (data && data.__b64) buf = Buffer.from(data.__b64, 'base64');
    else buf = Buffer.from(data || '');
    await fsp.writeFile(p, buf);
    return p;
  } catch (err) { return { error: String(err && err.message || err) }; }
});

ipcMain.handle('file:readText', async (e, p) => { try { return await fsp.readFile(p, 'utf8'); } catch (_) { return null; } });
ipcMain.handle('file:writeText', async (e, p, t) => { try { await fsp.writeFile(p, t, 'utf8'); return true; } catch (_) { return false; } });

ipcMain.handle('history:load', async () => {
  try {
    const p = userDirs().history;
    if (!fs.existsSync(p)) return [];
    const j = JSON.parse(await fsp.readFile(p, 'utf8'));
    return Array.isArray(j) ? j : [];
  } catch (_) { return []; }
});

ipcMain.handle('history:save', async (e, data) => {
  try {
    const p = userDirs().history;
    ensureDir(path.dirname(p));
    await fsp.writeFile(p, JSON.stringify(data || []), 'utf8');
    return true;
  } catch (_) { return false; }
});

ipcMain.handle('app:info', () => ({
  versions: process.versions, appVersion: app.getVersion(),
  userData: app.getPath('userData'), backend: { ready: backendReady, ...backendInfo }
}));

ipcMain.handle('app:testEnv', () => ({
  sampleDir: sampleDir(),
  tempDir: TEMP_IMG_DIR,
  selftest: IS_SELFTEST,
  selftestOut: process.env.APP_SELFTEST_OUT || '',
  testImage: process.env.APP_TEST_IMAGE || ''
}));

ipcMain.handle('shell:showItem', (e, p) => { try { shell.showItemInFolder(p); } catch (_) { /* ignore */ } return true; });

/* ------------------------------ 自检 ------------------------------ */

async function runSelftest() {
  const outDir = process.env.APP_SELFTEST_OUT || path.join(app.getPath('temp'), 'dsv_selftest');
  ensureDir(outDir);
  const logFile = path.join(outDir, 'selftest.log');
  fs.writeFileSync(logFile, '', 'utf8');
  const log = (s) => { try { fs.appendFileSync(logFile, s + '\n'); } catch (_) { /* ignore */ } };
  const shot = async (name) => {
    try { const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(outDir, name), img.toPNG()); log('shot ' + name); }
    catch (err) { log('shot fail ' + name + ' ' + err.message); }
  };
  win.webContents.on('console-message', (e, level, message, line, sourceId) => {
    log('[console:' + level + '] ' + message + ' @' + (sourceId || '').split('/').pop() + ':' + line);
  });
  win.webContents.on('did-fail-load', (e, code, desc) => log('[did-fail-load] ' + code + ' ' + desc));
  win.webContents.on('render-process-gone', (e, d) => log('[render-gone] ' + JSON.stringify(d)));
  const hardTimer = setTimeout(() => { log('HARD TIMEOUT'); app.exit(0); }, 180000);
  try {
    await new Promise((resolve) => {
      if (win.webContents.isLoading()) win.webContents.once('did-finish-load', resolve);
      else resolve();
    });
    log('did-finish-load');
    const boot = await ensureBackend();
    log('backend: ' + JSON.stringify({ ready: boot.ready, error: boot.error, spawned: boot.spawned, activation: boot.activation && { is_ok: boot.activation.is_ok, is_trial: boot.activation.is_trial, expiry: boot.activation.expiry_date, level: boot.activation.level } }));
    await sleep(800);
    const run = async (expr, timeoutMs = 60000) => {
      try {
        const r = await Promise.race([
          win.webContents.executeJavaScript(expr, true),
          new Promise((res) => setTimeout(() => res('__TIMEOUT__'), timeoutMs))
        ]);
        log('ok ' + expr.slice(0, 60) + ' -> ' + JSON.stringify(r));
        return r;
      } catch (err) {
        log('ERR ' + expr.slice(0, 60) + ' -> ' + (err && err.message));
        return null;
      }
    };
    log('has __test: ' + await run('typeof window.__test'));
    const steps = (process.env.APP_SELFTEST_STEPS || 'load,box,calc,poly,calc2,exports,snapshot').split(',');
    if (steps.includes('load')) {
      await run('window.__test.loadSample()');
      await sleep(900);
      await shot('01_loaded.png');
    }
    if (steps.includes('box')) {
      await run('window.__test.stepBox()');
      await sleep(400);
      await shot('02_box.png');
    }
    if (steps.includes('calc')) {
      await run('window.__test.stepCalc()');
      await sleep(700);
      await shot('03_result_rect.png');
    }
    if (steps.includes('poly')) {
      await run('window.__test.stepPolygon()');
      await sleep(400);
      await shot('04_polygon.png');
    }
    if (steps.includes('calc2')) {
      await run('window.__test.stepCalcPolygon()');
      await sleep(700);
      await shot('05_result_polygon.png');
    }
    if (steps.includes('exports')) {
      const r = await run('window.__test.stepExports(' + JSON.stringify(outDir) + ')');
      log('exports -> ' + JSON.stringify(r));
    }
    if (steps.includes('snapshot')) {
      await run('window.__test.stepSnapshot(' + JSON.stringify(outDir) + ')');
      log('snapshot done');
    }
    await sleep(300);
  } catch (err) {
    log('FATAL ' + (err && err.stack || err));
  }
  clearTimeout(hardTimer);
  app.quit();
}

app.whenReady().then(async () => {
  createWindow();
  ensureBackend().catch(() => { /* status 通过 IPC 暴露 */ });
  if (IS_SELFTEST) runSelftest();
});

app.on('window-all-closed', () => { app.quit(); });
app.on('before-quit', () => { stopBackend(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

process.on('uncaughtException', (err) => {
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    ensureDir(dir);
    fs.appendFileSync(path.join(dir, 'error.log'), new Date().toISOString() + ' ' + (err && err.stack || err) + '\n');
  } catch (_) { /* ignore */ }
});
