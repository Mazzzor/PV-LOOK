'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function on(channel, cb) {
  const handler = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api = {
  init: () => ipcRenderer.invoke('app:init'),
  quit: () => ipcRenderer.invoke('app:quit'),

  openFileDialog: () => ipcRenderer.invoke('dialog:openFile'),
  openFolderDialog: () => ipcRenderer.invoke('dialog:openFolder'),

  listImages: (folder) => ipcRenderer.invoke('fs:listImages', folder),
  listChildren: (folder) => ipcRenderer.invoke('fs:listChildren', folder),
  probeImage: (p) => ipcRenderer.invoke('fs:probeImage', p),
  resolvePath: (p) => ipcRenderer.invoke('fs:resolvePath', p),
  renameImage: (oldPath, newName) => ipcRenderer.invoke('fs:rename', oldPath, newName),
  trashImage: (p) => ipcRenderer.invoke('fs:trash', p),
  reveal: (p) => ipcRenderer.invoke('shell:reveal', p),

  toggleFullScreen: () => ipcRenderer.invoke('win:toggleFullScreen'),
  setFullScreen: (flag) => ipcRenderer.invoke('win:setFullScreen', !!flag),
  setAlwaysOnTop: (flag) => ipcRenderer.invoke('win:setAlwaysOnTop', !!flag),

  savePrefs: (patch) => ipcRenderer.invoke('prefs:save', patch),
  flushPrefs: () => ipcRenderer.invoke('prefs:flush'),
  signalReady: () => ipcRenderer.send('app:ready'),

  /* 拖放进来的 File 对象 -> 本机绝对路径（Electron 32+ 必须走 webUtils） */
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch (e) {
      return '';
    }
  },

  /* 通过自定义协议同源地址 pot://app/__img?p=... 加载本机图片（避免 file:// 编码问题；与页面同源，fetch 可用） */
  fileUrl: (filePath, version) => {
    let u = 'pot://app/__img?p=' + encodeURIComponent(String(filePath));
    if (version != null && version !== '') u += '&v=' + encodeURIComponent(String(version));
    return u;
  },

  onOpenPaths: (cb) => on('app:open-paths', cb),
  onFullScreenChanged: (cb) => on('win:fullscreen-changed', cb),
};

contextBridge.exposeInMainWorld('potApi', api);
