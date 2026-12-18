/* 几何计算：ROI 面积 / 周长 / 包围盒 / 命中测试 / 多边形工具 */
(function () {
  'use strict';
  const G = {};

  G.dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  G.polyArea = (pts) => {
    let s = 0;
    for (let i = 0, n = pts.length; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(s) / 2;
  };

  G.polyPerim = (pts) => {
    let s = 0;
    for (let i = 0, n = pts.length; i < n; i++) s += G.dist(pts[i], pts[(i + 1) % n]);
    return s;
  };

  G.pointInPoly = (pt, pts) => {
    let inside = false;
    const x = pt[0], y = pt[1];
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  };

  G.distToSeg = (p, a, b) => {
    const vx = b[0] - a[0], vy = b[1] - a[1];
    const l2 = vx * vx + vy * vy;
    if (l2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    let t = ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - (a[0] + t * vx), p[1] - (a[1] + t * vy));
  };

  G.distToPoly = (p, pts, closed) => {
    let d = Infinity;
    const n = pts.length;
    const m = closed ? n : n - 1;
    for (let i = 0; i < m; i++) d = Math.min(d, G.distToSeg(p, pts[i], pts[(i + 1) % n]));
    return d;
  };

  G.bboxOfPoints = (pts) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) {
      if (p[0] < x0) x0 = p[0];
      if (p[0] > x1) x1 = p[0];
      if (p[1] < y0) y0 = p[1];
      if (p[1] > y1) y1 = p[1];
    }
    return [x0, y0, x1, y1];
  };

  G.rotPoint = (x, y, cx, cy, ang) => {
    const c = Math.cos(ang), s = Math.sin(ang);
    const dx = x - cx, dy = y - cy;
    return [cx + dx * c - dy * s, cy + dx * s + dy * c];
  };

  G.isBox = (roi) => roi.type === 'rect' || roi.type === 'ellipse';
  G.isLine = (roi) => roi.type === 'line' || roi.type === 'arrow' || roi.type === 'measure';
  G.isPoly = (roi) => roi.type === 'polygon' || roi.type === 'freehand';

  /* rect / ellipse 的四个角（世界坐标） */
  G.boxCorners = (roi) => {
    const cx = roi.cx, cy = roi.cy, hw = roi.w / 2, hh = roi.h / 2, a = roi.rot || 0;
    return [
      G.rotPoint(cx - hw, cy - hh, cx, cy, a),
      G.rotPoint(cx + hw, cy - hh, cx, cy, a),
      G.rotPoint(cx + hw, cy + hh, cx, cy, a),
      G.rotPoint(cx - hw, cy + hh, cx, cy, a)
    ];
  };

  G.roiCenter = (roi) => {
    if (G.isBox(roi)) return [roi.cx, roi.cy];
    const b = G.bboxOfPoints(roi.points);
    return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  };

  G.roiBBox = (roi) => {
    if (G.isBox(roi)) return G.bboxOfPoints(G.boxCorners(roi));
    return G.bboxOfPoints(roi.points);
  };

  G.ellipsePerimeter = (w, h) => {
    const a = w / 2, b = h / 2;
    const t = (a - b) / (a + b);
    return Math.PI * (a + b) * (1 + (3 * t * t) / (10 + Math.sqrt(4 - 3 * t * t)));
  };

  G.holeArea = (roi) => {
    let s = 0;
    if (roi.holes && roi.holes.length) for (const h of roi.holes) s += G.polyArea(h);
    return s;
  };

  /* 面积（px²），不含抠除区 */
  G.roiArea = (roi) => {
    let a = 0;
    if (roi.type === 'rect') a = roi.w * roi.h;
    else if (roi.type === 'ellipse') a = Math.PI * roi.w * roi.h / 4;
    else if (G.isPoly(roi)) a = G.polyArea(roi.points);
    else a = 0;
    a -= G.holeArea(roi);
    return Math.max(0, a);
  };

  /* 周长（px） */
  G.roiPerim = (roi) => {
    let p = 0;
    if (roi.type === 'rect') p = 2 * (roi.w + roi.h);
    else if (roi.type === 'ellipse') p = G.ellipsePerimeter(roi.w, roi.h);
    else if (G.isPoly(roi)) p = G.polyPerim(roi.points);
    else if (G.isLine(roi)) p = G.dist(roi.points[0], roi.points[1]);
    if (roi.holes && roi.holes.length) for (const h of roi.holes) p += G.polyPerim(h);
    return p;
  };

  /* 命中测试（tol 为图像坐标容差） */
  G.roiHit = (roi, p, tol) => {
    if (!roi.visible) return false;
    if (G.isBox(roi)) {
      const a = -(roi.rot || 0);
      const q = G.rotPoint(p[0], p[1], roi.cx, roi.cy, a);
      const hw = roi.w / 2 + tol, hh = roi.h / 2 + tol;
      if (roi.type === 'rect') return Math.abs(q[0] - roi.cx) <= hw && Math.abs(q[1] - roi.cy) <= hh;
      const dx = (q[0] - roi.cx) / hw, dy = (q[1] - roi.cy) / hh;
      return dx * dx + dy * dy <= 1;
    }
    if (G.isLine(roi)) return G.distToSeg(p, roi.points[0], roi.points[1]) <= Math.max(tol, 4 / 1);
    if (G.isPoly(roi)) {
      if (G.pointInPoly(p, roi.points)) return true;
      return G.distToPoly(p, roi.points, true) <= tol;
    }
    return false;
  };

  G.roiTranslate = (roi, dx, dy) => {
    if (G.isBox(roi)) { roi.cx += dx; roi.cy += dy; }
    else { for (const p of roi.points) { p[0] += dx; p[1] += dy; } }
    if (roi.holes) for (const h of roi.holes) for (const p of h) { p[0] += dx; p[1] += dy; }
  };

  G.rotatePoints = (pts, cx, cy, ang) => pts.map((p) => G.rotPoint(p[0], p[1], cx, cy, ang));

  /* Ramer–Douglas–Peucker 抽稀 */
  G.rdp = (pts, eps) => {
    if (pts.length < 3) return pts.slice();
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const seg = stack.pop();
      const a = pts[seg[0]], b = pts[seg[1]];
      let md = 0, mi = -1;
      for (let i = seg[0] + 1; i < seg[1]; i++) {
        const d = G.distToSeg(pts[i], a, b);
        if (d > md) { md = d; mi = i; }
      }
      if (md > eps && mi > 0) {
        keep[mi] = 1;
        stack.push([seg[0], mi], [mi, seg[1]]);
      }
    }
    const out = [];
    for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
    return out;
  };

  /* 把 rect/ellipse 转成顶点列表（用于旋转 / 导出等） */
  G.roiToPolygon = (roi) => {
    if (G.isBox(roi)) return G.boxCorners(roi);
    return roi.points.map((p) => [p[0], p[1]]);
  };

  window.G = G;
})();
