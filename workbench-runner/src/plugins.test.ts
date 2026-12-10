import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { installedPlugins, selectPlugins } from './plugins';

describe('plugins', () => {
  let dir: string;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'wb-plugins-'));
    await mkdir(join(dir, 'ponytail', '.claude-plugin'), { recursive: true });
    await writeFile(join(dir, 'ponytail', '.claude-plugin', 'plugin.json'), '{}');
    await mkdir(join(dir, 'not-a-plugin'));
  });

  after(() => rm(dir, { recursive: true, force: true }));

  it('lists the folders that are plugins', () => {
    assert.deepEqual(installedPlugins(dir), ['ponytail']);
    assert.deepEqual(installedPlugins(join(dir, 'nowhere')), []);
  });

  it('loads only what the agent asks for and this computer has', () => {
    assert.deepEqual(
      selectPlugins(['Read', 'plugin:ponytail', 'plugin:../../etc'], dir),
      {
        names: ['ponytail'],
        dirs: [join(dir, 'ponytail')],
        missing: ['../../etc'],
      },
    );
    assert.deepEqual(selectPlugins(['Read'], dir).dirs, []);
  });
});
