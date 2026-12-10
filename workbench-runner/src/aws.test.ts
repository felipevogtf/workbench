import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { awsNotice } from './aws';
import { tempDir } from './test-helpers';

describe('awsNotice', () => {
  it('names every profile of the config', async () => {
    const file = join(tempDir('aws'), 'config');
    writeFileSync(
      file,
      '[profile melon]\nregion = us-east-1\n[profile gl]\nregion = us-east-2\n',
    );

    assert.match(await awsNotice(file), /Perfiles: `melon`, `gl`/);
  });

  it('says nothing without AWS configured', async () => {
    assert.equal(await awsNotice(join(tempDir('aws'), 'no-existe')), '');
  });
});
