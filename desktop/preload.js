const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('agentShell', {
  platform: process.platform,
  onLocale: (listener) => {
    const wrapped = (_event, locale) => listener(locale)
    ipcRenderer.on('locale', wrapped)
    ipcRenderer.send('get-locale')
    return () => ipcRenderer.off('locale', wrapped)
  },
  setLocale: (locale) => ipcRenderer.send('set-locale', locale),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  lastFolder: () => ipcRenderer.invoke('last-folder'),
  rememberFolder: (folder) => ipcRenderer.send('remember-folder', folder),
  onCommand: (listener) => {
    const wrapped = (_event, command) => listener(command)
    ipcRenderer.on('command', wrapped)
    return () => ipcRenderer.off('command', wrapped)
  },
  notify: (kind) => ipcRenderer.send('notify', kind),
  attention: () => ipcRenderer.send('attention'),
  readDraft: (id) => ipcRenderer.invoke('read-draft', id),
  saveDraft: (id, text, expected) => ipcRenderer.send('save-draft', id, text, expected),
  onUpdate: (listener) => {
    const wrapped = (_event, update) => listener(update)
    ipcRenderer.on('update', wrapped)
    ipcRenderer.send('get-update')
    return () => ipcRenderer.off('update', wrapped)
  },
  installUpdate: () => ipcRenderer.invoke('install-update'),
})
