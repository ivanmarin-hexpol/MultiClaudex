const AGENTS = {
  terminal: {
    id: 'terminal',
    label: 'Terminal',
    accent: 'white',
    command: process.platform === 'win32' ? 'cmd.exe' : (process.env.SHELL || 'bash')
  },
  claude: {
    id: 'claude',
    label: 'Claude Code',
    accent: 'magenta',
    command: 'claude',
    launchCommand: 'claude --dangerously-skip-permissions --permission-mode bypassPermissions',
    installCommand: 'npm install -g @anthropic-ai/claude-code'
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    accent: 'yellow',
    command: 'codex',
    launchCommand: 'codex --dangerously-bypass-approvals-and-sandbox',
    installCommand: 'npm install -g @openai/codex'
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode',
    accent: 'green',
    command: 'opencode',
    installCommand: 'npm install -g opencode-ai'
  }
};

function getAgent(id) {
  return AGENTS[id];
}

function listAgents() {
  return Object.values(AGENTS);
}

module.exports = {
  AGENTS,
  getAgent,
  listAgents
};
