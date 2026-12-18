/* 导出：Excel / TIFF / 快照渲染 */
(function () {
  'use strict';
  const E = {};

  /* ---------- canvas → 字节 ---------- */
  E.canvasToBytes = function (canvas, fmt, quality) {
    if (fmt === 'tiff') {
      const ctx = canvas.getContext('2d');
      return Promise.resolve(E.encodeTIFF(ctx.getImageData(0, 0, canvas.width, canvas.height)));
    }
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (!blob) { reject(new Error('图像编码失败')); return; }
        blob.arrayBuffer().then((ab) => resolve(new Uint8Array(ab)), reject);
      }, fmt === 'jpg' ? 'image/jpeg' : 'image/png', quality || 0.92);
    });
  };

  /* ---------- 极简未压缩 RGB TIFF 编码器 ---------- */
  E.encodeTIFF = function (imageData) {
    const w = imageData.width, h = imageData.height, d = imageData.data;
    const pixelBytes = w * h * 3;
    const entries = 12;
    const ifdOffset = 8;
    const ifdSize = 2 + entries * 12 + 4;
    const bitsOffset = ifdOffset + ifdSize;
    const xresOffset = bitsOffset + 6;
    const yresOffset = xresOffset + 8;
    const softOffset = yresOffset + 8;
    const softStr = 'Digital Slide Viewer\0';
    const dataOffset = softOffset + softStr.length;
    const buf = new ArrayBuffer(dataOffset + pixelBytes);
    const dv = new DataView(buf);
    const u8 = new Uint8Array(buf);
    dv.setUint16(0, 0x4949, true);
    dv.setUint16(2, 42, true);
    dv.setUint32(4, ifdOffset, true);
    let o = ifdOffset;
    dv.setUint16(o, entries, true); o += 2;
    const ent = (tag, type, count, value) => {
      dv.setUint16(o, tag, true); dv.setUint16(o + 2, type, true); dv.setUint32(o + 4, count, true); dv.setUint32(o + 8, value, true); o += 12;
    };
    ent(256, 4, 1, w);
    ent(257, 4, 1, h);
    ent(258, 3, 3, bitsOffset);
    ent(259, 3, 1, 1);
    ent(262, 3, 1, 2);
    ent(273, 4, 1, dataOffset);
    ent(277, 3, 1, 3);
    ent(278, 4, 1, h);
    ent(279, 4, 1, pixelBytes);
    ent(282, 5, 1, xresOffset);
    ent(283, 5, 1, yresOffset);
    ent(296, 3, 1, 2);
    dv.setUint32(o, 0, true);
    dv.setUint16(bitsOffset, 8, true);
    dv.setUint16(bitsOffset + 2, 8, true);
    dv.setUint16(bitsOffset + 4, 8, true);
    dv.setUint32(xresOffset, 72, true); dv.setUint32(xresOffset + 4, 1, true);
    dv.setUint32(yresOffset, 72, true); dv.setUint32(yresOffset + 4, 1, true);
    for (let i = 0; i < softStr.length; i++) u8[softOffset + i] = softStr.charCodeAt(i);
    let p = dataOffset, q = 0;
    for (let i = 0; i < w * h; i++) {
      u8[p++] = d[q]; u8[p++] = d[q + 1]; u8[p++] = d[q + 2];
      q += 4;
    }
    return new Uint8Array(buf);
  };

  /* ---------- 标注数据 → Excel ---------- */
  E.exportRoisXlsx = function (rois, mpp, unit, fileLabel) {
    const au = U.areaUnit(unit), lu = U.lenUnit(unit);
    const head = ['序号', '名称', '类型', '面积(' + au + ')', '周长/长度(' + lu + ')', '顶点数', '含抠除区', '颜色', '分析状态', '图像', '备注'];
    const rows = [head];
    rois.forEach((r, i) => {
      let verts = '';
      if (r.points) verts = r.points.length;
      else if (G.isBox(r)) verts = 4;
      const area = G.isLine(r) ? '' : Number(U.area(G.roiArea(r), mpp, unit).toFixed(4));
      const perim = Number(U.len(G.roiPerim(r), mpp, unit).toFixed(4));
      rows.push([
        i + 1, r.name || '', RoiStore.TYPE_LABEL[r.type] || r.type, area, perim, verts,
        (r.holes && r.holes.length) ? r.holes.length : '',
        r.color || '', r.analyzed ? '已分析' : '未分析', fileLabel || '', ''
      ]);
    });
    rows.push([]);
    rows.push(['说明', '标定：1 px = ' + mpp + ' µm；面积按多边形/椭圆/矩形几何公式计算并扣除抠除区；周长/长度按标定换算。']);
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 6 }, { wch: 16 }, { wch: 10 }, { wch: 13 }, { wch: 14 }, { wch: 8 }, { wch: 9 }, { wch: 9 }, { wch: 10 }, { wch: 22 }, { wch: 14 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '标注数据');
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
  };

  /* ---------- 分析记录 → Excel 报告 ---------- */
  E.exportHistoryXlsx = function (history, mpp, unit) {
    const head = ['序号', '时间', '图像', '区域名称', '模式', '组织面积(µm²)', '阳性面积(µm²)', '阳性面积比(%)',
      '弱阳性占比(%)', '中阳性占比(%)', '强阳性占比(%)', '平均光密度', '累积光密度 IOD', '阳性面密度', 'H-score', 'IRS', 'SI', 'PP',
      '空白阈值', '弱/中分界', '中/强分界', '标定(µm/px)'];
    const rows = [head];
    history.forEach((h, i) => {
      const m = h.metrics, p = h.params;
      rows.push([
        i + 1, U.timeLabel(h.ts), h.file || '', h.roiName || '', h.mode || 'IHC-PA',
        Number(m.tissueAreaUm2.toFixed(2)), Number(m.posAreaUm2.toFixed(2)), Number(m.posRatio.toFixed(2)),
        Number(m.weakRatio.toFixed(2)), Number(m.modRatio.toFixed(2)), Number(m.strongRatio.toFixed(2)),
        Number(m.avgOD.toFixed(4)), Number(m.iod.toFixed(2)), Number(m.arealDensity.toFixed(4)),
        Number(m.hscore.toFixed(2)), m.irs, m.si, m.pp,
        p.blank, p.t1, p.t2, p.mpp
      ]);
    });
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = head.map((_, i) => ({ wch: i === 2 || i === 3 ? 20 : 12 }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'IHC分析结果');

    const note = [
      ['指标', '公式 / 说明'],
      ['组织面积', '分析框内非空白像素对应的面积（扣除抠除区）'],
      ['阳性面积', '弱阳性 + 中度阳性 + 强阳性像素面积之和'],
      ['阳性面积比', '阳性面积 ÷ 组织面积 × 100%'],
      ['弱 / 中 / 强 占比', '各等级阳性面积占阳性总面积的比例（按平均光密度 OD 阈值分级）'],
      ['平均光密度', '累积光密度 IOD ÷ 阳性像素面积'],
      ['累积光密度 IOD', 'Σ 阳性像素光密度（OD = -log10(I/I0)，I0 = 256）'],
      ['阳性面密度', 'IOD ÷ 组织像素面积'],
      ['H-score', 'Σ(pᵢ × i)，i = 1/2/3 分别对应弱/中/强，pᵢ 为各等级面积占组织面积的百分比，范围 0–300'],
      ['IRS', 'SI × PP；SI 为综合阳性强度 0–3 级，PP 为阳性面积比分级（0: 0–5%，1: 6–25%，2: 26–50%，3: 51–75%，4: >75%）'],
      ['分级方法', 'HSI 色度：棕黄 (H 5–80°) 且饱和度 ≥ 0.10 判为阳性；蓝紫 (H 175–300°) 判为阴性核；亮度 ≥ 空白阈值判为空白'],
      ['说明', '本结果基于阈值法图像分析，用于科研辅助，不构成临床诊断依据。']
    ];
    const ws2 = XLSX.utils.aoa_to_sheet(note);
    ws2['!cols'] = [{ wch: 18 }, { wch: 100 }];
    XLSX.utils.book_append_sheet(wb, ws2, '指标说明');
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
  };

  /* ---------- 快照渲染 ----------
     o = { img, view, rois, mpp, unit, showAnnot, showLabels, showScaleBar, scalePos, scaleColor, scaleSize,
           mask, labelText, labelPos, factor, filter, bg }
  */
  E.renderSnapshot = function (o) {
    const v = o.view, f = o.factor || 1;
    const W = Math.max(1, Math.round(v.W * f)), H = Math.max(1, Math.round(v.H * f));
    const can = document.createElement('canvas');
    can.width = W; can.height = H;
    const ctx = can.getContext('2d');
    ctx.fillStyle = o.bg || '#0c0e12';
    ctx.fillRect(0, 0, W, H);

    const nv = window.makeView({
      W: W, H: H, scale: v.scale * f, tx: v.tx * f, ty: v.ty * f, rot: v.rot, ui: f
    });

    // 底图
    if (o.img && o.img.source) {
      ctx.save();
      ctx.translate(nv.tx, nv.ty);
      ctx.rotate(nv.rot);
      ctx.scale(nv.scale, nv.scale);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (o.filter) ctx.filter = o.filter;
      ctx.drawImage(o.img.source, 0, 0, o.img.w, o.img.h);
      ctx.restore();
    }

    // 分析图
    if (o.mask && o.showMask !== false) {
      RoiRender.drawMask(ctx, nv, { canvas: o.mask.canvas, bbox: o.mask.bbox, alpha: o.mask.alpha === undefined ? 0.62 : o.mask.alpha });
    }

    // 标注
    if (o.showAnnot !== false && o.rois) {
      for (const r of o.rois) {
        if (!r.visible) continue;
        RoiRender.drawRoi(ctx, nv, r, {
          selectedId: null, mpp: o.mpp, unit: o.unit, showLabels: o.showLabels !== false, fillAll: true
        });
      }
    }

    // 标尺
    if (o.showScaleBar !== false) {
      RoiRender.drawScaleBar(ctx, nv, {
        showScaleBar: true, mpp: o.mpp, scalePos: o.scalePos || 'br', scaleColor: o.scaleColor || 'auto', scaleSize: o.scaleSize || 'm'
      });
    }

    // 角落标签
    if (o.labelText) RoiRender.drawCornerLabel(ctx, nv, o.labelText, o.labelPos || 'tl', f);

    return can;
  };

  window.Exporter = E;
})();
