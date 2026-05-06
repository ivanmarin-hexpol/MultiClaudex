const blessed = require('blessed');
const fs = require('fs');
const path = require('path');
const { getAgent } = require('./agents');
const { cleanAnsi } = require('./ansi');
const { AgentSession } = require('./session-manager');
const { addProject, loadProjects, shortenPath, touchProject } = require('./project-store');

function keyToSequence(ch, key) {
  if (!key) return ch || '';
  if (key.name === 'enter') return '\r';
  if (key.name === 'backspace') return '\b';
  if (key.name === 'tab') return '\t';
  if (key.name === 'escape') return '\x1b';
  if (key.name === 'left') return '\x1b[D';
  if (key.name === 'right') return '\x1b[C';
  if (key.name === 'up') return '\x1b[A';
  if (key.name === 'down') return '\x1b[B';
  if (key.ctrl && key.name && key.name.length === 1) {
    return String.fromCharCode(key.name.toUpperCase().charCodeAt(0) - 64);
  }
  return ch || '';
}

function createApp() {
  const screen = blessed.screen({
    smartCSR: true,
    fullUnicode: false,
    title: 'MULTICLAUDE'
  });

  const state = {
    view: 'projects',
    projects: [],
    activeProject: null,
    sessions: [],
    activeSessionIndex: -1,
    selectedProjectIndex: 0,
    inputLocked: false
  };

  const root = blessed.box({
    parent: screen,
    top: 0,
    left: 0,
    width: '100%',
    height: '100%',
    style: { bg: '#0a0a0a', fg: 'white' }
  });

  function clearRoot() {
    for (const child of [...root.children]) root.remove(child);
  }

  function reloadProjects() {
    state.projects = loadProjects().projects;
    const max = state.projects.length;
    if (state.selectedProjectIndex > max) state.selectedProjectIndex = max;
  }

  function header(title, right) {
    blessed.box({
      parent: root,
      top: 0,
      left: 0,
      width: '100%',
      height: 3,
      tags: true,
      content: `{red-fg}*{/red-fg} {bold}${title}{/bold}{|}{gray-fg}${right || ''}{/gray-fg} `,
      style: { bg: '#151515', fg: 'white' }
    });
  }

  function boxedButton(parent, options) {
    const control = blessed.button({
      parent,
      top: options.top,
      left: options.left,
      width: options.width,
      height: options.height || 3,
      tags: true,
      mouse: true,
      keys: true,
      content: options.label,
      padding: { left: 1, right: 1 },
      border: { type: 'line' },
      style: {
        bg: options.bg || '#1b1b1b',
        fg: options.fg || 'white',
        border: { fg: options.border || '#555555' },
        hover: { bg: '#272727' },
        focus: { bg: '#272727', border: { fg: options.focus || options.border || 'cyan' } }
      }
    });
    control.on('press', options.onPress);
    control.on('click', () => control.emit('press'));
    return control;
  }

  function projectCard(panel, project, index, isNew) {
    const col = index % 3;
    const row = Math.floor(index / 3);
    const selected = index === state.selectedProjectIndex;
    const fg = isNew ? 'red' : 'white';
    const border = selected ? (isNew ? 'red' : 'cyan') : (isNew ? '#5a2020' : '#444444');
    const label = isNew
      ? '{red-fg}+ NUEVO PROYECTO{/red-fg}\n{gray-fg}Crear carpeta nueva{/gray-fg}'
      : `{bold}${project.name}{/bold}\n{gray-fg}${shortenPath(project.path, 38)}{/gray-fg}`;

    return boxedButton(panel, {
      top: 8 + row * 5,
      left: 4 + col * 27,
      width: 25,
      height: 4,
      label,
      fg,
      border,
      focus: isNew ? 'red' : 'cyan',
      bg: selected ? '#242424' : '#1b1b1b',
      onPress: () => {
        state.selectedProjectIndex = index;
        if (isNew) showAddProjectPrompt();
        else openProject(project);
      }
    });
  }

  function renderProjectSelector() {
    state.view = 'projects';
    reloadProjects();
    clearRoot();

    header('MULTICLAUDE', 'terminal manager');

    const toolbar = blessed.box({
      parent: root,
      top: 3,
      left: 0,
      width: '100%',
      height: 4,
      style: { bg: '#202020' }
    });

    boxedButton(toolbar, {
      top: 1,
      left: 2,
      width: 12,
      label: '+ NUEVA',
      border: '#555555',
      onPress: () => showAddProjectPrompt()
    });

    const panel = blessed.box({
      parent: root,
      top: 'center',
      left: 'center',
      width: 88,
      height: 32,
      tags: true,
      border: { type: 'line' },
      style: {
        bg: '#101010',
        fg: 'white',
        border: { fg: '#444444' }
      }
    });

    blessed.box({
      parent: panel,
      top: 2,
      left: 4,
      width: '100%-8',
      height: 2,
      tags: true,
      content: '{bold}SELECCIONAR PROYECTO{/bold}',
      style: { bg: '#101010', fg: 'white' }
    });

    blessed.box({
      parent: panel,
      top: 4,
      left: 4,
      width: '100%-8',
      height: 2,
      content: 'Anade tus rutas con + NUEVA o Ctrl+N',
      style: { bg: '#101010', fg: 'gray' }
    });

    blessed.line({
      parent: panel,
      top: 6,
      left: 4,
      width: '100%-8',
      orientation: 'horizontal',
      style: { fg: '#333333' }
    });

    const cards = [...state.projects.slice(0, 11), null];
    cards.forEach((project, index) => projectCard(panel, project, index, !project));

    blessed.box({
      parent: root,
      bottom: 0,
      left: 0,
      width: '100%',
      height: 2,
      content: ' Flechas mover  Enter abrir  Ctrl+N nueva ruta  Ctrl+Q salir',
      style: { bg: '#151515', fg: 'gray' }
    });

    screen.render();
  }

  function renderAgentPanel() {
    state.view = 'agents';
    clearRoot();

    header('MULTI OPEN CLAUDEX', state.activeProject ? state.activeProject.path : '');

    const toolbar = blessed.box({
      parent: root,
      top: 3,
      left: 0,
      width: '100%',
      height: 4,
      style: { bg: '#100a28' }
    });

    boxedButton(toolbar, { top: 1, left: 2, width: 17, label: '+ CLAUDE CODE', fg: 'magenta', border: 'magenta', onPress: () => openAgent('claude') });
    boxedButton(toolbar, { top: 1, left: 21, width: 12, label: '+ CODEX', fg: 'yellow', border: 'yellow', onPress: () => openAgent('codex') });
    boxedButton(toolbar, { top: 1, left: 35, width: 14, label: '+ OPENCODE', fg: 'green', border: 'green', onPress: () => openAgent('opencode') });
    boxedButton(toolbar, { top: 1, left: 51, width: 15, label: 'RECIENTES', fg: 'cyan', border: 'cyan', onPress: () => renderProjectSelector() });

    blessed.line({
      parent: root,
      top: 7,
      left: 0,
      width: '100%',
      orientation: 'horizontal',
      style: { fg: '#7a4cff' }
    });

    const tabs = blessed.box({
      parent: root,
      top: 8,
      left: 0,
      width: '100%',
      height: 3,
      tags: true,
      style: { bg: '#0d071f', fg: 'white' }
    });

    if (state.sessions.length === 0) {
      tabs.setContent(`  {cyan-fg}*{/cyan-fg} ${state.activeProject.name} | Esperando agente`);
    } else {
      tabs.setContent(state.sessions.map((session, index) => {
        const active = index === state.activeSessionIndex;
        const name = session.project.name.length > 20 ? `${session.project.name.slice(0, 17)}...` : session.project.name;
        const item = ` ${active ? '>' : ' '} {cyan-fg}*{/cyan-fg} ${name} | ${session.agent.label}: ${session.status} `;
        return active ? `{inverse}${item}{/inverse}` : item;
      }).join(' '));
    }

    const terminal = blessed.box({
      parent: root,
      top: 11,
      left: 1,
      width: '100%-2',
      height: '100%-14',
      scrollable: true,
      alwaysScroll: true,
      keys: true,
      mouse: true,
      border: { type: 'line' },
      padding: { left: 1, right: 1 },
      style: {
        bg: '#050505',
        fg: 'white',
        border: { fg: '#333333' }
      }
    });

    const session = getActiveSession();
    if (!session) {
      terminal.setContent([
        '',
        `Proyecto: ${state.activeProject.name}`,
        state.activeProject.path,
        '',
        'Elige agente: F2 Claude, F3 Codex, F4 OpenCode.'
      ].join('\n'));
    } else {
      terminal.setContent(cleanAnsi(session.output || `${session.agent.label} iniciando...`));
      terminal.setScrollPerc(100);
    }

    blessed.box({
      parent: root,
      bottom: 0,
      left: 0,
      width: '100%',
      height: 2,
      content: ' F1 rutas  F2 Claude  F3 Codex  F4 OpenCode  Alt+Left/Right tabs  Ctrl+Q salir',
      style: { bg: '#151515', fg: 'gray' }
    });

    screen.render();
  }

  function openProject(project) {
    state.activeProject = project;
    touchProject(project.path);
    renderAgentPanel();
  }

  function showAddProjectPrompt() {
    state.inputLocked = true;
    const prompt = blessed.prompt({
      parent: screen,
      top: 'center',
      left: 'center',
      width: '64%',
      height: 8,
      border: { type: 'line' },
      label: ' Nueva ruta ',
      style: { bg: '#151515', fg: 'white', border: { fg: 'red' } }
    });

    prompt.input('Pega la ruta del proyecto:', '', (error, value) => {
      screen.remove(prompt);
      state.inputLocked = false;

      if (error || !value) {
        state.view === 'projects' ? renderProjectSelector() : renderAgentPanel();
        return;
      }

      const projectPath = path.resolve(value.trim().replace(/^"|"$/g, ''));
      if (!fs.existsSync(projectPath)) {
        showMessage(`La ruta no existe:\n${projectPath}`);
        return;
      }

      const project = addProject(projectPath);
      reloadProjects();
      state.selectedProjectIndex = state.projects.findIndex((item) => item.path.toLowerCase() === project.path.toLowerCase());
      openProject(project);
    });
  }

  function showMessage(message) {
    state.inputLocked = true;
    const box = blessed.message({
      parent: screen,
      top: 'center',
      left: 'center',
      width: '60%',
      height: 8,
      border: { type: 'line' },
      style: { bg: '#151515', fg: 'white', border: { fg: 'red' } }
    });
    box.display(message, 4, () => {
      state.inputLocked = false;
      state.view === 'projects' ? renderProjectSelector() : renderAgentPanel();
    });
  }

  function getActiveSession() {
    if (state.activeSessionIndex < 0) return null;
    return state.sessions[state.activeSessionIndex] || null;
  }

  function openAgent(agentId) {
    if (!state.activeProject) {
      renderProjectSelector();
      return;
    }

    const agent = getAgent(agentId);
    const session = new AgentSession({
      agent,
      project: state.activeProject,
      onData: (changed) => {
        if (changed === getActiveSession() && state.view === 'agents') renderAgentPanel();
      },
      onStatus: () => {
        if (state.view === 'agents') renderAgentPanel();
      },
      onExit: () => {
        if (state.view === 'agents') renderAgentPanel();
      }
    });

    state.sessions.push(session);
    state.activeSessionIndex = state.sessions.length - 1;
    renderAgentPanel();
    session.start(Math.max(80, screen.width - 4), Math.max(12, screen.height - 15));
  }

  function moveProject(delta) {
    if (state.view !== 'projects') return;
    const max = state.projects.length;
    state.selectedProjectIndex = Math.max(0, Math.min(max, state.selectedProjectIndex + delta));
    renderProjectSelector();
  }

  function openSelectedProject() {
    if (state.view !== 'projects') return;
    const project = state.projects[state.selectedProjectIndex];
    if (!project) showAddProjectPrompt();
    else openProject(project);
  }

  function nextSession(delta) {
    if (!state.sessions.length) return;
    state.activeSessionIndex = (state.activeSessionIndex + delta + state.sessions.length) % state.sessions.length;
    state.activeProject = state.sessions[state.activeSessionIndex].project;
    renderAgentPanel();
  }

  function shutdown() {
    for (const session of state.sessions) session.kill();
    process.exit(0);
  }

  screen.key(['f1'], () => renderProjectSelector());
  screen.key(['f2'], () => openAgent('claude'));
  screen.key(['f3'], () => openAgent('codex'));
  screen.key(['f4'], () => openAgent('opencode'));
  screen.key(['C-n'], () => showAddProjectPrompt());
  screen.key(['C-q'], () => shutdown());
  screen.key(['left'], () => moveProject(-1));
  screen.key(['right'], () => moveProject(1));
  screen.key(['up'], () => moveProject(-3));
  screen.key(['down'], () => moveProject(3));
  screen.key(['tab'], () => moveProject(1));
  screen.key(['enter'], () => openSelectedProject());
  screen.key(['M-left'], () => nextSession(-1));
  screen.key(['M-right'], () => nextSession(1));

  screen.on('keypress', (ch, key) => {
    if (state.inputLocked || state.view !== 'agents') return;
    const session = getActiveSession();
    if (!session) return;
    if (['f1', 'f2', 'f3', 'f4', 'left', 'right', 'up', 'down', 'tab', 'enter'].includes(key.name)) return;
    if (key.ctrl && ['n', 'q'].includes(key.name)) return;
    if (key.meta && ['left', 'right'].includes(key.name)) return;
    session.write(keyToSequence(ch, key));
  });

  screen.on('resize', () => {
    const session = getActiveSession();
    if (session) session.resize(Math.max(80, screen.width - 4), Math.max(12, screen.height - 15));
    state.view === 'projects' ? renderProjectSelector() : renderAgentPanel();
  });

  function start() {
    reloadProjects();
    renderProjectSelector();
  }

  return { start };
}

module.exports = {
  createApp
};
