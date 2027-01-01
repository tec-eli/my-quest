const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  load: () => ipcRenderer.invoke('store:load'),
  save: (collections) => ipcRenderer.invoke('store:save', collections),
  send: (id, request) => ipcRenderer.invoke('http:send', id, request),
  cancel: (id) => ipcRenderer.invoke('http:cancel', id),
  saveFile: (file) => ipcRenderer.invoke('file:save', file),
});
