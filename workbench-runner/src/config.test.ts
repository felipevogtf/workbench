import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  applyEnvironments,
  DEFAULT_CONFIG,
  effectiveTools,
  loadConfig,
} from './config';
import type { EnvironmentConfig } from './environment';
import { tempDir } from './test-helpers';

function configFile(content: unknown): string {
  const file = join(tempDir('config'), 'runner.config.json');
  writeFileSync(
    file,
    typeof content === 'string' ? content : JSON.stringify(content),
  );
  return file;
}

const valid = {
  serverUrl: 'http://personal-task-manager:4321/api/',
  token: 'wbr_abc',
  workDir: 'E:\\workbench-agent-repos',
};

describe('effectiveTools', () => {
  it('keeps only what the server asks for and the runner allows', () => {
    assert.deepEqual(
      effectiveTools(['Read', 'Edit', 'Bash(rm:*)'], ['Read', 'Edit', 'Grep']),
      ['Read', 'Edit'],
    );
  });

  it('never adds tools the server did not ask for', () => {
    assert.deepEqual(effectiveTools(['Read'], ['Read', 'Write']), ['Read']);
    assert.deepEqual(effectiveTools([], ['Read']), []);
  });
});

describe('loadConfig', () => {
  it('reads the file and fills in the defaults', () => {
    const config = loadConfig(configFile(valid), {});

    assert.equal(config.serverUrl, 'http://personal-task-manager:4321/api');
    assert.equal(config.token, 'wbr_abc');
    assert.equal(config.claudeBin, 'claude');
    assert.equal(config.maxBudgetUsd, DEFAULT_CONFIG.maxBudgetUsd);
    assert.deepEqual(config.timeoutMinutes, DEFAULT_CONFIG.timeoutMinutes);
    assert.deepEqual(config.allowedTools.develop, [
      ...DEFAULT_CONFIG.allowedTools.develop,
    ]);
  });

  it('gives a free terminal only when the agent is another user', () => {
    const agent = (command: string[]) => ({
      ...valid,
      agent: { command, workDir: tempDir('agent') },
    });
    const isolated = loadConfig(configFile(agent(['sudo', '-u', 'agent'])), {});
    const same = loadConfig(configFile(agent([])), {});

    assert.ok(isolated.allowedTools.develop.includes('Bash'));
    assert.ok(isolated.allowedTools.review.includes('Bash'));
    assert.ok(!isolated.allowedTools.chat.includes('Bash'));
    assert.ok(!isolated.allowedTools.tickets.includes('Bash'));
    for (const kind of ['tickets', 'develop', 'review', 'chat'] as const)
      assert.ok(isolated.allowedTools[kind].includes('Bash(aws:*)'));
    assert.ok(!same.allowedTools.tickets.includes('Bash(aws:*)'));
    assert.ok(!same.allowedTools.develop.includes('Bash'));
  });

  it('lets the environment override the server and the token', () => {
    const config = loadConfig(configFile(valid), {
      WORKBENCH_URL: 'http://otro:1/api',
      WORKBENCH_RUNNER_TOKEN: 'wbr_env',
    });

    assert.equal(config.serverUrl, 'http://otro:1/api');
    assert.equal(config.token, 'wbr_env');
  });

  it('lets the user narrow the tools and the timeouts', () => {
    const config = loadConfig(
      configFile({
        ...valid,
        allowedTools: { develop: ['Read'] },
        timeoutMinutes: { develop: 10 },
      }),
      {},
    );

    assert.deepEqual(config.allowedTools.develop, ['Read']);
    assert.equal(config.timeoutMinutes.develop, 10);
    assert.equal(
      config.timeoutMinutes.review,
      DEFAULT_CONFIG.timeoutMinutes.review,
    );
  });

  it('explains what is wrong', () => {
    assert.throws(
      () => loadConfig(join(tempDir('none'), 'nada.json'), {}),
      /no existe/,
    );
    assert.throws(
      () => loadConfig(configFile('{ no es json'), {}),
      /JSON válido/,
    );
    assert.throws(
      () => loadConfig(configFile({ ...valid, token: 'abc' }), {}),
      /wbr_/,
    );
    assert.throws(
      () => loadConfig(configFile({ ...valid, serverUrl: 'ftp://x' }), {}),
      /http/,
    );
    assert.throws(
      () => loadConfig(configFile({ ...valid, workDir: '' }), {}),
      /workDir/,
    );
    assert.throws(
      () => loadConfig(configFile({ ...valid, maxBudgetUsd: 0 }), {}),
      /maxBudgetUsd/,
    );
  });

  it('only lets a project read from the dependency cache when it has one', () => {
    const web = {
      composeFiles: ['docker-compose.yml'],
      ports: [{ name: 'app', env: 'COMPOSE_PORT' }],
    };
    assert.throws(
      () =>
        loadConfig(
          configFile({
            ...valid,
            environments: {
              'acme/web': { ...web, dependenciesOnlyForReading: true },
            },
          }),
          {},
        ),
      /dependencyCache/,
    );
    assert.doesNotThrow(() =>
      loadConfig(
        configFile({
          ...valid,
          environments: {
            'acme/web': {
              ...web,
              dependenciesOnlyForReading: true,
              dependencyCache: [{ dir: 'vendor', lock: 'composer.lock' }],
            },
          },
        }),
        {},
      ),
    );
  });

  describe('verifications', () => {
    it('is empty by default and reads name → program and arguments', () => {
      assert.deepEqual(loadConfig(configFile(valid), {}).verifications, {});

      const config = loadConfig(
        configFile({
          ...valid,
          verifications: { arch: ['npm', 'run', 'lint:arch'] },
        }),
        {},
      );

      assert.deepEqual(config.verifications, {
        arch: ['npm', 'run', 'lint:arch'],
      });
    });

    it('rejects a verification that is not a list of non-empty words', () => {
      for (const bad of ['npm run lint', [], [''], [1, 2], { x: 1 }]) {
        assert.throws(
          () =>
            loadConfig(
              configFile({ ...valid, verifications: { arch: bad } }),
              {},
            ),
          /verifications/,
        );
      }
    });
  });
});

describe('effectiveTools with a free terminal', () => {
  it('gives the terminal only when both the agent and the runner have it', () => {
    assert.deepEqual(effectiveTools(['Read', 'Bash'], ['Read', 'Bash']), [
      'Read',
      'Bash',
    ]);
  });

  it('falls back to the runner rules when the runner has no free terminal', () => {
    assert.deepEqual(
      effectiveTools(['Read', 'Bash'], ['Read', 'Bash(git log:*)']),
      ['Read', 'Bash(git log:*)'],
    );
  });

  it('keeps a narrower rule of the agent when the runner allows any command', () => {
    assert.deepEqual(effectiveTools(['Bash(git log:*)', 'Edit'], ['Bash']), [
      'Bash(git log:*)',
    ]);
  });
});

describe('applyEnvironments', () => {
  const file = { composeFiles: ['archivo.yml'], ports: [] };
  const app = { composeFiles: ['app.yml'], ports: [] };
  const environment = () => ({
    secretsDir: '/s',
    portRange: [20000, 29999] as [number, number],
    idleMinutes: 1,
    services: {},
    environments: { 'acme/web': file },
  });
  const payload = (environments?: Record<string, EnvironmentConfig>) => ({
    agent: null,
    prompt: '',
    repo: { sshUrl: 'x', fullName: 'acme/web' },
    branch: 'b',
    ...(environments ? { environments } : {}),
  });

  it('uses the one of the job and goes back to the file when it no longer comes', () => {
    const config = environment();
    applyEnvironments(config, payload({ 'acme/web': app }));
    assert.deepEqual(config.environments['acme/web'], app);
    applyEnvironments(config, payload());
    assert.deepEqual(config.environments['acme/web'], file);
  });

  it('never lets the app read a secret outside the folder of the project', () => {
    for (const from of ['../../.ssh/id_rsa', '/etc/passwd'])
      assert.throws(
        () =>
          applyEnvironments(
            environment(),
            payload({
              'acme/web': { ...app, files: [{ from, to: '.env' }] },
            }),
          ),
        /rutas relativas/,
      );
  });
});
