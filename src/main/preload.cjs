// What the page may ask of the main process.
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (fn) => { const h = (_e, v) => fn(v); ipcRenderer.on(channel, h); return () => ipcRenderer.removeListener(channel, h); };

contextBridge.exposeInMainWorld('rm', {
  info: () => ipcRenderer.invoke('app:info'),
  lib: {
    load: () => ipcRenderer.invoke('lib:load'),
    details: (ids) => ipcRenderer.invoke('lib:details', ids),
    wave: (ids) => ipcRenderer.invoke('lib:wave', ids),
    audio: (id, stem) => ipcRenderer.invoke('audio:read', id, stem),
    artwork: (id) => ipcRenderer.invoke('lib:artwork', id),
  },
  sets: {
    list: () => ipcRenderer.invoke('sets:list'),
    save: (s) => ipcRenderer.invoke('sets:save', s),
    remove: (id) => ipcRenderer.invoke('sets:remove', id),
    dir: () => ipcRenderer.invoke('sets:dir'),
    openFolder: () => ipcRenderer.invoke('open:folder', 'sets'),
  },
  ai: {
    status: () => ipcRenderer.invoke('ai:status'),
    configure: (o) => ipcRenderer.invoke('ai:configure', o),
    ask: (p) => ipcRenderer.invoke('ai:ask', p),
  },
  mcp: { info: () => ipcRenderer.invoke('mcp:info') },
  dj: { related: (artist) => ipcRenderer.invoke('dj:related', artist) },
  voice: { list: () => ipcRenderer.invoke('voice:list'), say: (text, name, rate) => ipcRenderer.invoke('voice:say', text, name, rate) },
  update: {
    check: () => ipcRenderer.invoke('update:check'),
    download: (asset) => ipcRenderer.invoke('update:download', asset),
    install: (file) => ipcRenderer.invoke('update:install', file),
    onProgress: (fn) => { const h = (_e, got, total) => fn([got, total]); ipcRenderer.on('update:progress', h); return () => ipcRenderer.removeListener('update:progress', h); },
  },
  onRpc: on('rpc:call'),
  rpcReply: (r) => ipcRenderer.send('rpc:reply', r),
  openExternal: (u) => ipcRenderer.invoke('open:external', u),
  smokeDone: (r) => ipcRenderer.send('smoke:done', r),
  devWrite: (name, bytes) => ipcRenderer.invoke('dev:write', name, bytes),
  devShot: (name) => ipcRenderer.invoke('dev:shot', name),
});
