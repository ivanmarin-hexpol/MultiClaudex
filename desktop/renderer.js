const api = window.multiClaude;
const FitAddon = window.FitAddon && window.FitAddon.FitAddon;

const projectView = document.getElementById('projectView');
const workspaceView = document.getElementById('workspaceView');
const title = document.getElementById('title');
const projectGrid = document.getElementById('projectGrid');
const newProjectTop = document.getElementById('newProjectTop');
const pathDialog = document.getElementById('pathDialog');
const pathInput = document.getElementById('pathInput');
const pathError = document.getElementById('pathError');
const browseProject = document.getElementById('browseProject');
const saveProject = document.getElementById('saveProject');
const backToProjects = document.getElementById('backToProjects');
const activeProjectName = document.getElementById('activeProjectName');
const activeProjectPath = document.getElementById('activeProjectPath');
const activeGitBranch = document.getElementById('activeGitBranch');
const openProjectPath = document.getElementById('openProjectPath');
const runProjectExe = document.getElementById('runProjectExe');
const runDebugExe = document.getElementById('runDebugExe');
const runReleaseExe = document.getElementById('runReleaseExe');
const runProjectStatus = document.getElementById('runProjectStatus');
const copyRunOutput = document.getElementById('copyRunOutput');
const sessionTabs = document.getElementById('sessionTabs');
const terminalHost = document.getElementById('terminalHost');
const agentList = document.getElementById('agentList');
const showHistory = document.getElementById('showHistory');
const showUsage = document.getElementById('showUsage');
const infoDialog = document.getElementById('infoDialog');
const infoTitle = document.getElementById('infoTitle');
const infoBody = document.getElementById('infoBody');
const copyInfo = document.getElementById('copyInfo');
const usageDialog = document.getElementById('usageDialog');
const usageCards = document.getElementById('usageCards');
const usageRaw = document.getElementById('usageRaw');

let projects = [];
let workspaces = [];
let activeWorkspaceId = null;
let activeSessionId = null;
let lastRunOutput = '';
let chatHistory = [];
let usageCapture = null;
let statusRenderFrame = null;
let resizeFrame = null;
let contextMenu = null;
const lastGitRefreshAt = new Map();

function scheduleStatusRender() {
  if (statusRenderFrame) return;
  statusRenderFrame = requestAnimationFrame(() => {
    statusRenderFrame = null;
    renderWorkspaceTabs();
    renderAgentList();
  });
}

function loadChatHistory() {
  return [];
}

function saveChatHistory() {
}

function upsertHistory(session) {
}

function scheduleHistoryUpdate(session) {
}

function shortPath(value) {
  if (!value || value.length <= 42) return value || '';
  return `...${value.slice(value.length - 39)}`;
}

function workspaceId(project) {
  return project.path.toLowerCase();
}

function activeWorkspace() {
  return workspaces.find((workspace) => workspace.id === activeWorkspaceId) || null;
}

function activeSession() {
  const workspace = activeWorkspace();
  if (!workspace) return null;
  return workspace.sessions.find((session) => session.id === activeSessionId) || workspace.sessions[0] || null;
}

function statusForWorkspace(workspace) {
  if (!workspace.sessions.length) return 'Parado';
  if (workspace.sessions.some((session) => session.status === 'Esperando aprobacion')) return 'Esperando aprobacion';
  if (workspace.sessions.some((session) => session.status === 'Ejecutando')) return 'Ejecutando';
  return 'Parado';
}

function setSessionStatus(session, status) {
  if (!session || session.status === status) return false;
  session.status = status;
  if (status === 'Esperando aprobacion') notifySessionWaiting(session);
  scheduleStatusRender();
  return true;
}

function notifySessionWaiting(session) {
  const now = Date.now();
  if (session.lastWaitingNotifiedAt && now - session.lastWaitingNotifiedAt < 90000) return;
  session.lastWaitingNotifiedAt = now;
  if (!api.notifyWaiting) return;
  api.notifyWaiting({
    agentLabel: agentLabel(session.agentId),
    projectName: session.project?.name || 'proyecto',
    sessionTitle: session.title || ''
  }).catch(() => {
    // Notifications are a convenience; terminal state remains the source of truth.
  });
}

function markSessionWorking(session) {
  if (!session) return;
  if (session.idleTimer) clearTimeout(session.idleTimer);
  session.lastActivityAt = Date.now();
  const changed = setSessionStatus(session, 'Ejecutando');
  markSessionIdleSoon(session);
  if (changed) upsertHistory(session);
}

function markSessionIdleSoon(session, delay = 4500) {
  if (!session) return;
  const now = Date.now();
  if (session.idleTimer && session.lastIdleTimerResetAt && now - session.lastIdleTimerResetAt < 1000) return;
  session.lastIdleTimerResetAt = now;
  if (session.idleTimer) clearTimeout(session.idleTimer);
  session.idleTimer = setTimeout(() => {
    if (session.keepWorkingUntil && Date.now() < session.keepWorkingUntil) {
      markSessionIdleSoon(session, delay);
      return;
    }
    const inactiveFor = Date.now() - (session.lastActivityAt || 0);
    if (inactiveFor < delay - 250) {
      markSessionIdleSoon(session, delay);
      return;
    }
    session.idleTimer = null;
    if (setSessionStatus(session, 'Parado')) upsertHistory(session);
  }, delay);
}

function titleFromPrompt(prompt) {
  const clean = String(prompt || '')
    .replace(/\s+/g, ' ')
    .replace(/^[/#>]+\s*/, '')
    .trim();
  if (!clean) return '';
  return clean.length > 46 ? `${clean.slice(0, 43)}...` : clean;
}

function analyzeAgentActivity(session, data) {
  const text = String(data || '')
    .replace(/\x1b\[[?=>!]*[0-9;:]*[ -/]*[@-~]/g, '')
    .toLowerCase();
  if (!text.trim()) return;

  const workingSignals = [
    'esc to interrupt',
    'ctrl+b to run in background',
    'tempering',
    'working',
    'thinking'
  ];
  const idleSignals = [
    'conversation interrupted',
    '\nhecho.',
    '\nlisto.',
    '\ndone.',
    'gpt-5',
    'default ·',
    '\n› ',
    '\r\n› ',
    '? for shortcuts',
    'tip:'
  ];
  if (workingSignals.some((signal) => text.includes(signal))) {
    session.keepWorkingUntil = Date.now() + 120000;
    markSessionWorking(session);
    return;
  }

  const approvalSignals = [
    'would you like to run the following command',
    'do you want to proceed',
    'do you want to make',
    'can i make',
    'allow this',
    'permission to',
    'waiting for approval',
    'waiting for user',
    'waiting for changes',
    'yes, proceed',
    'yes, and don\'t ask again',
    'no, and tell codex',
    'press enter to confirm',
    'esc to cancel',
    'requires approval',
    'permiso',
    'aprobar',
    'aprobacion',
    'aprobación',
    'autorizar',
    'esperando cambios',
    'esperando confirmacion',
    'esperando confirmación'
  ];

  if (approvalSignals.some((signal) => text.includes(signal))) {
    session.keepWorkingUntil = 0;
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    if (setSessionStatus(session, 'Esperando aprobacion')) upsertHistory(session);
    return;
  }

  const shortWorkingSignals = [
    'you approved',
    'approved ',
    'running ',
    'running...',
    'running…',
    'ran ',
    'compiling',
    'building'
  ];

  const hasIdleSignal = idleSignals.some((signal) => text.includes(signal));

  if (!hasIdleSignal && shortWorkingSignals.some((signal) => text.includes(signal))) {
    session.keepWorkingUntil = 0;
    markSessionWorking(session);
    return;
  }

  if (hasIdleSignal) {
    session.keepWorkingUntil = 0;
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    if (setSessionStatus(session, 'Parado')) upsertHistory(session);
  }
}

async function loadProjects() {
  projects = await api.listProjects();
  renderProjects();
}

function showProjects() {
  title.textContent = 'MULTICLAUDE';
  projectView.classList.add('active');
  workspaceView.classList.remove('active');
  loadProjects();
}

function showWorkspace(project) {
  const id = workspaceId(project);
  let workspace = workspaces.find((item) => item.id === id);
  if (!workspace) {
    workspace = { id, project, sessions: [] };
    workspaces.push(workspace);
  }

  activeWorkspaceId = id;
  activeSessionId = workspace.sessions[0] ? workspace.sessions[0].id : null;
  title.textContent = 'MULTI OPEN CLAUDEX';
  projectView.classList.remove('active');
  workspaceView.classList.add('active');
  api.touchProject(project.path);
  renderWorkspace();
}

function renderProjects() {
  projectGrid.innerHTML = '';

  for (const project of projects) {
    const card = document.createElement('button');
    card.className = 'project-card';
    card.innerHTML = `<span class="name">${project.name}</span><span class="path">${shortPath(project.path)}</span>`;
    card.addEventListener('click', () => showWorkspace(project));
    projectGrid.appendChild(card);
  }

  const addCard = document.createElement('button');
  addCard.className = 'project-card new';
  addCard.innerHTML = '<span class="name">+ NUEVO PROYECTO</span><span class="path">Anadir ruta</span>';
  addCard.addEventListener('click', () => openPathDialog());
  projectGrid.appendChild(addCard);
}

function renderWorkspace() {
  const workspace = activeWorkspace();
  if (!workspace) {
    showProjects();
    return;
  }

  activeProjectName.textContent = workspace.project.name;
  activeProjectPath.textContent = workspace.project.path;
  refreshGitInfo(workspace);
  lastRunOutput = '';
  runProjectStatus.textContent = 'Sin compilacion reciente.';
  runProjectExe.disabled = false;
  renderWorkspaceTabs();
  renderAgentList();
  renderTerminals();
}

async function refreshGitInfo(workspace = activeWorkspace()) {
  if (!workspace || !activeGitBranch) return;
  const now = Date.now();
  const previousRefreshAt = lastGitRefreshAt.get(workspace.id) || 0;
  if (now - previousRefreshAt < 30000) return;
  lastGitRefreshAt.set(workspace.id, now);
  try {
    const info = await api.getGitInfo(workspace.project.path);
    if (workspace.id !== activeWorkspaceId) return;
    if (!info.isRepo) {
      activeGitBranch.textContent = info.error ? `Git: ${info.error}` : 'Git: no es repo';
      activeGitBranch.className = 'git-branch empty';
      return;
    }
    activeGitBranch.textContent = `Rama: ${info.branch}${info.upstream ? ` -> ${info.upstream}` : ''}${info.dirty ? ' * cambios' : ''}`;
    activeGitBranch.className = `git-branch ${info.dirty ? 'dirty' : ''}`;
  } catch {
    activeGitBranch.textContent = 'Git: no disponible';
    activeGitBranch.className = 'git-branch empty';
  }
}

function renderWorkspaceTabs() {
  sessionTabs.innerHTML = '';

  for (const workspace of workspaces) {
    const active = workspace.id === activeWorkspaceId;
    const status = statusForWorkspace(workspace);
    const running = status === 'Ejecutando';
    const approval = status === 'Esperando aprobacion';
    const tab = document.createElement('button');
    tab.className = `session-tab ${active ? 'active' : ''} ${approval ? 'approval' : running ? 'running' : 'stopped'}`;
    tab.innerHTML = `
      <div class="top">
        <span class="status-dot"></span>
        <span class="project-title">${workspace.project.name}</span>
        ${active ? '<span class="active-pill">ACTIVA</span>' : ''}
        <button class="tab-close" title="Cerrar proyecto" data-close="${workspace.id}">x</button>
      </div>
      <div class="sub">${status}</div>
    `;
    tab.addEventListener('click', () => {
      activeWorkspaceId = workspace.id;
      activeSessionId = workspace.sessions[0] ? workspace.sessions[0].id : null;
      renderWorkspace();
    });
    sessionTabs.appendChild(tab);
  }

  sessionTabs.querySelectorAll('.tab-close').forEach((close) => {
    close.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeWorkspace(close.dataset.close);
    });
  });
}

function renderAgentList() {
  const workspace = activeWorkspace();
  agentList.innerHTML = '';

  if (!workspace.sessions.length) {
    const row = document.createElement('div');
    row.className = 'agent-row';
    row.innerHTML = '<div class="name">SIN AGENTES</div><div class="state">Elige Claude, Codex u OpenCode</div>';
    agentList.appendChild(row);
    return;
  }

  for (const session of workspace.sessions) {
    const row = document.createElement('div');
    row.className = `agent-row ${session.status === 'Esperando aprobacion' ? 'approval' : session.status === 'Ejecutando' ? 'running' : 'stopped'} ${session.agentId}`;
    row.innerHTML = `
      <button class="agent-close" title="Cerrar agente" data-session="${session.id}">x</button>
      <div class="name">${agentLabel(session.agentId)}</div>
      <div class="state">${session.status}</div>
      <div class="chat-title">${session.title || 'Nueva conversacion'}</div>
    `;
    row.addEventListener('click', () => {
      activeSessionId = session.id;
      renderTerminals();
    });
    agentList.appendChild(row);
  }

  agentList.querySelectorAll('.agent-close').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeAgentSession(button.dataset.session);
    });
  });
}

function renderTerminals() {
  const workspace = activeWorkspace();
  const session = activeSession();
  const empty = terminalHost.querySelector('.empty-terminal');

  if (empty) {
    empty.style.display = workspace.sessions.length ? 'none' : 'grid';
  }

  for (const item of document.querySelectorAll('.terminal-wrap')) {
    const visible = session && item.dataset.sessionId === session.id;
    item.classList.toggle('active', visible);
  }

  if (session) {
    activeSessionId = session.id;
    fitTerminal(session);
    setTimeout(() => session.terminal && session.terminal.focus(), 20);
  }
}

function openPathDialog() {
  pathInput.value = '';
  pathError.textContent = '';
  pathDialog.showModal();
  setTimeout(() => pathInput.focus(), 50);
}

async function addProjectFromInput() {
  pathError.textContent = '';
  try {
    const project = await api.addProjectPath(pathInput.value);
    pathDialog.close();
    await loadProjects();
    showWorkspace(project);
  } catch (error) {
    pathError.textContent = error.message || String(error);
  }
}

async function browseForProject() {
  pathError.textContent = '';
  try {
    const project = await api.browseProject();
    if (!project) return;
    pathDialog.close();
    await loadProjects();
    showWorkspace(project);
  } catch (error) {
    pathError.textContent = error.message || String(error);
  }
}

function agentLabel(agentId) {
  if (agentId === 'terminal') return 'Terminal';
  if (agentId === 'claude') return 'Claude Code';
  if (agentId === 'codex') return 'Codex';
  return 'OpenCode';
}

function createTerminal(session) {
  const wrap = document.createElement('div');
  wrap.className = 'terminal-wrap';
  wrap.dataset.sessionId = session.id;
  terminalHost.appendChild(wrap);

  const terminal = new window.Terminal({
    cursorBlink: true,
    convertEol: true,
    scrollback: 3000,
    fastScrollModifier: 'alt',
    fastScrollSensitivity: 8,
    scrollSensitivity: 2,
    fontFamily: 'Consolas, Cascadia Mono, Courier New, monospace',
    fontSize: 14,
    lineHeight: 1.15,
    theme: {
      background: '#050505',
      foreground: '#f4f4f4',
      cursor: '#f4f4f4'
    }
  });

  const fitAddon = FitAddon ? new FitAddon() : null;
  if (fitAddon) terminal.loadAddon(fitAddon);
  terminal.open(wrap);
  wrap.addEventListener('wheel', (event) => {
    if (!wrap.classList.contains('active')) return;
    terminal.scrollLines(event.deltaY > 0 ? 5 : -5);
    event.preventDefault();
  }, { passive: false });
  wrap.addEventListener('paste', (event) => {
    event.preventDefault();
    const text = event.clipboardData ? event.clipboardData.getData('text/plain') : api.readText();
    pasteText(session, text);
  });
  session.inputBuffer = '';
  terminal.attachCustomKeyEventHandler((event) => {
    const key = event.key.toLowerCase();
    if (event.ctrlKey && key === 'c') {
      api.copyText(terminal.getSelection() || '');
      return false;
    }
    if (event.ctrlKey && key === 'v') {
      event.preventDefault();
      pasteClipboardText(session);
      return false;
    }
    if (event.shiftKey && event.key === 'Insert') {
      event.preventDefault();
      pasteClipboardText(session);
      return false;
    }
    if (event.key === 'PageUp') {
      terminal.scrollPages(-1);
      return false;
    }
    if (event.key === 'PageDown') {
      terminal.scrollPages(1);
      return false;
    }
    return true;
  });
  terminal.onData((data) => {
  if (data === '\r' || data === '\n') {
      const title = titleFromPrompt(session.inputBuffer);
      if (title && (!session.title || session.title === agentLabel(session.agentId))) {
        session.title = title;
      }
      session.inputBuffer = '';
      markSessionWorking(session);
      scheduleStatusRender();
    } else if (data === '\u007f' || data === '\b') {
      session.inputBuffer = session.inputBuffer.slice(0, -1);
    } else if (data.length === 1 && data >= ' ') {
      session.inputBuffer += data;
    } else if (data.length > 1 && !data.includes('\x1b')) {
      session.inputBuffer += data;
    }
    queueSessionInput(session, data);
  });
  session.terminal = terminal;
  session.fitAddon = fitAddon;
  session.wrap = wrap;
  fitTerminal(session);
}

function pasteClipboardText(session) {
  const text = api.readText();
  pasteText(session, text);
}

function pasteText(session, text) {
  if (!session || !text) return;
  if (!text.includes('\n') && !text.includes('\r') && text.length <= 240) {
    session.inputBuffer += text;
    queueSessionInput(session, text);
    return;
  }
  queueSessionInput(session, `\x1b[200~${normalizePasteText(text)}\x1b[201~`, {
    chunkSize: 2048,
    delay: 2,
    preserveChunks: true
  });
}

function normalizePasteText(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function queueSessionInput(session, data, options = {}) {
  if (!session || !data) return;
  const chunkSize = options.chunkSize || 4096;
  const delay = options.delay || 0;
  const preserveChunks = Boolean(options.preserveChunks || delay);
  if (!session.inputQueue) session.inputQueue = [];

  const text = String(data);
  for (let index = 0; index < text.length; index += chunkSize) {
    session.inputQueue.push({
      data: text.slice(index, index + chunkSize),
      delay,
      preserveChunks
    });
  }

  flushSessionInput(session);
}

async function flushSessionInput(session) {
  if (!session || session.inputWriting) return;
  session.inputWriting = true;

  try {
    while (session.inputQueue && session.inputQueue.length) {
      const first = session.inputQueue.shift();
      if (!first) continue;

      let data = first.data;
      let delay = first.delay || 0;

      if (!first.preserveChunks) {
        while (session.inputQueue.length && !session.inputQueue[0].preserveChunks && data.length < 4096) {
          data += session.inputQueue.shift().data;
        }
      }

      await api.writeSession({ sessionId: session.id, data });
      if (delay) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  } catch {
    // The session may have been closed while input was queued.
  } finally {
    session.inputWriting = false;
    if (session.inputQueue && session.inputQueue.length) flushSessionInput(session);
  }
}

function queueTerminalWrite(session, data) {
  if (!session || !session.terminal) return;
  session.pendingWrite = `${session.pendingWrite || ''}${data}`;
  if (session.writeBusy || session.writeFrame) return;

  session.writeFrame = requestAnimationFrame(() => {
    session.writeFrame = null;
    flushTerminalWrite(session);
  });
}

function flushTerminalWrite(session) {
  if (!session || !session.terminal || session.writeBusy) return;
  const chunk = (session.pendingWrite || '').slice(0, 32768);
  if (!chunk) return;
  session.pendingWrite = session.pendingWrite.slice(chunk.length);
  session.writeBusy = true;
  session.terminal.write(chunk, () => {
    session.writeBusy = false;
    if (!session.pendingWrite) return;
    session.writeFrame = requestAnimationFrame(() => {
      session.writeFrame = null;
      flushTerminalWrite(session);
    });
  });
}

function fitTerminal(session) {
  if (!session || !session.terminal || !session.wrap || !session.wrap.classList.contains('active')) return;
  const now = Date.now();
  if (session.lastFitAt && now - session.lastFitAt < 250) return;
  session.lastFitAt = now;
  if (session.fitAddon) {
    try {
      session.fitAddon.fit();
      api.resizeSession({
        sessionId: session.id,
        cols: session.terminal.cols,
        rows: session.terminal.rows
      });
    } catch {
      // Xterm can throw while the element is hidden during tab changes.
    }
  }
}

async function startAgent(agentId) {
  const workspace = activeWorkspace();
  if (!workspace) return;

  const session = {
    id: `${agentId}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    agentId,
    project: workspace.project,
    status: 'Parado',
    title: agentLabel(agentId),
    startedAt: new Date().toISOString(),
    lastActivityAt: Date.now(),
    terminal: null,
    fitAddon: null,
    idleTimer: null,
    historyTimer: null,
    pendingWrite: '',
    writeFrame: null,
    inputQueue: [],
    inputWriting: false,
    lastAnalyzeAt: 0,
    lastFitAt: 0,
    lastIdleTimerResetAt: 0,
    lastWaitingNotifiedAt: 0,
    writeBusy: false,
    keepWorkingUntil: 0,
    wrap: null
  };

  workspace.sessions.push(session);
  upsertHistory(session);
  activeSessionId = session.id;
  createTerminal(session);
  renderWorkspace();
  fitTerminal(session);

  await api.startSession({
    sessionId: session.id,
    agentId,
    project: workspace.project,
    cols: session.terminal ? session.terminal.cols : 120,
    rows: session.terminal ? session.terminal.rows : 34
  });

  setTimeout(() => fitTerminal(session), 250);
  setTimeout(() => fitTerminal(session), 1000);
  setTimeout(() => fitTerminal(session), 2500);
}

function getSession(id) {
  for (const workspace of workspaces) {
    const session = workspace.sessions.find((item) => item.id === id);
    if (session) return session;
  }
  return null;
}

async function runActiveProjectExe(configuration = null) {
  const workspace = activeWorkspace();
  if (!workspace) return;

  runProjectExe.disabled = true;
  runDebugExe.disabled = true;
  runReleaseExe.disabled = true;
  lastRunOutput = 'Recompilando desde cero y buscando ejecutable...\n';
  if (configuration) lastRunOutput += `Configuracion: ${configuration}\n`;
  runProjectStatus.textContent = lastRunOutput;

    try {
      const result = await api.runProjectExe({ project: workspace.project, configuration });
    lastRunOutput += result.buildFailed
      ? `\nAVISO\nLa compilacion tuvo errores, pero se abrio el ejecutable encontrado:\n${result.exePath}`
      : `\nOK\nAbierto:\n${result.exePath}`;
      runProjectStatus.textContent = lastRunOutput;
  } catch (error) {
    lastRunOutput += `\nERROR\n${error.message || String(error)}`;
    runProjectStatus.textContent = lastRunOutput;
  } finally {
    runProjectExe.disabled = false;
    runDebugExe.disabled = false;
    runReleaseExe.disabled = false;
  }
}

async function buildActiveProject(configuration) {
  const workspace = activeWorkspace();
  if (!workspace) return;

  runProjectExe.disabled = true;
  runDebugExe.disabled = true;
  runReleaseExe.disabled = true;
  lastRunOutput = `Compilando ${configuration}...\n`;
  runProjectStatus.textContent = lastRunOutput;

  try {
    await api.buildProject({ project: workspace.project, configuration });
    lastRunOutput += `\nOK\nCompilacion ${configuration} terminada.`;
    runProjectStatus.textContent = lastRunOutput;
  } catch (error) {
    lastRunOutput += `\nERROR\n${error.message || String(error)}`;
    runProjectStatus.textContent = lastRunOutput;
  } finally {
    runProjectExe.disabled = false;
    runDebugExe.disabled = false;
    runReleaseExe.disabled = false;
  }
}

async function closeWorkspace(id) {
  const index = workspaces.findIndex((workspace) => workspace.id === id);
  if (index < 0) return;

  const workspace = workspaces[index];
  const sessionsToKill = workspace.sessions.slice();
  for (const session of workspace.sessions) {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    if (session.historyTimer) clearTimeout(session.historyTimer);
    if (session.writeFrame) cancelAnimationFrame(session.writeFrame);
    if (session.terminal) session.terminal.dispose();
    if (session.wrap) session.wrap.remove();
  }

  workspaces.splice(index, 1);

  if (activeWorkspaceId === id) {
    const next = workspaces[index] || workspaces[index - 1] || null;
    activeWorkspaceId = next ? next.id : null;
    activeSessionId = next && next.sessions[0] ? next.sessions[0].id : null;
  }

  if (!workspaces.length) {
    showProjects();
    Promise.all(sessionsToKill.map((session) => api.killSession(session.id).catch(() => false)));
    return;
  }

  renderWorkspace();
  Promise.all(sessionsToKill.map((session) => api.killSession(session.id).catch(() => false)));
}

async function closeAgentSession(sessionId) {
  const workspace = workspaces.find((item) => item.sessions.some((session) => session.id === sessionId));
  if (!workspace) return;

  const index = workspace.sessions.findIndex((session) => session.id === sessionId);
  if (index < 0) return;

  const session = workspace.sessions[index];
  if (session.idleTimer) clearTimeout(session.idleTimer);
  if (session.historyTimer) clearTimeout(session.historyTimer);
  if (session.writeFrame) cancelAnimationFrame(session.writeFrame);
  if (session.terminal) session.terminal.dispose();
  if (session.wrap) session.wrap.remove();
  workspace.sessions.splice(index, 1);

  if (activeSessionId === sessionId) {
    const next = workspace.sessions[index] || workspace.sessions[index - 1] || null;
    activeSessionId = next ? next.id : null;
  }

  renderWorkspace();
  api.killSession(session.id).catch(() => false);
}

api.onSessionData(({ sessionId, data }) => {
  const session = getSession(sessionId);
  if (!session || !session.terminal) return;
  queueTerminalWrite(session, data);
  const isUsageCapture = usageCapture && usageCapture.sessions.has(sessionId);
  if (usageCapture && usageCapture.sessions.has(sessionId)) {
    usageCapture.sessions.get(sessionId).output += data;
    renderUsageCards();
  }
  if (isUsageCapture) return;
  session.lastActivityAt = Date.now();
  const now = Date.now();
  if (!session.lastAnalyzeAt || now - session.lastAnalyzeAt > 180) {
    session.lastAnalyzeAt = now;
    analyzeAgentActivity(session, data);
  }
  if (session.status === 'Ejecutando') {
    markSessionIdleSoon(session);
  }
});

api.onSessionExit(({ sessionId, code }) => {
  const session = getSession(sessionId);
  if (!session) return;
  if (session.idleTimer) clearTimeout(session.idleTimer);
  if (session.historyTimer) clearTimeout(session.historyTimer);
  session.status = code === 0 ? 'Parado' : `Error ${code}`;
  upsertHistory(session);
  renderWorkspace();
});

function showInfo(title, body) {
  infoTitle.textContent = title;
  infoBody.textContent = body;
  infoDialog.showModal();
}

function showHistoryDialog() {
  const lines = chatHistory.length
    ? chatHistory.slice(0, 60).map((item, index) => [
      `${index + 1}. ${item.title}`,
      `   ${item.agent} · ${item.projectName} · ${item.status}`,
      `   ${new Date(item.updatedAt).toLocaleString()}`,
      `   ${item.projectPath}`
    ].join('\n')).join('\n\n')
    : 'Todavia no hay historial.';

  showInfo('HISTORIAL DE CHATS', lines);
}

async function showUsageDialog() {
  const sessionCount = chatHistory.length;
  const openSessions = workspaces.flatMap((workspace) => workspace.sessions);
  const activeCount = openSessions.length;
  const hasCodex = openSessions.some((session) => session.agentId === 'codex');
  const claudeSessions = openSessions.filter((session) => session.agentId === 'claude');
  const idleClaude = claudeSessions.find((session) => session.status !== 'Ejecutando');

  if (!hasCodex && !claudeSessions.length) {
    showInfo('VER USO', [
      'USO LOCAL DE MULTICLAUDE',
      '',
      `Chats registrados: ${sessionCount}`,
      `Agentes abiertos ahora: ${activeCount}`,
      `Rutas abiertas ahora: ${workspaces.length}`,
      '',
      'No hay agentes Codex ni Claude Code abiertos ahora.'
    ].join('\n'));
    return;
  }

  const entries = [];
  if (hasCodex) {
    entries.push(['codex', {
      agent: 'Codex',
      project: 'Codex CLI',
      command: 'No disponible',
      output: [
        'Codex CLI no expone actualmente un comando local fiable para leer los limites restantes del plan.',
        'Para ver el saldo real de Codex hay que usar el panel de saldo de Codex/ChatGPT.'
      ].join('\n'),
      unavailable: true
    }]);
  }

  if (claudeSessions.length && !idleClaude) {
    entries.push(['claude-busy', {
      agent: 'Claude Code',
      project: 'Sesion ocupada',
      command: '/usage',
      output: 'Claude Code esta trabajando ahora. No envio /usage para no interferir con la conversacion activa.',
      unavailable: true
    }]);
  }

  if (idleClaude) {
    entries.push([idleClaude.id, {
      agent: 'Claude Code',
      project: idleClaude.project.name,
      command: '/usage',
      output: ''
    }]);
  }

  usageCapture = {
    sessions: new Map(entries)
  };

  renderUsageCards();
  usageDialog.showModal();

  if (idleClaude) {
    api.writeSession({ sessionId: idleClaude.id, data: '\x15/usage\r' });
    setTimeout(() => {
      if (!usageCapture) return;
      api.writeSession({ sessionId: idleClaude.id, data: '\x1b' });
      renderUsageCards();
      usageCapture = null;
    }, 9000);
  }
}

function usageCommand(agentId) {
  if (agentId === 'claude') return '/usage';
  return 'No disponible en Codex CLI';
}

function renderUsageCapture() {
  if (!usageCapture) return '';
  const sections = [];
  for (const item of usageCapture.sessions.values()) {
    sections.push([
      `${item.agent.toUpperCase()} · ${item.project}`,
      `Comando enviado: ${item.command.trim()}`,
      '',
      cleanUsageOutput(item.output) || 'Esperando respuesta...'
    ].join('\n'));
  }
  return sections.join('\n\n------------------------------\n\n');
}

function renderUsageCards() {
  if (!usageCapture) return;
  const items = Array.from(usageCapture.sessions.values());
  usageCards.innerHTML = '';
  usageRaw.textContent = items
    .map((item) => `${item.agent} · ${item.project}\n${cleanUsageOutput(item.output)}`)
    .join('\n\n---\n\n');

  for (const item of items) {
    if (item.unavailable) {
      usageCards.appendChild(usageUnavailableCard(`${item.agent} · ${item.project}`, item.output));
      continue;
    }
    const parsed = parseUsage(item.output);
    const title = `${item.agent} · ${item.project}`;
    usageCards.appendChild(usageLimitCard(`${title}\nLimite de uso de 5 horas`, parsed.fiveHourPercent, parsed.fiveHourReset));
    usageCards.appendChild(usageLimitCard(`${title}\nLimite de uso semanal`, parsed.weeklyPercent, parsed.weeklyReset));
    usageCards.appendChild(usageCreditsCard(title, parsed.credits));
  }
}

function usageLimitCard(title, percent, reset) {
  const value = Number.isFinite(percent) ? percent : null;
  const card = document.createElement('div');
  card.className = 'usage-card';
  card.innerHTML = `
    <div class="label">${escapeHtml(title).replace(/\n/g, '<br>')}</div>
    <div class="value">${value === null ? '--' : value} <span class="small">% restante</span></div>
    <div class="bar"><div class="fill" style="width:${value === null ? 0 : Math.max(0, Math.min(100, value))}%"></div></div>
    <div class="reset">${reset ? `Se reinicia ${escapeHtml(reset)}` : 'Esperando datos reales del agente...'}</div>
  `;
  return card;
}

function usageCreditsCard(title, credits) {
  const card = document.createElement('div');
  card.className = 'usage-card';
  card.innerHTML = `
    <div class="plus">+</div>
    <div class="label">${escapeHtml(title)}<br>Creditos restantes</div>
    <div class="value">${credits ?? '--'}</div>
    <div class="reset">Usa creditos para seguir usando el agente una vez superados los limites del plan</div>
  `;
  return card;
}

function usageUnavailableCard(title, message) {
  const card = document.createElement('div');
  card.className = 'usage-card wide';
  card.innerHTML = `
    <div class="label">${escapeHtml(title)}<br>Limites de plan</div>
    <div class="value">-- <span class="small">no disponible</span></div>
    <div class="reset">${escapeHtml(message || 'No hay datos disponibles desde la CLI.')}</div>
  `;
  return card;
}

function parseUsage(output) {
  const text = cleanUsageOutput(output);
  const percentages = Array.from(text.matchAll(/(\d{1,3})\s*%\s*(?:remaining|restante)/gi))
    .map((match) => Math.max(0, Math.min(100, Number(match[1]))));
  const credits = text.match(/(?:credits?|cr[eé]ditos)(?:\s+\w+)?\D+(\d+)/i);
  const resets = Array.from(text.matchAll(/(?:reset(?:s)?|reinicia|resets at|se reinicia)(?:\s+\w+)*[:\s]+([^\n]+)/gi))
    .map((match) => match[1].replace(/[│┃|].*$/, '').trim())
    .filter(Boolean);
  const sessionBlock = blockAfter(text, /current\s+session|5\s*hours?/i);
  const weeklyBlock = blockAfter(text, /current\s+week|weekly|semanal/i);
  const sessionPercent = percentages[0] ?? percentFromBar(sessionBlock);
  const weeklyPercent = percentages[1] ?? percentFromBar(weeklyBlock);

  return {
    fiveHourPercent: sessionPercent,
    weeklyPercent: weeklyPercent,
    credits: credits ? credits[1] : undefined,
    fiveHourReset: resetFromBlock(sessionBlock) || resets[0],
    weeklyReset: resetFromBlock(weeklyBlock) || resets[1]
  };
}

function blockAfter(text, pattern) {
  const lines = String(text || '').split('\n');
  const index = lines.findIndex((line) => pattern.test(line));
  if (index < 0) return '';
  return lines.slice(index, index + 8).join('\n');
}

function resetFromBlock(block) {
  const match = String(block || '').match(/(?:reset(?:s)?|reinicia|resets at|se reinicia)(?:\s+\w+)*[:\s]+([^\n]+)/i);
  return match ? match[1].replace(/[│┃|].*$/, '').trim() : undefined;
}

function percentFromBar(block) {
  const lines = String(block || '').split('\n');
  const barLine = lines.find((line) => /[█▓▒░■□▰▱▉▊▋▌▍▎▏━─]{6,}/.test(line));
  if (!barLine) return undefined;
  const filled = (barLine.match(/[█▓▒■▰▉▊▋▌▍▎▏━]/g) || []).length;
  const empty = (barLine.match(/[░□▱─]/g) || []).length;
  const total = filled + empty;
  if (!total) return undefined;
  return Math.max(0, Math.min(100, Math.round((filled / total) * 100)));
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function closeContextMenu() {
  if (!contextMenu) return;
  contextMenu.remove();
  contextMenu = null;
}

function showContextMenu(event, items) {
  event.preventDefault();
  closeContextMenu();

  contextMenu = document.createElement('div');
  contextMenu.className = 'mini-context-menu';
  for (const item of items) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = item.label;
    button.addEventListener('click', () => {
      closeContextMenu();
      item.action();
    });
    contextMenu.appendChild(button);
  }

  document.body.appendChild(contextMenu);
  const rect = contextMenu.getBoundingClientRect();
  const left = Math.min(event.clientX, window.innerWidth - rect.width - 8);
  const top = Math.min(event.clientY, window.innerHeight - rect.height - 8);
  contextMenu.style.left = `${Math.max(8, left)}px`;
  contextMenu.style.top = `${Math.max(8, top)}px`;
}

async function openActiveProjectPath() {
  const workspace = activeWorkspace();
  if (!workspace) return;
  try {
    await api.openProjectPath(workspace.project);
  } catch (error) {
    showInfo('ABRIR RUTA', error.message || String(error));
  }
}

async function openActiveReleasePath() {
  const workspace = activeWorkspace();
  if (!workspace) return;
  try {
    await api.openReleasePath(workspace.project);
  } catch (error) {
    showInfo('ABRIR RELEASE', error.message || String(error));
  }
}

function cleanUsageOutput(output) {
  return String(output || '')
    .replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[?=>!]*[0-9;:]*[ -/]*[@-~]/g, '')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((line) => !line.trim().match(/^>\s*\/(usage|cost)$/i))
    .filter((line) => !line.includes('OpenAI Codex'))
    .filter((line) => !line.includes('Claude Code') || line.toLowerCase().includes('usage') || line.toLowerCase().includes('session') || line.toLowerCase().includes('weekly'))
    .join('\n')
    .trim();
}

api.onProjectRunLog(({ projectPath, data }) => {
  const workspace = activeWorkspace();
  if (!workspace || workspace.project.path !== projectPath) return;
  lastRunOutput += String(data);
  runProjectStatus.textContent = lastRunOutput;
  runProjectStatus.scrollTop = runProjectStatus.scrollHeight;
});

newProjectTop.addEventListener('click', openPathDialog);
backToProjects.addEventListener('click', showProjects);
openProjectPath.addEventListener('click', openActiveProjectPath);
openProjectPath.addEventListener('contextmenu', (event) => showContextMenu(event, [
  { label: 'Release', action: openActiveReleasePath }
]));
runProjectExe.addEventListener('click', () => runActiveProjectExe('Debug'));
runProjectExe.addEventListener('contextmenu', (event) => showContextMenu(event, [
  { label: 'Release', action: () => runActiveProjectExe('Release') }
]));
runDebugExe.addEventListener('click', () => buildActiveProject('Debug'));
runReleaseExe.addEventListener('click', () => buildActiveProject('Release'));
copyRunOutput.addEventListener('click', () => api.copyText(lastRunOutput || runProjectStatus.textContent));
if (showHistory) showHistory.addEventListener('click', showHistoryDialog);
if (showUsage) showUsage.addEventListener('click', showUsageDialog);
copyInfo.addEventListener('click', () => api.copyText(infoBody.textContent));
browseProject.addEventListener('click', browseForProject);
saveProject.addEventListener('click', (event) => {
  event.preventDefault();
  addProjectFromInput();
});

document.querySelectorAll('.agent-btn[data-agent]').forEach((button) => {
  button.addEventListener('click', () => startAgent(button.dataset.agent));
});

window.addEventListener('resize', () => {
  if (resizeFrame) cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = null;
    const session = activeSession();
    if (session) fitTerminal(session);
  });
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeContextMenu();
  if (event.ctrlKey && event.key.toLowerCase() === 'n') {
    event.preventDefault();
    openPathDialog();
  }
});

window.addEventListener('click', closeContextMenu);

showProjects();

setInterval(() => {
  let changed = false;
  const now = Date.now();
  for (const workspace of workspaces) {
    for (const session of workspace.sessions) {
      if (session.status !== 'Ejecutando') continue;
      if (session.keepWorkingUntil && now < session.keepWorkingUntil) continue;
      if (now - (session.lastActivityAt || 0) < 5500) continue;
      if (session.idleTimer) {
        clearTimeout(session.idleTimer);
        session.idleTimer = null;
      }
      session.status = 'Parado';
      upsertHistory(session);
      changed = true;
    }
  }
  if (changed) scheduleStatusRender();
}, 2000);

setInterval(() => {
  if (workspaceView.classList.contains('active')) {
    refreshGitInfo();
  }
}, 30000);
