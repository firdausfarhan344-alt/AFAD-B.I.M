// Exposes a minimal, explicit desktop API to the web app (no Node access).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('afadDesktop', {
  /** Converts DXF text to DWG with ODA File Converter and asks where to save it. */
  convertToDwg: (name, dxf) => ipcRenderer.invoke('afad:dwg', String(name), String(dxf)),
});
