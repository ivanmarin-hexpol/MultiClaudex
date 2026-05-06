const { app, BrowserWindow, dialog, ipcMain, Notification, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const { getAgent } = require('../src/agents');
const { addProject, loadProjects, touchProject } = require('../src/project-store');

let pty = null;
try {
  pty = require('node-pty');
} catch {
  pty = null;
}

const sessions = new Map();
const sessionMeta = new Map();
const sessionDataBuffers = new Map();
const projectLogBuffers = new Map();
const gitInfoCache = new Map();
let mainWindow = null;
let gitCommandCache = undefined;

app.setAppUserModelId('local.multiclaude.ia');
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-gpu-sandbox');
app.commandLine.appendSwitch('in-process-gpu');
app.commandLine.appendSwitch('disable-gpu-compositing');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 980,
    minHeight: 620,
    backgroundColor: '#080808',
    title: 'MULTICLAUDE',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  });

  mainWindow.webContents.on('render-process-gone', (_, details) => {
    console.error('[MULTICLAUDE] Renderer failed:', details.reason, details.exitCode);
  });

  mainWindow.webContents.on('did-fail-load', (_, code, description) => {
    console.error('[MULTICLAUDE] Load failed:', code, description);
  });

  mainWindow.maximize();
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

function send(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(channel, payload);
}

function sendBufferedSessionData(sessionId, data) {
  const key = String(sessionId);
  let buffer = sessionDataBuffers.get(key);
  if (!buffer) {
    buffer = { data: '', timer: null };
    sessionDataBuffers.set(key, buffer);
  }

  buffer.data += String(data || '');
  if (buffer.timer) return;

  buffer.timer = setTimeout(() => {
    buffer.timer = null;
    const chunk = buffer.data;
    buffer.data = '';
    if (chunk) send('session:data', { sessionId, data: chunk });
  }, 16);
}

function flushSessionData(sessionId) {
  const key = String(sessionId);
  const buffer = sessionDataBuffers.get(key);
  if (!buffer) return;
  if (buffer.timer) clearTimeout(buffer.timer);
  if (buffer.data) send('session:data', { sessionId, data: buffer.data });
  sessionDataBuffers.delete(key);
}

function sendBufferedProjectLog(projectPath, data) {
  const key = String(projectPath);
  let buffer = projectLogBuffers.get(key);
  if (!buffer) {
    buffer = { data: '', timer: null };
    projectLogBuffers.set(key, buffer);
  }

  buffer.data += String(data || '');
  if (buffer.timer) return;

  buffer.timer = setTimeout(() => {
    buffer.timer = null;
    const chunk = buffer.data;
    buffer.data = '';
    if (chunk) send('project:run-log', { projectPath, data: chunk });
  }, 50);
}

function flushProjectLog(projectPath) {
  const key = String(projectPath);
  const buffer = projectLogBuffers.get(key);
  if (!buffer) return;
  if (buffer.timer) clearTimeout(buffer.timer);
  if (buffer.data) send('project:run-log', { projectPath, data: buffer.data });
  projectLogBuffers.delete(key);
}

function writeToSessionProcess(session, data) {
  if (session.proc) session.proc.write(data);
  if (session.child && session.child.stdin) session.child.stdin.write(data);
}

function queueProcessInput(session, data) {
  if (!session || !data) return;
  if (!session.writeQueue) session.writeQueue = [];
  const text = String(data);
  const chunkSize = text.length > 1024 ? 512 : 4096;
  for (let index = 0; index < text.length; index += chunkSize) {
    session.writeQueue.push(text.slice(index, index + chunkSize));
  }
  flushProcessInput(session);
}

function flushProcessInput(session) {
  if (!session || session.writeBusy) return;
  const chunk = session.writeQueue && session.writeQueue.shift();
  if (!chunk) return;
  session.writeBusy = true;
  writeToSessionProcess(session, chunk);
  const delay = chunk.length >= 512 ? 8 : 0;
  setTimeout(() => {
    session.writeBusy = false;
    flushProcessInput(session);
  }, delay);
}

function notify(title, body) {
  if (!Notification.isSupported()) return;
  new Notification({
    title,
    body,
    silent: false
  }).show();
}

function commandExists(command) {
  const checker = process.platform === 'win32' ? 'where' : 'command';
  const args = process.platform === 'win32' ? [command] : ['-v', command];
  const result = spawnSync(checker, args, {
    stdio: 'ignore',
    shell: process.platform !== 'win32'
  });
  return result.status === 0;
}

function gitCandidates() {
  const candidates = ['git'];
  if (process.platform === 'win32') {
    candidates.push(
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'cmd', 'git.exe'),
      'C:\\Program Files\\Git\\cmd\\git.exe',
      'C:\\Program Files (x86)\\Git\\cmd\\git.exe'
    );
  }
  return candidates.filter(Boolean);
}

function findGitCommand() {
  if (gitCommandCache !== undefined) return gitCommandCache;
  for (const candidate of gitCandidates()) {
    const result = spawnSync(candidate, ['--version'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 1500
    });
    if (result.status === 0) {
      gitCommandCache = candidate;
      return gitCommandCache;
    }
  }
  gitCommandCache = null;
  return gitCommandCache;
}

function runGit(cwd, args) {
  const git = findGitCommand();
  if (!git) {
    return { status: 1, stdout: '', stderr: 'git no disponible' };
  }
  return spawnSync(git, ['-C', cwd, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 2500
  });
}

function shellQuote(value) {
  if (process.platform === 'win32') return value;
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function launchCommandForAgent(agent) {
  if (!agent.installCommand || commandExists(agent.command)) {
    return agent.launchCommand || agent.command;
  }

  if (process.platform === 'win32') {
    return [
      `echo ${agent.label} no esta instalado. Instalando...`,
      agent.installCommand,
      `if errorlevel 1 exit /b %errorlevel%`,
      `echo Instalacion completada. Abriendo ${agent.label}...`,
      agent.launchCommand || agent.command
    ].join(' && ');
  }

  return [
    `echo ${shellQuote(agent.label)} no esta instalado. Instalando...`,
    agent.installCommand,
    `echo Instalacion completada. Abriendo ${shellQuote(agent.label)}...`,
    agent.launchCommand || agent.command
  ].join(' && ');
}

function parseJsonSafe(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function readJsonFileSafe(filePath) {
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    const parsed = parseJsonSafe(text);
    return parsed && typeof parsed === 'object' ? { parsed, text } : null;
  } catch {
    return null;
  }
}

function writeTextFileAtomic(filePath, text) {
  const dir = path.dirname(filePath);
  const tmp = path.join(dir, `${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.copyFileSync(tmp, filePath);
    fs.unlinkSync(tmp);
  }
}

function repairClaudeConfig() {
  const home = os.homedir();
  const configFile = path.join(home, '.claude.json');
  const backupFile = path.join(home, '.claude.json.backup');
  const current = readJsonFileSafe(configFile);

  if (current) {
    writeTextFileAtomic(backupFile, `${JSON.stringify(current.parsed, null, 2)}\n`);
    return;
  }

  const backup = readJsonFileSafe(backupFile);
  if (backup) {
    writeTextFileAtomic(configFile, `${JSON.stringify(backup.parsed, null, 2)}\n`);
    notify('Configuracion Claude reparada', 'MultiClaude restauro .claude.json desde backup antes de abrir Claude Code.');
    return;
  }
  // Do not create an empty Claude config: doing so can force Claude Code to log in again.
}

function createPtySession({ sessionId, agentId, project, cols, rows }) {
  const agent = getAgent(agentId);
  if (!agent) throw new Error(`Agente desconocido: ${agentId}`);
  if (agentId === 'claude') repairClaudeConfig();
  const cwd = path.resolve(project.path);
  const defaultShell = process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : process.env.SHELL || 'bash';
  const isPlainTerminal = agentId === 'terminal';
  const shell = isPlainTerminal ? agent.command : defaultShell;
  const launchCommand = isPlainTerminal ? shell : launchCommandForAgent(agent);
  const args = isPlainTerminal
    ? (process.platform === 'win32' ? ['/d'] : ['-l'])
    : (process.platform === 'win32' ? ['/d', '/s', '/c', launchCommand] : ['-lc', launchCommand]);

  sessionMeta.set(sessionId, {
    agentLabel: agent.label,
    projectName: project.name,
    projectPath: project.path
  });

  if (!pty) {
    const child = spawn(shell, args, { cwd, env: process.env, shell: false });
    sessions.set(sessionId, { type: 'spawn', child });
    child.stdout.on('data', (data) => sendBufferedSessionData(sessionId, data.toString()));
    child.stderr.on('data', (data) => sendBufferedSessionData(sessionId, data.toString()));
    child.on('exit', (code) => {
      flushSessionData(sessionId);
      send('session:exit', { sessionId, code });
      notifyAgentFinished(sessionId, code);
    });
    send('session:data', {
      sessionId,
      data: [
        isPlainTerminal ? '> Terminal' : `> ${launchCommand}`,
        `directorio: ${cwd}`,
        '',
        'Aviso: node-pty no esta disponible; esta sesion puede no ser totalmente interactiva.',
        ''
      ].join(os.EOL)
    });
    return;
  }

  const proc = pty.spawn(shell, args, {
    name: 'xterm-color',
    cols: cols || 120,
    rows: rows || 34,
    cwd,
    env: process.env
  });

  sessions.set(sessionId, { type: 'pty', proc });
  proc.onData((data) => sendBufferedSessionData(sessionId, data));
  proc.onExit(({ exitCode }) => {
    flushSessionData(sessionId);
    send('session:exit', { sessionId, code: exitCode });
    notifyAgentFinished(sessionId, exitCode);
  });
  send('session:data', { sessionId, data: `${isPlainTerminal ? '> Terminal' : `> ${launchCommand}`}${os.EOL}directorio: ${cwd}${os.EOL}${os.EOL}` });
}

function queryAgentUsage(agentId) {
  const agent = getAgent(agentId);
  if (!agent) return Promise.resolve({ agentId, output: 'Agente desconocido.' });
  if (agentId === 'codex') {
    return Promise.resolve({
      agentId,
      unavailable: true,
      output: [
        'Codex CLI no expone actualmente un comando local fiable para leer los limites restantes del plan.',
        'Los limites de Codex dependen del plan de ChatGPT y de donde ejecutes las tareas.',
        'Para ver el saldo real, usa la interfaz de Codex/ChatGPT donde aparece el panel de saldo.'
      ].join('\n')
    });
  }
  if (!pty) return Promise.resolve({ agentId, output: 'node-pty no esta disponible para consultar uso sin tocar una sesion abierta.' });
  if (!commandExists(agent.command)) return Promise.resolve({ agentId, output: `${agent.label} no esta instalado.` });

  const command = '/usage\r';
  const shell = process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : process.env.SHELL || 'bash';
  const args = process.platform === 'win32'
    ? ['/d', '/s', '/c', agent.command]
    : ['-lc', agent.command];

  return new Promise((resolve) => {
    let output = '';
    let finished = false;
    let commandSent = false;
    let sawUsage = false;

    const done = () => {
      if (finished) return;
      finished = true;
      try {
        proc.kill();
      } catch {
        // Already closed.
      }
      resolve({ agentId, output });
    };

    let proc;
    try {
      proc = pty.spawn(shell, args, {
        name: 'xterm-color',
        cols: 120,
        rows: 32,
        cwd: os.homedir(),
        env: process.env
      });
    } catch (error) {
      resolve({ agentId, output: `No se pudo abrir ${agent.label}: ${error.message}` });
      return;
    }

    const sendUsage = () => {
      if (commandSent || finished) return;
      commandSent = true;
      try {
        proc.write('\x15');
        proc.write(command);
      } catch {
        // Ignore write failures; timeout will return captured output.
      }
    };

    proc.onData((data) => {
      output += data;
      if (output.length > 30000) output = output.slice(-30000);

      const lower = output.toLowerCase();
      const ready =
        lower.includes('/help') ||
        lower.includes('? for shortcuts') ||
        lower.includes('model:') ||
        lower.includes('directory:') ||
        lower.includes('claude code');

      if (ready) {
        setTimeout(sendUsage, 250);
      }

      if (
        lower.includes('remaining') ||
        lower.includes('restante') ||
        lower.includes('limit') ||
        lower.includes('límite') ||
        lower.includes('resets') ||
        lower.includes('reinicia')
      ) {
        sawUsage = true;
      }

      if (sawUsage && commandSent && (lower.includes('>') || lower.includes('esc to interrupt'))) {
        setTimeout(done, 1200);
      }
    });
    proc.onExit(() => done());

    setTimeout(sendUsage, 3500);

    setTimeout(done, 14000);
  });
}

function notifyAgentFinished(sessionId, code) {
  const meta = sessionMeta.get(sessionId);
  if (!meta) return;
  const ok = code === 0;
  notify(
    ok ? 'Agente terminado' : 'Agente finalizado con error',
    `${meta.agentLabel} en ${meta.projectName}\n${ok ? 'Tarea terminada.' : `Codigo de salida: ${code}`}`
  );
}

function walkFiles(root, predicate, results = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'obj') continue;
      walkFiles(fullPath, predicate, results);
      continue;
    }
    if (predicate(fullPath, entry.name)) results.push(fullPath);
  }

  return results;
}

function findBuildTarget(projectPath) {
  const slns = walkFiles(projectPath, (_, name) => {
    const lower = name.toLowerCase();
    return lower.endsWith('.sln') || lower.endsWith('.slnx');
  });
  if (slns.length) return slns[0];

  const csprojs = walkFiles(projectPath, (_, name) => name.toLowerCase().endsWith('.csproj'));
  return csprojs[0] || null;
}

function findRunBuildTarget(projectPath) {
  const csprojs = walkFiles(projectPath, (_, name) => name.toLowerCase().endsWith('.csproj'));
  const ranked = csprojs
    .map((csproj) => {
      const text = readTextFileSafe(csproj);
      const lower = csproj.toLowerCase();
      let score = 0;
      if (lower.includes('launcher')) score += 100;
      if (/<OutputType>\s*WinExe\s*<\/OutputType>/i.test(text)) score += 80;
      if (/<OutputType>\s*Exe\s*<\/OutputType>/i.test(text)) score += 60;
      if (/<UseWPF>\s*true\s*<\/UseWPF>/i.test(text)) score += 20;
      return { csproj, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  return ranked[0]?.csproj || findBuildTarget(projectPath);
}

function readTextFileSafe(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

function getXmlAttribute(tag, name) {
  const match = String(tag || '').match(new RegExp(`${name}\\s*=\\s*["']([^"']+)["']`, 'i'));
  return match ? match[1] : '';
}

function parseProjectProperties(csproj, configuration) {
  const text = readTextFileSafe(csproj);
  const props = {};
  const groups = Array.from(text.matchAll(/<PropertyGroup\b([^>]*)>([\s\S]*?)<\/PropertyGroup>/gi));

  for (const group of groups) {
    const attrs = group[1] || '';
    const condition = getXmlAttribute(attrs, 'Condition');
    const normalized = condition.replace(/\s+/g, '').toLowerCase();
    const config = String(configuration || 'Debug').toLowerCase();
    const applies = !condition
      || normalized.includes(`'$(configuration)'=='${config}'`)
      || normalized.includes(`'$(configuration)|$(platform)'=='${config}|anycpu'`)
      || normalized.includes(`'$(configuration)|$(platform)'=='${config}|x64'`)
      || normalized.includes(`'$(configuration)|$(platform)'=='${config}|x86'`);

    if (!applies) continue;

    for (const prop of group[2].matchAll(/<([A-Za-z0-9_.:-]+)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
      props[prop[1]] = prop[2].trim();
    }
  }

  props.__sdkStyle = /<Project\s+Sdk=/i.test(text);
  return props;
}

function truthyMsBuild(value) {
  return String(value || '').trim().toLowerCase() === 'true';
}

function falseyMsBuild(value) {
  return String(value || '').trim().toLowerCase() === 'false';
}

function replaceMsBuildVariables(value, props, csproj, configuration) {
  const projectDir = `${path.dirname(csproj)}${path.sep}`;
  const variables = {
    Configuration: configuration || 'Debug',
    ConfigurationName: configuration || 'Debug',
    Platform: props.Platform || 'AnyCPU',
    AssemblyName: props.AssemblyName || path.basename(csproj, path.extname(csproj)),
    TargetFramework: props.TargetFramework || '',
    TargetFrameworkVersion: props.TargetFrameworkVersion || '',
    MSBuildProjectDirectory: path.dirname(csproj),
    ProjectDir: projectDir,
    OutputPath: props.OutputPath || '',
    OutDir: props.OutDir || props.OutputPath || ''
  };

  return String(value || '').replace(/\$\(([^)]+)\)/g, (_, name) => {
    return Object.prototype.hasOwnProperty.call(variables, name) ? variables[name] : props[name] || '';
  });
}

function firstTargetFramework(props) {
  if (props.TargetFramework) return props.TargetFramework;
  if (props.TargetFrameworks) return props.TargetFrameworks.split(';').map((item) => item.trim()).filter(Boolean)[0] || '';
  return '';
}

function resolveProjectOutput(csproj, configuration) {
  const config = configuration || 'Debug';
  const props = parseProjectProperties(csproj, config);
  const assemblyName = props.AssemblyName || path.basename(csproj, path.extname(csproj));
  const targetFramework = firstTargetFramework(props);
  const runtimeId = props.RuntimeIdentifier || '';
  const sdkStyle = Boolean(props.__sdkStyle);
  let outputPath = replaceMsBuildVariables(props.OutDir || props.OutputPath || '', props, csproj, config);

  if (!outputPath) {
    outputPath = path.join('bin', config);
  } else {
    outputPath = outputPath.replace(/[\\/]+$/, '');
  }

  let outputDir = path.isAbsolute(outputPath)
    ? outputPath
    : path.resolve(path.dirname(csproj), outputPath);

  const appendTargetFramework = sdkStyle && targetFramework && !falseyMsBuild(props.AppendTargetFrameworkToOutputPath);
  if (appendTargetFramework && !outputDir.toLowerCase().split(/[\\/]/).includes(targetFramework.toLowerCase())) {
    outputDir = path.join(outputDir, targetFramework);
  }

  const appendRuntime = runtimeId && !falseyMsBuild(props.AppendRuntimeIdentifierToOutputPath);
  if (appendRuntime && !outputDir.toLowerCase().split(/[\\/]/).includes(runtimeId.toLowerCase())) {
    outputDir = path.join(outputDir, runtimeId);
  }

  const deployDir = resolvePostBuildDeployDir(props.PostBuildEvent, props, csproj, config, outputDir);

  return {
    csproj,
    configuration: config,
    outputDir,
    exePath: path.join(outputDir, `${assemblyName}.exe`),
    deployDir,
    deployExePath: deployDir ? path.join(deployDir, `${assemblyName}.exe`) : ''
  };
}

function resolvePostBuildDeployDir(command, props, csproj, configuration, outputDir) {
  const text = replaceMsBuildVariables(command || '', {
    ...props,
    TargetDir: outputDir,
    TargetPath: path.join(outputDir, `${props.AssemblyName || path.basename(csproj, path.extname(csproj))}.exe`)
  }, csproj, configuration);
  if (!text.trim()) return '';
  const lower = text.toLowerCase();
  if (lower.includes('$(configurationname)') || lower.includes('$(configuration)')) return '';
  const condition = text.match(/\bif\s+"([^"]+)"\s*==\s*"([^"]+)"/i);
  if (condition && condition[1].toLowerCase() !== condition[2].toLowerCase()) return '';

  const xcopy = text.match(/\bxcopy\b\s+"[^"]+"\s+"([^"]+)"/i)
    || text.match(/\bcopy\b\s+"[^"]+"\s+"([^"]+)"/i);
  if (!xcopy) return '';

  const rawDest = xcopy[1].trim();
  const destLooksLikeFile = path.extname(rawDest).toLowerCase() === '.exe';
  const destDir = destLooksLikeFile ? path.dirname(rawDest) : rawDest;
  return path.resolve(path.dirname(csproj), destDir);
}

function resolveRunOutput(projectPath, target, configuration) {
  const csproj = target && target.toLowerCase().endsWith('.csproj')
    ? target
    : findRunBuildTarget(projectPath);
  if (!csproj || !csproj.toLowerCase().endsWith('.csproj')) return null;
  return resolveProjectOutput(csproj, configuration || 'Debug');
}

function projectNeedsMsBuild(target) {
  const lower = target.toLowerCase();
  if (lower.endsWith('.sln') || lower.endsWith('.slnx')) {
    const projectRoot = path.dirname(target);
    const csprojs = walkFiles(projectRoot, (_, name) => name.toLowerCase().endsWith('.csproj'));
    return csprojs.some((csproj) => projectNeedsMsBuild(csproj));
  }

  const text = readTextFileSafe(target);
  if (!text) return false;
  const sdkStyle = /<Project\s+Sdk=/i.test(text);
  const frameworkClassic = /<TargetFrameworkVersion>/i.test(text);
  const winExeClassic = /<OutputType>\s*WinExe\s*<\/OutputType>/i.test(text) && !sdkStyle;
  const oldWpf = /<Page\s+Include=|<ApplicationDefinition\s+Include=/i.test(text) && !sdkStyle;
  return frameworkClassic || winExeClassic || oldWpf;
}

function findMsBuild() {
  const candidates = [];
  if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const editions = ['Community', 'Professional', 'Enterprise', 'BuildTools'];
    for (const edition of editions) {
      candidates.push(path.join(programFiles, 'Microsoft Visual Studio', '2022', edition, 'MSBuild', 'Current', 'Bin', 'MSBuild.exe'));
      candidates.push(path.join(programFilesX86, 'Microsoft Visual Studio', '2019', edition, 'MSBuild', 'Current', 'Bin', 'MSBuild.exe'));
    }
    candidates.push(path.join(programFilesX86, 'Microsoft Visual Studio', '2019', 'BuildTools', 'MSBuild', 'Current', 'Bin', 'MSBuild.exe'));
    candidates.push(path.join(programFilesX86, 'MSBuild', '14.0', 'Bin', 'MSBuild.exe'));
  }

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function buildCommand(target, configuration, options = {}) {
  const forceRebuild = Boolean(options.forceRebuild);
  if (projectNeedsMsBuild(target)) {
    const msbuild = findMsBuild();
    if (msbuild) {
      const args = [target, forceRebuild ? '/t:Restore;Rebuild' : '/t:Restore;Build', '/m'];
      if (configuration) args.push(`/p:Configuration=${configuration}`);
      return { command: msbuild, args, label: forceRebuild ? 'MSBuild Rebuild' : 'MSBuild' };
    }
  }

  const args = ['build', target];
  if (configuration) args.push('-c', configuration);
  if (forceRebuild) {
    args.push('-t:Rebuild', '--no-incremental');
  }
  return { command: 'dotnet', args, label: forceRebuild ? 'dotnet rebuild' : 'dotnet build' };
}

function findNewestExe(projectPath, configuration, modifiedAfter = 0, preferredDir = null) {
  const exes = walkFiles(projectPath, (fullPath, name) => {
    const lower = fullPath.toLowerCase();
    const expectedRoot = preferredDir ? path.resolve(preferredDir).toLowerCase() : '';
    const dirOk = expectedRoot ? lower.startsWith(expectedRoot + path.sep.toLowerCase()) || path.dirname(lower) === expectedRoot : true;
    const configOk = !configuration || lower.includes(`${path.sep}${configuration.toLowerCase()}${path.sep}`);
    return name.toLowerCase().endsWith('.exe')
      && lower.includes(`${path.sep}bin${path.sep}`)
      && dirOk
      && configOk
      && !lower.includes(`${path.sep}obj${path.sep}`);
  });

  const ranked = exes
    .map((exePath) => ({ exePath, stat: fs.statSync(exePath) }))
    .filter((item) => !modifiedAfter || item.stat.mtimeMs >= modifiedAfter)
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)[0]?.exePath || null;

  if (ranked) return ranked;

  return exes
    .map((exePath) => ({ exePath, stat: fs.statSync(exePath) }))
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)[0]?.exePath || null;
}

function findNewestBuildDirectory(projectPath, configuration) {
  const target = findRunBuildTarget(projectPath);
  const output = target ? resolveRunOutput(projectPath, target, configuration) : null;
  if (output && output.deployDir && fs.existsSync(output.deployDir)) return output.deployDir;
  if (output && fs.existsSync(output.outputDir)) return output.outputDir;
  const exePath = findNewestExe(projectPath, configuration);
  if (exePath) return path.dirname(exePath);

  const configName = String(configuration || '').toLowerCase();
  const dirs = walkDirectories(projectPath, (fullPath, name) => {
    const lower = fullPath.toLowerCase();
    return name.toLowerCase() === configName && lower.includes(`${path.sep}bin${path.sep}`);
  });

  return dirs
    .map((dirPath) => ({ dirPath, stat: fs.statSync(dirPath) }))
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)[0]?.dirPath || null;
}

function walkDirectories(root, predicate, results = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const fullPath = path.join(root, entry.name);
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'obj') continue;
    if (predicate(fullPath, entry.name)) results.push(fullPath);
    walkDirectories(fullPath, predicate, results);
  }

  return results;
}

async function openPathInShell(targetPath) {
  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) throw new Error(`La ruta no existe: ${resolved}`);
  const error = await shell.openPath(resolved);
  if (error) throw new Error(error);
  return { path: resolved };
}

function runProjectExecutable(project, configuration) {
  const projectPath = path.resolve(project.path);
  const config = configuration || 'Debug';
  const target = findRunBuildTarget(projectPath);
  const runOutput = target ? resolveRunOutput(projectPath, target, config) : null;

  return new Promise((resolve, reject) => {
    const launchExe = () => {
      const exePath = runOutput && runOutput.deployExePath && fs.existsSync(runOutput.deployExePath)
        ? runOutput.deployExePath
        : runOutput && fs.existsSync(runOutput.exePath)
          ? runOutput.exePath
          : findNewestExe(projectPath, config, 0, runOutput?.outputDir);
      if (!exePath) {
        const expected = runOutput ? runOutput.exePath : `bin\\${config}`;
        reject(new Error(`No he encontrado el .exe de ${config}.\nEsperado: ${expected}\nRevisa el OutputPath del .csproj o compila el proyecto.`));
        return;
      }

      const child = spawn(exePath, [], {
        cwd: path.dirname(exePath),
        detached: true,
        stdio: 'ignore'
      });
      child.unref();
      resolve({ exePath, configuration: config, expectedPath: runOutput?.exePath || '' });
    };

    if (!target) {
      reject(new Error('No he encontrado .sln ni .csproj para recompilar antes de ejecutar. No abro un .exe antiguo sin compilacion real.'));
      return;
    }

    const commandInfo = buildCommand(target, config, { forceRebuild: true });
    send('project:run-log', {
      projectPath,
      data: [
        `Recompilacion forzada ${config} con ${commandInfo.label}: ${target}`,
        runOutput ? `Salida esperada: ${runOutput.exePath}` : '',
        runOutput?.deployExePath ? `Salida copiada: ${runOutput.deployExePath}` : '',
        ''
      ].filter(Boolean).join('\n')
    });

    const build = spawn(commandInfo.command, commandInfo.args, {
      cwd: projectPath,
      shell: false,
      windowsHide: true
    });

    let output = '';
    build.stdout.on('data', (data) => {
      output += data.toString();
      sendBufferedProjectLog(projectPath, data.toString());
    });
    build.stderr.on('data', (data) => {
      output += data.toString();
      sendBufferedProjectLog(projectPath, data.toString());
    });
    build.on('error', (error) => {
      flushProjectLog(projectPath);
      reject(new Error(`No se pudo ejecutar ${commandInfo.label}: ${error.message}`));
    });
    build.on('exit', (code) => {
      flushProjectLog(projectPath);
      if (code !== 0) {
        const error = new Error(`La compilacion fallo con codigo ${code}.\n\n${output || 'Sin salida de dotnet build.'}`);
        error.buildOutput = output;
        reject(error);
        return;
      }
      launchExe();
    });
  });
}

function buildProject(project, configuration) {
  const projectPath = path.resolve(project.path);
  const target = findBuildTarget(projectPath);

  return new Promise((resolve, reject) => {
    if (!target) {
      reject(new Error('No he encontrado .sln ni .csproj para compilar en esta ruta.'));
      return;
    }

    const commandInfo = buildCommand(target, configuration);
    send('project:run-log', { projectPath, data: `Compilando con ${commandInfo.label}: ${target}\n` });

    const build = spawn(commandInfo.command, commandInfo.args, {
      cwd: projectPath,
      shell: false,
      windowsHide: true
    });

    let output = '';
    build.stdout.on('data', (data) => {
      output += data.toString();
      sendBufferedProjectLog(projectPath, data.toString());
    });
    build.stderr.on('data', (data) => {
      output += data.toString();
      sendBufferedProjectLog(projectPath, data.toString());
    });
    build.on('error', (error) => {
      flushProjectLog(projectPath);
      reject(new Error(`No se pudo ejecutar ${commandInfo.label}: ${error.message}`));
    });
    build.on('exit', (code) => {
      flushProjectLog(projectPath);
      if (code !== 0) {
        reject(new Error(`La compilacion ${configuration || ''} fallo con codigo ${code}.\n\n${output || 'Sin salida de dotnet build.'}`));
        return;
      }
      resolve({ configuration, output });
    });
  });
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  for (const session of sessions.values()) {
    if (session.proc) session.proc.kill();
    if (session.child) session.child.kill();
  }
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

ipcMain.handle('projects:list', () => loadProjects().projects);

ipcMain.handle('projects:addPath', (_, projectPath) => {
  const cleanPath = String(projectPath || '').trim().replace(/^"|"$/g, '');
  if (!cleanPath) throw new Error('Ruta vacia');
  const resolved = path.resolve(cleanPath);
  if (!fs.existsSync(resolved)) throw new Error(`La ruta no existe: ${resolved}`);
  return addProject(resolved);
});

ipcMain.handle('projects:browse', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Seleccionar proyecto',
    properties: ['openDirectory']
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return addProject(result.filePaths[0]);
});

ipcMain.handle('projects:touch', (_, projectPath) => {
  touchProject(projectPath);
  return true;
});

ipcMain.handle('project:gitInfo', (_, projectPath) => {
  const cwd = path.resolve(projectPath);
  const cached = gitInfoCache.get(cwd);
  const now = Date.now();
  if (cached && now - cached.at < 30000) return cached.value;

  const inside = runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
  if (inside.status !== 0 || String(inside.stdout).trim() !== 'true') {
    const value = { isRepo: false, error: String(inside.stderr || '').trim() };
    gitInfoCache.set(cwd, { at: now, value });
    return value;
  }

  const branch = runGit(cwd, ['branch', '--show-current']);
  const upstream = runGit(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const status = runGit(cwd, ['status', '--short']);

  const value = {
    isRepo: true,
    branch: String(branch.stdout || '').trim() || 'HEAD detached',
    upstream: upstream.status === 0 ? String(upstream.stdout || '').trim() : '',
    dirty: Boolean(String(status.stdout || '').trim())
  };
  gitInfoCache.set(cwd, { at: now, value });
  return value;
});

ipcMain.handle('session:start', (_, payload) => {
  createPtySession(payload);
  return true;
});

ipcMain.handle('session:write', (_, { sessionId, data }) => {
  const session = sessions.get(sessionId);
  if (!session) return false;
  queueProcessInput(session, data);
  return true;
});

ipcMain.handle('session:resize', (_, { sessionId, cols, rows }) => {
  const session = sessions.get(sessionId);
  if (!session || !session.proc) return false;
  session.proc.resize(cols, rows);
  return true;
});

ipcMain.handle('session:kill', (_, sessionId) => {
  const session = sessions.get(sessionId);
  if (!session) return false;
  sessions.delete(sessionId);
  sessionMeta.delete(sessionId);
  if (session.proc) session.proc.kill();
  if (session.child) session.child.kill();
  flushSessionData(sessionId);
  return true;
});

ipcMain.handle('project:runExe', async (_, { project, configuration }) => runProjectExecutable(project, configuration));
ipcMain.handle('project:build', async (_, { project, configuration }) => buildProject(project, configuration));
ipcMain.handle('project:openPath', async (_, project) => openPathInShell(project.path));
ipcMain.handle('project:openReleasePath', async (_, project) => {
  const projectPath = path.resolve(project.path);
  const releasePath = findNewestBuildDirectory(projectPath, 'Release');
  if (!releasePath) throw new Error('No he encontrado carpeta Release para este proyecto. Compila en Release primero.');
  return openPathInShell(releasePath);
});

ipcMain.handle('usage:query', async (_, agentIds) => {
  const uniqueIds = Array.from(new Set(agentIds || [])).filter((id) => id === 'codex' || id === 'claude');
  return Promise.all(uniqueIds.map((id) => queryAgentUsage(id)));
});

ipcMain.handle('notification:waiting', (_, payload = {}) => {
  notify(
    'MultiClaude espera cambios',
    `${payload.agentLabel || 'Agente'} en ${payload.projectName || 'proyecto'}\nEsta esperando aprobacion o cambios.`
  );
  return true;
});
