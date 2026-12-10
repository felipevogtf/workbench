import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import type { CodegraphConfig } from './codegraph';
import type { EnvironmentsConfig } from './environment';
import type { JobKind, JobPayload } from './types';

export interface RunnerConfig {
  /** Dirección del servidor, con `/api`. Ej.: `http://personal-task-manager:4321/api`. */
  serverUrl: string;
  /** Token del runner (se genera en la app). */
  token: string;
  /** Carpeta donde se clonan los repos y se crean las ramas de trabajo. */
  workDir: string;
  claudeBin: string;
  /** Argumentos que van antes de los de Claude (para lanzarlo a través de otro programa). */
  claudeBinArgs: string[];
  /** Carpeta con los plugins de Claude Code instalados, uno por subcarpeta; cada agente usa los que tenga marcados. */
  pluginsDir: string;
  /** Tope de gasto de cada trabajo de un agente, en dólares. */
  maxBudgetUsd: number;
  /** Tiempo máximo de cada tipo de trabajo, en minutos. */
  timeoutMinutes: Record<JobKind, number>;
  /**
   * Lo máximo que cada tipo de trabajo puede usar. Manda sobre lo que pida el servidor: un agente
   * solo recibe las herramientas que están en su lista Y en esta.
   */
  allowedTools: Record<Exclude<JobKind, 'publish' | 'cleanup'>, string[]>;
  /** Repos que se clonan de otra dirección (`organización/repo` → URL). Para espejos locales y pruebas. */
  remoteOverrides: Record<string, string>;
  /**
   * Archivos que se copian al worktree nuevo de un repo (`organización/repo`), p. ej. el `environment.ts`
   * que el repo no versiona y se parte de una plantilla. Rutas relativas a la raíz del repo.
   */
  copyFiles: Record<string, { from: string; to: string }[]>;
  /** Entornos de prueba (contenedores) que el runner levanta por ejecución. Vacío = no levanta nada. */
  environment: Omit<EnvironmentsConfig, 'workDir'>;
  /**
   * Las verificaciones que se corren antes de publicar una rama: nombre → programa y argumentos (sin shell), en la carpeta de
   * trabajo del proyecto. El servidor solo manda el nombre; los comandos son solo de esta configuración.
   */
  verifications: Record<string, string[]>;
  /** El grafo del código que consultan los agentes; ausente = no se usa. */
  codegraph?: CodegraphConfig;
  /**
   * El agente trabaja como otro usuario del sistema (`agent`), que no puede leer las llaves ni esta configuración: el runner
   * solo trae y sube las ramas, y todo lo demás (carpetas de trabajo, contenedores, Claude) lo hace un ejecutor que corre como
   * ese usuario. `null` = todo como el usuario del runner, como siempre.
   */
  agent: AgentConfig | null;
}

export interface AgentConfig {
  /** Lo que antepone el runner para correr algo como el agente; ej.: `["sudo", "-n", "-u", "agent", "/usr/local/bin/wb-as-agent"]`. */
  command: string[];
  /** La carpeta de trabajo del agente (sus clones, ramas, caché y entornos); suya, no del runner. */
  workDir: string;
}

export const DEFAULT_CONFIG = {
  claudeBin: 'claude',
  pluginsDir: '/opt/wb-plugins',
  maxBudgetUsd: 5,
  timeoutMinutes: {
    tickets: 25,
    develop: 45,
    review: 15,
    publish: 5,
    final: 25,
    chat: 15,
    cleanup: 5,
  },
  allowedTools: {
    tickets: [
      'Read',
      'Grep',
      'Glob',
      'Bash(git log:*)',
      'Bash(git show:*)',
      'Bash(git diff:*)',
      'Bash(git branch -r:*)',
      'Bash(git ls-tree:*)',
    ],
    develop: [
      'Read',
      'Grep',
      'Glob',
      'Edit',
      'Write',
      'Bash(git status:*)',
      'Bash(git diff:*)',
      'Bash(git log:*)',
      'Bash(git show:*)',
      'Bash(git branch -r:*)',
      'Bash(git ls-tree:*)',
      'Bash(git restore:*)',
      'Bash(git checkout --:*)',
      'Bash(git rm:*)',
      'Bash(cp:*)',
      'Bash(npm install:*)',
      'Bash(npm i:*)',
      'Bash(npm ci:*)',
      'Bash(npm test:*)',
      'Bash(npm run test:*)',
      'Bash(npm run lint:*)',
      'Bash(npm run build:*)',
    ],
    review: [
      'Read',
      'Grep',
      'Glob',
      'Bash(git diff:*)',
      'Bash(git log:*)',
      'Bash(git show:*)',
      'Bash(git branch -r:*)',
      'Bash(git ls-tree:*)',
      'Bash(npm test:*)',
      'Bash(npm run test:*)',
      'Bash(npm run lint:*)',
      'Bash(npm run build:*)',
    ],
    // La revisión final lee y corre lo mismo que una revisión: nunca edita.
    final: [
      'Read',
      'Grep',
      'Glob',
      'Bash(git diff:*)',
      'Bash(git log:*)',
      'Bash(git show:*)',
      'Bash(git branch -r:*)',
      'Bash(git ls-tree:*)',
      'Bash(npm test:*)',
      'Bash(npm run test:*)',
      'Bash(npm run lint:*)',
      'Bash(npm run build:*)',
    ],
    // Lucy, al contestar en el chat, lee lo mismo que un revisor: nunca edita.
    chat: [
      'Read',
      'Grep',
      'Glob',
      'Bash(git diff:*)',
      'Bash(git log:*)',
      'Bash(git show:*)',
    ],
  },
  remoteOverrides: {},
  copyFiles: {},
} as const;

export const CONFIG_FILE = 'runner.config.json';

/** Consultar AWS. Qué puede hacer ahí lo deciden las llaves que tenga el usuario del agente. */
export const AWS_TOOL = 'Bash(aws:*)';

/** La terminal libre: solo por defecto cuando el agente es otro usuario, sin llaves ni token. */
const FREE_TOOLS = {
  develop: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash', AWS_TOOL],
  review: ['Read', 'Grep', 'Glob', 'Bash', AWS_TOOL],
  final: ['Read', 'Grep', 'Glob', 'Bash', AWS_TOOL],
  // Lucy no tiene terminal: solo suma consultar AWS.
  tickets: [...DEFAULT_CONFIG.allowedTools.tickets, AWS_TOOL],
  chat: [...DEFAULT_CONFIG.allowedTools.chat, AWS_TOOL],
};

/** Las herramientas que un agente puede usar de verdad: las que pide el servidor y el runner permite. */
export function effectiveTools(
  requested: readonly string[],
  allowed: readonly string[],
): string[] {
  const anyCommand = allowed.includes('Bash');
  const tools = requested.flatMap((tool) => {
    // Pide la terminal y este runner no la da: se queda con los comandos que sí permite.
    if (tool === 'Bash' && !anyCommand)
      return allowed.filter((rule) => rule.startsWith('Bash('));
    if (anyCommand && tool.startsWith('Bash(')) return [tool];
    return allowed.includes(tool) ? [tool] : [];
  });
  return [...new Set(tools)];
}

function fail(message: string): never {
  throw new Error(`Configuración inválida: ${message}`);
}

/**
 * Lee la configuración del archivo (por defecto `runner.config.json` junto a donde se lanza) y de las
 * variables `WORKBENCH_URL` y `WORKBENCH_RUNNER_TOKEN`, que mandan sobre el archivo.
 */
export function loadConfig(
  file: string = process.env.WORKBENCH_RUNNER_CONFIG ?? CONFIG_FILE,
  env: NodeJS.ProcessEnv = process.env,
): RunnerConfig {
  const path = resolve(file);
  let raw: Record<string, unknown> = {};
  if (existsSync(path)) {
    try {
      raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    } catch (error) {
      fail(`${path} no es un JSON válido (${(error as Error).message})`);
    }
  } else if (!env.WORKBENCH_URL) {
    fail(
      `no existe ${path}. Copia runner.config.example.json y completa los datos`,
    );
  }

  const text = (value: unknown) =>
    typeof value === 'string' ? value.trim() : '';

  const serverUrl = (env.WORKBENCH_URL || text(raw.serverUrl)).replace(
    /\/+$/,
    '',
  );
  const token = env.WORKBENCH_RUNNER_TOKEN || text(raw.token);
  const workDir = text(raw.workDir);

  if (!/^https?:\/\//.test(serverUrl))
    fail('serverUrl debe empezar con http:// o https://');
  if (!token.startsWith('wbr_'))
    fail('token no es un token de runner (empieza con wbr_)');
  if (!workDir)
    fail('workDir es obligatorio (carpeta donde se clonan los repos)');

  const timeouts = (raw.timeoutMinutes ?? {}) as Partial<
    Record<JobKind, number>
  >;
  const tools = (raw.allowedTools ?? {}) as Partial<
    Record<keyof RunnerConfig['allowedTools'], string[]>
  >;
  const budget = Number(raw.maxBudgetUsd ?? DEFAULT_CONFIG.maxBudgetUsd);
  if (!(budget > 0)) fail('maxBudgetUsd debe ser mayor que 0');

  const agent = agentFrom(raw, resolve(workDir));
  const defaults = {
    ...DEFAULT_CONFIG.allowedTools,
    ...(agent && agent.command.length > 0 ? FREE_TOOLS : {}),
  };

  return {
    serverUrl,
    token,
    workDir: resolve(workDir),
    claudeBin: text(raw.claudeBin) || DEFAULT_CONFIG.claudeBin,
    claudeBinArgs: Array.isArray(raw.claudeBinArgs)
      ? raw.claudeBinArgs.map(String)
      : [],
    pluginsDir: text(raw.pluginsDir) || DEFAULT_CONFIG.pluginsDir,
    maxBudgetUsd: budget,
    timeoutMinutes: { ...DEFAULT_CONFIG.timeoutMinutes, ...timeouts },
    allowedTools: {
      tickets: tools.tickets ?? [...defaults.tickets],
      develop: tools.develop ?? [...defaults.develop],
      review: tools.review ?? [...defaults.review],
      final: tools.final ?? [...defaults.final],
      chat: tools.chat ?? [...defaults.chat],
    },
    remoteOverrides: (raw.remoteOverrides ?? {}) as Record<string, string>,
    copyFiles: (raw.copyFiles ?? {}) as RunnerConfig['copyFiles'],
    environment: environmentFrom(raw),
    verifications: verificationsFrom(raw),
    ...codegraphFrom(raw),
    agent,
  };
}

function agentFrom(
  raw: Record<string, unknown>,
  workDir: string,
): AgentConfig | null {
  const section = raw.agent as Partial<AgentConfig> | undefined;
  if (!section) return null;
  if (
    !Array.isArray(section.command) ||
    !section.command.every((part) => typeof part === 'string' && part)
  )
    fail(
      'agent.command debe ser una lista [programa, argumentos…] (vacía = el mismo usuario)',
    );
  if (typeof section.workDir !== 'string' || !isAbsolute(section.workDir))
    fail('agent.workDir debe ser una ruta completa');
  const agentDir = resolve(section.workDir);
  // Si una carpeta estuviera dentro de la otra, uno podría escribir en lo del otro.
  if (
    agentDir === workDir ||
    agentDir.startsWith(workDir + sep) ||
    workDir.startsWith(agentDir + sep)
  )
    fail('agent.workDir y workDir deben ser carpetas separadas');
  return { command: section.command.map(String), workDir: agentDir };
}

/** `verifications`: nombre → [programa, ...argumentos]. Se validan al leer, como el resto de la configuración. */
function verificationsFrom(
  raw: Record<string, unknown>,
): RunnerConfig['verifications'] {
  const section = (raw.verifications ?? {}) as Record<string, unknown>;
  if (typeof section !== 'object' || Array.isArray(section))
    fail('verifications debe ser un objeto: nombre → [programa, argumentos…]');
  const verifications: RunnerConfig['verifications'] = {};
  for (const [name, argv] of Object.entries(section)) {
    if (
      !Array.isArray(argv) ||
      argv.length === 0 ||
      !argv.every((part) => typeof part === 'string' && part.length > 0)
    )
      fail(
        `verifications["${name}"] debe ser una lista [programa, argumentos…]`,
      );
    verifications[name] = argv as string[];
  }
  return verifications;
}

function codegraphFrom(
  raw: Record<string, unknown>,
): { codegraph: CodegraphConfig } | Record<string, never> {
  const section = raw.codegraph as Partial<CodegraphConfig> | undefined;
  if (!section) return {};
  if (typeof section.bin !== 'string' || !isAbsolute(section.bin))
    fail('codegraph.bin debe ser la ruta completa del programa codegraph');
  if (!Array.isArray(section.repos))
    fail('codegraph.repos debe ser la lista de repositorios con índice');
  return {
    codegraph: { bin: section.bin, repos: section.repos.map(String) },
  };
}

/** `services`, `environments` y sus ajustes: se validan al leer para que un error salga al arrancar, no a mitad de una ejecución. */
/** Una ruta que no se sale de la carpeta desde la que se resuelve. */
function inside(path: unknown): boolean {
  return (
    typeof path === 'string' &&
    !!path.trim() &&
    !isAbsolute(path) &&
    !path.split(/[\\/]/).includes('..')
  );
}

/** Que el entorno de un repositorio (del archivo o de la app) se pueda ejecutar. */
export function checkEnvironment(
  repo: string,
  env: EnvironmentsConfig['environments'][string],
  services: EnvironmentsConfig['services'],
): void {
  const at = `environments["${repo}"]`;
  if (!Array.isArray(env.composeFiles) || env.composeFiles.length === 0)
    fail(`${at}.composeFiles es obligatorio`);
  if (!Array.isArray(env.ports)) fail(`${at}.ports es obligatorio`);
  for (const port of env.ports) {
    if (!port.name || (!port.env && !(port.service && port.container)))
      fail(
        `${at}.ports: cada puerto necesita name y env, o service y container`,
      );
  }
  if (env.dependenciesOnlyForReading && !env.dependencyCache?.length)
    fail(
      `${at}.dependenciesOnlyForReading necesita dependencyCache: sin la caché no hay de dónde sacar las dependencias`,
    );
  // `from` sale de la carpeta de secretos del proyecto y `to` cae en el worktree: ninguna puede apuntar fuera.
  for (const file of env.files ?? []) {
    if (!inside(file?.from) || !inside(file?.to))
      fail(`${at}.files: from y to deben ser rutas relativas, sin «..»`);
  }
  // Son rutas dentro del worktree: una que salga de él copiaría o borraría archivos ajenos.
  for (const entry of env.dependencyCache ?? []) {
    if (!inside(entry?.dir) || !inside(entry?.lock))
      fail(
        `${at}.dependencyCache: dir y lock deben ser rutas relativas dentro del repositorio`,
      );
  }
  if (env.database && !services[env.database.service])
    fail(
      `${at}.database usa el servicio «${env.database.service}», que no está en services`,
    );
}

const fromFile = new WeakMap<
  RunnerConfig['environment'],
  EnvironmentsConfig['environments']
>();

/**
 * Los entornos que trae el trabajo (los de la app) reemplazan a los del archivo para esos repositorios; el que no venga
 * vuelve al del archivo. Se cambia el mismo objeto que mira `Environments`.
 */
export function applyEnvironments(
  environment: RunnerConfig['environment'],
  payload: JobPayload,
): void {
  const original = fromFile.get(environment) ?? { ...environment.environments };
  fromFile.set(environment, original);
  for (const { fullName } of [payload.repo, ...(payload.context ?? [])]) {
    const own = payload.environments?.[fullName];
    if (own) checkEnvironment(fullName, own, environment.services);
    const next = own ?? original[fullName];
    if (next) environment.environments[fullName] = next;
    else delete environment.environments[fullName];
  }
}

function environmentFrom(
  raw: Record<string, unknown>,
): RunnerConfig['environment'] {
  const services = (raw.services ?? {}) as EnvironmentsConfig['services'];
  const environments = (raw.environments ??
    {}) as EnvironmentsConfig['environments'];

  const range = (raw.portRange ?? [20000, 29999]) as unknown;
  if (
    !Array.isArray(range) ||
    range.length !== 2 ||
    !range.every(
      (port) => Number.isInteger(port) && port > 1024 && port < 65536,
    ) ||
    range[0] >= range[1]
  )
    fail('portRange debe ser [desde, hasta] con puertos entre 1025 y 65535');

  for (const [repo, env] of Object.entries(environments))
    checkEnvironment(repo, env, services);

  const idle = Number(raw.environmentIdleMinutes ?? 120);
  return {
    secretsDir: resolve(
      typeof raw.secretsDir === 'string' && raw.secretsDir.trim()
        ? raw.secretsDir.trim()
        : `${homedir()}/secrets`,
    ),
    portRange: range as [number, number],
    idleMinutes: idle > 0 ? idle : 120,
    services,
    environments,
  };
}
