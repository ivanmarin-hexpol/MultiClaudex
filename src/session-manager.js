const os = require('os');
const path = require('path');

let pty;
try {
  pty = require('node-pty');
} catch {
  pty = null;
}

class AgentSession {
  constructor({ agent, project, onData, onExit, onStatus }) {
    this.id = `${agent.id}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    this.agent = agent;
    this.project = project;
    this.status = 'Esperando';
    this.output = '';
    this.process = null;
    this.onData = onData;
    this.onExit = onExit;
    this.onStatus = onStatus;
  }

  start(cols = 100, rows = 28) {
    if (!pty) {
      this.status = 'Error';
      this.emitStatus();
      this.append([
        'node-pty no esta instalado.',
        'Ejecuta: npm install',
        'Despues vuelve a abrir la sesion.'
      ].join(os.EOL));
      return;
    }

    const cwd = path.resolve(this.project.path);
    const shell = process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : process.env.SHELL || 'bash';
    const args = process.platform === 'win32'
      ? ['/d', '/s', '/c', this.agent.command]
      : ['-lc', this.agent.command];

    this.status = 'Ejecutando';
    this.emitStatus();
    this.append(`> ${this.agent.command}${os.EOL}directorio: ${cwd}${os.EOL}${os.EOL}`);

    try {
      this.process = pty.spawn(shell, args, {
        name: 'xterm-color',
        cols,
        rows,
        cwd,
        env: process.env
      });

      this.process.onData((data) => this.append(data));
      this.process.onExit(({ exitCode }) => {
        this.status = exitCode === 0 ? 'Terminado' : `Error ${exitCode}`;
        this.emitStatus();
        if (this.onExit) this.onExit(this);
      });
    } catch (error) {
      this.status = 'Error';
      this.emitStatus();
      this.append(`No se pudo iniciar ${this.agent.label}: ${error.message}${os.EOL}`);
    }
  }

  append(data) {
    this.output += data;
    if (this.output.length > 120000) {
      this.output = this.output.slice(this.output.length - 120000);
    }
    if (this.onData) this.onData(this, data);
  }

  write(data) {
    if (!this.process) return;
    this.process.write(data);
  }

  resize(cols, rows) {
    if (!this.process || !this.process.resize) return;
    try {
      this.process.resize(cols, rows);
    } catch {
      // Resize can fail while the child process is exiting.
    }
  }

  kill() {
    if (!this.process) return;
    try {
      this.process.kill();
    } catch {
      // Already dead.
    }
  }

  emitStatus() {
    if (this.onStatus) this.onStatus(this);
  }
}

module.exports = {
  AgentSession
};
