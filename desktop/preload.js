const { contextBridge, ipcRenderer, clipboard } = require('electron');

contextBridge.exposeInMainWorld('multiClaude', {
  listProjects: () => ipcRenderer.invoke('projects:list'),
  addProjectPath: (projectPath) => ipcRenderer.invoke('projects:addPath', projectPath),
  browseProject: () => ipcRenderer.invoke('projects:browse'),
  touchProject: (projectPath) => ipcRenderer.invoke('projects:touch', projectPath),
  getGitInfo: (projectPath) => ipcRenderer.invoke('project:gitInfo', projectPath),
  startSession: (payload) => ipcRenderer.invoke('session:start', payload),
  writeSession: (payload) => ipcRenderer.invoke('session:write', payload),
  resizeSession: (payload) => ipcRenderer.invoke('session:resize', payload),
  killSession: (sessionId) => ipcRenderer.invoke('session:kill', sessionId),
  runProjectExe: (payload) => ipcRenderer.invoke('project:runExe', payload),
  buildProject: (payload) => ipcRenderer.invoke('project:build', payload),
  openProjectPath: (project) => ipcRenderer.invoke('project:openPath', project),
  openReleasePath: (project) => ipcRenderer.invoke('project:openReleasePath', project),
  queryUsage: (agentIds) => ipcRenderer.invoke('usage:query', agentIds),
  notifyWaiting: (payload) => ipcRenderer.invoke('notification:waiting', payload),
  copyText: (text) => clipboard.writeText(text || ''),
  readText: () => clipboard.readText() || '',
  onSessionData: (callback) => ipcRenderer.on('session:data', (_, payload) => callback(payload)),
  onSessionExit: (callback) => ipcRenderer.on('session:exit', (_, payload) => callback(payload)),
  onProjectRunLog: (callback) => ipcRenderer.on('project:run-log', (_, payload) => callback(payload))
});
