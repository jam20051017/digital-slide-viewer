/* 通用工具函数 */
(function () {
  'use strict';
  const U = {};

  U.$ = (sel, root) => (root || document).querySelector(sel);
  U.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  U.clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  U.uid = (p) => (p || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  U.deepCopy = (o) => JSON.parse(JSON.stringify(o));
  U.debounce = (fn, ms) => {
    let t = null;
    return function () {
      const args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(() => fn.apply(self, args), ms);
    };
  };

  U.fmt = (v, d) => {
    if (v === null || v === undefined || !isFinite(v)) return '–';
    return Number(v).toFixed(d === undefined ? 2 : d);
  };

  U.fmtInt = (v) => {
    if (v === null || v === undefined || !isFinite(v)) return '–';
    return Math.round(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  };

  /* 按标定换算长度：px → µm / mm */
  U.len = (px, mpp, unit) => {
    const um = px * mpp;
    if (unit === 'mm') return (um / 1000);
    return um;
  };
  U.lenUnit = (unit) => (unit === 'mm' ? 'mm' : 'µm');
  U.fmtLen = (px, mpp, unit) => {
    if (!isFinite(px)) return '–';
    const v = U.len(px, mpp, unit);
    if (unit === 'mm') return (v < 0.01 ? v.toFixed(4) : v < 1 ? v.toFixed(3) : v.toFixed(2)) + ' mm';
    return (v < 10 ? v.toFixed(2) : v < 1000 ? v.toFixed(1) : v.toFixed(0)) + ' µm';
  };

  /* 面积：px² → µm² / mm² */
  U.area = (px2, mpp, unit) => {
    const um2 = px2 * mpp * mpp;
    return unit === 'mm' ? um2 / 1e6 : um2;
  };
  U.areaUnit = (unit) => (unit === 'mm' ? 'mm²' : 'µm²');
  U.fmtArea = (px2, mpp, unit) => {
    if (!isFinite(px2)) return '–';
    const v = U.area(px2, mpp, unit);
    if (unit === 'mm') return (v < 0.001 ? v.toExponential(2) : v < 0.01 ? v.toFixed(4) : v < 1 ? v.toFixed(3) : v.toFixed(2)) + ' mm²';
    return (v < 10 ? v.toFixed(2) : v < 1000 ? v.toFixed(1) : v.toFixed(0)) + ' µm²';
  };

  U.pad2 = (n) => (n < 10 ? '0' + n : '' + n);
  U.stamp = (d) => {
    d = d || new Date();
    return d.getFullYear() + U.pad2(d.getMonth() + 1) + U.pad2(d.getDate()) + '_' + U.pad2(d.getHours()) + U.pad2(d.getMinutes()) + U.pad2(d.getSeconds());
  };
  U.timeLabel = (ts) => {
    const d = new Date(ts);
    return U.pad2(d.getMonth() + 1) + '-' + U.pad2(d.getDate()) + ' ' + U.pad2(d.getHours()) + ':' + U.pad2(d.getMinutes());
  };

  U.escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let toastTimer = null;
  U.toast = (msg, warn) => {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.className = 'toast show' + (warn ? ' warn' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast' + (warn ? ' warn' : ''); }, 2600);
  };

  U.baseName = (p) => {
    if (!p) return '';
    const s = String(p).replace(/\\/g, '/');
    return s.slice(s.lastIndexOf('/') + 1);
  };
  U.dirName = (p) => {
    if (!p) return '';
    const s = String(p).replace(/\\/g, '/');
    const i = s.lastIndexOf('/');
    return i > 0 ? s.slice(0, i) : s;
  };

  /* 工具图标（24×24, stroke=currentColor） */
  U.ICONS = {
    select: '<path d="M5 3l13 7.5-5.6 1.6L10 18 5 3z"/>',
    rect: '<rect x="4" y="6" width="16" height="12" rx="1"/>',
    fixedRect: '<rect x="4" y="6" width="16" height="12" rx="1"/><path d="M9 12h6M12 9v6"/>',
    ellipse: '<ellipse cx="12" cy="12" rx="8" ry="6.2"/>',
    fixedCircle: '<circle cx="12" cy="12" r="7"/><path d="M12 9v6M9 12h6"/>',
    polygon: '<path d="M4 17l4-11 8 3 4 8-9 2z"/><circle cx="4" cy="17" r="1.3" fill="currentColor"/><circle cx="8" cy="6" r="1.3" fill="currentColor"/><circle cx="16" cy="9" r="1.3" fill="currentColor"/><circle cx="20" cy="17" r="1.3" fill="currentColor"/>',
    freehand: '<path d="M4 16c2-6 4-9 6-6s1 6 3 4 3-8 5-5 0 6 2 7"/>',
    line: '<path d="M5 19L19 5"/><circle cx="5" cy="19" r="1.4" fill="currentColor"/><circle cx="19" cy="5" r="1.4" fill="currentColor"/>',
    arrow: '<path d="M5 19L19 5M19 5h-6M19 5v6"/>',
    hole: '<path d="M4 5h16v14H4z"/><path d="M9 9l6 6M15 9l-6 6"/>',
    measure: '<path d="M3 16L16 3l5 5L8 21z"/><path d="M7 14l2 2M10 11l2 2M13 8l2 2"/>',
    pan: '<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/>'
  };

  window.U = U;
})();
