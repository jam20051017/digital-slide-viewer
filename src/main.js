'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

const IMG_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif', '.tif', '.tiff'];
const IS_SELFTEST = process.argv.includes('--selftest');

// 关闭硬件加速：老机器 / 远程桌面 / 虚拟机下更稳定，Canvas 2D 走软件渲染足够流畅
app.disableHardwareAcceleration();

let win = null;

function toFileInfo(p) {
  let size = 0, mtime = 0;
  try {
    const st = fs.statSync(p);
    size = st.size;
    mtime = st.mtimeMs;
  } catch (_) { /* ignore */ }
  return { path: p, name: path.basename(p), dir: path.dirname(p), size, mtime };
}

async function listImages(dir) {
  let names = [];
  try {
    names = await fsp.readdir(dir);
  } catch (_) {
    return [];
  }
  const out = [];
  for (const n of names) {
    const ext = path.extname(n).toLowerCase();
    if (!IMG_EXT.includes(ext)) continue;
    const p = path.join(dir, n);
    try {
      const st = await fsp.stat(p);
      if (st.isFile()) out.push({ path: p, name: n, dir, size: st.size, mtime: st.mtimeMs });
    } catch (_) { /* ignore */ }
  }
  out.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
  return out;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1120,
    minHeight: 700,
    backgroundColor: '#12151a',
    title: '数字阅片软件',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false
    }
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'), { query: { testImage: process.env.APP_TEST_IMAGE || '' } });
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; });
}

/* ------------------------------- IPC ---------------------------------- */

ipcMain.handle('dialog:openImages', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '打开图片',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '图像文件', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'tif', 'tiff'] }]
  });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths.map(toFileInfo);
});

ipcMain.handle('dialog:openFolder', async () => {
  const r = await dialog.showOpenDialog(win, { title: '打开文件夹', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  const dir = r.filePaths[0];
  return { dir, files: await listImages(dir) };
});

ipcMain.handle('fs:listImages', async (e, dir) => listImages(dir));

ipcMain.handle('fs:readFile', async (e, p) => {
  try {
    return await fsp.readFile(p);
  } catch (err) {
    return { __error: String(err && err.message || err) };
  }
});

ipcMain.handle('fs:saveFile', async (e, opts) => {
  const r = await dialog.showSaveDialog(win, {
    title: opts.title || '保存',
    defaultPath: opts.defaultName || 'output',
    filters: opts.filters || [{ name: '所有文件', extensions: ['*'] }]
  });
  if (r.canceled || !r.filePath) return null;
  try {
    await fsp.writeFile(r.filePath, typeof opts.data === 'string' ? opts.data : Buffer.from(opts.data));
    return r.filePath;
  } catch (err) {
    return { __error: String(err && err.message || err) };
  }
});

ipcMain.handle('fs:saveFileTo', async (e, p, data) => {
  try {
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, typeof data === 'string' ? data : Buffer.from(data));
    return p;
  } catch (err) {
    return { __error: String(err && err.message || err) };
  }
});

ipcMain.handle('fs:readText', async (e, p) => {
  try { return await fsp.readFile(p, 'utf8'); } catch (_) { return null; }
});

ipcMain.handle('fs:writeText', async (e, p, text) => {
  try { await fsp.writeFile(p, text, 'utf8'); return true; } catch (_) { return false; }
});

ipcMain.handle('fs:exists', async (e, p) => {
  try { await fsp.access(p); return true; } catch (_) { return false; }
});

ipcMain.handle('app:info', () => ({
  versions: process.versions,
  appVersion: app.getVersion(),
  userData: app.getPath('userData'),
  argv: process.argv.slice(1)
}));

ipcMain.handle('shell:showItem', (e, p) => { try { shell.showItemInFolder(p); } catch (_) { /* ignore */ } return true; });

/* ----------------------------- selftest -------------------------------- */

async function runSelftest() {
  const outDir = process.env.APP_SELFTEST_OUT || path.join(app.getPath('temp'), 'dsv_selftest');
  fs.mkdirSync(outDir, { recursive: true });
  const logFile = path.join(outDir, 'selftest.log');
  fs.writeFileSync(logFile, '', 'utf8');
  const log = (s) => { try { fs.appendFileSync(logFile, s + '\n'); } catch (_) { /* ignore */ } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const shot = async (name) => {
    try {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(outDir, name), img.toPNG());
      log('shot ' + name);
    } catch (err) {
      log('shot fail ' + name + ' ' + err.message);
    }
  };
  win.webContents.on('console-message', (e, level, message, line, sourceId) => {
    log('[console:' + level + '] ' + message + ' @' + (sourceId || '').split('/').pop() + ':' + line);
  });
  win.webContents.on('did-fail-load', (e, code, desc) => log('[did-fail-load] ' + code + ' ' + desc));
  win.webContents.on('render-process-gone', (e, d) => log('[render-gone] ' + JSON.stringify(d)));
  const hardTimer = setTimeout(() => { log('HARD TIMEOUT'); app.exit(0); }, 75000);
  try {
    await new Promise((resolve) => {
      if (win.webContents.isLoading()) win.webContents.once('did-finish-load', resolve);
      else resolve();
    });
    log('did-finish-load');
    await sleep(1200);
    const run = async (expr) => {
      try {
        const r = await Promise.race([
          win.webContents.executeJavaScript(expr, true),
          new Promise((res) => setTimeout(() => res('__TIMEOUT__'), 20000))
        ]);
        log('ok ' + expr.slice(0, 40) + ' -> ' + JSON.stringify(r));
        return r;
      } catch (err) {
        log('ERR ' + expr.slice(0, 40) + ' -> ' + (err && err.message));
        return null;
      }
    };
    log('has __test: ' + await run(`typeof window.__test`));
    const steps = (process.env.APP_SELFTEST_STEPS || 'load,rois,analyze,snapshot').split(',');
    if (steps.includes('load')) {
      await run(`window.__test.loadSample()`);
      await sleep(900);
      await shot('01_loaded.png');
    }
    if (steps.includes('rois')) {
      await run(`window.__test.stepROIs()`);
      await sleep(500);
      await shot('02_rois.png');
    }
    if (steps.includes('poly')) {
      await run(`window.__test.stepPolygon()`);
      await sleep(400);
      await shot('03_polygon.png');
    }
    if (steps.includes('analyze')) {
      await run(`window.__test.stepAnalyze()`);
      await sleep(700);
      await shot('04_analysis.png');
    }
    if (steps.includes('exports')) {
      const r = await run(`window.__test.stepExports(${JSON.stringify(outDir)})`);
      log('exports -> ' + JSON.stringify(r));
    }
    if (steps.includes('snapshot')) {
      await run(`window.__test.stepSnapshot(${JSON.stringify(outDir)})`);
      log('snapshot done');
    }
    await sleep(300);
  } catch (err) {
    log('FATAL ' + (err && err.stack || err));
  }
  clearTimeout(hardTimer);
  app.quit();
}

app.whenReady().then(() => {
  createWindow();
  if (IS_SELFTEST) runSelftest();
});

app.on('window-all-closed', () => { app.quit(); });

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

process.on('uncaughtException', (err) => {
  try { fs.appendFileSync(path.join(app.getPath('userData'), 'error.log'), new Date().toISOString() + ' ' + (err && err.stack || err) + '\n'); } catch (_) { /* ignore */ }
});
