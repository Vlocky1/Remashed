// What the page may ask of the main process.
const { contextBridge, ipcRenderer, webFrame } = require('electron');

const on = (channel) => (fn) => { const h = (_e, ...v) => fn(...v); ipcRenderer.on(channel, h); return () => ipcRenderer.removeListener(channel, h); };
const ask = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('rm', {
  info: ask('app:info'), asked: ask('app:asked'), close: ask('app:close'), onClosing: on('app:closing'),
  setZoom: (f) => webFrame.setZoomFactor(Math.min(1.5, Math.max(0.7, Number(f) || 1))),
  lib: { load: ask('lib:load'), stamp: ask('lib:stamp'), details: ask('lib:details'), stems: ask('lib:stems'), onStems: on('lib:stems-part'), audio: ask('audio:read'), artwork: ask('lib:artwork') },
  project: { open: ask('proj:open'), save: ask('proj:save'), recents: ask('proj:recents'), forget: ask('proj:forget'), keep: ask('proj:keep'), kept: ask('proj:kept'), show: ask('proj:show'), onAsked: on('proj:asked') },
  mashup: { ready: ask('mash:ready'), begin: ask('mash:begin'), pcm: ask('mash:pcm'), end: ask('mash:end'), cancel: ask('mash:cancel'), commit: ask('mash:commit'), list: ask('mash:list'), elsewhere: ask('mash:elsewhere'), show: ask('mash:show') },
  look: ask('look:read'),
  ai: { status: ask('ai:status'), configure: ask('ai:configure'), ask: ask('ai:ask') },
  mcp: { info: ask('mcp:info') },
  update: { check: ask('update:check'), download: ask('update:download'), install: ask('update:install'), onProgress: on('update:progress') },
  onRpc: on('rpc:call'), rpcReply: (r) => ipcRenderer.send('rpc:reply', r),
  openExternal: ask('open:external'),
  smoke: { done: (r) => ipcRenderer.send('smoke:done', r), shot: ask('smoke:shot'), read: ask('smoke:read'), project: ask('smoke:project') },
});
