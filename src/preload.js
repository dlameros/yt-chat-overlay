const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ytOverlay', {
  getState: () => ipcRenderer.invoke('get-state'),
  saveSettings: (partial) => ipcRenderer.invoke('save-settings', partial),
  connect: (url) => ipcRenderer.invoke('connect-chat', url),
  disconnect: () => ipcRenderer.invoke('disconnect-chat'),
  sendTestMessage: () => ipcRenderer.invoke('send-test-message'),
  clearChat: () => ipcRenderer.invoke('clear-chat'),
  toggleEditMode: () => ipcRenderer.invoke('toggle-edit-mode'),
  copyObsUrl: () => ipcRenderer.invoke('copy-obs-url'),
  resetPosition: () => ipcRenderer.invoke('reset-position'),
  onStatus: (cb) => ipcRenderer.on('status-updated', (_e, data) => cb(data)),
  onEditMode: (cb) => ipcRenderer.on('edit-mode-updated', (_e, enabled) => cb(enabled)),
  onSettings: (cb) => ipcRenderer.on('settings-updated', (_e, data) => cb(data))
});
