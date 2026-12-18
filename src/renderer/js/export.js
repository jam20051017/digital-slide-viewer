/* Excel 导出（xlsx.full.min.js）：把塞维尔后端返回的真实 dict_result 原样落表 */
(function () {
  'use strict';
  const E = {};

  function flattenDict(dict, prefix, out) {
    if (!dict || typeof dict !== 'object') return;
    Object.keys(dict).forEach(function (k) {
      const v = dict[k];
      if (v && typeof v === 'object' && !Array.isArray(v)) flattenDict(v, prefix ? prefix + '.' + k : k, out);
      else out[prefix ? prefix + '.' + k : k] = v;
    });
  }

  /* 历史记录 → 行（每条记录一行，所有指标列为并集） */
  E.buildHistoryRows = function (records) {
    const flat = records.map(function (r) { const o = {}; flattenDict(r.dict, '', o); return o; });
    const keys = [];
    flat.forEach(function (o) { Object.keys(o).forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); }); });
    return records.map(function (r, i) {
      const row = {
        '区域名称': r.name || '',
        '计算方法': r.method || '',
        '分析框模式': r.mode === 'polygon' ? '多边形框' : '矩形框',
        '图像文件': r.imageName || '',
        '图像MD5': r.imageMd5 || '',
        '计算时间': r.at || '',
        '区域坐标 pos_level0': JSON.stringify(r.posLevel0 || []),
        '多边形 add_annotation': r.pts ? JSON.stringify(r.pts) : '',
        '抠除 delete_annotation': r.holes && r.holes.length ? JSON.stringify(r.holes) : '',
        '结果图尺寸': (r.resultW || '') + '×' + (r.resultH || ''),
        '处理耗时(s)': r.processTime != null ? Number(r.processTime).toFixed(3) : '',
        '像素面积 pix_area': r.pixArea != null ? r.pixArea : '',
        '计算层级 cal_level': r.calLevel != null ? r.calLevel : '',
        'request_id': r.requestId || ''
      };
      Object.keys(flat[i]).forEach(function (k) { row[k] = flat[i][k]; });
      return row;
    });
  };

  E.exportHistoryWorkbook = function (records) {
    const wb = XLSX.utils.book_new();
    const rows = E.buildHistoryRows(records);
    const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ '区域名称': '' }]);
    ws['!cols'] = Object.keys(rows[0] || { '区域名称': '' }).map(function (k) {
      return { wch: Math.min(48, Math.max(10, k.length * 2 + 2)) };
    });
    XLSX.utils.book_append_sheet(wb, ws, '塞维尔区域计算结果');

    const longRows = [];
    records.forEach(function (r) {
      const flat = {}; flattenDict(r.dict, '', flat);
      Object.keys(flat).forEach(function (k) {
        longRows.push({ '区域名称': r.name || '', '计算方法': r.method || '', '计算时间': r.at || '', '指标键': k, '结果': flat[k] });
      });
    });
    const ws2 = XLSX.utils.json_to_sheet(longRows.length ? longRows : [{ '区域名称': '', '指标键': '', '结果': '' }]);
    ws2['!cols'] = [{ wch: 16 }, { wch: 10 }, { wch: 20 }, { wch: 46 }, { wch: 18 }];
    XLSX.utils.book_append_sheet(wb, ws2, '指标明细');
    return wb;
  };

  E.exportRoiWorkbook = function (records) {
    const wb = XLSX.utils.book_new();
    const rows = records.map(function (r) {
      return {
        '区域名称': r.name || '',
        '计算方法': r.method || '',
        '分析框模式': r.mode === 'polygon' ? '多边形框' : '矩形框',
        'pos_level0': JSON.stringify(r.posLevel0 || []),
        'add_annotation（多边形顶点）': r.pts ? JSON.stringify(r.pts) : '',
        'delete_annotation（抠除多边形）': r.holes && r.holes.length ? JSON.stringify(r.holes) : '',
        '包围盒 bbox': r.bbox ? JSON.stringify(r.bbox) : ''
      };
    });
    const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ '区域名称': '' }]);
    ws['!cols'] = [{ wch: 16 }, { wch: 10 }, { wch: 12 }, { wch: 36 }, { wch: 60 }, { wch: 40 }, { wch: 36 }];
    XLSX.utils.book_append_sheet(wb, ws, '区域坐标');
    return wb;
  };

  E.wbToBase64 = function (wb) {
    return XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });
  };

  window.Export = E;
})();
