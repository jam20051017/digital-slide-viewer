/*
 * 塞维尔 Saiviewer 区域计算协议（全部来自逆向拆解，非自研）
 * ------------------------------------------------------------------
 * 来源：
 *  - 塞维尔 3.0.2 安装包内 static/IHC_setting.txt（默认 IHC 参数）
 *  - 还原的前端源码 src/components/regionalCalculation/composables/useRegionMaskDialog.ts
 *      buildRequestParams()  ->  POST /aipathwell_cal/OneSample 请求体
 *  - src/components/regionalCalculation/composables/regionMethodInfo.ts（方法枚举与说明）
 *  - src/components/regionalCalculation/composables/ihcResultTableModel.ts
 *  - src/components/regionalCalculation/composables/formatIhcResultTableRows.ts
 *  - 实测后端 aipathwell_cal.exe /openapi.json（OneSampleRequest / IHCCalculationResult）
 */
(function () {
  'use strict';
  const Cal = {};

  /* 塞维尔 static/IHC_setting.txt 原始默认值（逐字段一致） */
  Cal.IHC_DEFAULT = {
    black: 0,
    white: 255,
    gamma: 1,
    fore_thres: 253,
    inter_thres: 39,
    neg_thres: 30,
    pos1_thres: 52,
    pos3_thres: 115,
    neg_rgb: [[112, 154, 233], [75, 114, 215], [34, 72, 199]],
    pos_rgb: [[109, 84, 64], [171, 116, 71], [203, 150, 104]],
    pos_thres: [52, 115],
    color_balance: [1, 1, 1]
  };

  /* regionMethodInfo.ts：REGION_METHOD_CODES / TITLE / DESCRIPTION */
  Cal.METHODS = [
    { code: 'PA', title: 'PA  (Positive Area)', desc: '阳性面积，阳性成片表达，无需识别阳性细胞只需识别阳性信号，分析阳性面积相关参数。' },
    { code: 'PN', title: 'PN  (Positive Number)', desc: '阳性细胞数量。分析总阳性细胞数量相关参数，胞核阳性或者胞浆阳性或者胞浆胞核同时阳性。' },
    { code: 'CPN', title: 'CPN  (Cytoplasmic Positive Number)', desc: '浆阳性细胞数量。分析胞浆阳性细胞数量相关参数，浆阳性（胞核可有可无阳性）。' },
    { code: 'NPN', title: 'NPN  (Nucleic Positive Number)', desc: '核阳性细胞数量。分析胞核阳性细胞数量相关参数，核阳性（胞浆可有可无阳性）。' }
  ];
  Cal.methodInfo = function (code) {
    return Cal.METHODS.find(function (m) { return m.code === code; }) || { code: code, title: code, desc: '' };
  };

  /* ihcResultTableModel.ts：IHC_RESULT_METRIC_DEFINITIONS（前 6 个为 Cell 指标，后 5 个为 PA 指标） */
  Cal.IHC_RESULT_METRIC_DEFINITIONS = [
    { name: '阳性细胞比率', key: 're1-Positive Cells %', info: '阳性细胞比率=阳性细胞数/细胞总数。反映同类型阳性细胞的多少, 适用于细胞类型较单一的情况。例如：肿瘤组织中与增殖相关的ki67, PCNA等阳性肿瘤细胞占肿瘤总细胞数量的比率。' },
    { name: '阳性细胞密度', key: 're1-Positive Cells Density-number/10000pixels', info: '阳性细胞密度=阳性细胞数/待测组织面积。反映单位面积内阳性细胞数量，多用于评价某类细胞在组织中的分布和数量情况。如肿瘤微环境CD3, CD4, CD8等阳性淋巴细胞的分布和数量。' },
    { name: '平均光密度值', key: 're1-Mean Density', info: '平均光密度=IOD/阳性像素面积。反映阳性信号的平均深浅，用阳性深浅评价阳性强弱。适用于阳性成片且广泛表达的情况。' },
    { name: 'IOD', key: 're2-IOD', info: '积分光密度（IOD）=阳性的像素光密度 × 阳性像素面积。反映蛋白表达的分布和总量，用于评估目标蛋白在组织中的表达强度。' },
    { name: 'H-Score', key: 're1-H-Score', info: 'H-score：即 Histochemistry score（组织化学评分）的缩写，是处理免疫组化的一种组织学评分方法。H-Score（∑（pi×i）=（弱阳性细胞百分比×1)+(中度阳性细胞百分比×2)+(强阳性细胞百分比×3)，阴性计0分，弱阳性计1分，中度阳性计2分，强阳性计3分。H-score为0-300之间的数值，数值越大说明阳性深浅和阳性多少两方面综合阳性强度越强。' },
    { name: 'IRS', key: 're1-Positive Score', info: 'IRS=SI（阳性强度）×PP（阳性细胞比率）。SI分为3级：1级淡黄色弱阳性，2级棕黄色中度阳性，3级棕褐色强阳性；PP分为4级：0级0～5%，1级6%～25%，2级26%～50%，3级51%～75%，4级>75%。IRS越大说明综合阳性强度越强。' },
    { name: '阳性面积比率', key: 're1-Positive Area %', info: '阳性面积比率=阳性面积/组织面积。反映阳性面积的多少，适用于阳性成片且广泛表达的情况。例如：AD模型脑组织Aβ阳性淀粉样蛋白沉积范围多少的分析。' },
    { name: '平均光密度值', key: 're1-Mean Density', info: '平均光密度=IOD/阳性像素面积。反映阳性信号的平均深浅，用阳性深浅评价阳性强弱。适用于阳性成片且广泛表达的情况。' },
    { name: 'IOD', key: 're2-IOD', info: '积分光密度（IOD）=每个像素的光密度 × 像素面积。反映蛋白表达的分布和总量，用于评估目标蛋白在组织中的表达强度。' },
    { name: '阳性面密度', key: 're1-Area Density', info: '阳性面密度=IOD/组织像素面积。反映待测量组织区域内阳性的平均深浅，适用于组织上阳性成片表达且分布不均匀的情况。' },
    { name: 'H-Score', key: 're1-H-Score', info: 'H-score：将每张切片内阳性面积比率及其染色强度转化为相应的数值。H-Score=∑(pi×i)，i为阳性等级（弱阳性1分、中度2分、强阳性3分），pi为相应等级百分比。H-score为0-300之间，数值越大综合阳性强度越强。' }
  ];

  /* formatIhcResultTableRows.ts 的等价实现（行为逐行一致） */
  Cal.formatIhcResultTableRows = function (tableData, regionMethod) {
    if (!tableData) return [];
    const defs = Cal.IHC_RESULT_METRIC_DEFINITIONS;
    const cellKeys = defs.slice(0, 6);
    const areaKeys = defs.slice(6);
    const out = [];
    if (tableData.Cell && regionMethod !== 'PA') {
      cellKeys.forEach(function (item) {
        let key = item.key;
        if (key === 're1-Positive Cells Density-number/10000pixels' && tableData.Cell['re1-Positive Cells Density-number/mm2'] !== undefined) {
          key = 're1-Positive Cells Density-number/mm2';
        }
        if (tableData.Cell[key] !== undefined) out.push({ metric: item.name, info: item.info, key: key, value: tableData.Cell[key] });
      });
    }
    if (tableData.PA && regionMethod === 'PA') {
      areaKeys.forEach(function (item) {
        if (tableData.PA[item.key] !== undefined) out.push({ metric: item.name, info: item.info, key: item.key, value: tableData.PA[item.key] });
      });
    }
    return out;
  };

  /* 表格中展示值的格式化：与 IHCResultTable.vue 模板一致（密度单位追加 (个/mm²)） */
  Cal.displayValue = function (row) {
    const v = row.value;
    if (row.key === 're1-Positive Cells Density-number/mm2') return v + ' (个/mm²)';
    return String(v);
  };

  /* 额外的 PA 指标（非 PA 方法时后端同时返回 PA 指标，作为补充表展示） */
  Cal.formatPaRows = function (tableData) {
    const out = [];
    if (!tableData || !tableData.PA) return out;
    Cal.IHC_RESULT_METRIC_DEFINITIONS.slice(6).forEach(function (item) {
      if (tableData.PA[item.key] !== undefined) out.push({ metric: item.name, info: item.info, key: item.key, value: tableData.PA[item.key] });
    });
    return out;
  };

  Cal.positiveSettingsValid = function (s, method) {
    if (!s) return '缺少阳性设置';
    if (!Array.isArray(s.pos_rgb) || !s.pos_rgb.length) return '缺少阳性选色';
    if (!Array.isArray(s.neg_rgb) || !s.neg_rgb.length) return '缺少阴性选色';
    if (!Array.isArray(s.pos_thres) || !s.pos_thres.length) return '缺少阳性阈值';
    if (method !== 'PA' && Number(s.neg_thres) === 0) return '细胞核阴性不能为 0';
    return '';
  };

  /* 只保留 IHC 设置里需要发给后端的字段（去掉 neg_flag / color_balance） */
  Cal.ihcSettingForRequest = function (s) {
    return {
      black: Number(s.black), white: Number(s.white), gamma: Number(s.gamma),
      fore_thres: Number(s.fore_thres), inter_thres: Number(s.inter_thres), neg_thres: Number(s.neg_thres),
      pos1_thres: Number(s.pos1_thres), pos3_thres: Number(s.pos3_thres),
      neg_rgb: s.neg_rgb.map(function (c) { return c.slice(); }),
      pos_rgb: s.pos_rgb.map(function (c) { return c.slice(); }),
      pos_thres: s.pos_thres.map(Number),
      color_balance: (s.color_balance || [1, 1, 1]).slice()
    };
  };

  /*
   * 构造 POST /OneSample 请求体。
   * 与 useRegionMaskDialog.ts buildRequestParams() 一致：
   *  - color_info: { img_id, img_type:'IHC', color_info:{ ihc: rest } }，param.color_balance 顶层再带一份
   *  - method / rotation_angle / rotation_center / pos_level0 / mpp
   *  - 高阶模式（多边形或抠除）：add_annotation / delete_annotation / original_url / annotation_url /
   *    annotation_size / annotation_box / viewport_box / viewport_size
   * 本应用始终以原图坐标系计算（rotation_angle=0），视口旋转仅作显示。
   */
  Cal.buildOneSampleParam = function (opts) {
    const s = opts.settings;
    const rest = Cal.ihcSettingForRequest(s);
    const colorBalance = (s.color_balance || [1, 1, 1]).slice();
    delete rest.color_balance;
    const param = {
      img_path: opts.calPath,
      color_info: {
        img_id: opts.imgMd5,
        img_type: 'IHC',
        color_info: { ihc: rest }
      },
      method: opts.method || 'PN',
      rotation_angle: 0,
      rotation_center: [Math.trunc(opts.width / 2), Math.trunc(opts.height / 2)],
      pos_level0: opts.posLevel0,
      mpp: Number(opts.mpp) || 0.5476,
      color_balance: colorBalance,
      spatial_analysis: 0
    };
    if (opts.advanced) {
      const a = opts.advanced;
      param.add_annotation = a.add_annotation;
      param.delete_annotation = a.delete_annotation || [];
      param.original_url = a.original_url || '';
      param.annotation_url = a.annotation_url || '';
      param.annotation_size = a.annotation_size || { width: 0, height: 0 };
      param.annotation_box = a.annotation_box || { x: 0, y: 0 };
      param.viewport_box = a.viewport_box || [];
      param.viewport_size = a.viewport_size || { width: 0, height: 0 };
    }
    return param;
  };

  /* 矩形四角 → pos_level0（顺序：左上、右上、右下、左下，与后端文档一致） */
  Cal.rectPosLevel0 = function (x, y, w, h) {
    const x1 = Math.round(x), y1 = Math.round(y), x2 = Math.round(x + w), y2 = Math.round(y + h);
    return [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
  };

  Cal.polyBBox = function (pts) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) {
      x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]);
      x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };

  Cal.rectPosLevel0Box = function (b) {
    const x1 = Math.round(b.x), y1 = Math.round(b.y), x2 = Math.round(b.x + b.w), y2 = Math.round(b.y + b.h);
    return [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
  };

  window.Cal = Cal;
})();
