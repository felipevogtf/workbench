import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { areasOf } from './audit-workspace.adapter';

function tree(dirs: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'wb-areas-'));
  for (const dir of dirs) mkdirSync(join(root, dir), { recursive: true });
  return root;
}

describe('the parts of a repository', () => {
  it('splits each package by the modules of its src, and Angular by src/app', async () => {
    const root = tree([
      'server/src/orders',
      'server/src/core',
      'server/node_modules/x',
      'app/src/app/tasks',
      'app/src/app/shared',
      'runner/src',
      'docs/plans',
      '.github/workflows',
      'deploy/prod',
    ]);

    await expect(areasOf(root)).resolves.toEqual([
      'app/src/app/shared',
      'app/src/app/tasks',
      'runner/src',
      'server/src/core',
      'server/src/orders',
    ]);
  });

  it('splits a root src, and keeps a folder without src whole', async () => {
    const root = tree(['src/orders', 'src/users', 'lib/util']);

    expect(await areasOf(root)).toEqual(['lib', 'src/orders', 'src/users']);
  });
});
