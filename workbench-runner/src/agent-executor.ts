import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import {
  decode,
  encode,
  type FromAgent,
  type SecretFile,
  type ToAgent,
} from './agent-protocol';
import type { AgentConfig, RunnerConfig } from './config';
import type { Executor } from './executor';
import { Sources } from './sources';
import type { JobOutcome, JobUsage, RunnerJob } from './types';

/** Cuánto espera a que el ejecutor deje un trabajo cancelado antes de matarlo. */
const CANCEL_GRACE_MS = 30_000;
/** Cuánto puede tardar en arrancar (limpia lo que quedó de la vez anterior). */
const START_TIMEOUT_MS = 5 * 60_000;

/** Un error de trabajo con lo que alcanzó a gastar, como los de `runJob`. */
class JobError extends Error {
  constructor(
    message: string,
    readonly costUsd: number | null = null,
    readonly usage: JobUsage | null = null,
  ) {
    super(message);
  }
}

interface Pending {
  resolve: (message: FromAgent) => void;
  reject: (error: Error) => void;
  onLog?: (line: string) => void;
}

/**
 * Los trabajos los hace un ejecutor que corre como el usuario del agente (`agent.command`); el runner solo trae las ramas,
 * le pasa los secretos del proyecto, recibe los commits y sube. Así lo que corre el agente (sus comandos, el código del
 * proyecto, los contenedores) nunca tiene las llaves ni el token del runner.
 */
export class AgentExecutor implements Executor {
  private child: ChildProcess | null = null;
  private starting: Promise<void> | null = null;
  private readonly pending = new Map<string, Pending>();
  private probes = 0;

  constructor(
    private readonly config: RunnerConfig,
    private readonly agent: AgentConfig,
    private readonly sources: Sources,
    private readonly log: (line: string) => void = console.log,
    /** El programa del ejecutor; las pruebas lo cambian. */
    private readonly entry: string = join(__dirname, 'agent-main.js'),
  ) {}

  async run(
    job: RunnerJob,
    options: { onLog: (line: string) => void; signal: AbortSignal },
  ): Promise<JobOutcome> {
    const { payload } = job;
    const repos = [
      { ...payload.repo, branch: payload.branch },
      ...(payload.context ?? []),
    ];
    if (job.kind !== 'cleanup') {
      for (const repo of repos) await this.sources.update(repo, repo.branch);
    }
    const secrets =
      job.kind === 'cleanup' || job.kind === 'publish'
        ? []
        : await this.secretsFor(
            repos.map((repo) => repo.fullName),
            payload,
          );

    await this.ensureStarted();
    const reply = await this.request(
      job.id,
      { t: 'job', job, secrets },
      options,
    );
    if (reply.t === 'failed')
      throw new JobError(reply.error, reply.costUsd, reply.usage ?? null);
    if (reply.t !== 'done')
      throw new Error('Respuesta inesperada del ejecutor');

    const outcome = reply.outcome;
    if (reply.bundle) {
      const head = await this.receive(reply.bundle, (file) =>
        this.sources.accept(payload.repo, payload.branch, file),
      );
      options.onLog(`Commits del agente recibidos (${head.slice(0, 8)})`);
    }
    if (job.kind === 'publish') {
      // El ejecutor ya dijo «Subiendo la rama…»: la sube el runner, con sus llaves.
      const head = await this.sources.push(payload.repo, payload.branch);
      options.onLog(`Rama subida por el runner (${head.slice(0, 8)})`);
      outcome.result = { ...outcome.result, headAfter: head };
    }
    return outcome;
  }

  async probe(): Promise<JobUsage | null> {
    try {
      await this.ensureStarted();
      const id = `probe-${++this.probes}`;
      const reply = await this.request(id, { t: 'probe', id });
      return reply.t === 'probed' ? reply.usage : null;
    } catch {
      return null;
    }
  }

  /** El ejecutor baja solo los entornos que nadie usa. */
  async sweepIdle(): Promise<void> {}

  async close(): Promise<void> {
    const child = this.child;
    if (!child) return;
    child.stdin?.end();
    const exited = await Promise.race([
      new Promise<boolean>((done) => child.once('exit', () => done(true))),
      new Promise<boolean>((done) =>
        setTimeout(() => done(false), CANCEL_GRACE_MS),
      ),
    ]);
    if (!exited) this.kill(child);
  }

  /**
   * Los archivos de secretos que necesitan los entornos de estos repos, leídos por el runner (el agente no puede leer la
   * carpeta de secretos): solo los del trabajo, no los de todos los proyectos.
   */
  private async secretsFor(
    fullNames: string[],
    payload: RunnerJob['payload'],
  ): Promise<SecretFile[]> {
    const root = this.config.environment.secretsDir;
    const files: SecretFile[] = [];
    for (const fullName of fullNames) {
      const env =
        payload.environments?.[fullName] ??
        this.config.environment.environments[fullName];
      if (!env || env.enabled === false) continue;
      const name = fullName.split('/')[1] ?? fullName;
      const dir = resolve(root, name);
      for (const file of env.files ?? []) {
        const from = resolve(dir, file.from);
        if (isAbsolute(file.from) || !from.startsWith(dir + sep))
          throw new Error(`Ruta fuera de la carpeta de secretos: ${file.from}`);
        if (!existsSync(from)) continue;
        files.push({
          path: `${name}/${file.from}`,
          base64: (await readFile(from)).toString('base64'),
        });
      }
    }
    return files;
  }

  /** Copia el archivo de commits del agente a una carpeta del runner, leyéndolo como el agente, y lo usa. */
  private async receive<T>(
    path: string,
    use: (file: string) => Promise<T>,
  ): Promise<T> {
    const outbox = resolve(this.agent.workDir, 'outbox');
    if (!resolve(path).startsWith(outbox + sep))
      throw new Error(
        `El ejecutor entregó una ruta fuera de su bandeja: ${path}`,
      );
    const tmpRoot = join(this.config.workDir, 'tmp');
    await mkdir(tmpRoot, { recursive: true });
    const dir = await mkdtemp(join(tmpRoot, 'bundle-'));
    const file = join(dir, 'commits.bundle');
    try {
      await this.copyAsAgent(path, file);
      return await use(file);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private copyAsAgent(from: string, to: string): Promise<void> {
    if (this.agent.command.length === 0) return copyFile(from, to);
    const [program, ...args] = [...this.agent.command, 'cat', '--', from];
    return new Promise((done, fail) => {
      const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const out = createWriteStream(to);
      let stderr = '';
      child.stdout.pipe(out);
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
      child.on('error', fail);
      child.on('close', (code) =>
        out.close(() =>
          code === 0
            ? done()
            : fail(
                new Error(
                  `No se pudo leer los commits del agente: ${stderr.trim()}`,
                ),
              ),
        ),
      );
    });
  }

  private ensureStarted(): Promise<void> {
    if (this.child && !this.starting) return Promise.resolve();
    this.starting ??= this.start().finally(() => (this.starting = null));
    return this.starting;
  }

  private start(): Promise<void> {
    const [program, ...args] = this.agent.command.length
      ? [...this.agent.command, 'node', this.entry]
      : [process.execPath, this.entry];
    const child = spawn(program, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      // Su propio grupo de procesos: así se lo puede detener entero (con lo que haya lanzado).
      detached: process.platform !== 'win32',
    });
    this.child = child;

    const lines = createInterface({ input: child.stdout! });
    lines.on('line', (line) => {
      const message = decode<FromAgent>(line);
      if (!message) {
        if (line.trim()) this.log(`[agente] ${line}`);
        return;
      }
      this.dispatch(message);
    });
    createInterface({ input: child.stderr! }).on('line', (line) => {
      if (line.trim()) this.log(`[agente] ${line}`);
    });

    return new Promise((ready, fail) => {
      const timer = setTimeout(() => {
        this.kill(child);
        fail(new Error('El ejecutor del agente no arrancó a tiempo'));
      }, START_TIMEOUT_MS);
      this.pending.set('ready', {
        resolve: () => {
          clearTimeout(timer);
          ready();
        },
        reject: (error) => {
          clearTimeout(timer);
          fail(error);
        },
      });
      child.on('error', (error) => this.lost(child, error.message));
      child.on('exit', (code, signal) =>
        this.lost(child, `terminó (${signal ?? `código ${code}`})`),
      );
      this.send({
        t: 'init',
        source: this.sources.root,
        config: {
          ...this.config,
          // El agente no necesita hablar con el servidor: el token nunca le llega.
          token: '',
          serverUrl: '',
          workDir: this.agent.workDir,
          environment: {
            ...this.config.environment,
            secretsDir: join(this.agent.workDir, 'secrets'),
          },
          agent: null,
        },
      });
    });
  }

  private dispatch(message: FromAgent): void {
    if (message.t === 'ready') {
      const ready = this.pending.get('ready');
      this.pending.delete('ready');
      ready?.resolve(message);
      return;
    }
    const waiting = this.pending.get(message.id);
    if (!waiting) return;
    if (message.t === 'log') {
      waiting.onLog?.(message.line);
      return;
    }
    this.pending.delete(message.id);
    waiting.resolve(message);
  }

  /** El ejecutor se cayó: lo que esperaba respuesta falla, y el próximo trabajo lo vuelve a lanzar. */
  private lost(child: ChildProcess, why: string): void {
    if (this.child !== child) return;
    this.child = null;
    this.log(`El ejecutor del agente ${why}`);
    for (const [id, waiting] of this.pending) {
      this.pending.delete(id);
      waiting.reject(new Error(`El ejecutor del agente ${why}`));
    }
  }

  private request(
    id: string,
    message: ToAgent,
    options: { onLog?: (line: string) => void; signal?: AbortSignal } = {},
  ): Promise<FromAgent> {
    return new Promise((resolve, reject) => {
      const child = this.child;
      if (!child)
        return reject(new Error('El ejecutor del agente no está corriendo'));
      let grace: NodeJS.Timeout | undefined;
      const onAbort = () => {
        this.send({ t: 'cancel', id });
        // Si no suelta el trabajo, se lo detiene entero; el próximo trabajo arranca otro.
        grace = setTimeout(() => this.kill(child), CANCEL_GRACE_MS);
      };
      const settle = () => {
        clearTimeout(grace);
        options.signal?.removeEventListener('abort', onAbort);
      };
      this.pending.set(id, {
        onLog: options.onLog,
        resolve: (reply) => {
          settle();
          resolve(reply);
        },
        reject: (error) => {
          settle();
          reject(error);
        },
      });
      if (options.signal?.aborted) onAbort();
      else options.signal?.addEventListener('abort', onAbort, { once: true });
      this.send(message);
    });
  }

  private send(message: ToAgent): void {
    this.child?.stdin?.write(encode(message));
  }

  /** Detiene al ejecutor y todo lo que lanzó (su grupo de procesos), como el agente: el runner no puede matar procesos ajenos. */
  private kill(child: ChildProcess): void {
    const pid = child.pid;
    if (!pid) return;
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
      });
      return;
    }
    if (this.agent.command.length) {
      const [program, ...args] = [
        ...this.agent.command,
        'kill',
        '-KILL',
        '--',
        `-${pid}`,
      ];
      spawnSync(program, args, { stdio: 'ignore' });
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // ya terminó
      }
    }
  }
}
