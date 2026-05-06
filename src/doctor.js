const { spawnSync } = require('child_process');
const { listAgents } = require('./agents');
const { loadProjects } = require('./project-store');

function commandExists(command) {
  const checker = process.platform === 'win32' ? 'where' : 'command';
  const args = process.platform === 'win32' ? [command] : ['-v', command];
  const result = spawnSync(checker, args, { stdio: 'ignore', shell: false });
  return result.status === 0;
}

function moduleExists(name) {
  try {
    require.resolve(name);
    return true;
  } catch {
    return false;
  }
}

console.log('MultiClaude IA doctor');
console.log('');

console.log(`blessed:  ${moduleExists('blessed') ? 'ok' : 'missing'}`);
console.log(`node-pty: ${moduleExists('node-pty') ? 'ok' : 'missing'}`);
console.log('');

for (const agent of listAgents()) {
  console.log(`${agent.command.padEnd(8)} ${commandExists(agent.command) ? 'ok' : 'missing'}`);
}

console.log('');
const { projects, baseDirs } = loadProjects();
console.log(`baseDirs: ${baseDirs.length}`);
console.log(`projects: ${projects.length}`);

if (projects.length > 0) {
  for (const project of projects.slice(0, 8)) {
    console.log(`- ${project.name}: ${project.path}`);
  }
}
