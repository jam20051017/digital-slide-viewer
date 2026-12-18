/*
 * 图像查看器 + 区域框（方框框 / 多边形 / 抠除）交互 + 塞维尔结果叠加层
 * 坐标系说明：
 *  - 图像坐标（image coords）：原图 level0 像素坐标 (0..W-1, 0..H-1)，与塞维尔后端 pos_level0 / add_annotation 一致
 *  - 旋转：仅作显示（视图旋转，顺时针为正），计算始终在图像坐标系进行（rotation_angle=0）
 *  - 屏幕坐标 = (ox + zoom * r.x, oy + zoom * r.y)，其中 r = R(rot)·(p - c) + c，c=(W/2,H/2)
 */
(function () {
  'use strict';
  const MIN_SIZE = 20;

  class Viewer {
    constructor(canvas, cb) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.cb = cb || {};
      this.imgEl = null;
      this.W = 0; this.H = 0;
      this.rot = 0;
      this.zoom = 1; this.ox = 0; this.oy = 0;
      this.roi = null;       // { mode:'base'|'polygon', rect:{x,y,w,h}, pts:[[x,y]...], holes:[[[x,y]...]], name, visible }
      this.overlay = null;   // { bbox:{x,y,w,h}, img:Image, oriImg:Image, opacity, showOrigin }
      this.drawKind = null;  // null | 'main' | 'hole'
      this.drawPts = [];
      this.hoverImg = null;
      this.spaceDown = false;
      this.drag = null;
      this.maxPrev = null;
      this._bind();
      this._ro = new ResizeObserver(() => { this.render(); });
      this._ro.observe(canvas);
    }

    /* ---------------- 坐标变换 ---------------- */
    _c() { return { x: this.W / 2, y: this.H / 2 }; }
    _rad() { return this.rot * Math.PI / 180; }
    imgToScr(p) {
      const c = this._c(), a = this._rad();
      const dx = p[0] - c.x, dy = p[1] - c.y;
      const rx = c.x + dx * Math.cos(a) - dy * Math.sin(a);
      const ry = c.y + dx * Math.sin(a) + dy * Math.cos(a);
      return { x: this.ox + this.zoom * rx, y: this.oy + this.zoom * ry };
    }
    scrToImg(sx, sy) {
      const c = this._c(), a = this._rad();
      const rx = (sx - this.ox) / this.zoom, ry = (sy - this.oy) / this.zoom;
      const dx = rx - c.x, dy = ry - c.y;
      return [c.x + dx * Math.cos(a) + dy * Math.sin(a), c.y - dx * Math.sin(a) + dy * Math.cos(a)];
    }
    _evtPt(e) {
      const r = this.canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }
    _clampPt(p) {
      return [U.clamp(p[0], 0, Math.max(0, this.W - 1)), U.clamp(p[1], 0, Math.max(0, this.H - 1))];
    }

    /* ---------------- 视图 ---------------- */
    setImage(imgEl, W, H) {
      this.imgEl = imgEl; this.W = W; this.H = H;
      this.roi = null; this.overlay = null; this.drawKind = null; this.drawPts = [];
      this.fit();
    }
    fit() {
      if (!this.imgEl || !this.W) return;
      const cw = this.canvas.clientWidth || 800, ch = this.canvas.clientHeight || 600;
      const rad = this._rad();
      const bw = Math.abs(this.W * Math.cos(rad)) + Math.abs(this.H * Math.sin(rad));
      const bh = Math.abs(this.W * Math.sin(rad)) + Math.abs(this.H * Math.cos(rad));
      const z = Math.min((cw - 40) / bw, (ch - 40) / bh);
      this.zoom = Math.max(0.01, z);
      const c = this._c();
      // 旋转后图像包围盒中心相对画布中心对齐
      this.ox = cw / 2 - this.zoom * c.x;
      this.oy = ch / 2 - this.zoom * c.y;
      this._emitZoom(); this.render();
    }
    setRotation(deg) {
      const old = this.rot;
      let nd = ((deg % 360) + 360) % 360;
      if (nd === old) return;
      // 保持视图中心对应的图像点不变
      const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
      const centerImg = this.scrToImg(cw / 2, ch / 2);
      this.rot = nd;
      const c = this._c(), a = this._rad();
      const dx = centerImg[0] - c.x, dy = centerImg[1] - c.y;
      const rx = c.x + dx * Math.cos(a) - dy * Math.sin(a);
      const ry = c.y + dx * Math.sin(a) + dy * Math.cos(a);
      this.ox = cw / 2 - this.zoom * rx;
      this.oy = ch / 2 - this.zoom * ry;
      this.render();
    }
    zoomAt(sx, sy, z) {
      const z2 = U.clamp(z, 0.01, 40);
      const img = this.scrToImg(sx, sy);
      this.zoom = z2;
      const p = this.imgToScr(img);
      this.ox += sx - p.x; this.oy += sy - p.y;
      this._emitZoom(); this.render();
    }
    zoomBy(k, sx, sy) {
      const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
      this.zoomAt(sx === undefined ? cw / 2 : sx, sy === undefined ? ch / 2 : sy, this.zoom * k);
    }
    _emitZoom() { if (this.cb.onZoom) this.cb.onZoom(this.zoom); }

    /* ---------------- 数据 ---------------- */
    setROI(roi) { this.roi = roi; this.maxPrev = null; this.render(); }
    setOverlay(ov) { this.overlay = ov; this.render(); }
    startDraw(kind) {
      if (!this.roi) return;
      this.drawKind = kind;
      this.drawPts = [];
      this.render();
      if (this.cb.onDrawState) this.cb.onDrawState(kind);
    }
    cancelDraw() {
      if (!this.drawKind) return;
      this.drawKind = null; this.drawPts = [];
      this.render();
      if (this.cb.onDrawState) this.cb.onDrawState(null);
    }
    closeDraw() {
      if (!this.drawKind) return false;
      if (this.drawPts.length < 3) { U.toast('至少需要 3 个顶点才能闭合', true); return false; }
      const kind = this.drawKind, pts = this.drawPts.map((p) => [Math.round(p[0]), Math.round(p[1])]);
      this.drawKind = null; this.drawPts = [];
      if (kind === 'main') {
        this.roi.pts = pts; this.roi.holes = []; this.roi.mode = 'polygon';
      } else {
        this.roi.holes = this.roi.holes || [];
        this.roi.holes.push(pts);
      }
      this.render();
      if (this.cb.onDrawState) this.cb.onDrawState(null);
      if (this.cb.onChange) this.cb.onChange();
      return true;
    }
    clearHoles() {
      if (!this.roi) return;
      this.roi.holes = [];
      this.render();
      if (this.cb.onChange) this.cb.onChange();
    }
    /* 用当前矩形初始化多边形（切到多边形模式时） */
    ensurePolygonFromRect() {
      if (!this.roi) return;
      if (!this.roi.pts || this.roi.pts.length < 3) {
        const r = this.roi.rect;
        this.roi.pts = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]].map((p) => [Math.round(p[0]), Math.round(p[1])]);
        this.roi.holes = this.roi.holes || [];
      }
    }
    /* 当前 ROI 的包围盒（图像坐标） */
    roiBBox() {
      const roi = this.roi;
      if (!roi) return null;
      if (roi.mode === 'base') {
        const r = roi.rect;
        return { x: r.x, y: r.y, w: r.w, h: r.h };
      }
      const b = Cal.polyBBox(roi.pts || []);
      return { x: b.x, y: b.y, w: Math.max(1, b.w), h: Math.max(1, b.h) };
    }

    /* ---------------- 命中测试 ---------------- */
    _hitRectHandle(sx, sy) {
      const r = this.roi.rect;
      const hs = this._rectHandles(r);
      for (let i = 0; i < hs.length; i++) {
        const s = this.imgToScr(hs[i]);
        if (Math.abs(s.x - sx) <= 9 && Math.abs(s.y - sy) <= 9) return i;
      }
      return -1;
    }
    _rectHandles(r) {
      const x = r.x, y = r.y, w = r.w, h = r.h;
      return [
        [x, y], [x + w / 2, y], [x + w, y],
        [x + w, y + h / 2], [x + w, y + h], [x + w / 2, y + h],
        [x, y + h], [x, y + h / 2]
      ];
    }
    _hitVertex(sx, sy, tolPx) {
      const roi = this.roi, tol = tolPx || 9;
      let best = null, bd = tol;
      (roi.pts || []).forEach((p, i) => {
        const s = this.imgToScr(p), d = Math.hypot(s.x - sx, s.y - sy);
        if (d < bd) { bd = d; best = { kind: 'main', index: i }; }
      });
      (roi.holes || []).forEach((h, hi) => h.forEach((p, i) => {
        const s = this.imgToScr(p), d = Math.hypot(s.x - sx, s.y - sy);
        if (d < bd) { bd = d; best = { kind: 'hole', hi: hi, index: i }; }
      }));
      return best;
    }
    _hitPoly(sx, sy) {
      const roi = this.roi;
      const p = this.scrToImg(sx, sy);
      const inside = G.pointInPoly(p, roi.pts || []);
      return inside;
    }

    /* ---------------- 事件 ---------------- */
    _bind() {
      const cv = this.canvas;
      cv.addEventListener('wheel', (e) => {
        if (!this.imgEl) return;
        e.preventDefault();
        const p = this._evtPt(e);
        const k = Math.exp(-e.deltaY * 0.0016);
        this.zoomAt(p.x, p.y, this.zoom * k);
      }, { passive: false });

      cv.addEventListener('mousedown', (e) => {
        if (!this.imgEl) return;
        const p = this._evtPt(e);
        if (e.button === 1 || this.spaceDown) {
          this.drag = { type: 'pan', sx: p.x, sy: p.y, ox: this.ox, oy: this.oy };
          e.preventDefault();
          return;
        }
        if (e.button !== 0) return;
        if (this.drawKind) return; // 绘制模式由 click 加点
        if (!this.roi) {
          this.drag = { type: 'pan', sx: p.x, sy: p.y, ox: this.ox, oy: this.oy };
          return;
        }
        if (this.roi.mode === 'base') {
          const hi = this._hitRectHandle(p.x, p.y);
          if (hi >= 0) {
            const r = this.roi.rect;
            this.drag = { type: 'resize', handle: hi, start: Object.assign({}, r), img0: this.scrToImg(p.x, p.y), sx: p.x, sy: p.y };
            return;
          }
          const img = this.scrToImg(p.x, p.y), r = this.roi.rect;
          if (img[0] >= r.x && img[0] <= r.x + r.w && img[1] >= r.y && img[1] <= r.y + r.h) {
            this.drag = { type: 'move', img0: img, start: Object.assign({}, r), sx: p.x, sy: p.y };
            return;
          }
          this.drag = { type: 'pan', sx: p.x, sy: p.y, ox: this.ox, oy: this.oy };
          return;
        }
        // polygon mode
        const v = this._hitVertex(p.x, p.y);
        if (v) {
          this.drag = { type: 'vertex', v: v, img0: this.scrToImg(p.x, p.y), sx: p.x, sy: p.y };
          return;
        }
        if (this._hitPoly(p.x, p.y)) {
          this.drag = { type: 'movepoly', img0: this.scrToImg(p.x, p.y), pts0: this.roi.pts.map((q) => q.slice()), holes0: (this.roi.holes || []).map((h) => h.map((q) => q.slice())), sx: p.x, sy: p.y };
          return;
        }
        this.drag = { type: 'pan', sx: p.x, sy: p.y, ox: this.ox, oy: this.oy };
      });

      cv.addEventListener('mousemove', (e) => {
        const p = this._evtPt(e);
        if (this.imgEl) {
          const img = this.scrToImg(p.x, p.y);
          this.hoverImg = img;
          if (this.cb.onCursor) this.cb.onCursor(img);
        }
        if (this.drawKind) {
          this.render();
          return;
        }
        if (this.drag) {
          const d = this.drag;
          if (d.type === 'pan') {
            this.ox = d.ox + (p.x - d.sx); this.oy = d.oy + (p.y - d.sy);
            this.render();
            return;
          }
          const img = this.scrToImg(p.x, p.y);
          const dx = img[0] - d.img0[0], dy = img[1] - d.img0[1];
          if (d.type === 'move') {
            const r = this.roi.rect;
            r.x = U.clamp(d.start.x + dx, 0, this.W - 1 - r.w);
            r.y = U.clamp(d.start.y + dy, 0, this.H - 1 - r.h);
          } else if (d.type === 'resize') {
            this._resizeRect(d.start, d.handle, img);
          } else if (d.type === 'vertex') {
            const q = this._clampPt(img);
            if (d.v.kind === 'main') this.roi.pts[d.v.index] = [Math.round(q[0]), Math.round(q[1])];
            else this.roi.holes[d.v.hi][d.v.index] = [Math.round(q[0]), Math.round(q[1])];
          } else if (d.type === 'movepoly') {
            const np = (q) => [Math.round(U.clamp(q[0] + dx, 0, this.W - 1)), Math.round(U.clamp(q[1] + dy, 0, this.H - 1))];
            this.roi.pts = d.pts0.map(np);
            this.roi.holes = d.holes0.map((h) => h.map(np));
          }
          this.render();
          if (this.cb.onChange) this.cb.onChange();
          return;
        }
        // 悬停光标
        if (!this.roi || !this.imgEl) return;
        let cur = 'default';
        if (this.roi.mode === 'base') {
          const hi = this._hitRectHandle(p.x, p.y);
          if (hi >= 0) cur = ['nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize'][hi];
          else {
            const img = this.scrToImg(p.x, p.y), r = this.roi.rect;
            if (img[0] >= r.x && img[0] <= r.x + r.w && img[1] >= r.y && img[1] <= r.y + r.h) cur = 'move';
          }
        } else {
          if (this._hitVertex(p.x, p.y)) cur = 'pointer';
          else if (this._hitPoly(p.x, p.y)) cur = 'move';
        }
        cv.style.cursor = cur;
      });

      window.addEventListener('mouseup', () => {
        if (this.drag) { this.drag = null; if (this.cb.onChange) this.cb.onChange(); }
      });

      cv.addEventListener('click', (e) => {
        if (!this.imgEl || !this.drawKind || e.button !== 0) return;
        if (e.detail > 1) return; // 双击由 dblclick 处理
        const p = this._evtPt(e);
        const img = this._clampPt(this.scrToImg(p.x, p.y));
        this.drawPts.push([Math.round(img[0]), Math.round(img[1])]);
        this.render();
      });

      cv.addEventListener('dblclick', (e) => {
        if (!this.imgEl) return;
        if (this.drawKind) { e.preventDefault(); this.closeDraw(); return; }
        if (!this.roi) return;
        const p = this._evtPt(e);
        if (this.roi.mode === 'base') {
          const img = this.scrToImg(p.x, p.y), r = this.roi.rect;
          if (img[0] >= r.x && img[0] <= r.x + r.w && img[1] >= r.y && img[1] <= r.y + r.h) {
            // 塞维尔：双击到黑框最大计算范围（铺满整幅图像，边界取 W-1 / H-1）
            if (!this.maxPrev) {
              this.maxPrev = Object.assign({}, r);
              r.x = 0; r.y = 0; r.w = this.W - 1; r.h = this.H - 1;
              U.toast('黑框已铺满最大计算范围（再次双击还原）');
            } else {
              Object.assign(r, this.maxPrev); this.maxPrev = null;
            }
            this.render();
            if (this.cb.onChange) this.cb.onChange();
          }
        }
      });

      cv.addEventListener('contextmenu', (e) => {
        if (!this.imgEl) return;
        e.preventDefault();
        if (this.drawKind) { this.cancelDraw(); return; }
        if (!this.roi || this.roi.mode !== 'polygon') return;
        const p = this._evtPt(e);
        const v = this._hitVertex(p.x, p.y);
        if (!v) return;
        if (v.kind === 'main' && this.roi.pts.length > 3) {
          this.roi.pts.splice(v.index, 1);
        } else if (v.kind === 'hole') {
          const h = this.roi.holes[v.hi];
          if (h.length > 3) h.splice(v.index, 1); else this.roi.holes.splice(v.hi, 1);
        } else return;
        this.render();
        if (this.cb.onChange) this.cb.onChange();
      });

      window.addEventListener('keydown', (e) => {
        if (e.code === 'Space' && !/INPUT|TEXTAREA|SELECT/.test((e.target && e.target.tagName) || '')) { this.spaceDown = true; this.canvas.style.cursor = 'grab'; }
        if (e.key === 'Enter' && this.drawKind) { this.closeDraw(); }
        if (e.key === 'Escape' && this.drawKind) { this.cancelDraw(); }
      });
      window.addEventListener('keyup', (e) => {
        if (e.code === 'Space') { this.spaceDown = false; this.canvas.style.cursor = 'default'; }
      });
    }

    _resizeRect(start, handle, img) {
      let x1 = start.x, y1 = start.y, x2 = start.x + start.w, y2 = start.y + start.h;
      const px = U.clamp(img[0], 0, this.W - 1), py = U.clamp(img[1], 0, this.H - 1);
      if (handle === 0 || handle === 6 || handle === 7) x1 = Math.min(px, x2 - MIN_SIZE);
      if (handle === 2 || handle === 3 || handle === 4) x2 = Math.max(px, x1 + MIN_SIZE);
      if (handle === 0 || handle === 1 || handle === 2) y1 = Math.min(py, y2 - MIN_SIZE);
      if (handle === 4 || handle === 5 || handle === 6) y2 = Math.max(py, y1 + MIN_SIZE);
      x1 = U.clamp(x1, 0, this.W - 2); y1 = U.clamp(y1, 0, this.H - 2);
      x2 = U.clamp(x2, x1 + MIN_SIZE, this.W - 1); y2 = U.clamp(y2, y1 + MIN_SIZE, this.H - 1);
      this.roi.rect = { x: Math.round(x1), y: Math.round(y1), w: Math.round(x2 - x1), h: Math.round(y2 - y1) };
    }

    /* ---------------- 渲染 ---------------- */
    render() {
      const cv = this.canvas, ctx = this.ctx;
      const dpr = window.devicePixelRatio || 1;
      const cw = cv.clientWidth, ch = cv.clientHeight;
      if (!cw || !ch) return;
      if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) {
        cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#0b0e13';
      ctx.fillRect(0, 0, cw, ch);
      if (!this.imgEl || !this.W) return;

      const c = this._c(), rad = this._rad(), zoom = this.zoom;
      const setT = () => {
        ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * this.ox, dpr * this.oy);
        ctx.translate(c.x, c.y); ctx.rotate(rad);
      };

      // 1) 图像
      ctx.save(); setT();
      ctx.imageSmoothingEnabled = zoom < 2.5;
      ctx.drawImage(this.imgEl, -c.x, -c.y, this.W, this.H);
      ctx.restore();

      // 2) 结果叠加层（透明结果图 / 原图），按 ROI 包围盒贴合
      if (this.overlay && this.overlay.img && this.overlay.bbox) {
        const ov = this.overlay, b = ov.bbox;
        ctx.save(); setT();
        ctx.globalAlpha = ov.showOrigin ? 1 : U.clamp(ov.opacity, 0, 1);
        ctx.imageSmoothingEnabled = zoom < 3;
        const im = ov.showOrigin && ov.oriImg ? ov.oriImg : ov.img;
        ctx.drawImage(im, b.x, b.y, b.w, b.h);
        ctx.restore();
      }

      if (!this.roi) return;
      ctx.save(); setT();
      const lw = 1 / zoom;
      const roi = this.roi;

      if (roi.mode === 'base') {
        const r = roi.rect;
        ctx.lineWidth = 3.2 * lw; ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.setLineDash([]);
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        ctx.lineWidth = 1.8 * lw; ctx.strokeStyle = '#0b0e13'; ctx.setLineDash([7 * lw, 5 * lw]);
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        ctx.setLineDash([]);
      } else if (roi.pts && roi.pts.length >= 2) {
        const path = (pts) => {
          ctx.beginPath();
          pts.forEach((p, i) => { if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
          if (pts.length >= 3) ctx.closePath();
        };
        // 主多边形：白底 + 黑虚线（塞维尔风格）
        path(roi.pts);
        ctx.lineWidth = 3.2 * lw; ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.setLineDash([]); ctx.stroke();
        ctx.lineWidth = 1.8 * lw; ctx.strokeStyle = '#0b0e13'; ctx.setLineDash([7 * lw, 5 * lw]); ctx.stroke();
        ctx.setLineDash([]);
        // 抠除区域：红色虚线
        (roi.holes || []).forEach((h) => {
          if (h.length < 2) return;
          path(h);
          ctx.fillStyle = 'rgba(255,64,64,0.14)'; ctx.fill();
          ctx.lineWidth = 3 * lw; ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.setLineDash([]); ctx.stroke();
          ctx.lineWidth = 1.8 * lw; ctx.strokeStyle = '#ff3b3b'; ctx.setLineDash([7 * lw, 5 * lw]); ctx.stroke();
          ctx.setLineDash([]);
        });
      }
      ctx.restore();

      // 3) 顶点/手柄（屏幕像素尺寸，不随缩放变形）
      if (roi.mode === 'polygon') {
        (roi.pts || []).forEach((p, i) => {
          const s = this.imgToScr(p);
          ctx.beginPath(); ctx.arc(s.x, s.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff'; ctx.fill();
          ctx.lineWidth = 1.6; ctx.strokeStyle = '#0b0e13'; ctx.stroke();
        });
        (roi.holes || []).forEach((h) => h.forEach((p) => {
          const s = this.imgToScr(p);
          ctx.beginPath(); ctx.arc(s.x, s.y, 4, 0, Math.PI * 2);
          ctx.fillStyle = '#ff5a5a'; ctx.fill();
          ctx.lineWidth = 1.4; ctx.strokeStyle = '#ffffff'; ctx.stroke();
        }));
      } else {
        this._rectHandles(roi.rect).forEach((h) => {
          const s = this.imgToScr(h);
          ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#0b0e13'; ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.rect(s.x - 4.5, s.y - 4.5, 9, 9); ctx.fill(); ctx.stroke();
        });
      }

      // 4) 绘制中的折线预览
      if (this.drawKind) {
        const pts = this.drawPts.slice();
        if (this.hoverImg && pts.length) pts.push(this.hoverImg);
        if (pts.length) {
          ctx.save(); ctx.beginPath();
          pts.forEach((p, i) => { const s = this.imgToScr(p); if (i === 0) ctx.moveTo(s.x, s.y); else ctx.lineTo(s.x, s.y); });
          ctx.lineWidth = 2; ctx.strokeStyle = this.drawKind === 'hole' ? '#ff5a5a' : '#38bdf8';
          ctx.setLineDash([6, 4]); ctx.stroke(); ctx.setLineDash([]);
          ctx.restore();
        }
        this.drawPts.forEach((p) => {
          const s = this.imgToScr(p);
          ctx.beginPath(); ctx.arc(s.x, s.y, 4, 0, Math.PI * 2);
          ctx.fillStyle = this.drawKind === 'hole' ? '#ff5a5a' : '#38bdf8'; ctx.fill();
          ctx.lineWidth = 1.5; ctx.strokeStyle = '#fff'; ctx.stroke();
        });
        // 首点高亮（可点击闭合提示）
        if (this.drawPts.length >= 3) {
          const s0 = this.imgToScr(this.drawPts[0]);
          ctx.beginPath(); ctx.arc(s0.x, s0.y, 8, 0, Math.PI * 2);
          ctx.lineWidth = 2; ctx.strokeStyle = '#facc15'; ctx.stroke();
        }
      }

      // 5) 区域名称标签（屏幕空间）
      if (!this.drawKind) {
        const b = this.roiBBox();
        if (b) {
          const tl = this.imgToScr([b.x, b.y]);
          const label = (roi.name || '区域') + ' · ' + (roi.methodLabel || '');
          ctx.font = '600 12px "Microsoft YaHei", "Segoe UI", sans-serif';
          const tw = ctx.measureText(label).width + 14;
          const lx = Math.max(4, Math.min(cw - tw - 4, tl.x));
          const ly = Math.max(4, tl.y - 26);
          ctx.fillStyle = 'rgba(15,23,42,0.86)';
          ctx.beginPath(); ctx.rect(lx, ly, tw, 20); ctx.fill();
          ctx.strokeStyle = 'rgba(148,163,184,0.55)'; ctx.lineWidth = 1; ctx.stroke();
          ctx.fillStyle = '#e2e8f0'; ctx.textBaseline = 'middle';
          ctx.fillText(label, lx + 7, ly + 10.5);
        }
      }
    }
  }

  window.Viewer = Viewer;
})();
