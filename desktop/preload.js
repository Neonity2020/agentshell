const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('agentShell', {
  platform: process.platform,
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  notify: (kind) => ipcRenderer.send('notify', kind),
  attention: () => ipcRenderer.send('attention'),
  readDraft: (id) => ipcRenderer.invoke('read-draft', id),
  saveDraft: (id, text, expected) => ipcRenderer.send('save-draft', id, text, expected),
})
