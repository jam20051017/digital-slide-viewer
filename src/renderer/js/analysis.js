/* IHC 定量分析（阳性面积 PA 模式）：HSI 选色 + 光密度分级 */
(function () {
  'use strict';
  const A = {};

  A.DEFAULTS = { blank: 238, t1: 0.22, t2: 0.45 };

  const CLS_COLOR = [
    [110, 198, 255],  // 0 空白（天蓝）
    [47, 107, 255],   // 1 阴性核（蓝）
    [53, 199, 89],    // 2 非核阴性（绿）
    [255, 214, 10],   // 3 弱阳（黄）
    [255, 149, 0],    // 4 中阳（橙）
    [255, 45, 45]     // 5 强阳（红）
  ];
  A.CLS_COLOR = CLS_COLOR;

  const MAX_CELLS = 4000000; // 最多分析约 400 万个采样点

  /**
   * @param roi    RoiStore 里的标注对象（rect / ellipse / polygon / freehand，可带 holes）
   * @param imgPix { data: Uint8ClampedArray, width, height } 原图像素
   * @param params { blank, t1, t2, mpp }
   */
  A.analyzeIHC = function (roi, imgPix, params) {
    const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const p = Object.assign({}, A.DEFAULTS, params || {});
    const blank = U.clamp(Number(p.blank) || A.DEFAULTS.blank, 100, 254);
    const t1 = U.clamp(Number(p.t1) || A.DEFAULTS.t1, 0.01, 2);
    const t2 = Math.max(t1 + 0.01, U.clamp(Number(p.t2) || A.DEFAULTS.t2, 0.02, 3));
    const mpp = Number(p.mpp) || 0.5;

    const W = imgPix.width, H = imgPix.height;
    const raw = G.roiBBox(roi);
    const x0 = U.clamp(Math.floor(raw[0]), 0, W - 1);
    const y0 = U.clamp(Math.floor(raw[1]), 0, H - 1);
    const x1 = U.clamp(Math.ceil(raw[2]), 1, W);
    const y1 = U.clamp(Math.ceil(raw[3]), 1, H);
    const bw = x1 - x0, bh = y1 - y0;
    if (bw < 2 || bh < 2) return null;

    // 采样步长
    const step = Math.max(1, Math.ceil(Math.sqrt((bw * bh) / MAX_CELLS)));
    const mw = Math.ceil(bw / step), mh = Math.ceil(bh / step);

    // 1) 在掩膜画布上画出 ROI（含抠除区），得到"是否在区域内"的 alpha 掩膜
    const mCan = document.createElement('canvas');
    mCan.width = mw; mCan.height = mh;
    const mctx = mCan.getContext('2d', { willReadFrequently: true });
    mctx.save();
    mctx.scale(1 / step, 1 / step);
    mctx.translate(-x0, -y0);
    mctx.beginPath();
    if (roi.type === 'rect' || roi.type === 'ellipse') {
      // 支持旋转框：在局部坐标系里画矩形/椭圆（路径点在加入时已按当前变换矩阵记录）
      mctx.save();
      mctx.translate(roi.cx, roi.cy);
      if (roi.rot) mctx.rotate(roi.rot);
      if (roi.type === 'rect') mctx.rect(-roi.w / 2, -roi.h / 2, roi.w, roi.h);
      else mctx.ellipse(0, 0, roi.w / 2, roi.h / 2, 0, 0, Math.PI * 2);
      mctx.restore();
    } else if (roi.points && roi.points.length >= 3) {
      mctx.moveTo(roi.points[0][0], roi.points[0][1]);
      for (let i = 1; i < roi.points.length; i++) mctx.lineTo(roi.points[i][0], roi.points[i][1]);
      mctx.closePath();
    }
    if (roi.holes && roi.holes.length) {
      for (const h of roi.holes) {
        if (!h.length) continue;
        mctx.moveTo(h[0][0], h[0][1]);
        for (let i = 1; i < h.length; i++) mctx.lineTo(h[i][0], h[i][1]);
        mctx.closePath();
      }
    }
    mctx.fillStyle = '#fff';
    mctx.fill('evenodd');
    mctx.restore();

    const alpha = mctx.getImageData(0, 0, mw, mh).data;

    // 2) 逐点分类
    const src = imgPix.data;
    const out = mctx.createImageData(mw, mh);
    const od = out.data;
    const cnt = [0, 0, 0, 0, 0, 0];
    let iodSum = 0;

    const LN10 = Math.LN10;
    const inv256 = 1 / 256;
    for (let j = 0; j < mh; j++) {
      const iy = Math.min(H - 1, y0 + j * step + (step >> 1));
      for (let i = 0; i < mw; i++) {
        const a = alpha[(j * mw + i) * 4 + 3];
        if (a < 8) continue;
        const ix = Math.min(W - 1, x0 + i * step + (step >> 1));
        const q = (iy * W + ix) * 4;
        const r = src[q], g = src[q + 1], b = src[q + 2];
        const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        let cls;
        if (lum >= blank) {
          cls = 0;
        } else {
          const d = mx - mn;
          let h = 0;
          if (d > 0) {
            if (mx === r) h = ((g - b) / d) % 6;
            else if (mx === g) h = (b - r) / d + 2;
            else h = (r - g) / d + 4;
            h *= 60;
            if (h < 0) h += 360;
          }
          const sat = mx > 0 ? d / mx : 0;
          if (h >= 5 && h <= 80 && sat >= 0.10 && r > b + 6) {
            // 阳性：平均光密度 OD
            const odv = -(Math.log((r + 1) * inv256) + Math.log((g + 1) * inv256) + Math.log((b + 1) * inv256)) / (3 * LN10);
            cls = odv < t1 ? 3 : (odv < t2 ? 4 : 5);
            iodSum += odv;
          } else if (h >= 175 && h <= 300 && sat >= 0.08 && b >= r) {
            cls = 1;
          } else {
            cls = 2;
          }
        }
        cnt[cls]++;
        const c = CLS_COLOR[cls];
        const o = (j * mw + i) * 4;
        od[o] = c[0]; od[o + 1] = c[1]; od[o + 2] = c[2]; od[o + 3] = 255;
      }
    }
    mctx.putImageData(out, 0, 0);

    // 3) 指标
    const cellPx = step * step;                     // 每个采样点代表的原图像素数
    const tissue = cnt[1] + cnt[2] + cnt[3] + cnt[4] + cnt[5];
    const pos = cnt[3] + cnt[4] + cnt[5];
    const weak = cnt[3], mod = cnt[4], strong = cnt[5];
    const toUm2 = cellPx * mpp * mpp;               // 每个采样点代表的 µm²
    const tissueAreaUm2 = tissue * toUm2;
    const posAreaUm2 = pos * toUm2;
    const posRatio = tissue > 0 ? (pos / tissue) * 100 : 0;
    const iod = iodSum * cellPx;                    // 累积光密度（OD·px）
    const avgOD = pos > 0 ? iodSum / pos : 0;
    const arealDensity = tissue > 0 ? iod / (tissue * cellPx) : 0;  // IOD / 组织像素面积
    const hscore = tissue > 0 ? ((weak * 1 + mod * 2 + strong * 3) / tissue) * 100 : 0;
    let si = 0;
    if (pos > 0) si = U.clamp(Math.round((weak + mod * 2 + strong * 3) / pos), 1, 3);
    let pp = 0;
    if (posRatio > 75) pp = 4; else if (posRatio > 50) pp = 3; else if (posRatio > 25) pp = 2; else if (posRatio > 5) pp = 1; else pp = 0;
    const irs = si * pp;

    const ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

    return {
      ts: Date.now(),
      mode: 'IHC-PA',
      params: { blank: blank, t1: t1, t2: t2, mpp: mpp },
      metrics: {
        tissueAreaUm2: tissueAreaUm2,
        posAreaUm2: posAreaUm2,
        posRatio: posRatio,
        avgOD: avgOD,
        iod: iod,
        arealDensity: arealDensity,
        hscore: hscore,
        irs: irs,
        si: si,
        pp: pp,
        weakRatio: pos > 0 ? (weak / pos) * 100 : 0,
        modRatio: pos > 0 ? (mod / pos) * 100 : 0,
        strongRatio: pos > 0 ? (strong / pos) * 100 : 0,
        counts: { weak: weak, mod: mod, strong: strong, pos: pos, tissue: tissue, blank: cnt[0], negNuc: cnt[1], other: cnt[2] },
        cells: { step: step, mw: mw, mh: mh },
        ms: ms
      },
      mask: { canvas: mCan, bbox: [x0, y0, x0 + bw, y0 + bh], alpha: 0.62 }
    };
  };

  window.IhcAnalysis = A;
})();
