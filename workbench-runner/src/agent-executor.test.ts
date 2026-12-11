import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { AgentExecutor } from './agent-executor';
import { git } from './git';
import { Sources } from './sources';
import {
  REPO,
  createRemote,
  createRemoteWithPrivateSubmodule,
  tempDir,
  testConfig,
} from './test-helpers';
import type { JobKind, RunnerJob } from './types';
import { Workspaces } from './workspace';

const BRANCH = 'workbench/vista-1234abcd';

function job(kind: JobKind, id = `job-${kind}`): RunnerJob {
  return {
    id,
    executionId: '1234abcd-0000-0000-0000-000000000000',
    kind,
    attempt: 1,
    payload: {
      agent:
        kind === 'publish' || kind === 'cleanup'
          ? null
          : {
              name: `agente-${kind}`,
              model: 'claude-sonnet-5-5',
              systemPrompt: 'Eres un agente',
              allowedTools: ['Read', 'Edit'],
            },
      prompt:
        kind === 'develop' ? 'Estás desarrollando el ticket 1 de 1' : 'Revisa',
      repo: REPO,
      branch: BRANCH,
      commitMessage: 'Primer ticket',
    },
  };
}

const executors: AgentExecutor[] = [];
after(async () => {
  for (const executor of executors) await executor.close();
});

/** El runner con su carpeta y el agente con la suya, como dos usuarios (aquí, el mismo: `command` vacío). */
function setup() {
  const bare = createRemote();
  const agentDir = tempDir('agent');
  const config = testConfig(bare, {
    agent: { command: [], workDir: agentDir },
  });
  const sources = new Sources(config.workDir, config.remoteOverrides);
  const logs: string[] = [];
  const executor = new AgentExecutor(config, config.agent!, sources, (line) =>
    logs.push(line),
  );
  executors.push(executor);
  const run = (kind: JobKind, signal = new AbortController().signal) =>
    executor.run(job(kind), {
      onLog: (line) => logs.push(line),
      signal,
    });
  return { bare, config, agentDir, sources, logs, run };
}

const head = async (dir: string, ref: string) =>
  (await git(['rev-parse', ref], { cwd: dir })).trim();

describe('AgentExecutor', () => {
  it('develop: the agent works in its own folder and the runner receives its commits', async () => {
    const { config, agentDir, sources, run } = setup();

    const { result } = await run('develop');

    assert.notEqual(result.headBefore, result.headAfter);
    // La carpeta de trabajo es del agente; el runner solo tiene su clon, sin archivos.
    assert.ok(
      existsSync(
        join(
          agentDir,
          'worktrees',
          'web__workbench__vista-1234abcd',
          'README.md',
        ),
      ),
    );
    assert.ok(!existsSync(join(config.workDir, 'worktrees')));
    assert.ok(!existsSync(join(sources.dir(REPO.fullName), 'README.md')));
    assert.equal(
      await head(sources.dir(REPO.fullName), `refs/heads/${BRANCH}`),
      result.headAfter,
    );
  });

  it('publish: the runner pushes what it accepted', async () => {
    const { bare, run } = setup();
    const developed = await run('develop');

    const { result } = await run('publish');

    assert.equal(result.headAfter, developed.result.headAfter);
    assert.equal(await head(bare, `refs/heads/${BRANCH}`), result.headAfter);
    assert.equal(result.baseBranch, 'main');
  });

  it('a second ticket continues from the first one', async () => {
    const { sources, run } = setup();
    const first = await run('develop');

    const second = await run('develop');

    assert.equal(second.result.headBefore, first.result.headAfter);
    assert.equal(
      await head(sources.dir(REPO.fullName), `refs/heads/${BRANCH}`),
      second.result.headAfter,
    );
  });

  it('review: reads without changing the branch the runner has', async () => {
    const { sources, run } = setup();
    const developed = await run('develop');

    const reviewed = await run('review');

    assert.ok(reviewed.result.output);
    assert.equal(
      await head(sources.dir(REPO.fullName), `refs/heads/${BRANCH}`),
      developed.result.headAfter,
    );
  });

  it('a failed job comes back as an error with what the agent said', async () => {
    const { run } = setup();
    process.env.FAKE_FAIL = 'se rompió';
    try {
      await assert.rejects(run('develop'), /se rompió|Claude falló/);
    } finally {
      delete process.env.FAKE_FAIL;
    }
  });

  it('cancelling stops the job in the agent', async () => {
    const { run } = setup();
    process.env.FAKE_SLEEP_MS = '20000';
    try {
      const controller = new AbortController();
      const running = run('develop', controller.signal);
      setTimeout(() => controller.abort(), 1500);
      const started = Date.now();
      await assert.rejects(running, /cancelado/i);
      assert.ok(Date.now() - started < 15_000);
    } finally {
      delete process.env.FAKE_SLEEP_MS;
    }
  });

  it('cleanup: removes the agent folder and keeps the branch in the runner', async () => {
    const { agentDir, sources, run } = setup();
    const developed = await run('develop');

    await run('cleanup');

    assert.ok(
      !existsSync(
        join(agentDir, 'worktrees', 'web__workbench__vista-1234abcd'),
      ),
    );
    assert.equal(
      await head(sources.dir(REPO.fullName), `refs/heads/${BRANCH}`),
      developed.result.headAfter,
    );
  });

  it('the agent never gets the runner token', async () => {
    const { agentDir, run, config } = setup();
    await run('develop');
    // Lo único que el agente guarda de la configuración es lo que necesita; el token no viaja.
    assert.ok(config.token.startsWith('wbr_'));
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory()
          ? name === '.git' || name === 'objects'
            ? []
            : walk(path)
          : [path];
      });
    for (const file of walk(agentDir))
      assert.ok(!readFileSync(file, 'utf8').includes(config.token), file);
  });
});

describe('Sources: submodules', () => {
  it('the runner brings the submodules and the agent takes them from it, without keys', async () => {
    const { bare, subBare } = createRemoteWithPrivateSubmodule();
    const sources = new Sources(tempDir('runner'), {
      'acme/web': bare,
      'acme/mipedido': subBare,
    });
    await sources.update(REPO, BRANCH);

    // El agente no conoce `acme/mipedido`: sin la copia del runner iría a Bitbucket y fallaría.
    const agent = new Workspaces(tempDir('agent'), {}, {}, sources.root);
    const { dir } = await agent.prepare(REPO, BRANCH);

    assert.ok(existsSync(join(dir, 'src', 'mipedido', 'style.scss')));
  });
});

describe('Sources: what the runner accepts from the agent', () => {
  /** Un clon del agente que sale del del runner, como en el ejecutor. */
  async function agentClone() {
    const bare = createRemote();
    const runnerDir = tempDir('runner');
    const sources = new Sources(runnerDir, { 'acme/web': bare });
    await sources.update(REPO, BRANCH);
    const agent = new Workspaces(tempDir('agent'), {}, {}, sources.root);
    const { dir } = await agent.prepare(REPO, BRANCH);
    const commit = async (message: string) => {
      await git(['commit', '--allow-empty', '-m', message], { cwd: dir });
      return head(dir, 'HEAD');
    };
    return {
      sources,
      agent,
      dir,
      commit,
      bundle: join(tempDir('out'), 'b.bundle'),
    };
  }

  it('accepts commits on top of what it had', async () => {
    const { sources, agent, commit, bundle } = await agentClone();
    const made = await commit('uno');

    assert.ok(await agent.exportBranch(REPO, BRANCH, bundle));
    assert.equal(await sources.accept(REPO, BRANCH, bundle), made);
  });

  it('does not export anything when there is nothing new', async () => {
    const { sources, agent, dir, commit, bundle } = await agentClone();
    await commit('uno');
    await agent.exportBranch(REPO, BRANCH, bundle);
    await sources.accept(REPO, BRANCH, bundle);
    // El agente vuelve a traer lo del runner: ya no tiene nada que el runner no tenga.
    await git(['fetch', 'origin'], { cwd: dir });

    const again = join(tempDir('out'), 'again.bundle');
    assert.equal(await agent.exportBranch(REPO, BRANCH, again), false);
  });

  it('rejects a rewritten history', async () => {
    const { sources, agent, dir, commit, bundle } = await agentClone();
    await commit('uno');
    await agent.exportBranch(REPO, BRANCH, bundle);
    await sources.accept(REPO, BRANCH, bundle);

    // El agente reescribe la rama: otra historia que no sigue a la aceptada.
    await git(['fetch', 'origin'], { cwd: dir });
    await git(['reset', '--hard', 'origin/main'], { cwd: dir });
    await commit('otra historia');
    const rewritten = join(tempDir('out'), 'rewritten.bundle');
    assert.ok(await agent.exportBranch(REPO, BRANCH, rewritten));

    await assert.rejects(
      sources.accept(REPO, BRANCH, rewritten),
      /no siguen la historia/,
    );
  });
});
