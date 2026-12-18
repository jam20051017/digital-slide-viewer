'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // 图像
  openImageDialog: () => ipcRenderer.invoke('image:openDialog'),
  loadImage: (p) => ipcRenderer.invoke('image:load', p),
  // 塞维尔真实后端
  backendStatus: () => ipcRenderer.invoke('backend:status'),
  backendEnsure: () => ipcRenderer.invoke('backend:ensure'),
  calOneSample: (payload) => ipcRenderer.invoke('cal:oneSample', payload),
  calCancel: () => ipcRenderer.invoke('cal:cancel'),
  calHealth: () => ipcRenderer.invoke('cal:health'),
  // 临时截图（塞维尔高阶模式 original_url / annotation_url）
  saveTempPng: (name, dataUrl) => ipcRenderer.invoke('temp:savePng', name, dataUrl),
  // 文件
  saveFileDialog: (opts) => ipcRenderer.invoke('file:saveDialog', opts),
  saveFileTo: (p, data) => ipcRenderer.invoke('file:saveTo', p, data),
  readText: (p) => ipcRenderer.invoke('file:readText', p),
  writeText: (p, t) => ipcRenderer.invoke('file:writeText', p, t),
  // 历史记录（userData/history.json）
  historyLoad: () => ipcRenderer.invoke('history:load'),
  historySave: (data) => ipcRenderer.invoke('history:save', data),
  // 其它
  info: () => ipcRenderer.invoke('app:info'),
  showItem: (p) => ipcRenderer.invoke('shell:showItem', p),
  testEnv: () => ipcRenderer.invoke('app:testEnv')
});
