/* 标注 / 分析框：数据仓库 + 画布渲染 */
(function () {
  'use strict';

  const COLORS = ['#ff3b30', '#ff9500', '#ffd60a', '#2ec27e', '#22b8cf', '#4c8dff', '#a855f7', '#ff5fa2', '#e8edf5'];
  const TYPE_LABEL = { rect: '矩形', fixedRect: '固定矩形', ellipse: '椭圆', circle: '圆形', polygon: '多边形', freehand: '自由图形', line: '直线', arrow: '箭头', measure: '测距' };

  /* ============================ 仓库 ============================ */
  const S = {
    rois: [],
    selectedId: null,
    undoStack: [],
    redoStack: [],
    nextIndex: 1,
    prefix: '区域',
    onChange: null,
    colorCursor: 0
  };

  S.TYPE_LABEL = TYPE_LABEL;
  S.COLORS = COLORS;

  S.emit = () => { if (typeof S.onChange === 'function') S.onChange(); };
  S.snapshot = () => JSON.stringify(S.rois);

  S.pushUndo = () => {
    S.undoStack.push(S.snapshot());
    if (S.undoStack.length > 80) S.undoStack.shift();
    S.redoStack.length = 0;
  };

  S.undo = () => {
    if (!S.undoStack.length) return false;
    S.redoStack.push(S.snapshot());
    S.rois = JSON.parse(S.undoStack.pop());
    if (!S.find(S.selectedId)) S.selectedId = null;
    S.emit();
    return true;
  };

  S.redo = () => {
    if (!S.redoStack.length) return false;
    S.undoStack.push(S.snapshot());
    S.rois = JSON.parse(S.redoStack.pop());
    if (!S.find(S.selectedId)) S.selectedId = null;
    S.emit();
    return true;
  };

  S.find = (id) => S.rois.find((r) => r.id === id) || null;
  S.selected = () => S.find(S.selectedId);

  S.select = (id) => {
    if (S.selectedId === id) return;
    S.selectedId = id;
    S.emit();
  };

  S.load = (list) => {
    S.rois = Array.isArray(list) ? list : [];
    S.selectedId = null;
    S.undoStack = [];
    S.redoStack = [];
    S.resyncNames();
  };

  S.resyncNames = () => {
    let max = 0;
    for (const r of S.rois) {
      const m = /(\d+)\s*$/.exec(r.name || '');
      if (m) max = Math.max(max, parseInt(m[1], 10));
    }
    S.nextIndex = max + 1;
  };

  S.serialize = () => S.rois.map((r) => {
    const o = Object.assign({}, r);
    delete o._mask; // 运行期缓存不落盘
    return o;
  });

  S.newName = () => S.prefix + ' ' + (S.nextIndex++);

  S.nextColor = () => {
    const c = COLORS[S.colorCursor % (COLORS.length - 1)];
    S.colorCursor++;
    return c;
  };

  S.base = (type) => ({
    id: U.uid('roi'),
    type: type,
    name: S.newName(),
    color: S.nextColor(),
    visible: true,
    showArea: true,
    showPerim: true,
    locked: false,
    holes: [],
    analysis: null,
    analyzed: false
  });

  S.createRect = (x0, y0, x1, y1, type) => Object.assign(S.base(type || 'rect'), {
    cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: Math.abs(x1 - x0), h: Math.abs(y1 - y0), rot: 0
  });

  S.createEllipse = (x0, y0, x1, y1) => Object.assign(S.base('ellipse'), {
    cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: Math.abs(x1 - x0), h: Math.abs(y1 - y0), rot: 0
  });

  S.createPolygon = (points, type) => Object.assign(S.base(type || 'polygon'), {
    points: points.map((p) => [p[0], p[1]])
  });

  S.createLine = (type, a, b) => {
    const r = Object.assign(S.base(type), { points: [[a[0], a[1]], [b[0], b[1]]] });
    if (type === 'measure') { r.showArea = false; r.showPerim = false; }
    return r;
  };

  S.add = (roi, select) => {
    S.pushUndo();
    S.rois.push(roi);
    if (select !== false) S.selectedId = roi.id;
    S.emit();
    return roi;
  };

  S.remove = (id) => {
    const i = S.rois.findIndex((r) => r.id === id);
    if (i < 0) return false;
    S.pushUndo();
    S.rois.splice(i, 1);
    if (S.selectedId === id) S.selectedId = null;
    S.emit();
    return true;
  };

  S.clear = () => {
    if (!S.rois.length) return;
    S.pushUndo();
    S.rois = [];
    S.selectedId = null;
    S.emit();
  };

  S.duplicate = (roi, dx, dy) => {
    const c = U.deepCopy(roi);
    c.id = U.uid('roi');
    c.name = roi.name + ' 副本';
    c.analysis = null;
    c.analyzed = false;
    G.roiTranslate(c, dx || 24, dy || 24);
    S.pushUndo();
    S.rois.push(c);
    S.selectedId = c.id;
    S.emit();
    return c;
  };

  /* ============================ 渲染 ============================ */
  const R = {};

  function hexToRgb(hex) {
    const h = String(hex || '#ffffff').replace('#', '');
    const s = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const n = parseInt(s, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgba(hex, a) {
    const c = hexToRgb(hex);
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
  }
  function luminance(hex) {
    const c = hexToRgb(hex);
    return (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255;
  }

  function bboxScreen(view, roi) {
    const b = G.roiBBox(roi);
    const pts = [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]].map((p) => view.toScreen(p[0], p[1]));
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    return [x0, y0, x1, y1];
  }

  /* 把一个 ROI 的形状（含抠除区）加入当前路径（屏幕坐标） */
  function tracePath(ctx, view, roi) {
    const s = view.scale, u = view.ui || 1;
    if (roi.type === 'rect' || roi.type === 'ellipse') {
      const c = view.toScreen(roi.cx, roi.cy);
      ctx.save();
      ctx.translate(c[0], c[1]);
      ctx.rotate((roi.rot || 0) + view.rot);
      if (roi.type === 'rect') ctx.rect(-roi.w * s / 2, -roi.h * s / 2, roi.w * s, roi.h * s);
      else ctx.ellipse(0, 0, Math.max(0.01, roi.w * s / 2), Math.max(0.01, roi.h * s / 2), 0, 0, Math.PI * 2);
      ctx.restore();
    } else {
      const pts = roi.points;
      if (!pts || !pts.length) return;
      const p0 = view.toScreen(pts[0][0], pts[0][1]);
      ctx.moveTo(p0[0], p0[1]);
      for (let i = 1; i < pts.length; i++) {
        const p = view.toScreen(pts[i][0], pts[i][1]);
        ctx.lineTo(p[0], p[1]);
      }
      if (G.isPoly(roi)) ctx.closePath();
    }
    if (roi.holes && roi.holes.length && G.isPoly(roi)) {
      // 多边形自带的洞由 holes 绘制函数处理
    }
  }

  function traceHoles(ctx, view, roi) {
    if (!roi.holes || !roi.holes.length) return;
    for (const h of roi.holes) {
      if (!h.length) continue;
      const p0 = view.toScreen(h[0][0], h[0][1]);
      ctx.moveTo(p0[0], p0[1]);
      for (let i = 1; i < h.length; i++) {
        const p = view.toScreen(h[i][0], h[i][1]);
        ctx.lineTo(p[0], p[1]);
      }
      ctx.closePath();
    }
  }

  function drawArrowHead(ctx, a, b, color, size) {
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const L = size || 12;
    ctx.save();
    ctx.translate(b[0], b[1]);
    ctx.rotate(ang);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-L, -L * 0.45);
    ctx.lineTo(-L * 0.72, 0);
    ctx.lineTo(-L, L * 0.45);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }

  function drawPill(ctx, x, y, lines, opts) {
    // lines: [{text, color, bold}]  opts: {align:'left'|'right', ui, bg, border, padX, padY, font, lineH}
    const u = opts.ui || 1;
    const font = opts.font || ((opts.bold ? '600 ' : '') + Math.round(11.5 * u) + 'px "Microsoft YaHei", "Segoe UI", sans-serif');
    ctx.save();
    ctx.font = font;
    ctx.textBaseline = 'top';
    let w = 0;
    for (const ln of lines) w = Math.max(w, ctx.measureText(ln.text).width);
    const padX = (opts.padX === undefined ? 6 : opts.padX) * u;
    const padY = (opts.padY === undefined ? 3.5 : opts.padY) * u;
    const lh = (opts.lineH || 15) * u;
    const bw = w + padX * 2, bh = lines.length * lh + padY * 2 - (lh - 12 * u);
    let bx = x, by = y;
    if (opts.align === 'right') bx = x - bw;
    if (opts.align === 'center') bx = x - bw / 2;
    if (opts.above) by = y - bh;
    // 背景
    ctx.fillStyle = opts.bg || 'rgba(13,16,22,0.82)';
    roundRect(ctx, bx, by, bw, bh, 4 * u);
    ctx.fill();
    if (opts.border) {
      ctx.strokeStyle = opts.border;
      ctx.lineWidth = Math.max(1, u);
      roundRect(ctx, bx, by, bw, bh, 4 * u);
      ctx.stroke();
    }
    ctx.fillStyle = opts.color || '#ffffff';
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (ln.color) ctx.fillStyle = ln.color;
      ctx.fillText(ln.text, bx + padX, by + padY + i * lh);
    }
    ctx.restore();
    return { x: bx, y: by, w: bw, h: bh };
  }

  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /* 画一个 ROI */
  R.drawRoi = function (ctx, view, roi, opts) {
    opts = opts || {};
    const u = view.ui || 1;
    const selected = opts.selectedId === roi.id;
    const color = roi.color || '#ff3b30';
    const lw = (selected ? 2.3 : 1.6) * u;

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // 填充
    if (G.isPoly(roi) || roi.type === 'rect' || roi.type === 'ellipse') {
      ctx.beginPath();
      tracePath(ctx, view, roi);
      traceHoles(ctx, view, roi);
      ctx.fillStyle = rgba(selected ? color : color, selected ? 0.14 : (opts.fillAll ? 0.07 : 0.05));
      ctx.fill('evenodd');
    }

    // 描边
    ctx.beginPath();
    tracePath(ctx, view, roi);
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    if (roi.type === 'measure') ctx.setLineDash([7 * u, 5 * u]);
    ctx.stroke();
    ctx.setLineDash([]);

    // 抠除区描边
    if (roi.holes && roi.holes.length) {
      ctx.beginPath();
      traceHoles(ctx, view, roi);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.2 * u, lw * 0.8);
      ctx.setLineDash([5 * u, 4 * u]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 箭头头部
    if (roi.type === 'arrow') {
      const a = view.toScreen(roi.points[0][0], roi.points[0][1]);
      const b = view.toScreen(roi.points[1][0], roi.points[1][1]);
      drawArrowHead(ctx, a, b, color, 13 * u);
    }

    // 已分析：红框标记
    if (roi.analyzed) {
      const bb = bboxScreen(view, roi);
      ctx.strokeStyle = '#ff3b30';
      ctx.lineWidth = 2.4 * u;
      ctx.setLineDash([]);
      roundRect(ctx, bb[0] - 5 * u, bb[1] - 5 * u, bb[2] - bb[0] + 10 * u, bb[3] - bb[1] + 10 * u, 3 * u);
      ctx.stroke();
    }

    // 标签
    if (opts.showLabels !== false && roi.visible) {
      const lines = [];
      if (roi.name) lines.push({ text: roi.name, color: '#ffffff' });
      if (roi.type === 'measure') {
        lines.push({ text: U.fmtLen(G.roiPerim(roi), opts.mpp, opts.unit), color: '#9fd0ff' });
      } else {
        const parts = [];
        if (roi.showArea && !G.isLine(roi)) parts.push(U.fmtArea(G.roiArea(roi), opts.mpp, opts.unit));
        if (roi.showPerim && !G.isLine(roi)) parts.push(U.fmtLen(G.roiPerim(roi), opts.mpp, opts.unit));
        if (parts.length) lines.push({ text: parts.join(' · '), color: '#b8c6dc' });
        if (roi.holes && roi.holes.length) lines.push({ text: '含抠除区 ×' + roi.holes.length, color: '#ff9aa0' });
      }
      if (lines.length) {
        const bb = bboxScreen(view, roi);
        const above = bb[1] > 44 * u;
        drawPill(ctx, bb[0], above ? bb[1] - 4 * u : bb[3] + 5 * u, lines, {
          ui: u, above: above, border: selected ? color : null, bold: selected
        });
      }
    }
    ctx.restore();
  };

  /* 计算选中 ROI 的手柄（图像坐标 + 屏幕坐标） */
  R.getHandles = function (roi, view) {
    const out = [];
    const s = view.scale;
    const rotOff = 26 / s;
    if (roi.type === 'rect' || roi.type === 'ellipse') {
      const axs = [-1, 0, 1];
      for (const ay of [-1, 0, 1]) {
        for (const ax of axs) {
          if (ax === 0 && ay === 0) continue;
          const lx = roi.cx + ax * roi.w / 2, ly = roi.cy + ay * roi.h / 2;
          const p = G.rotPoint(lx, ly, roi.cx, roi.cy, roi.rot || 0);
          out.push({ kind: 'box', ax: ax, ay: ay, x: p[0], y: p[1] });
        }
      }
      const rp = G.rotPoint(roi.cx, roi.cy - roi.h / 2 - rotOff, roi.cx, roi.cy, roi.rot || 0);
      out.push({ kind: 'rot', x: rp[0], y: rp[1] });
    } else if (G.isPoly(roi)) {
      const pts = roi.points;
      for (let i = 0; i < pts.length; i++) {
        out.push({ kind: 'vert', idx: i, x: pts[i][0], y: pts[i][1] });
        const a = pts[i], b = pts[(i + 1) % pts.length];
        out.push({ kind: 'mid', idx: i, x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 });
      }
      const bb = G.bboxOfPoints(pts);
      out.push({ kind: 'rot', x: (bb[0] + bb[2]) / 2, y: bb[1] - rotOff });
    } else if (G.isLine(roi)) {
      out.push({ kind: 'end', idx: 0, x: roi.points[0][0], y: roi.points[0][1] });
      out.push({ kind: 'end', idx: 1, x: roi.points[1][0], y: roi.points[1][1] });
    }
    for (const h of out) {
      const p = view.toScreen(h.x, h.y);
      h.sx = p[0]; h.sy = p[1];
    }
    return out;
  };

  R.drawHandles = function (ctx, view, roi, handles, hot) {
    const u = view.ui || 1;
    const color = roi.color || '#ff3b30';
    ctx.save();
    // 旋转手柄连线
    const rotH = handles.find((h) => h.kind === 'rot');
    if (rotH) {
      let base;
      if (roi.type === 'rect' || roi.type === 'ellipse') base = view.toScreen(roi.cx, roi.cy - roi.h / 2);
      else { const bb = G.bboxOfPoints(roi.points); base = view.toScreen((bb[0] + bb[2]) / 2, bb[1]); }
      base = G.rotPoint(base[0], base[1], 0, 0, 0);
      // 旋转后的顶边中点：用图像坐标算再转屏幕
      let bx, by;
      if (roi.type === 'rect' || roi.type === 'ellipse') {
        const p = G.rotPoint(roi.cx, roi.cy - roi.h / 2, roi.cx, roi.cy, roi.rot || 0);
        const sp = view.toScreen(p[0], p[1]); bx = sp[0]; by = sp[1];
      } else { bx = base[0]; by = base[1]; }
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(rotH.sx, rotH.sy);
      ctx.strokeStyle = rgba('#ffffff', 0.55);
      ctx.lineWidth = 1 * u;
      ctx.stroke();
    }
    for (const h of handles) {
      const isHot = hot && hot.kind === h.kind && hot.idx === h.idx && hot.ax === h.ax && hot.ay === h.ay;
      if (h.kind === 'rot') {
        ctx.beginPath();
        ctx.arc(h.sx, h.sy, 5.2 * u, 0, Math.PI * 2);
        ctx.fillStyle = isHot ? color : '#ffffff';
        ctx.fill();
        ctx.lineWidth = 1.6 * u;
        ctx.strokeStyle = color;
        ctx.stroke();
      } else if (h.kind === 'mid') {
        ctx.beginPath();
        ctx.arc(h.sx, h.sy, 3.4 * u, 0, Math.PI * 2);
        ctx.fillStyle = isHot ? color : 'rgba(255,255,255,0.85)';
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.3 * u;
        ctx.stroke();
      } else {
        const r = 4.2 * u;
        ctx.fillStyle = isHot ? color : '#ffffff';
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6 * u;
        if (h.kind === 'vert' || h.kind === 'end') {
          ctx.beginPath();
          ctx.arc(h.sx, h.sy, r, 0, Math.PI * 2);
          ctx.fill(); ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.rect(h.sx - r, h.sy - r, r * 2, r * 2);
          ctx.fill(); ctx.stroke();
        }
      }
    }
    ctx.restore();
  };

  /* 绘制“正在绘制中”的预览 */
  R.drawPending = function (ctx, view, pending, opts) {
    if (!pending) return;
    const u = view.ui || 1;
    const s = view.scale;
    const color = pending.color || '#4c8dff';
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8 * u;
    ctx.setLineDash([6 * u, 4 * u]);

    const sp = (p) => view.toScreen(p[0], p[1]);
    const k = pending.kind;

    if (k === 'rect' || k === 'ellipse' || k === 'holeRect') {
      const a = sp(pending.pts[0]), b = sp(pending.cursor);
      const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]), w = Math.abs(b[0] - a[0]), h = Math.abs(b[1] - a[1]);
      ctx.beginPath();
      if (k === 'ellipse') ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      else ctx.rect(x, y, w, h);
      ctx.fillStyle = rgba(color, 0.08);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      // 尺寸提示
      const wImg = Math.abs(pending.cursor[0] - pending.pts[0][0]), hImg = Math.abs(pending.cursor[1] - pending.pts[0][1]);
      drawPill(ctx, x + w / 2, y + h + 6 * u, [{ text: Math.round(wImg) + ' × ' + Math.round(hImg) + ' px' }], { ui: u, align: 'center' });
    } else if (k === 'line' || k === 'arrow' || k === 'measure') {
      const a = sp(pending.pts[0]), b = sp(pending.cursor);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
      ctx.setLineDash([]);
      if (k === 'arrow') drawArrowHead(ctx, a, b, color, 13 * u);
      const lenPx = G.dist(pending.pts[0], pending.cursor);
      drawPill(ctx, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 26 * u, [{ text: U.fmtLen(lenPx, opts.mpp, opts.unit) }], { ui: u, align: 'center' });
    } else if (k === 'polygon' || k === 'hole' || k === 'freehand') {
      const pts = pending.pts.map(sp);
      ctx.beginPath();
      if (pts.length) {
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        if (k === 'freehand') {
          ctx.stroke();
        } else if (pending.cursor) {
          const c = sp(pending.cursor);
          ctx.lineTo(c[0], c[1]);
          ctx.stroke();
          if (pts.length >= 2) {
            ctx.setLineDash([3 * u, 4 * u]);
            ctx.beginPath();
            ctx.moveTo(c[0], c[1]);
            ctx.lineTo(pts[0][0], pts[0][1]);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        }
      }
      if (k !== 'freehand') {
        ctx.setLineDash([]);
        for (let i = 0; i < pts.length; i++) {
          const isFirst = i === 0 && pts.length >= 3;
          ctx.beginPath();
          ctx.arc(pts[i][0], pts[i][1], (isFirst ? 5 : 3.6) * u, 0, Math.PI * 2);
          ctx.fillStyle = isFirst ? color : '#ffffff';
          ctx.fill();
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.5 * u;
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  };

  /* 固定尺寸框的“幽灵”预览 */
  R.drawGhost = function (ctx, view, ghost) {
    if (!ghost) return;
    const u = view.ui || 1;
    const c = view.toScreen(ghost.cx, ghost.cy);
    const s = view.scale;
    ctx.save();
    ctx.strokeStyle = 'rgba(120,170,255,0.85)';
    ctx.lineWidth = 1.4 * u;
    ctx.setLineDash([5 * u, 4 * u]);
    ctx.beginPath();
    if (ghost.kind === 'fixedCircle') ctx.ellipse(c[0], c[1], ghost.w * s / 2, ghost.h * s / 2, 0, 0, Math.PI * 2);
    else ctx.rect(c[0] - ghost.w * s / 2, c[1] - ghost.h * s / 2, ghost.w * s, ghost.h * s);
    ctx.stroke();
    ctx.restore();
  };

  /* 标尺 */
  function niceLength(raw) {
    if (!(raw > 0)) return 1;
    const exp = Math.floor(Math.log10(raw));
    const base = raw / Math.pow(10, exp);
    let m = 1;
    if (base >= 5) m = 5; else if (base >= 2) m = 2; else m = 1;
    return m * Math.pow(10, exp);
  }

  R.niceLength = niceLength;

  R.drawScaleBar = function (ctx, view, opts) {
    if (!opts.showScaleBar || !opts.mpp) return;
    const u = view.ui || 1;
    const k = ({ s: 0.82, m: 1, l: 1.22 }[opts.scaleSize || 'm'] || 1) * u;
    const target = 112 * k;
    const umPerPx = opts.mpp / view.scale;
    if (!(umPerPx > 0)) return;
    const niceUm = niceLength(target * umPerPx);
    const barPx = niceUm / umPerPx;
    const label = niceUm >= 1000 ? (niceUm / 1000) + ' mm' : (niceUm < 1 ? niceUm.toFixed(2) : niceUm) + ' µm';
    const fontSize = Math.round(12 * k);
    const W = view.W, H = view.H;
    const margin = 18 * k;
    const tick = 6 * k;
    const pos = opts.scalePos || 'br';

    ctx.save();
    ctx.font = '600 ' + fontSize + 'px "Microsoft YaHei", "Segoe UI", sans-serif';
    ctx.textBaseline = 'alphabetic';
    const tw = ctx.measureText(label).width;
    const totalW = Math.max(barPx, tw);
    let x0, y0; // 标尺线左端 & 基线 y
    if (pos === 'br') { x0 = W - margin - totalW; y0 = H - margin; }
    else if (pos === 'bl') { x0 = margin; y0 = H - margin; }
    else if (pos === 'tr') { x0 = W - margin - totalW; y0 = margin + fontSize + 8 * k; }
    else { x0 = margin; y0 = margin + fontSize + 8 * k; }
    const x1 = x0 + barPx;

    let color = opts.scaleColor || 'auto';
    const auto = color === 'auto';
    if (auto) color = '#ffffff';
    const dark = luminance(color) < 0.5;

    const drawBar = (col, lw, dy) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = lw;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(x0, y0 + dy);
      ctx.lineTo(x1, y0 + dy);
      ctx.moveTo(x0, y0 + dy - tick); ctx.lineTo(x0, y0 + dy + tick * 0.35);
      ctx.moveTo(x1, y0 + dy - tick); ctx.lineTo(x1, y0 + dy + tick * 0.35);
      ctx.stroke();
    };

    if (auto) {
      // 自动：白色文字 + 深色描边，适配明场/荧光
      ctx.lineJoin = 'round';
      const lw = Math.max(2.6 * u, 2.6 * k);
      ctx.strokeStyle = 'rgba(0,0,0,0.72)';
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(x0, y0); ctx.lineTo(x1, y0);
      ctx.moveTo(x0, y0 - tick); ctx.lineTo(x0, y0 + tick * 0.35);
      ctx.moveTo(x1, y0 - tick); ctx.lineTo(x1, y0 + tick * 0.35);
      ctx.stroke();
      ctx.lineWidth = Math.max(1.6 * u, 1.6 * k);
      drawBar('#ffffff', Math.max(1.6 * u, 1.6 * k), 0);
      const tx = x0 + (barPx - tw) / 2;
      ctx.textAlign = 'left';
      ctx.strokeText(label, tx, y0 - tick - 5 * k);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, tx, y0 - tick - 5 * k);
    } else {
      drawBar(color, Math.max(2 * k, 2 * u), 0);
      const tx = x0 + (barPx - tw) / 2;
      ctx.textAlign = 'left';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = dark ? 'rgba(255,255,255,0.65)' : 'rgba(0,0,0,0.55)';
      ctx.lineWidth = 2.4 * k;
      ctx.strokeText(label, tx, y0 - tick - 5 * k);
      ctx.fillStyle = color;
      ctx.fillText(label, tx, y0 - tick - 5 * k);
    }
    ctx.restore();
  };

  /* 角落标签（快照用） */
  R.drawCornerLabel = function (ctx, view, text, corner, ui) {
    const W = view.W, H = view.H;
    const k = ui || 1;
    const margin = 14 * k;
    const lines = text.split('\n');
    ctx.save();
    ctx.font = '600 ' + Math.round(12.5 * k) + 'px "Microsoft YaHei", "Segoe UI", sans-serif';
    const lh = 18 * k;
    let mw = 0;
    for (const l of lines) mw = Math.max(mw, ctx.measureText(l).width);
    const padX = 9 * k, padY = 6 * k;
    const bw = mw + padX * 2, bh = lines.length * lh + padY * 2 - (lh - 12.5 * k);
    let bx = corner.indexOf('l') >= 0 ? margin : W - margin - bw;
    let by = corner.indexOf('t') >= 0 ? margin : H - margin - bh;
    ctx.fillStyle = 'rgba(10,13,18,0.72)';
    roundRect(ctx, bx, by, bw, bh, 5 * k);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'top';
    for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], bx + padX, by + padY + i * lh);
    ctx.restore();
  };

  /* 分析图遮罩（图像坐标，随图旋转） */
  R.drawMask = function (ctx, view, mask) {
    if (!mask || !mask.canvas) return;
    ctx.save();
    ctx.translate(view.tx, view.ty);
    ctx.rotate(view.rot);
    ctx.scale(view.scale, view.scale);
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = mask.alpha === undefined ? 0.62 : mask.alpha;
    const b = mask.bbox;
    ctx.drawImage(mask.canvas, b[0], b[1], b[2] - b[0], b[3] - b[1]);
    ctx.restore();
  };

  window.RoiStore = S;
  window.RoiRender = R;
})();
