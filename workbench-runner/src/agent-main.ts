#!/usr/bin/env node
/**
 * El ejecutor del agente: corre como el usuario del agente (que no puede leer las llaves ni la configuración del runner) y
 * hace los trabajos que le pasa el runner, con el mismo código de siempre: carpetas de trabajo, contenedores (su Docker),
 * Claude y commits. Vive mientras viva el runner, para que los entornos se reutilicen entre trabajos como siempre.
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import {
  decode,
  encode,
  type FromAgent,
  type SecretFile,
  type ToAgent,
} from './agent-protocol';
import { probeUsage } from './claude';
import type { RunnerConfig } from './config';
import { Environments } from './environment';
import { runJob } from './jobs';
import type { JobUsage, RunnerJob } from './types';
import { Workspaces } from './workspace';

/** El agente clona de los clones del runner, que son de otro usuario: git solo lo permite si se lo autoriza. */
function trustOtherOwners(): void {
  const count = Number(process.env.GIT_CONFIG_COUNT ?? 0) || 0;
  process.env[`GIT_CONFIG_KEY_${count}`] = 'safe.directory';
  process.env[`GIT_CONFIG_VALUE_${count}`] = '*';
  process.env.GIT_CONFIG_COUNT = String(count + 1);
}

const send = (message: FromAgent) => process.stdout.write(encode(message));

interface State {
  config: RunnerConfig;
  workspaces: Workspaces;
  environments?: Environments;
}

let state: State | null = null;
const running = new Map<string, AbortController>();
let queue: Promise<void> = Promise.resolve();

async function init(config: RunnerConfig, source: string): Promise<State> {
  await mkdir(config.workDir, { recursive: true, mode: 0o700 });
  const workspaces = new Workspaces(
    config.workDir,
    {},
    config.copyFiles,
    source,
  );
  await workspaces.sweep();
  let environments: Environments | undefined;
  if (
    Object.keys(config.environment.environments).length > 0 ||
    Object.keys(config.environment.services).length > 0
  ) {
    environments = new Environments({
      workDir: config.workDir,
      ...config.environment,
    });
    // Un ejecutor que arranca no tiene ejecuciones en curso: lo que haya con la marca del runner quedó huérfano.
    await environments.sweepOrphans();
    const timer = setInterval(
      () => void environments?.sweepIdle().catch(() => undefined),
      15_000,
    );
    timer.unref();
  }
  return { config, workspaces, environments };
}

/** Los archivos de secretos del trabajo quedan en la carpeta privada del agente, donde los busca el entorno. */
async function writeSecrets(dir: string, files: SecretFile[]): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const file of files) {
    const path = resolve(dir, file.path);
    if (isAbsolute(file.path) || !path.startsWith(dir + sep))
      throw new Error(`Ruta de secreto no permitida: ${file.path}`);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, Buffer.from(file.base64, 'base64'), { mode: 0o600 });
  }
}

async function work(job: RunnerJob, secrets: SecretFile[]): Promise<void> {
  if (!state) throw new Error('El ejecutor no recibió su configuración');
  const { config, workspaces, environments } = state;
  const controller = new AbortController();
  running.set(job.id, controller);
  const outbox = join(config.workDir, 'outbox');
  try {
    await rm(outbox, { recursive: true, force: true });
    await writeSecrets(config.environment.secretsDir, secrets);
    const outcome = await runJob(job, {
      config,
      workspaces,
      environments,
      onLog: (line) => send({ t: 'log', id: job.id, line }),
      signal: controller.signal,
    });
    let bundle: string | undefined;
    if (job.kind === 'develop') {
      const file = join(outbox, `${job.id}.bundle`);
      if (
        await workspaces.exportBranch(
          job.payload.repo,
          job.payload.branch,
          file,
        )
      )
        bundle = file;
    }
    send({ t: 'done', id: job.id, outcome, ...(bundle ? { bundle } : {}) });
  } catch (error) {
    const failure = error as Error & {
      costUsd?: number | null;
      usage?: JobUsage | null;
    };
    send({
      t: 'failed',
      id: job.id,
      error: failure.message,
      costUsd: failure.costUsd ?? null,
      ...(failure.usage ? { usage: failure.usage } : {}),
    });
  } finally {
    running.delete(job.id);
  }
}

async function handle(message: ToAgent): Promise<void> {
  switch (message.t) {
    case 'init':
      state = await init(message.config, message.source);
      send({ t: 'ready' });
      return;
    case 'job':
      // Uno a la vez, en el orden en que llegan.
      queue = queue.then(() => work(message.job, message.secrets));
      return;
    case 'cancel':
      running.get(message.id)?.abort();
      return;
    case 'probe': {
      const usage = state
        ? await probeUsage({
            bin: state.config.claudeBin,
            binArgs: state.config.claudeBinArgs,
          })
        : null;
      send({ t: 'probed', id: message.id, usage });
      return;
    }
  }
}

function main(): void {
  trustOtherOwners();
  const lines = createInterface({ input: process.stdin });
  lines.on('line', (line) => {
    const message = decode<ToAgent>(line);
    if (!message) return;
    handle(message).catch((error: Error) => {
      process.stderr.write(
        `El ejecutor no pudo atender «${message.t}»: ${error.message}\n`,
      );
      if (message.t === 'init') process.exit(1);
    });
  });
  // Sin el runner no hay a quién entregar nada: se cancela lo que corre y se termina.
  lines.on('close', () => {
    for (const controller of running.values()) controller.abort();
    void queue.finally(() => process.exit(0));
  });
}

main();
