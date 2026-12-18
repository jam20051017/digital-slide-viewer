'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  openImages: () => ipcRenderer.invoke('dialog:openImages'),
  openFolder: () => ipcRenderer.invoke('dialog:openFolder'),
  listImages: (dir) => ipcRenderer.invoke('fs:listImages', dir),
  readFile: (p) => ipcRenderer.invoke('fs:readFile', p),
  saveFile: (opts) => ipcRenderer.invoke('fs:saveFile', opts),
  saveFileTo: (p, data) => ipcRenderer.invoke('fs:saveFileTo', p, data),
  readText: (p) => ipcRenderer.invoke('fs:readText', p),
  writeText: (p, t) => ipcRenderer.invoke('fs:writeText', p, t),
  exists: (p) => ipcRenderer.invoke('fs:exists', p),
  info: () => ipcRenderer.invoke('app:info'),
  showItem: (p) => ipcRenderer.invoke('shell:showItem', p)
});
