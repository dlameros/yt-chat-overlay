const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlayControls', {
  setIgnoreMouse: (ignore) => ipcRenderer.send('overlay-ignore-mouse', Boolean(ignore)),
  openSettings: () => ipcRenderer.send('open-settings'),
  saveWidgetRect: (rect) => ipcRenderer.send('save-widget-rect', rect)
});
