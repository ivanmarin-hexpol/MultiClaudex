const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '..', 'config', 'projects.json');

function titleFromPath(projectPath) {
  return path.basename(projectPath).replace(/[-_]/g, ' ').toUpperCase();
}

function shortenPath(projectPath, max = 42) {
  if (projectPath.length <= max) return projectPath;
  return `...${projectPath.slice(projectPath.length - max + 3)}`;
}

function readConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    return JSON.parse(raw);
  } catch {
    return { baseDirs: [], projects: [] };
  }
}

function writeConfig(config) {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

function normalizeProject(project) {
  const projectPath = path.resolve(project.path);
  return {
    name: project.name || titleFromPath(projectPath),
    path: projectPath,
    lastUsedAt: project.lastUsedAt || null
  };
}

function scanBaseDirs(baseDirs) {
  const discovered = [];

  for (const baseDir of baseDirs || []) {
    try {
      if (!fs.existsSync(baseDir)) continue;
      const entries = fs.readdirSync(baseDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const projectPath = path.join(baseDir, entry.name);
        discovered.push(normalizeProject({ path: projectPath }));
      }
    } catch {
      // Network drives and protected folders may be unavailable; keep the UI usable.
    }
  }

  return discovered;
}

function mergeProjects(configured, discovered) {
  const byPath = new Map();

  for (const project of [...discovered, ...(configured || [])]) {
    const normalized = normalizeProject(project);
    byPath.set(normalized.path.toLowerCase(), normalized);
  }

  return Array.from(byPath.values()).sort((a, b) => a.name.localeCompare(b.name));
}

function loadProjects() {
  const config = readConfig();
  const discovered = scanBaseDirs(config.baseDirs);
  return {
    baseDirs: config.baseDirs || [],
    projects: mergeProjects(config.projects, discovered)
  };
}

function addProject(projectPath) {
  const config = readConfig();
  const project = normalizeProject({
    path: projectPath,
    lastUsedAt: new Date().toISOString()
  });
  const existing = new Map((config.projects || []).map((item) => [path.resolve(item.path).toLowerCase(), item]));
  existing.set(project.path.toLowerCase(), project);
  config.projects = Array.from(existing.values()).sort((a, b) => a.name.localeCompare(b.name));
  writeConfig(config);
  return project;
}

function touchProject(projectPath) {
  const config = readConfig();
  const normalizedPath = path.resolve(projectPath).toLowerCase();
  config.projects = (config.projects || []).map((project) => {
    if (path.resolve(project.path).toLowerCase() !== normalizedPath) return project;
    return { ...project, lastUsedAt: new Date().toISOString() };
  });
  writeConfig(config);
}

module.exports = {
  addProject,
  loadProjects,
  shortenPath,
  touchProject
};
