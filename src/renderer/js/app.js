/* 数字阅片软件（增强版）— 主逻辑 */
(function () {
  'use strict';
  const $ = U.$, $$ = U.$$;
  const S = window.RoiStore, R = window.RoiRender, G = window.G;

  /* ============================ 视图工厂 ============================ */
  window.makeView = function (v) {
    const rot = v.rot || 0;
    const c = Math.cos(rot), s = Math.sin(rot);
    const view = {
      W: v.W, H: v.H, scale: v.scale, tx: v.tx, ty: v.ty, rot: rot, ui: v.ui || 1,
      toScreen(x, y) { return [view.tx + view.scale * (x * c - y * s), view.ty + view.scale * (x * s + y * c)]; },
      toImage(sx, sy) { const dx = sx - view.tx, dy = sy - view.ty; return [(dx * c + dy * s) / view.scale, (-dx * s + dy * c) / view.scale]; }
    };
    return view;
  };

  /* ============================ 状态 ============================ */
  const DEF = {
    mpp: 0.5, unit: 'um',
    showScaleBar: true, scalePos: 'br', scaleColor: 'auto', scaleSize: 'm',
    showRois: true, showLabels: true, showNav: true,
    brightness: 100, contrast: 100,
    fixedRectW: 200, fixedRectH: 200, fixedCircleD: 200,
    maskOpacity: 62,
    anBlank: 238, anT1: 0.22, anT2: 0.45
  };
  const state = {
    files: [],
    curIdx: -1,
    img: null,
    view: { W: 0, H: 0, scale: 1, tx: 0, ty: 0, rot: 0 },
    dpr: window.devicePixelRatio || 1,
    tool: 'select',
    pending: null,
    drag: null,
    hoverHandle: null,
    ghost: null,
    spaceDown: false,
    cursorImg: null,
    clipboard: null,
    settings: Object.assign({}, DEF),
    history: [],
    selectedHistId: null,
    maskVisible: true,
    navThumb: null,
    saveTimer: null,
    renderQueued: false,
    fitScale: 1
  };

  /* 元素引用 */
  const el = {};
  function cacheEls() {
    ['topbar', 'baseCanvas', 'overlayCanvas', 'stageWrap', 'toolPalette', 'navBox', 'navCanvas', 'navLabel', 'emptyHint', 'toast',
      'zoomInput', 'rotateSlider', 'rotateVal', 'imgIdx', 'fileList', 'filesDir', 'roiList', 'roiBadge', 'histList', 'histBadge',
      'toolName', 'toolOptions', 'propEmpty', 'propBody', 'propState', 'propName', 'propColors', 'chkArea', 'chkPerim', 'chkVisible',
      'propInfo', 'btnZoomRoi', 'btnDupRoi', 'btnExportRoiImg', 'btnDelHole', 'btnDelRoi',
      'anBlank', 'anT1', 'anT2', 'anMpp', 'btnAnalyze', 'btnSaveResult', 'chkShowMask', 'maskOpacity', 'resultBox',
      'unitSel', 'scalePos', 'scaleColor', 'scaleSize', 'chkScaleBar', 'chkRois', 'chkLabels', 'chkNav', 'briSlider', 'briVal', 'conSlider', 'conVal',
      'stFile', 'stDim', 'stZoom', 'stPos', 'stCal', 'stHint',
      'snapModal', 'snapAnnot', 'snapMask', 'snapScale', 'snapScalePos', 'snapLabel', 'snapLabelPos', 'snapRes', 'snapCustomWrap', 'snapCustomW', 'snapFmt', 'snapInfo',
      'helpModal'
    ].forEach((id) => { el[id] = document.getElementById(id); });
    el.baseCtx = el.baseCanvas.getContext('2d');
    el.overCtx = el.overlayCanvas.getContext('2d');
    el.navCtx = el.navCanvas.getContext('2d');
  }

  /* ============================ 设置持久化 ============================ */
  function loadSettings() {
    try {
      const s = JSON.parse(localStorage.getItem('dsv.settings') || 'null');
      if (s) Object.assign(state.settings, s);
      const h = JSON.parse(localStorage.getItem('dsv.history') || 'null');
      if (Array.isArray(h)) state.history = h;
    } catch (_) { /* ignore */ }
  }
  const persistSettings = U.debounce(() => {
    try { localStorage.setItem('dsv.settings', JSON.stringify(state.settings)); } catch (_) { /* ignore */ }
  }, 200);
  const persistHistory = () => {
    try { localStorage.setItem('dsv.history', JSON.stringify(state.history)); } catch (_) { /* ignore */ }
  };

  /* ============================ 视图操作 ============================ */
  function getView() {
    const v = state.view;
    return window.makeView({ W: v.W, H: v.H, scale: v.scale, tx: v.tx, ty: v.ty, rot: v.rot, ui: 1 });
  }

  function sizeStage() {
    const r = el.stageWrap.getBoundingClientRect();
    const W = Math.max(50, Math.round(r.width)), H = Math.max(50, Math.round(r.height));
    const dpr = window.devicePixelRatio || 1;
    state.dpr = dpr;
    const oldW = state.view.W, oldH = state.view.H;
    let centerImg = null;
    if (state.img && oldW && oldH) {
      const ov = getView();
      centerImg = ov.toImage(oldW / 2, oldH / 2);
    }
    state.view.W = W; state.view.H = H;
    for (const c of [el.baseCanvas, el.overlayCanvas]) {
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
    }
    if (centerImg) {
      const v = state.view, c = Math.cos(v.rot), s = Math.sin(v.rot);
      v.tx = W / 2 - v.scale * (centerImg[0] * c - centerImg[1] * s);
      v.ty = H / 2 - v.scale * (centerImg[0] * s + centerImg[1] * c);
    }
    requestRender();
  }

  function computeFitScale() {
    const img = state.img, v = state.view;
    if (!img) return 1;
    const c = Math.cos(v.rot), s = Math.sin(v.rot);
    const pts = [[0, 0], [img.w, 0], [img.w, img.h], [0, img.h]].map((p) => [p[0] * c - p[1] * s, p[0] * s + p[1] * c]);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    const bw = Math.max(1, x1 - x0), bh = Math.max(1, y1 - y0);
    return Math.min((v.W - 36) / bw, (v.H - 36) / bh);
  }

  function fitView() {
    const img = state.img, v = state.view;
    if (!img) return;
    v.rot = 0;
    v.scale = computeFitScale();
    state.fitScale = v.scale;
    const c = Math.cos(v.rot), s = Math.sin(v.rot);
    const cx = img.w / 2, cy = img.h / 2;
    v.tx = v.W / 2 - v.scale * (cx * c - cy * s);
    v.ty = v.H / 2 - v.scale * (cx * s + cy * c);
    syncViewUI();
    requestRender();
  }

  function minScale() { return Math.max(0.005, (state.fitScale || 0.1) * 0.1); }
  function maxScale() { return 40; }

  function zoomAt(sx, sy, newScale) {
    const v = state.view;
    const ov = getView();
    const p = ov.toImage(sx, sy);
    newScale = U.clamp(newScale, minScale(), maxScale());
    const c = Math.cos(v.rot), s = Math.sin(v.rot);
    v.scale = newScale;
    v.tx = sx - newScale * (p[0] * c - p[1] * s);
    v.ty = sy - newScale * (p[0] * s + p[1] * c);
    syncViewUI();
    requestRender();
  }

  function zoomBy(f, sx, sy) {
    if (sx === undefined) { sx = state.view.W / 2; sy = state.view.H / 2; }
    zoomAt(sx, sy, state.view.scale * f);
  }

  function setRotation(deg) {
    const v = state.view, img = state.img;
    if (!img) { v.rot = (deg || 0) * Math.PI / 180; return; }
    const ov = getView();
    const center = ov.toImage(v.W / 2, v.H / 2);
    v.rot = (deg || 0) * Math.PI / 180;
    const c = Math.cos(v.rot), s = Math.sin(v.rot);
    v.tx = v.W / 2 - v.scale * (center[0] * c - center[1] * s);
    v.ty = v.H / 2 - v.scale * (center[0] * s + center[1] * c);
    syncViewUI();
    requestRender();
  }

  function zoomToBBox(bbox, frac) {
    const v = state.view, img = state.img;
    if (!img) return;
    const f = frac || 0.84;
    const bw = Math.max(4, bbox[2] - bbox[0]), bh = Math.max(4, bbox[3] - bbox[1]);
    const target = Math.min((v.W * f) / bw, (v.H * f) / bh);
    const scale = U.clamp(target, minScale(), maxScale());
    const cx = (bbox[0] + bbox[2]) / 2, cy = (bbox[1] + bbox[3]) / 2;
    const c = Math.cos(v.rot), s = Math.sin(v.rot);
    v.scale = scale;
    v.tx = v.W / 2 - scale * (cx * c - cy * s);
    v.ty = v.H / 2 - scale * (cx * s + cy * c);
    syncViewUI();
    requestRender();
  }

  function syncViewUI() {
    const v = state.view;
    const pct = Math.round(v.scale * 100);
    if (document.activeElement !== el.zoomInput) el.zoomInput.value = String(pct);
    const deg = Math.round(((v.rot * 180 / Math.PI) % 360 + 360) % 360);
    el.rotateSlider.value = String(deg);
    el.rotateVal.textContent = deg + '°';
    el.stZoom.textContent = '缩放 ' + pct + '%';
  }

  /* ============================ 渲染 ============================ */
  function requestRender() {
    if (state.renderQueued) return;
    state.renderQueued = true;
    requestAnimationFrame(() => {
      state.renderQueued = false;
      draw();
    });
  }

  function currentMask() {
    const roi = S.selected();
    if (!roi || !roi._mask || !state.maskVisible) return null;
    const m = roi._mask;
    return { canvas: m.canvas, bbox: m.bbox, alpha: state.settings.maskOpacity / 100 };
  }

  function draw() {
    const dpr = state.dpr, v = state.view, img = state.img, st = state.settings;
    const bc = el.baseCtx, oc = el.overCtx;
    bc.setTransform(dpr, 0, 0, dpr, 0, 0);
    oc.setTransform(dpr, 0, 0, dpr, 0, 0);
    bc.fillStyle = '#0c0e12';
    bc.fillRect(0, 0, v.W, v.H);
    oc.clearRect(0, 0, v.W, v.H);
    if (!img) { el.stZoom.textContent = '–'; return; }

    // 底图
    bc.save();
    bc.translate(v.tx, v.ty);
    bc.rotate(v.rot);
    bc.scale(v.scale, v.scale);
    bc.imageSmoothingEnabled = true;
    bc.imageSmoothingQuality = 'high';
    const flt = [];
    if (st.brightness !== 100) flt.push('brightness(' + st.brightness + '%)');
    if (st.contrast !== 100) flt.push('contrast(' + st.contrast + '%)');
    bc.filter = flt.length ? flt.join(' ') : 'none';
    bc.drawImage(img.source, 0, 0, img.w, img.h);
    bc.restore();
    bc.filter = 'none';

    // 叠加层
    const ov = getView();
    const mask = currentMask();
    if (mask) R.drawMask(oc, ov, mask);

    if (st.showRois) {
      for (const r of S.rois) {
        if (!r.visible) continue;
        R.drawRoi(oc, ov, r, { selectedId: S.selectedId, mpp: st.mpp, unit: st.unit, showLabels: st.showLabels });
      }
      const sel = S.selected();
      if (sel && sel.visible && !state.pending && (state.tool === 'select')) {
        const handles = R.getHandles(sel, ov);
        R.drawHandles(oc, ov, sel, handles, state.hoverHandle);
      }
    }
    R.drawGhost(oc, ov, state.ghost);
    R.drawPending(oc, ov, state.pending, { mpp: st.mpp, unit: st.unit });
    R.drawScaleBar(oc, ov, {
      showScaleBar: st.showScaleBar, mpp: st.mpp, scalePos: st.scalePos, scaleColor: st.scaleColor, scaleSize: st.scaleSize
    });
    drawNavigator();
  }

  /* ---------- 导航器 ---------- */
  function buildNavThumb() {
    const img = state.img;
    state.navThumb = null;
    if (!img) return;
    const maxW = 200, maxH = 150;
    const k = Math.min(maxW / img.w, maxH / img.h);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.w * k));
    c.height = Math.max(1, Math.round(img.h * k));
    const cx = c.getContext('2d');
    cx.imageSmoothingQuality = 'high';
    try { cx.drawImage(img.source, 0, 0, c.width, c.height); } catch (_) { /* ignore */ }
    state.navThumb = c;
  }

  function navRect() {
    const th = state.navThumb;
    if (!th) return null;
    const cw = el.navCanvas.width, ch = el.navCanvas.height;
    const k = Math.min(cw / th.width, ch / th.height);
    const w = th.width * k, h = th.height * k;
    return { x: (cw - w) / 2, y: (ch - h) / 2, w: w, h: h, k: k };
  }

  function drawNavigator() {
    const box = el.navBox;
    if (!state.img || !state.settings.showNav) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    const nc = el.navCtx, th = state.navThumb, nr = navRect();
    const cw = el.navCanvas.width, ch = el.navCanvas.height;
    nc.clearRect(0, 0, cw, ch);
    nc.fillStyle = '#0b0d11';
    nc.fillRect(0, 0, cw, ch);
    if (!th || !nr) return;
    nc.imageSmoothingQuality = 'high';
    nc.drawImage(th, nr.x, nr.y, nr.w, nr.h);
    // 视口多边形
    const ov = getView(), v = state.view;
    const corners = [[0, 0], [v.W, 0], [v.W, v.H], [0, v.H]].map((p) => ov.toImage(p[0], p[1]));
    nc.beginPath();
    corners.forEach((p, i) => {
      const x = nr.x + p[0] * nr.k, y = nr.y + p[1] * nr.k;
      if (i === 0) nc.moveTo(x, y); else nc.lineTo(x, y);
    });
    nc.closePath();
    nc.fillStyle = 'rgba(76,141,255,0.18)';
    nc.fill();
    nc.strokeStyle = '#6ea8ff';
    nc.lineWidth = 1.5;
    nc.stroke();
  }

  function navNavigate(e) {
    const nr = navRect();
    if (!nr || !state.img) return;
    const r = el.navCanvas.getBoundingClientRect();
    const x = (e.clientX - r.left) * (el.navCanvas.width / r.width);
    const y = (e.clientY - r.top) * (el.navCanvas.height / r.height);
    const ix = (x - nr.x) / nr.k, iy = (y - nr.y) / nr.k;
    const v = state.view, c = Math.cos(v.rot), s = Math.sin(v.rot);
    v.tx = v.W / 2 - v.scale * (ix * c - iy * s);
    v.ty = v.H / 2 - v.scale * (ix * s + iy * c);
    requestRender();
  }

  /* ============================ 图片加载 ============================ */
  const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', bmp: 'image/bmp', gif: 'image/gif' };
  const MAX_PIXELS = 50e6;

  function extOf(name) {
    const m = /\.([a-z0-9]+)$/i.exec(name || '');
    return m ? m[1].toLowerCase() : '';
  }

  async function decodeImage(u8, info) {
    const ext = extOf(info.name);
    if (ext === 'tif' || ext === 'tiff') {
      if (!window.UTIF) throw new Error('TIFF 解码组件缺失');
      const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
      const ifds = UTIF.decode(ab);
      if (!ifds || !ifds.length) throw new Error('TIFF 解析失败');
      const ifd = ifds[0];
      UTIF.decodeImage(ab, ifd, ifds);
      const rgba = UTIF.toRGBA8(ifd);
      const w = ifd.width, h = ifd.height;
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const cx = c.getContext('2d');
      cx.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
      return { source: c, w: w, h: h };
    }
    const blob = new Blob([u8], { type: MIME[ext] || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    try {
      const im = new Image();
      im.src = url;
      if (im.decode) await im.decode(); else await new Promise((res, rej) => { im.onload = res; im.onerror = rej; });
      const w = im.naturalWidth, h = im.naturalHeight;
      return { source: im, w: w, h: h };
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  }

  function extractPixels(src) {
    try {
      const c = document.createElement('canvas');
      c.width = src.w; c.height = src.h;
      const cx = c.getContext('2d', { willReadFrequently: true });
      cx.drawImage(src.source, 0, 0, src.w, src.h);
      const id = cx.getImageData(0, 0, src.w, src.h);
      return { data: id.data, width: src.w, height: src.h };
    } catch (err) {
      return null;
    }
  }

  async function openFileAt(idx, opts) {
    opts = opts || {};
    if (idx < 0 || idx >= state.files.length) return;
    const info = state.files[idx];
    state.curIdx = idx;
    renderFileList();
    try {
      const buf = await window.api.readFile(info.path);
      if (buf && buf.__error) { U.toast('读取失败：' + buf.__error, true); return; }
      const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
      const dec = await decodeImage(u8, info);
      state.img = {
        path: info.path, name: info.name, w: dec.w, h: dec.h, source: dec.source,
        size: info.size, pixels: null
      };
      if (dec.w * dec.h <= MAX_PIXELS) state.img.pixels = extractPixels(state.img);
      else state.img.pixels = null;

      // 读取标注
      let rois = [];
      const txt = await window.api.readText(info.path + '.rois.json');
      if (txt) {
        try {
          const obj = JSON.parse(txt);
          rois = Array.isArray(obj) ? obj : (obj.rois || []);
        } catch (_) { rois = []; }
      }
      S.load(rois);
      state.pending = null; state.drag = null; state.hoverHandle = null; state.ghost = null; state.maskVisible = true;

      el.emptyHint.classList.add('hidden');
      buildNavThumb();
      fitView();
      refreshAll();
      updateFileUI();
      if (!opts.silent) U.toast('已打开 ' + info.name + (state.img.pixels ? '' : '（图像过大，未缓存像素，无法定量分析）'));
    } catch (err) {
      U.toast('打开失败：' + (err && err.message || err), true);
    }
  }

  /* ============================ 标注保存 ============================ */
  const scheduleSave = U.debounce(async () => {
    if (state.suppressSave) return; // 自检模式下不落盘
    const img = state.img;
    if (!img) return;
    const payload = JSON.stringify({ version: 1, image: img.name, mpp: state.settings.mpp, rois: S.serialize() });
    const ok = await window.api.writeText(img.path + '.rois.json', payload);
    if (!ok) U.toast('标注自动保存失败（目录不可写？）', true);
  }, 500);

  /* ============================ 绘制交互 ============================ */
  function stagePoint(e) {
    const r = el.overlayCanvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  function hitHandle(sx, sy) {
    const sel = S.selected();
    if (!sel || !sel.visible) return null;
    const ov = getView();
    const handles = R.getHandles(sel, ov);
    const tol = 8;
    let best = null, bd = Infinity;
    for (const h of handles) {
      const d = Math.hypot(h.sx - sx, h.sy - sy);
      const lim = h.kind === 'rot' ? tol + 1 : (h.kind === 'mid' ? tol - 1 : tol);
      if (d <= lim && d < bd) { bd = d; best = h; }
    }
    return best;
  }

  function hitRoi(imgPt, tolImg) {
    for (let i = S.rois.length - 1; i >= 0; i--) {
      const r = S.rois[i];
      if (G.roiHit(r, imgPt, tolImg)) return r;
    }
    return null;
  }

  function fixedSize() {
    const st = state.settings;
    return { w: Math.max(4, Number(st.fixedRectW) || 200), h: Math.max(4, Number(st.fixedRectH) || 200), d: Math.max(4, Number(st.fixedCircleD) || 200) };
  }

  function createAt(pt) {
    const t = state.tool;
    if (t === 'fixedRect') {
      const s = fixedSize();
      return S.createRect(pt[0] - s.w / 2, pt[1] - s.h / 2, pt[0] + s.w / 2, pt[1] + s.h / 2, 'rect');
    }
    if (t === 'fixedCircle') {
      const s = fixedSize();
      return S.createEllipse(pt[0] - s.d / 2, pt[1] - s.d / 2, pt[0] + s.d / 2, pt[1] + s.d / 2);
    }
    return null;
  }

  function onPointerDown(e) {
    if (!state.img) return;
    el.overlayCanvas.setPointerCapture(e.pointerId);
    const sp = stagePoint(e);
    const ov = getView();
    const ip = ov.toImage(sp[0], sp[1]);
    const tolImg = 6 / ov.scale;

    // 平移
    if (e.button === 1 || state.spaceDown || state.tool === 'pan') {
      state.drag = { mode: 'pan', sx: sp[0], sy: sp[1], tx0: state.view.tx, ty0: state.view.ty };
      el.overlayCanvas.style.cursor = 'grabbing';
      return;
    }
    if (e.button === 2) return;

    const t = state.tool;
    if (t === 'select') {
      const h = hitHandle(sp[0], sp[1]);
      if (h) {
        const sel = S.selected();
        S.pushUndo();
        const d = { mode: 'handle', handle: h, roiId: sel.id, orig: U.deepCopy(sel), startImg: ip };
        if (h.kind === 'mid') {
          // 在多边形边上插入新顶点
          const a = sel.points[h.idx], b = sel.points[(h.idx + 1) % sel.points.length];
          sel.points.splice(h.idx + 1, 0, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
          d.handle = { kind: 'vert', idx: h.idx + 1 };
        }
        state.drag = d;
        return;
      }
      const hit = hitRoi(ip, tolImg);
      if (hit) {
        if (S.selectedId !== hit.id) { S.selectedId = hit.id; S.emit(); }
        if (!hit.locked) {
          S.pushUndo();
          state.drag = { mode: 'move', roiId: hit.id, orig: U.deepCopy(hit), startImg: ip };
        }
      } else {
        if (S.selectedId) { S.selectedId = null; S.emit(); }
        state.drag = { mode: 'pan', sx: sp[0], sy: sp[1], tx0: state.view.tx, ty0: state.view.ty };
        el.overlayCanvas.style.cursor = 'grabbing';
      }
      return;
    }

    if (t === 'fixedRect' || t === 'fixedCircle') {
      const roi = createAt(ip);
      if (roi) { S.add(roi); }
      return;
    }

    if (t === 'rect' || t === 'ellipse' || t === 'line' || t === 'arrow' || t === 'measure') {
      state.pending = { kind: t, pts: [ip], cursor: ip, color: '#4c8dff' };
      requestRender();
      return;
    }

    if (t === 'polygon' || t === 'hole') {
      if (!state.pending) {
        if (t === 'hole' && !S.selected()) { U.toast('请先选中一个分析框，再用抠除工具在框内绘制排除区域', true); return; }
        state.pending = { kind: t, pts: [ip], cursor: ip, color: t === 'hole' ? '#ff5c61' : '#4c8dff' };
      } else {
        const last = state.pending.pts[state.pending.pts.length - 1];
        if (G.dist(last, ip) * ov.scale > 3) state.pending.pts.push(ip);
        // 点回起点附近 → 闭合
        if (state.pending.pts.length >= 4) {
          const first = state.pending.pts[0];
          if (G.dist(first, ip) * ov.scale < 9) closePending();
        }
      }
      requestRender();
      return;
    }

    if (t === 'freehand') {
      state.pending = { kind: 'freehand', pts: [ip], cursor: ip, color: '#4c8dff' };
      requestRender();
      return;
    }
  }

  function onPointerMove(e) {
    const sp = stagePoint(e);
    const ov = getView();
    const ip = ov.toImage(sp[0], sp[1]);
    state.cursorImg = ip;
    updatePosStatus(ip);

    const d = state.drag;
    if (d) {
      if (d.mode === 'pan') {
        state.view.tx = d.tx0 + (sp[0] - d.sx);
        state.view.ty = d.ty0 + (sp[1] - d.sy);
        requestRender();
        return;
      }
      const roi = S.find(d.roiId);
      if (!roi) { state.drag = null; return; }
      if (d.mode === 'move') {
        const dx = ip[0] - d.startImg[0], dy = ip[1] - d.startImg[1];
        if (G.isBox(roi)) { roi.cx = d.orig.cx + dx; roi.cy = d.orig.cy + dy; }
        else { roi.points = d.orig.points.map((p) => [p[0] + dx, p[1] + dy]); }
        if (d.orig.holes && d.orig.holes.length) roi.holes = d.orig.holes.map((h) => h.map((p) => [p[0] + dx, p[1] + dy]));
      } else if (d.mode === 'handle') {
        applyHandleDrag(roi, d, ip);
      }
      updatePropInfo(roi);
      requestRender();
      return;
    }

    if (state.pending) {
      const p = state.pending;
      p.cursor = ip;
      if (p.kind === 'freehand') {
        const last = p.pts[p.pts.length - 1];
        if (G.dist(last, ip) * ov.scale > 2.2) p.pts.push(ip);
      }
      requestRender();
      return;
    }

    // hover 状态
    if (state.tool === 'fixedRect' || state.tool === 'fixedCircle') {
      const s = fixedSize();
      state.ghost = { kind: state.tool, cx: ip[0], cy: ip[1], w: state.tool === 'fixedCircle' ? s.d : s.w, h: state.tool === 'fixedCircle' ? s.d : s.h };
      requestRender();
    } else if (state.ghost) {
      state.ghost = null; requestRender();
    }

    if (state.tool === 'select') {
      const h = hitHandle(sp[0], sp[1]);
      state.hoverHandle = h || null;
      if (h) {
        const cur = h.kind === 'rot' ? 'grab' : (h.kind === 'box' ? boxCursor(h.ax, h.ay, (S.selected().rot || 0) + state.view.rot) : (h.kind === 'mid' ? 'copy' : 'pointer'));
        el.overlayCanvas.style.cursor = cur;
      } else {
        const hit = hitRoi(ip, 6 / ov.scale);
        el.overlayCanvas.style.cursor = hit ? 'move' : (state.spaceDown ? 'grab' : 'default');
      }
      requestRender();
    }
  }

  function boxCursor(ax, ay, ang) {
    // 根据旋转后的方向选择缩放光标
    const base = [];
    if (ax === 0) base.push(ay < 0 ? 0 : 2); else if (ay === 0) base.push(ax > 0 ? 1 : 3); else base.push(ax > 0 ? (ay > 0 ? 2 : 1) : (ay > 0 ? 3 : 0));
    const idx = (base[0] + Math.round((ang / (Math.PI / 4)))) % 4;
    return ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize'][((idx % 4) + 4) % 4];
  }

  function applyHandleDrag(roi, d, ip) {
    const h = d.handle, o = d.orig;
    if (h.kind === 'box') {
      const rot = o.rot || 0, c = Math.cos(rot), s = Math.sin(rot);
      const fx = o.cx - h.ax * o.w / 2, fy = o.cy - h.ay * o.h / 2;     // 对侧锚点
      const F = G.rotPoint(fx, fy, o.cx, o.cy, rot);
      // 光标在矩形局部坐标系中相对锚点的偏移
      const dx = ip[0] - F[0], dy = ip[1] - F[1];
      const lx = dx * c + dy * s, ly = -dx * s + dy * c;
      const w = h.ax !== 0 ? Math.max(4, Math.abs(lx)) : o.w;
      const hh = h.ay !== 0 ? Math.max(4, Math.abs(ly)) : o.h;
      // 新中心 = F + R(rot) * (ax*w/2, ay*hh/2)
      const ox = h.ax * w / 2, oy = h.ay * hh / 2;
      roi.w = w; roi.h = hh;
      roi.cx = F[0] + ox * c - oy * s;
      roi.cy = F[1] + ox * s + oy * c;
    } else if (h.kind === 'vert') {
      if (roi.points && roi.points[h.idx]) roi.points[h.idx] = [ip[0], ip[1]];
    } else if (h.kind === 'end') {
      roi.points[h.idx] = [ip[0], ip[1]];
    } else if (h.kind === 'rot') {
      const ctr = G.roiCenter(o);
      const a0 = Math.atan2(d.startImg[1] - ctr[1], d.startImg[0] - ctr[0]);
      const a1 = Math.atan2(ip[1] - ctr[1], ip[0] - ctr[0]);
      const delta = a1 - a0;
      if (G.isBox(roi)) { roi.rot = (o.rot || 0) + delta; }
      else if (roi.points) { roi.points = G.rotatePoints(o.points, ctr[0], ctr[1], delta); }
    }
  }

  function onPointerUp(e) {
    const d = state.drag;
    if (d) {
      state.drag = null;
      el.overlayCanvas.style.cursor = state.spaceDown ? 'grab' : 'default';
      if (d.mode !== 'pan') { S.emit(); }
      return;
    }
    const p = state.pending;
    if (!p) return;
    const ov = getView();
    const k = p.kind;
    if (k === 'rect' || k === 'ellipse') {
      const a = p.pts[0], b = p.cursor;
      state.pending = null;
      if (G.dist(a, b) * ov.scale > 5) {
        const roi = k === 'rect' ? S.createRect(a[0], a[1], b[0], b[1]) : S.createEllipse(a[0], a[1], b[0], b[1]);
        S.add(roi);
        setTool('select');
      }
      requestRender();
    } else if (k === 'line' || k === 'arrow' || k === 'measure') {
      const a = p.pts[0], b = p.cursor;
      state.pending = null;
      if (G.dist(a, b) * ov.scale > 5) {
        S.add(S.createLine(k, a, b));
        setTool('select');
      }
      requestRender();
    } else if (k === 'freehand') {
      state.pending = null;
      let pts = p.pts.slice();
      if (pts.length >= 3) {
        pts = G.rdp(pts, 1.2 / ov.scale);
        if (pts.length >= 3) {
          S.add(S.createPolygon(pts, 'freehand'));
          setTool('select');
        }
      }
      requestRender();
    }
  }

  function closePending() {
    const p = state.pending;
    if (!p) return;
    const ov = getView();
    if (p.kind === 'polygon') {
      const pts = p.pts.slice();
      if (pts.length >= 3) {
        state.pending = null;
        S.add(S.createPolygon(pts, 'polygon'));
        setTool('select');
      } else { U.toast('多边形至少需要 3 个顶点', true); }
    } else if (p.kind === 'hole') {
      const pts = p.pts.slice();
      const sel = S.selected();
      state.pending = null;
      if (pts.length >= 3 && sel) {
        S.pushUndo();
        sel.holes = sel.holes || [];
        sel.holes.push(pts);
        sel.analysis = null; sel._mask = null; sel.analyzed = false;
        S.emit();
        U.toast('已添加抠除区');
      }
    }
    requestRender();
  }

  function onDblClick(e) {
    const sp = stagePoint(e);
    const ov = getView();
    const ip = ov.toImage(sp[0], sp[1]);
    if (state.pending && (state.pending.kind === 'polygon' || state.pending.kind === 'hole')) {
      // 双击会额外带入两个相近点，去掉尾部重复点
      const pts = state.pending.pts;
      while (pts.length > 1 && G.dist(pts[pts.length - 1], pts[pts.length - 2]) * ov.scale < 6) pts.pop();
      if (pts.length >= 3) closePending();
      return;
    }
    if (state.tool === 'select') {
      const hit = hitRoi(ip, 6 / ov.scale);
      if (hit) {
        const bb = G.roiBBox(hit);
        const bw = Math.max(4, bb[2] - bb[0]), bh = Math.max(4, bb[3] - bb[1]);
        const target = U.clamp(Math.min((state.view.W * 0.84) / bw, (state.view.H * 0.84) / bh), minScale(), maxScale());
        if (Math.abs(Math.log(state.view.scale / target)) < 0.06) fitView();
        else zoomToBBox(bb, 0.84);
      }
    }
  }

  function onWheel(e) {
    if (!state.img) return;
    e.preventDefault();
    const sp = stagePoint(e);
    const f = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015));
    zoomAt(sp[0], sp[1], state.view.scale * f);
  }

  /* ============================ 键盘 ============================ */
  const TOOL_KEYS = { v: 'select', r: 'rect', f: 'fixedRect', e: 'ellipse', c: 'fixedCircle', p: 'polygon', g: 'freehand', l: 'line', a: 'arrow', h: 'hole', m: 'measure' };

  function onKeyDown(e) {
    const tag = (e.target && e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      if (e.key === 'Escape') e.target.blur();
      return;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) S.redo(); else S.undo(); return; }
    if (ctrl && e.key.toLowerCase() === 'y') { e.preventDefault(); S.redo(); return; }
    if (ctrl && e.key.toLowerCase() === 'c') { e.preventDefault(); copySelected(); return; }
    if (ctrl && e.key.toLowerCase() === 'v') { e.preventDefault(); pasteClipboard(); return; }
    if (ctrl && e.key.toLowerCase() === 'o') { e.preventDefault(); openImagesDialog(); return; }
    if (ctrl) return;

    if (e.code === 'Space') { e.preventDefault(); if (!state.spaceDown) { state.spaceDown = true; if (state.tool !== 'select') el.overlayCanvas.style.cursor = 'grab'; } return; }
    if (e.key === 'Escape') {
      if (state.pending) { state.pending = null; requestRender(); }
      else if (S.selectedId) { S.selectedId = null; S.emit(); }
      else setTool('select');
      return;
    }
    if (e.key === 'Enter') { if (state.pending) closePending(); return; }
    if (e.key === 'Backspace') {
      if (state.pending && (state.pending.kind === 'polygon' || state.pending.kind === 'hole')) {
        state.pending.pts.pop();
        if (!state.pending.pts.length) state.pending = null;
        requestRender();
      } else if (S.selectedId) { S.remove(S.selectedId); }
      return;
    }
    if (e.key === 'Delete') { if (S.selectedId) S.remove(S.selectedId); return; }
    if (e.key === 'ArrowLeft') { if (state.curIdx > 0) openFileAt(state.curIdx - 1); return; }
    if (e.key === 'ArrowRight') { if (state.curIdx < state.files.length - 1) openFileAt(state.curIdx + 1); return; }
    if (e.key === '0') { fitView(); return; }
    if (e.key === '1') { if (state.img) { zoomAt(state.view.W / 2, state.view.H / 2, 1); } return; }
    if (e.key === '+' || e.key === '=') { zoomBy(1.25); return; }
    if (e.key === '-' || e.key === '_') { zoomBy(0.8); return; }
    if (e.key === '?' || e.key === '/') { toggleModal(el.helpModal, true); return; }
    const t = TOOL_KEYS[e.key.toLowerCase()];
    if (t) setTool(t);
  }

  function onKeyUp(e) {
    if (e.code === 'Space') {
      state.spaceDown = false;
      el.overlayCanvas.style.cursor = state.tool === 'select' ? 'default' : (state.tool === 'pan' ? 'grab' : 'crosshair');
    }
  }

  function copySelected() {
    const roi = S.selected();
    if (!roi) return;
    state.clipboard = U.deepCopy(roi);
    U.toast('已复制：' + roi.name);
  }
  function pasteClipboard() {
    if (!state.clipboard) return;
    const c = U.deepCopy(state.clipboard);
    c.id = U.uid('roi');
    c.name = c.name + ' 副本';
    c.analysis = null; c.analyzed = false;
    G.roiTranslate(c, 24, 24);
    S.pushUndo();
    S.rois.push(c);
    S.selectedId = c.id;
    S.emit();
  }

  /* ============================ 工具切换 ============================ */
  const TOOL_INFO = {
    select: { name: '选择 / 移动', hint: '点击选中标注；拖动移动；拖动手柄缩放 / 旋转；双击放大到视野' },
    rect: { name: '矩形', hint: '按住拖动绘制矩形分析框 / 标注' },
    fixedRect: { name: '固定矩形', hint: '单击放置固定尺寸矩形框（默认 200×200，可在右侧修改）' },
    ellipse: { name: '椭圆', hint: '按住拖动绘制椭圆' },
    fixedCircle: { name: '固定圆', hint: '单击放置固定直径圆（默认 200）' },
    polygon: { name: '多边形', hint: '单击加点，双击或回车闭合，Backspace 退点，Esc 取消' },
    freehand: { name: '自由绘制', hint: '按住拖动自由绘制闭合区域，松开自动闭合' },
    line: { name: '直线', hint: '按住拖动绘制直线' },
    arrow: { name: '箭头', hint: '按住拖动绘制箭头' },
    hole: { name: '抠除区', hint: '先选中一个分析框，在框内逐点绘制要排除的区域（双击闭合）' },
    measure: { name: '测距', hint: '按住拖动测量距离（临时，可删除）' },
    pan: { name: '抓手', hint: '拖动平移图像（任何工具下按住空格也可平移）' }
  };
  const TOOL_ORDER = ['select', 'rect', 'fixedRect', 'ellipse', 'fixedCircle', 'polygon', 'freehand', 'line', 'arrow', 'hole', 'measure', 'pan'];

  function buildPalette() {
    el.toolPalette.innerHTML = '';
    TOOL_ORDER.forEach((t, i) => {
      if (i === 1 || i === 4 || i === 8 || i === 10) {
        const sep = document.createElement('div'); sep.className = 'tool-sep'; el.toolPalette.appendChild(sep);
      }
      const b = document.createElement('button');
      b.className = 'tool-btn' + (t === state.tool ? ' active' : '');
      b.dataset.tool = t;
      b.innerHTML = '<svg viewBox="0 0 24 24">' + U.ICONS[t] + '</svg><span class="tip">' + TOOL_INFO[t].name + '</span>';
      b.addEventListener('click', () => setTool(t));
      el.toolPalette.appendChild(b);
    });
  }

  function setTool(t) {
    if (!TOOL_INFO[t]) return;
    if (state.pending) { state.pending = null; }
    state.tool = t;
    state.hoverHandle = null;
    if (t !== 'fixedRect' && t !== 'fixedCircle') state.ghost = null;
    $$('.tool-btn', el.toolPalette).forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
    el.toolName.textContent = TOOL_INFO[t].name;
    el.stHint.textContent = TOOL_INFO[t].hint;
    el.overlayCanvas.style.cursor = t === 'select' ? 'default' : (t === 'pan' ? 'grab' : 'crosshair');
    renderToolOptions();
    requestRender();
  }

  function renderToolOptions() {
    const t = state.tool, st = state.settings;
    let html = '';
    if (t === 'fixedRect') {
      html = '<div class="field-grid">' +
        '<div class="field"><label>宽度 (px)</label><input id="optFixW" type="number" min="4" max="20000" step="1" value="' + st.fixedRectW + '"></div>' +
        '<div class="field"><label>高度 (px)</label><input id="optFixH" type="number" min="4" max="20000" step="1" value="' + st.fixedRectH + '"></div>' +
        '</div><div class="prop-empty">单击图像即在该点生成固定大小矩形框；放置后可用“选择”工具拖动边 / 角调整，或双击放大到视野。</div>';
    } else if (t === 'fixedCircle') {
      html = '<div class="field"><label>直径 (px)</label><input id="optFixD" type="number" min="4" max="20000" step="1" value="' + st.fixedCircleD + '"></div>' +
        '<div class="prop-empty">单击图像即在该点生成固定直径的圆形分析框。</div>';
    } else if (t === 'hole') {
      html = '<div class="prop-empty">先在“选择”工具下选中一个分析框，再切到抠除工具：在框内逐点单击绘制要排除的区域，双击 / 回车闭合。面积与定量分析都会扣除抠除区。</div>';
    } else if (t === 'polygon' || t === 'freehand' || t === 'rect' || t === 'ellipse') {
      html = '<div class="prop-empty">' + TOOL_INFO[t].hint + '。画完后自动切回“选择”工具，可拖动手柄调整大小 / 旋转。</div>';
    } else if (t === 'measure') {
      html = '<div class="prop-empty">拖动测量距离，松开后保留在图上（虚线）。按 Delete 删除选中测距。</div>';
    } else {
      html = '<div class="prop-empty">' + TOOL_INFO[t].hint + '</div>';
    }
    el.toolOptions.innerHTML = html;
    const w = $('#optFixW'), h = $('#optFixH'), dd = $('#optFixD');
    if (w) w.addEventListener('change', () => { st.fixedRectW = Math.max(4, Number(w.value) || 200); persistSettings(); });
    if (h) h.addEventListener('change', () => { st.fixedRectH = Math.max(4, Number(h.value) || 200); persistSettings(); });
    if (dd) dd.addEventListener('change', () => { st.fixedCircleD = Math.max(4, Number(dd.value) || 200); persistSettings(); });
  }

  /* ============================ 左侧：文件 / 标注 / 分析记录 ============================ */
  function fileUrl(p) {
    return 'file:///' + encodeURI(String(p).replace(/\\/g, '/'));
  }

  function renderFileList() {
    const list = el.fileList;
    if (!state.files.length) {
      list.innerHTML = '<div class="empty-list">还没有打开文件<br>点击上方“打开图片 / 打开文件夹”</div>';
      el.filesDir.textContent = '未打开文件夹';
      el.filesDir.title = '';
      return;
    }
    el.filesDir.textContent = U.dirName(state.files[0].path);
    el.filesDir.title = U.dirName(state.files[0].path);
    list.innerHTML = '';
    state.files.forEach((f, i) => {
      const d = document.createElement('div');
      d.className = 'file-item' + (i === state.curIdx ? ' active' : '');
      d.innerHTML = '<div class="file-thumb"><img loading="lazy" src="' + U.escapeHtml(fileUrl(f.path)) + '" onerror="this.style.display=\'none\'"></div>' +
        '<div class="file-meta"><div class="file-name" title="' + U.escapeHtml(f.name) + '">' + U.escapeHtml(f.name) + '</div>' +
        '<div class="file-sub">' + (f.size ? (f.size / 1024 / 1024).toFixed(2) + ' MB' : '') + '</div></div>';
      d.addEventListener('click', () => openFileAt(i));
      list.appendChild(d);
    });
  }

  function updateFileUI() {
    const n = state.files.length;
    el.imgIdx.textContent = n ? (state.curIdx + 1) + ' / ' + n : '– / –';
    el.stFile.textContent = state.img ? state.img.name : '未打开图片';
    el.stFile.title = state.img ? state.img.path : '';
    el.stDim.textContent = state.img ? state.img.w + ' × ' + state.img.h + ' px' : '–';
    el.stCal.textContent = '标定 ' + state.settings.mpp + ' µm/px';
  }

  function updateBadges() {
    el.roiBadge.textContent = String(S.rois.length);
    el.histBadge.textContent = String(state.history.length);
  }

  function updatePosStatus(ip) {
    if (!ip) { el.stPos.textContent = 'x: – , y: –'; return; }
    el.stPos.textContent = 'x: ' + Math.round(ip[0]) + ' , y: ' + Math.round(ip[1]) + ' px';
  }

  const EYE_ON = '<svg viewBox="0 0 24 24"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24"><path d="M4 4l16 16M9.5 5.8A9.6 9.6 0 0 1 12 5.5c6.4 0 10 6.5 10 6.5a17 17 0 0 1-3.2 3.9M6.2 7.7A16.6 16.6 0 0 0 2 12s3.6 6.5 10 6.5c1.2 0 2.4-.2 3.4-.6"/></svg>';
  const TRASH = '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4.8h6V7M6.5 7l1 12.2h9l1-12.2M10 11v5M14 11v5"/></svg>';
  const LOCATE = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="6"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>';

  function renderRoiList() {
    const box = el.roiList;
    if (!S.rois.length) {
      box.innerHTML = '<div class="empty-list">当前图片还没有标注<br>用左侧工具条画一个矩形 / 多边形分析框</div>';
      return;
    }
    box.innerHTML = '';
    S.rois.forEach((r, i) => {
      const d = document.createElement('div');
      d.className = 'roi-item' + (r.id === S.selectedId ? ' selected' : '');
      const area = G.isLine(r) ? '' : U.fmtArea(G.roiArea(r), state.settings.mpp, state.settings.unit);
      const meta = G.isLine(r) ? U.fmtLen(G.roiPerim(r), state.settings.mpp, state.settings.unit) : area;
      d.innerHTML = '<span class="roi-dot" style="background:' + r.color + '"></span>' +
        '<span class="roi-name">' + U.escapeHtml(r.name) + (r.analyzed ? ' <span style="color:#ff8b8f">✓</span>' : '') + '</span>' +
        '<span class="roi-meta">' + meta + '</span>' +
        '<button class="roi-act act-vis" title="显示 / 隐藏">' + (r.visible ? EYE_ON : EYE_OFF) + '</button>' +
        '<button class="roi-act danger act-del" title="删除">' + TRASH + '</button>';
      d.addEventListener('click', (e) => {
        if (e.target.closest('.act-vis')) { S.pushUndo(); r.visible = !r.visible; S.emit(); return; }
        if (e.target.closest('.act-del')) { S.remove(r.id); return; }
        S.selectedId = r.id; S.emit();
        const bb = G.roiBBox(r);
        const ov = getView();
        const p = ov.toScreen((bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2);
        if (p[0] < 0 || p[0] > state.view.W || p[1] < 0 || p[1] > state.view.H) zoomToBBox(bb, 0.7);
      });
      box.appendChild(d);
    });
  }

  function renderHistory() {
    const box = el.histList;
    if (!state.history.length) {
      box.innerHTML = '<div class="empty-list">还没有保存的分析结果<br>选中分析框 → 分析 → 保存结果</div>';
      return;
    }
    box.innerHTML = '';
    state.history.forEach((h) => {
      const d = document.createElement('div');
      d.className = 'hist-item' + (h.id === state.selectedHistId ? ' selected' : '');
      d.innerHTML = '<div class="hist-top"><span class="roi-dot" style="background:#2ec27e"></span><span class="hist-name">' + U.escapeHtml(h.roiName) + '</span>' +
        '<span class="hist-time">' + U.timeLabel(h.ts) + '</span>' +
        '<button class="roi-act danger hist-del" title="删除记录">' + TRASH + '</button></div>' +
        '<div class="hist-line"><span>阳性面积比 <b>' + U.fmt(h.metrics.posRatio, 2) + '%</b></span><span>H-score <b>' + U.fmt(h.metrics.hscore, 1) + '</b></span><span>IRS <b>' + h.metrics.irs + '</b></span></div>' +
        '<div class="hist-line"><span class="ellipsis" style="max-width:100%">' + U.escapeHtml(h.file || '') + '</span></div>';
      d.addEventListener('click', (e) => {
        if (e.target.closest('.hist-del')) {
          state.history = state.history.filter((x) => x.id !== h.id);
          persistHistory(); renderHistory(); updateBadges(); return;
        }
        state.selectedHistId = h.id;
        locateHistory(h);
        renderHistory();
      });
      box.appendChild(d);
    });
  }

  async function locateHistory(h) {
    // 若记录属于其它图片，先切换
    if (!state.img || state.img.path !== h.filePath) {
      const idx = state.files.findIndex((f) => f.path === h.filePath);
      if (idx >= 0) { await openFileAt(idx, { silent: true }); }
      else { U.toast('该记录所属图片不在当前列表：' + (h.file || ''), true); return; }
    }
    const roi = S.find(h.roiId);
    if (roi) {
      S.selectedId = roi.id; S.emit();
      zoomToBBox(G.roiBBox(roi), 0.8);
    } else {
      U.toast('当前图片上找不到该区域（可能已被删除）', true);
    }
  }

  /* ============================ 右侧：属性面板 ============================ */
  let swatchBuilt = false;
  function buildSwatches() {
    if (swatchBuilt) return;
    swatchBuilt = true;
    el.propColors.innerHTML = '';
    S.COLORS.forEach((c) => {
      const s = document.createElement('span');
      s.className = 'swatch'; s.dataset.color = c; s.style.background = c;
      s.addEventListener('click', () => {
        const roi = S.selected(); if (!roi) return;
        S.pushUndo(); roi.color = c; S.emit();
      });
      el.propColors.appendChild(s);
    });
  }

  function updatePropPanel() {
    const roi = S.selected();
    buildSwatches();
    if (!roi) {
      el.propEmpty.classList.remove('hidden');
      el.propBody.classList.add('hidden');
      el.propState.textContent = '未选中';
      return;
    }
    el.propEmpty.classList.add('hidden');
    el.propBody.classList.remove('hidden');
    el.propState.textContent = roi.analyzed ? '已分析' : (S.TYPE_LABEL[roi.type] || roi.type);
    if (document.activeElement !== el.propName) el.propName.value = roi.name || '';
    $$('.swatch', el.propColors).forEach((s) => s.classList.toggle('active', s.dataset.color === roi.color));
    el.chkArea.checked = !!roi.showArea;
    el.chkPerim.checked = !!roi.showPerim;
    el.chkVisible.checked = !!roi.visible;
    el.chkArea.parentElement.style.display = G.isLine(roi) ? 'none' : '';
    el.chkPerim.parentElement.style.display = G.isLine(roi) ? 'none' : '';
    el.btnDelHole.classList.toggle('hidden', !(roi.holes && roi.holes.length));
    updatePropInfo(roi);
    renderResultBox(roi);
  }

  function updatePropInfo(roi) {
    const st = state.settings;
    const rows = [];
    rows.push(['类型', S.TYPE_LABEL[roi.type] || roi.type]);
    if (roi.type === 'measure') rows.push(['长度', U.fmtLen(G.roiPerim(roi), st.mpp, st.unit)]);
    else if (G.isLine(roi)) rows.push(['长度', U.fmtLen(G.roiPerim(roi), st.mpp, st.unit)]);
    else {
      rows.push(['面积', U.fmtArea(G.roiArea(roi), st.mpp, st.unit)]);
      rows.push(['周长', U.fmtLen(G.roiPerim(roi), st.mpp, st.unit)]);
    }
    if (G.isBox(roi)) rows.push(['尺寸', Math.round(roi.w) + ' × ' + Math.round(roi.h) + ' px' + (roi.rot ? ' · ' + Math.round(roi.rot * 180 / Math.PI) + '°' : '')]);
    if (roi.points) rows.push(['顶点数', String(roi.points.length)]);
    if (roi.holes && roi.holes.length) rows.push(['抠除区', roi.holes.length + ' 个']);
    rows.push(['状态', roi.analyzed ? '已分析（红框）' : (roi.analysis ? '已计算，未保存' : '未分析')]);
    el.propInfo.innerHTML = rows.map((r) => '<span class="k">' + r[0] + '</span><span class="v">' + U.escapeHtml(r[1]) + '</span>').join('');
  }

  /* ============================ 右侧：IHC 分析 ============================ */
  function readAnalysisParams() {
    const st = state.settings;
    return { blank: st.anBlank, t1: st.anT1, t2: st.anT2, mpp: st.mpp };
  }

  function fmtAreaUm2(um2) {
    if (!isFinite(um2)) return '–';
    if (um2 >= 1e6) return (um2 / 1e6).toFixed(3) + ' mm²';
    return (um2 >= 100 ? um2.toFixed(1) : um2.toFixed(2)) + ' µm²';
  }

  function renderResultBox(roi) {
    const box = el.resultBox;
    if (!roi || !roi.analysis) {
      el.btnSaveResult.disabled = true;
      box.innerHTML = '<div class="prop-empty">选中一个分析框（矩形 / 多边形均可，可带抠除区），点击“分析选中区域”。<br>分析在本地完成：按 HSI 色度区分阳性（棕黄）与阴性（蓝紫核），按光密度分弱 / 中 / 强三档。</div>';
      return;
    }
    const a = roi.analysis, m = a.metrics;
    el.btnSaveResult.disabled = false;
    const row = (k, v, hl) => '<tr' + (hl ? ' class="hl"' : '') + '><td>' + k + '</td><td>' + v + '</td></tr>';
    box.innerHTML =
      '<div class="res-head"><span class="res-title">' + U.escapeHtml(roi.name) + '</span><span class="res-sub">' + U.timeLabel(a.ts) + ' · ' + (m.ms || 0).toFixed(0) + ' ms</span></div>' +
      '<table class="res-table">' +
      row('组织面积', fmtAreaUm2(m.tissueAreaUm2)) +
      row('阳性面积', fmtAreaUm2(m.posAreaUm2)) +
      row('阳性面积比', U.fmt(m.posRatio, 2) + ' %', true) +
      row('平均光密度', U.fmt(m.avgOD, 4)) +
      row('累积光密度 IOD', U.fmtInt(m.iod)) +
      row('阳性面密度', U.fmt(m.arealDensity, 4)) +
      row('H-score', U.fmt(m.hscore, 2), true) +
      row('IRS（SI×PP）', m.irs + '（' + m.si + '×' + m.pp + '）') +
      row('弱 / 中 / 强 占比', U.fmt(m.weakRatio, 1) + '% / ' + U.fmt(m.modRatio, 1) + '% / ' + U.fmt(m.strongRatio, 1) + '%') +
      '</table>' +
      '<div class="res-foot">参数：空白阈值 ' + a.params.blank + '，弱/中 ' + a.params.t1 + '，中/强 ' + a.params.t2 + '，标定 ' + a.params.mpp + ' µm/px' +
      (roi.analyzed ? '　·　已保存到分析记录' : '　·　未保存') + '</div>';
  }

  function doAnalyze() {
    const roi = S.selected();
    if (!roi) { U.toast('请先选中一个分析框', true); return; }
    if (G.isLine(roi)) { U.toast('直线 / 箭头 / 测距不能做面积分析', true); return; }
    if (!state.img || !state.img.pixels) { U.toast('当前图片过大，未缓存像素，无法分析', true); return; }
    const params = readAnalysisParams();
    const res = window.IhcAnalysis.analyzeIHC(roi, state.img.pixels, params);
    if (!res) { U.toast('分析区域无效（面积太小或超出图像范围）', true); return; }
    S.pushUndo();
    roi.analysis = { ts: res.ts, mode: res.mode, params: res.params, metrics: res.metrics };
    roi._mask = res.mask;
    roi.analyzed = false;
    state.maskVisible = true;
    el.chkShowMask.checked = true;
    S.emit();
    U.toast('分析完成：阳性面积比 ' + U.fmt(res.metrics.posRatio, 2) + '%，H-score ' + U.fmt(res.metrics.hscore, 1));
  }

  function doSaveResult() {
    const roi = S.selected();
    if (!roi || !roi.analysis) { U.toast('还没有可保存的分析结果', true); return; }
    const a = roi.analysis;
    const rec = {
      id: U.uid('hist'), ts: Date.now(), file: state.img ? state.img.name : '', filePath: state.img ? state.img.path : '',
      roiId: roi.id, roiName: roi.name, mode: a.mode, params: a.params, metrics: a.metrics
    };
    state.history.unshift(rec);
    if (state.history.length > 500) state.history.length = 500;
    persistHistory();
    S.pushUndo();
    roi.analyzed = true;
    S.emit();
    renderHistory(); updateBadges();
    U.toast('已保存到分析记录');
  }

  /* ============================ 导出动作 ============================ */
  function fileFilters(fmt) {
    if (fmt === 'xlsx') return [{ name: 'Excel 工作簿', extensions: ['xlsx'] }];
    if (fmt === 'tiff') return [{ name: 'TIFF 图像', extensions: ['tif', 'tiff'] }];
    if (fmt === 'jpg') return [{ name: 'JPEG 图像', extensions: ['jpg', 'jpeg'] }];
    return [{ name: 'PNG 图像', extensions: ['png'] }];
  }

  async function saveBytes(bytes, defaultName, fmt, title) {
    const r = await window.api.saveFile({ title: title || '保存', defaultName: defaultName, filters: fileFilters(fmt), data: bytes });
    if (r && r.__error) { U.toast('保存失败：' + r.__error, true); return null; }
    if (r) U.toast('已保存：' + r);
    return r;
  }

  async function exportRoisXlsx() {
    if (!S.rois.length) { U.toast('当前没有标注可导出', true); return; }
    const st = state.settings;
    const bytes = Exporter.exportRoisXlsx(S.serialize(), st.mpp, st.unit, state.img ? state.img.name : '');
    await saveBytes(bytes, (state.img ? state.img.name.replace(/\.[^.]+$/, '') : '标注') + '_标注数据_' + U.stamp() + '.xlsx', 'xlsx', '导出标注数据');
  }

  async function exportHistoryXlsx() {
    if (!state.history.length) { U.toast('还没有分析记录', true); return; }
    const st = state.settings;
    const bytes = Exporter.exportHistoryXlsx(state.history, st.mpp, st.unit);
    await saveBytes(bytes, 'IHC分析报告_' + U.stamp() + '.xlsx', 'xlsx', '导出分析报告');
  }

  function snapshotLabelText() {
    const img = state.img;
    if (!img) return '';
    const d = new Date();
    return img.name + '\n' + d.getFullYear() + '-' + U.pad2(d.getMonth() + 1) + '-' + U.pad2(d.getDate()) + ' ' + U.pad2(d.getHours()) + ':' + U.pad2(d.getMinutes()) +
      '  ·  ' + img.w + '×' + img.h + 'px  ·  ' + Math.round(state.view.scale * 100) + '%';
  }

  function imageFilterStr() {
    const st = state.settings, flt = [];
    if (st.brightness !== 100) flt.push('brightness(' + st.brightness + '%)');
    if (st.contrast !== 100) flt.push('contrast(' + st.contrast + '%)');
    return flt.join(' ');
  }

  /* 当前视野快照 */
  function buildSnapshotCanvas(opt) {
    const st = state.settings, v = state.view;
    const f = opt.factor;
    const mask = currentMask();
    return Exporter.renderSnapshot({
      img: state.img, view: { W: v.W, H: v.H, scale: v.scale, tx: v.tx, ty: v.ty, rot: v.rot },
      rois: S.serialize(), mpp: st.mpp, unit: st.unit,
      showAnnot: opt.showAnnot, showLabels: opt.showLabels, showScaleBar: opt.showScaleBar,
      scalePos: opt.scalePos, scaleColor: st.scaleColor, scaleSize: st.scaleSize,
      showMask: opt.showMask, mask: mask,
      labelText: opt.labelText, labelPos: opt.labelPos, factor: f, filter: imageFilterStr()
    });
  }

  /* 选中标注区域导出 */
  async function exportRoiImage() {
    const roi = S.selected();
    if (!roi || !state.img) { U.toast('请先选中一个标注', true); return; }
    const img = state.img, st = state.settings;
    const bb = G.roiBBox(roi);
    const pad = Math.max(12, Math.max(bb[2] - bb[0], bb[3] - bb[1]) * 0.06);
    const x0 = bb[0] - pad, y0 = bb[1] - pad, x1 = bb[2] + pad, y1 = bb[3] + pad;
    const rw = Math.max(8, x1 - x0), rh = Math.max(8, y1 - y0);
    const k = Math.min(2, 3200 / Math.max(rw, rh));
    const outW = Math.max(64, Math.round(rw * k)), outH = Math.max(64, Math.round(rh * k));
    const view = { W: outW, H: outH, scale: k, tx: -x0 * k, ty: -y0 * k, rot: 0 };
    const mask = (roi._mask && state.maskVisible) ? { canvas: roi._mask.canvas, bbox: roi._mask.bbox, alpha: st.maskOpacity / 100 } : null;
    const label = state.img.name + '  ·  ' + roi.name + '\n' + U.timeLabel(Date.now()) + '  ·  面积 ' + (G.isLine(roi) ? U.fmtLen(G.roiPerim(roi), st.mpp, st.unit) : U.fmtArea(G.roiArea(roi), st.mpp, st.unit));
    const can = Exporter.renderSnapshot({
      img: img, view: view, rois: S.serialize(), mpp: st.mpp, unit: st.unit,
      showAnnot: true, showLabels: true, showScaleBar: st.showScaleBar, scalePos: st.scalePos, scaleColor: st.scaleColor, scaleSize: st.scaleSize,
      showMask: !!mask, mask: mask, labelText: label, labelPos: 'tl', factor: 1, filter: imageFilterStr()
    });
    const fmt = 'png';
    const bytes = await Exporter.canvasToBytes(can, fmt);
    await saveBytes(bytes, img.name.replace(/\.[^.]+$/, '') + '_' + roi.name.replace(/[\\/:*?"<>|]/g, '_') + '.png', 'png', '导出标注区域图像');
  }

  /* ---------- 快照弹窗 ---------- */
  function snapFactor() {
    const res = el.snapRes.value;
    if (res === 'custom') {
      const w = Math.max(200, Math.min(20000, Number(el.snapCustomW.value) || 2400));
      return w / Math.max(1, state.view.W);
    }
    return Number(res) || 1;
  }
  function updateSnapInfo() {
    const f = snapFactor();
    const W = Math.round(state.view.W * f), H = Math.round(state.view.H * f);
    el.snapInfo.textContent = '输出尺寸：' + W + ' × ' + H + ' px（' + f.toFixed(2) + '×）';
    el.snapCustomWrap.classList.toggle('hidden', el.snapRes.value !== 'custom');
  }
  function openSnapModal() {
    if (!state.img) { U.toast('请先打开一张图片', true); return; }
    el.snapScalePos.value = state.settings.scalePos;
    updateSnapInfo();
    toggleModal(el.snapModal, true);
  }
  async function doSaveSnapshot() {
    try {
      const f = snapFactor();
      if (state.view.W * f > 16000 || state.view.H * f > 16000) { U.toast('输出尺寸过大，请降低分辨率', true); return; }
      const can = buildSnapshotCanvas({
        factor: f,
        showAnnot: el.snapAnnot.checked,
        showMask: el.snapMask.checked,
        showScaleBar: el.snapScale.checked,
        scalePos: el.snapScalePos.value,
        labelText: el.snapLabel.checked ? snapshotLabelText() : '',
        labelPos: el.snapLabelPos.value
      });
      const fmt = el.snapFmt.value;
      const bytes = await Exporter.canvasToBytes(can, fmt);
      const ext = fmt === 'jpg' ? 'jpg' : (fmt === 'tiff' ? 'tif' : 'png');
      const base = (state.img ? state.img.name.replace(/\.[^.]+$/, '') : 'snapshot') + '_快照_' + U.stamp() + '.' + ext;
      const r = await saveBytes(bytes, base, fmt, '保存快照');
      if (r) toggleModal(el.snapModal, false);
    } catch (err) {
      U.toast('快照失败：' + (err && err.message || err), true);
    }
  }

  /* ============================ 弹窗 / 文件对话框 ============================ */
  function toggleModal(m, show) { m.classList.toggle('hidden', !show); }

  async function openImagesDialog() {
    const infos = await window.api.openImages();
    if (!infos || !infos.length) return;
    state.files = infos;
    renderFileList();
    await openFileAt(0);
  }
  async function openFolderDialog() {
    const r = await window.api.openFolder();
    if (!r) return;
    if (!r.files.length) { U.toast('该文件夹里没有可识别的图片', true); return; }
    state.files = r.files;
    renderFileList();
    await openFileAt(0);
  }

  /* ============================ 全局刷新 ============================ */
  function refreshAll() {
    renderRoiList();
    updatePropPanel();
    renderHistory();
    updateBadges();
    updateFileUI();
    requestRender();
  }

  function applySettingsToUI() {
    const st = state.settings;
    el.unitSel.value = st.unit;
    el.scalePos.value = st.scalePos;
    el.scaleColor.value = st.scaleColor;
    el.scaleSize.value = st.scaleSize;
    el.chkScaleBar.checked = st.showScaleBar;
    el.chkRois.checked = st.showRois;
    el.chkLabels.checked = st.showLabels;
    el.chkNav.checked = st.showNav;
    el.briSlider.value = st.brightness; el.briVal.textContent = st.brightness + '%';
    el.conSlider.value = st.contrast; el.conVal.textContent = st.contrast + '%';
    el.anBlank.value = st.anBlank; el.anT1.value = st.anT1; el.anT2.value = st.anT2; el.anMpp.value = st.mpp;
    el.maskOpacity.value = st.maskOpacity;
    el.chkShowMask.checked = state.maskVisible;
    el.stCal.textContent = '标定 ' + st.mpp + ' µm/px';
  }

  /* ============================ 事件绑定 ============================ */
  function bindEvents() {
    // 顶栏
    $('#btnOpenImages').addEventListener('click', openImagesDialog);
    $('#btnOpenFolder').addEventListener('click', openFolderDialog);
    $('#btnOpenImages2').addEventListener('click', openImagesDialog);
    $('#btnOpenFolder2').addEventListener('click', openFolderDialog);
    $('#btnZoomIn').addEventListener('click', () => zoomBy(1.25));
    $('#btnZoomOut').addEventListener('click', () => zoomBy(0.8));
    $('#btnFit').addEventListener('click', fitView);
    $('#btnOne').addEventListener('click', () => { if (state.img) zoomAt(state.view.W / 2, state.view.H / 2, 1); });
    el.zoomInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const v = parseFloat(el.zoomInput.value);
        if (isFinite(v) && v > 0) zoomAt(state.view.W / 2, state.view.H / 2, v / 100);
        el.zoomInput.blur();
      }
    });
    el.zoomInput.addEventListener('blur', () => syncViewUI());
    $('#zoomPreset').addEventListener('change', (e) => {
      const v = parseFloat(e.target.value);
      if (isFinite(v) && v > 0 && state.img) zoomAt(state.view.W / 2, state.view.H / 2, v);
      e.target.value = '';
    });
    el.rotateSlider.addEventListener('input', (e) => setRotation(Number(e.target.value)));
    $('#btnRotateReset').addEventListener('click', () => setRotation(0));
    $('#btnPrev').addEventListener('click', () => { if (state.curIdx > 0) openFileAt(state.curIdx - 1); });
    $('#btnNext').addEventListener('click', () => { if (state.curIdx < state.files.length - 1) openFileAt(state.curIdx + 1); });
    $('#btnSnapshot').addEventListener('click', openSnapModal);
    $('#btnHelp').addEventListener('click', () => toggleModal(el.helpModal, true));

    // 左栏 tab
    $$('.side-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        $$('.side-tab').forEach((t) => t.classList.toggle('active', t === tab));
        $$('.side-pane').forEach((p) => p.classList.toggle('active', p.id === 'pane' + tab.dataset.tab.charAt(0).toUpperCase() + tab.dataset.tab.slice(1)));
      });
    });
    $('#btnExportRois').addEventListener('click', exportRoisXlsx);
    $('#btnClearRois').addEventListener('click', () => { if (S.rois.length && confirm('确定清空当前图片的全部标注吗？')) S.clear(); });
    $('#btnExportHist').addEventListener('click', exportHistoryXlsx);
    $('#btnClearHist').addEventListener('click', () => {
      if (state.history.length && confirm('确定清空全部分析记录吗？')) { state.history = []; persistHistory(); renderHistory(); updateBadges(); }
    });

    // 画布交互
    const ov = el.overlayCanvas;
    ov.addEventListener('pointerdown', onPointerDown);
    ov.addEventListener('pointermove', onPointerMove);
    ov.addEventListener('pointerup', onPointerUp);
    ov.addEventListener('pointercancel', onPointerUp);
    ov.addEventListener('pointerleave', () => { if (!state.drag) { state.ghost = null; state.hoverHandle = null; requestRender(); } });
    ov.addEventListener('dblclick', onDblClick);
    ov.addEventListener('wheel', onWheel, { passive: false });
    ov.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      // Alt+右键 删除多边形顶点
      const sel = S.selected();
      if (sel && G.isPoly(sel) && e.altKey) {
        const sp = stagePoint(e), ip = getView().toImage(sp[0], sp[1]);
        let best = -1, bd = 10 / state.view.scale;
        sel.points.forEach((p, i) => { const d = G.dist(p, ip); if (d < bd) { bd = d; best = i; } });
        if (best >= 0 && sel.points.length > 3) { S.pushUndo(); sel.points.splice(best, 1); S.emit(); U.toast('已删除顶点'); }
      }
    });

    // 导航器
    let navDrag = false;
    el.navCanvas.addEventListener('pointerdown', (e) => { navDrag = true; el.navCanvas.setPointerCapture(e.pointerId); navNavigate(e); });
    el.navCanvas.addEventListener('pointermove', (e) => { if (navDrag) navNavigate(e); });
    el.navCanvas.addEventListener('pointerup', () => { navDrag = false; });

    // 属性面板
    el.propName.addEventListener('change', () => { const r = S.selected(); if (!r) return; S.pushUndo(); r.name = el.propName.value.trim() || r.name; S.emit(); });
    el.chkArea.addEventListener('change', () => { const r = S.selected(); if (!r) return; S.pushUndo(); r.showArea = el.chkArea.checked; S.emit(); });
    el.chkPerim.addEventListener('change', () => { const r = S.selected(); if (!r) return; S.pushUndo(); r.showPerim = el.chkPerim.checked; S.emit(); });
    el.chkVisible.addEventListener('change', () => { const r = S.selected(); if (!r) return; S.pushUndo(); r.visible = el.chkVisible.checked; S.emit(); });
    el.btnZoomRoi.addEventListener('click', () => { const r = S.selected(); if (r) zoomToBBox(G.roiBBox(r), 0.84); });
    el.btnDupRoi.addEventListener('click', () => { const r = S.selected(); if (r) S.duplicate(r, 24, 24); });
    el.btnExportRoiImg.addEventListener('click', exportRoiImage);
    el.btnDelHole.addEventListener('click', () => { const r = S.selected(); if (!r || !r.holes.length) return; S.pushUndo(); r.holes = []; r.analysis = null; r._mask = null; r.analyzed = false; S.emit(); });
    el.btnDelRoi.addEventListener('click', () => { if (S.selectedId) S.remove(S.selectedId); });

    // 分析面板
    el.btnAnalyze.addEventListener('click', doAnalyze);
    el.btnSaveResult.addEventListener('click', doSaveResult);
    el.chkShowMask.addEventListener('change', () => { state.maskVisible = el.chkShowMask.checked; requestRender(); });
    el.maskOpacity.addEventListener('input', () => { state.settings.maskOpacity = Number(el.maskOpacity.value); persistSettings(); requestRender(); });

    const bindNum = (input, key, min, max, after) => {
      input.addEventListener('change', () => {
        const v = Number(input.value);
        if (isFinite(v)) state.settings[key] = U.clamp(v, min, max);
        input.value = state.settings[key];
        persistSettings();
        if (after) after();
      });
    };
    bindNum(el.anBlank, 'anBlank', 100, 254);
    bindNum(el.anT1, 'anT1', 0.01, 2);
    bindNum(el.anT2, 'anT2', 0.02, 3);
    bindNum(el.anMpp, 'mpp', 0.001, 100, () => {
      const r = S.selected(); if (r) { updatePropInfo(r); renderRoiList(); }
      el.stCal.textContent = '标定 ' + state.settings.mpp + ' µm/px';
      requestRender();
    });

    // 显示设置
    el.unitSel.addEventListener('change', () => { state.settings.unit = el.unitSel.value; persistSettings(); if (S.selected()) updatePropInfo(S.selected()); renderRoiList(); requestRender(); });
    el.scalePos.addEventListener('change', () => { state.settings.scalePos = el.scalePos.value; persistSettings(); requestRender(); });
    el.scaleColor.addEventListener('change', () => { state.settings.scaleColor = el.scaleColor.value; persistSettings(); requestRender(); });
    el.scaleSize.addEventListener('change', () => { state.settings.scaleSize = el.scaleSize.value; persistSettings(); requestRender(); });
    el.chkScaleBar.addEventListener('change', () => { state.settings.showScaleBar = el.chkScaleBar.checked; persistSettings(); requestRender(); });
    el.chkRois.addEventListener('change', () => { state.settings.showRois = el.chkRois.checked; persistSettings(); requestRender(); });
    el.chkLabels.addEventListener('change', () => { state.settings.showLabels = el.chkLabels.checked; persistSettings(); requestRender(); });
    el.chkNav.addEventListener('change', () => { state.settings.showNav = el.chkNav.checked; persistSettings(); requestRender(); });
    el.briSlider.addEventListener('input', () => { state.settings.brightness = Number(el.briSlider.value); el.briVal.textContent = state.settings.brightness + '%'; persistSettings(); requestRender(); });
    el.conSlider.addEventListener('input', () => { state.settings.contrast = Number(el.conSlider.value); el.conVal.textContent = state.settings.contrast + '%'; persistSettings(); requestRender(); });

    // 快照弹窗
    $('#btnSnapClose').addEventListener('click', () => toggleModal(el.snapModal, false));
    $('#btnSnapCancel').addEventListener('click', () => toggleModal(el.snapModal, false));
    $('#btnSnapSave').addEventListener('click', doSaveSnapshot);
    el.snapRes.addEventListener('change', updateSnapInfo);
    el.snapCustomW.addEventListener('input', updateSnapInfo);
    el.snapModal.addEventListener('mousedown', (e) => { if (e.target === el.snapModal) toggleModal(el.snapModal, false); });

    // 帮助弹窗
    $('#btnHelpClose').addEventListener('click', () => toggleModal(el.helpModal, false));
    $('#btnHelpOk').addEventListener('click', () => toggleModal(el.helpModal, false));
    el.helpModal.addEventListener('mousedown', (e) => { if (e.target === el.helpModal) toggleModal(el.helpModal, false); });

    // 全局键盘
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', () => { state.spaceDown = false; });

    // 尺寸变化
    if (window.ResizeObserver) {
      const ro = new ResizeObserver(() => { sizeStage(); if (state.img && !state.userZoomed) { /* 保持当前视图中心 */ } });
      ro.observe(el.stageWrap);
    } else {
      window.addEventListener('resize', sizeStage);
    }
  }

  /* ============================ 自检（自动化测试用） ============================ */
  function setupTestHooks() {
    const T = {};
    T.loadSample = async () => {
      const q = new URLSearchParams(location.search);
      const p = q.get('testImage');
      if (!p) return 'no testImage';
      const name = U.baseName(p);
      state.files = [{ path: p, name: name, dir: U.dirName(p), size: 0, mtime: 0 }];
      state.suppressSave = true; // 自检不读写同目录的 .rois.json，保证每次运行结果一致
      state.history = []; persistHistory(); renderHistory(); updateBadges();
      renderFileList();
      await openFileAt(0, { silent: true });
      S.load([]); S.selectedId = null; S.emit();
      return 'loaded ' + name + ' ' + state.img.w + 'x' + state.img.h + ' pixels=' + (state.img.pixels ? 'yes' : 'no');
    };
    T.stepROIs = () => {
      const img = state.img;
      if (!img) return 'no image';
      // 1) 200×200 固定矩形框（对应塞维尔默认黑框）
      const cx = Math.round(img.w * 0.30), cy = Math.round(img.h * 0.42);
      const r1 = S.createRect(cx - 100, cy - 100, cx + 100, cy + 100);
      r1.name = '区域 1';
      S.add(r1);
      // 2) 多边形分析框（带抠除区）
      const pts = [[img.w * 0.52, img.h * 0.22], [img.w * 0.78, img.h * 0.18], [img.w * 0.86, img.h * 0.42], [img.w * 0.72, img.h * 0.56], [img.w * 0.55, img.h * 0.46]];
      const r2 = S.createPolygon(pts, 'polygon');
      r2.name = '区域 2';
      r2.holes = [[[img.w * 0.64, img.h * 0.30], [img.w * 0.72, img.h * 0.29], [img.w * 0.73, img.h * 0.38], [img.w * 0.65, img.h * 0.40]]];
      S.add(r2, false);
      // 3) 测距线
      const m = S.createLine('measure', [img.w * 0.08, img.h * 0.84], [img.w * 0.30, img.h * 0.84]);
      m.name = '测距 1';
      S.add(m, false);
      S.selectedId = r1.id;
      S.emit();
      return 'rois=' + S.rois.length + ' area1=' + G.roiArea(r1).toFixed(0) + ' area2=' + G.roiArea(r2).toFixed(0);
    };
    T.stepPolygon = () => {
      const img = state.img;
      const r = S.rois.find((x) => x.type === 'polygon');
      if (r) { S.selectedId = r.id; S.emit(); zoomToBBox(G.roiBBox(r), 0.7); }
      return 'ok';
    };
    T.stepAnalyze = () => {
      const r = S.rois.find((x) => x.type === 'rect');
      if (!r) return 'no rect';
      S.selectedId = r.id; S.emit();
      doAnalyze();
      doSaveResult();
      const out = { rect: r.analysis.metrics };
      // 2) 带抠除区的多边形分析框
      const r2 = S.rois.find((x) => x.type === 'polygon');
      if (r2) {
        S.selectedId = r2.id; S.emit();
        doAnalyze();
        doSaveResult();
        out.poly = r2.analysis.metrics;
      }
      // 3) 旋转 45° 的矩形：验证掩膜跟随 rot（面积不变，但取样区域不同）
      const img = state.img;
      const params = readAnalysisParams();
      const base = { type: 'rect', cx: Math.round(img.w * 0.30), cy: Math.round(img.h * 0.42), w: 200, h: 200, holes: [] };
      const a0 = window.IhcAnalysis.analyzeIHC(base, img.pixels, params);
      const a45 = window.IhcAnalysis.analyzeIHC(Object.assign({}, base, { rot: Math.PI / 4 }), img.pixels, params);
      const tot0 = a0.metrics.counts.tissue + a0.metrics.counts.blank;
      const tot45 = a45.metrics.counts.tissue + a45.metrics.counts.blank;
      out.rot = {
        area0: tot0, area45: tot45,
        tissue0: a0.metrics.tissueAreaUm2, tissue45: a45.metrics.tissueAreaUm2,
        okArea: Math.abs(tot45 - tot0) / tot0 < 0.05,
        okDiff: a45.metrics.tissueAreaUm2 !== a0.metrics.tissueAreaUm2
      };
      S.selectedId = r2 ? r2.id : r.id; S.emit();
      return JSON.stringify(out);
    };
    T.stepExports = async (outDir) => {
      const out = {};
      const st = state.settings;
      const roisBytes = Exporter.exportRoisXlsx(S.serialize(), st.mpp, st.unit, state.img.name);
      out.rois = await window.api.saveFileTo(outDir + '/test_rois.xlsx', roisBytes);
      const histBytes = Exporter.exportHistoryXlsx(state.history, st.mpp, st.unit);
      out.hist = await window.api.saveFileTo(outDir + '/test_history.xlsx', histBytes);
      return JSON.stringify(out);
    };
    T.stepSnapshot = async (outDir) => {
      const out = {};
      const can = buildSnapshotCanvas({ factor: 2, showAnnot: true, showMask: true, showScaleBar: true, scalePos: 'br', labelText: snapshotLabelText(), labelPos: 'tl' });
      const png = await Exporter.canvasToBytes(can, 'png');
      out.png = await window.api.saveFileTo(outDir + '/test_snapshot.png', png);
      const tif = await Exporter.canvasToBytes(can, 'tiff');
      out.tiff = await window.api.saveFileTo(outDir + '/test_snapshot.tif', tif);
      out.size = can.width + 'x' + can.height;
      return JSON.stringify(out);
    };
    window.__test = T;
  }

  /* ============================ 启动 ============================ */
  function init() {
    cacheEls();
    loadSettings();
    buildPalette();
    bindEvents();
    applySettingsToUI();
    S.onChange = () => {
      scheduleSave();
      renderRoiList();
      updatePropPanel();
      updateBadges();
      requestRender();
    };
    sizeStage();
    renderFileList();
    renderHistory();
    updateBadges();
    updateFileUI();
    setTool('select');
    setupTestHooks();
    // 视口初始尺寸
    setTimeout(sizeStage, 50);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
