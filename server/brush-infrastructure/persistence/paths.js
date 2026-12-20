import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));

export function storagePaths(root = projectRoot) {
  const home = resolve(root, process.env.EVERBRUSH_HOME || '.everbrush');
  const runtime = join(home, 'runtime');
  const capabilities = join(home, 'capabilities');
  return {
    home, runtime, capabilities,
    database: join(home, 'database', 'everbrush.sqlite'),
    employees: join(capabilities, 'employees'),
    knowledge: join(capabilities, 'knowledge'),
    deliveries: join(home, 'artifacts', 'deliveries'),
    evidence: join(home, 'artifacts', 'evidence'),
    skills: join(home, 'snapshots', 'skills'),
    codex: join(home, 'providers', 'codex'),
    testing: join(home, 'testing'),
    tmp: join(runtime, 'tmp'),
    worktrees: join(runtime, 'worktrees'),
    translation: join(home, 'models', 'translation'),
  };
}

export function prepareHome(root = projectRoot) {
  const paths = storagePaths(root);
  for (const name of ['database', 'capabilities', 'artifacts', 'runtime/process', 'runtime/tmp',
    'runtime/worktrees', 'logs/server', 'backups', 'testing', 'providers', 'snapshots']) {
    mkdirSync(join(paths.home, name), { recursive: true, mode: 0o700 });
  }
  return paths;
}
