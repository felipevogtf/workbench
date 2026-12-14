import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { probeUsage, runClaude } from './claude';
import {
  effectiveTools,
  type RunnerConfig,
  applyEnvironments,
  AWS_TOOL,
} from './config';
import { awsNotice } from './aws';
import { environmentTools, type Environments } from './environment';
import { git } from './git';
import { PLUGIN_PREFIX, pluginsRule, selectPlugins } from './plugins';
import { clearScratch, ignoreScratch } from './scratch';
import {
  discardSubmoduleChanges,
  submoduleNotice,
  submodulePaths,
} from './submodules';
import type { JobAgent, JobOutcome, JobResult, RunnerJob } from './types';
import type { Workspaces } from './workspace';
import {
  CODEGRAPH_SYSTEM_RULE,
  CODEGRAPH_TOOL,
  codegraphMcpConfig,
  codegraphNotice,
  prepareIndex,
} from './codegraph';
import { stopwatch } from './stopwatch';
import { runVerification } from './verify';

/**
 * Quién firma el commit: el agente que hizo el trabajo y «(IA)» al final, para que en la PR se vea que no lo escribió una
 * persona. Solo cambia el nombre; el correo sigue siendo el que tenga configurado git en este equipo. Sin agente, git usa
 * la identidad de siempre.
 */
export function commitIdentity(
  agent: Pick<JobAgent, 'name' | 'displayName'> | null | undefined,
): Record<string, string> {
  const base = (agent?.displayName?.trim() || agent?.name || '')
    .replace(/[<>\r\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) return {};
  const name = /\(IA\)$/i.test(base) ? base : `${base} (IA)`;
  return { GIT_AUTHOR_NAME: name, GIT_COMMITTER_NAME: name };
}

/**
 * Un archivo que el agente sacó del índice (`git rm --cached`) y no pudo borrar de disco (`rm` pide aprobación) sale como
 * borrado preparado y, a la vez, como archivo nuevo: `git add --all` lo volvería a agregar y el borrado se perdería. Si lo
 * sacó del índice es porque quería que no esté: se borra de disco para que el commit lleve el borrado. Los archivos
 * ignorados no se tocan (ahí `add --all` no los vuelve a agregar).
 */
async function finishStagedDeletions(
  dir: string,
  onLog: (line: string) => void,
): Promise<void> {
  const split = (output: string) => output.split('\0').filter(Boolean);
  const deleted = split(
    await git(['diff', '--cached', '--name-only', '--diff-filter=D', '-z'], {
      cwd: dir,
    }),
  );
  if (deleted.length === 0) return;
  const untracked = new Set(
    split(
      await git(['ls-files', '--others', '--exclude-standard', '-z'], {
        cwd: dir,
      }),
    ),
  );
  for (const path of deleted) {
    if (!untracked.has(path)) continue;
    await rm(join(dir, path), { force: true });
    onLog(
      `Se borró de disco ${path}: el agente lo sacó del índice y no pudo borrarlo.`,
    );
  }
}

/** `true` si hay algo preparado para el commit (`git diff --cached --quiet` sale con 1 cuando lo hay). */
async function hasStagedChanges(dir: string): Promise<boolean> {
  return (
    (await git(['diff', '--cached', '--name-only'], { cwd: dir })).trim() !== ''
  );
}

/** Tope de la respuesta del agente que viaja al servidor (el cuerpo de una petición es limitado). */
const MAX_OUTPUT_CHARS = 60_000;

export interface JobContext {
  config: RunnerConfig;
  workspaces: Workspaces;
  /** Si está, los proyectos con entorno configurado se levantan en contenedores para desarrollar y revisar. */
  environments?: Environments;
  onLog: (line: string) => void;
  signal: AbortSignal;
}

/** Hace un trabajo de la ejecución, en el worktree de su rama, y deja en su registro cuánto tardó cada fase. */
export async function runJob(
  job: RunnerJob,
  context: JobContext,
): Promise<JobOutcome> {
  const watch = stopwatch();
  try {
    return await runJobSteps(job, context, watch);
  } finally {
    context.onLog(watch.summary());
  }
}

/**
 * Corre la verificación del proyecto, si tiene una y este runner la conoce; `null` si no. Una que este runner no tiene
 * configurada no detiene nada, pero queda dicho.
 */
async function verifyProject(
  job: RunnerJob,
  dir: string,
  context: JobContext,
): Promise<JobResult['verification'] | null> {
  const name = job.payload.verify;
  if (!name) return null;
  const argv = context.config.verifications[name];
  if (!argv) {
    context.onLog(
      `La verificación «${name}» del proyecto no está configurada en este runner: se sigue sin ella`,
    );
    return null;
  }
  context.onLog(`Verificando: ${name}…`);
  const outcome = await runVerification(argv, {
    cwd: dir,
    env: context.environments?.processEnvOf(
      job.executionId,
      job.payload.repo.fullName,
    ),
    signal: context.signal,
    onLine: context.onLog,
  });
  // Al detener el trabajo también se corta el comando: eso no es una verificación que falló.
  if (context.signal.aborted) throw new Error('Trabajo detenido');
  context.onLog(
    outcome.ok
      ? `Verificación «${name}» correcta`
      : `La verificación «${name}» falló`,
  );
  return { name, ...outcome };
}

/**
 * La verificación sobre lo que se acaba de desarrollar: solo informa, quien decide qué hacer es el servidor. Si el entorno del
 * proyecto no se pudo levantar no se corre, porque fallaría por eso y no por el código.
 */
async function verifyDeveloped(
  job: RunnerJob,
  dir: string,
  commit: string,
  context: JobContext,
  environment: { broken: boolean },
): Promise<JobResult['verification'] | null> {
  if (job.payload.verify && environment.broken) {
    context.onLog(
      `Sin entorno de pruebas no se corre la verificación «${job.payload.verify}»: se hará antes de publicar`,
    );
    return null;
  }
  const verification = await verifyProject(job, dir, context);
  if (!verification) return null;
  // Lo que haya creado o cambiado al correr no es trabajo del desarrollador: no debe llegar al próximo commit.
  await context.environments?.reclaim(job.executionId, dir);
  await restoreTo(dir, job.payload.branch, commit);
  return verification;
}

/** Deja el worktree en un commit de su rama, sin nada de lo que haya quedado suelto. */
async function restoreTo(
  dir: string,
  branch: string,
  commit: string,
): Promise<void> {
  await git(['checkout', '-f', branch], { cwd: dir });
  await git(['reset', '--hard', commit], { cwd: dir });
  await git(['clean', '-fd'], { cwd: dir });
}

/**
 * Una ejecución detenida: se baja su entorno y se quitan las carpetas de trabajo de sus repos. Las ramas se conservan en el
 * clon, con los tickets que ya se terminaron. No trae ni crea nada: si no hay carpeta, no hay qué quitar.
 */
async function cleanUp(job: RunnerJob, context: JobContext): Promise<void> {
  const repos = [
    { fullName: job.payload.repo.fullName, branch: job.payload.branch },
    ...(job.payload.context ?? []),
  ];
  const dirs: string[] = [];
  for (const repo of repos) {
    const dir = await context.workspaces.dirOf(repo, repo.branch);
    if (dir) dirs.push(dir);
  }
  // Lo que crearon los contenedores se devuelve al runner antes de borrar las carpetas.
  await context.environments?.discard(job.executionId, dirs, context.onLog);
  for (const repo of repos) await context.workspaces.release(repo, repo.branch);
  context.onLog(
    dirs.length > 0
      ? `Carpetas de trabajo quitadas: ${dirs.length}`
      : 'No había carpetas de trabajo que quitar',
  );
}

/** Un agente sin la casilla de AWS corre sin sus perfiles: `aws` no encuentra ninguna llave. */
const NO_AWS = {
  AWS_CONFIG_FILE: '/dev/null',
  AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
};

async function runJobSteps(
  job: RunnerJob,
  context: JobContext,
  watch: ReturnType<typeof stopwatch>,
): Promise<JobOutcome> {
  const { payload } = job;
  context.onLog(
    `▶ ${job.kind} (intento ${job.attempt}) en ${payload.repo.fullName}, rama ${payload.branch}`,
  );

  if (job.kind === 'cleanup') {
    await cleanUp(job, context);
    watch.lap('limpieza');
    return { result: {}, costUsd: null };
  }
  applyEnvironments(context.config.environment, payload);

  const workspace = await context.workspaces.prepare(
    payload.repo,
    payload.branch,
  );
  if (job.kind !== 'publish') await ignoreScratch(workspace.dir);
  watch.lap('carpeta');

  if (job.kind === 'publish') {
    const verification = await verifyProject(job, workspace.dir, context);
    if (verification && !verification.ok) {
      throw new Error(
        `La verificación «${verification.name}» falló y la rama no se publicó:
${verification.output}`,
      );
    }
    watch.lap('verificación');
    context.onLog('Subiendo la rama…');
    await context.workspaces.push(workspace.dir, payload.branch);
    watch.lap('subida');
    const headAfter = (
      await git(['rev-parse', 'HEAD'], { cwd: workspace.dir })
    ).trim();
    // Lo que crearon los contenedores se devuelve al runner antes de borrar el worktree, y con él se baja el entorno.
    await context.environments?.reclaim(job.executionId, workspace.dir);
    await context.workspaces.release(payload.repo, payload.branch);
    await context.environments?.tearDown(job.executionId, context.onLog);
    watch.lap('limpieza');
    context.onLog(
      `Rama subida (${headAfter.slice(0, 8)}), PR hacia ${workspace.baseBranch}`,
    );
    // Lo último de una ejecución: una medida del plan para saber cuánto costó entera.
    const usage = await probeUsage({
      bin: context.config.claudeBin,
      binArgs: context.config.claudeBinArgs,
    });
    return {
      result: { baseBranch: workspace.baseBranch, headAfter },
      costUsd: null,
      ...(usage ? { usage } : {}),
    };
  }

  const agent = payload.agent;
  if (!agent)
    throw new Error('El servidor no mandó un agente para este trabajo');

  // Los otros repos de la tarea quedan a la vista del agente, solo para leer: cada uno en su propio
  // worktree, con lo que ya se hizo en su rama.
  const consult: { fullName: string; dir: string; branch: string }[] = [];
  for (const other of payload.context ?? []) {
    const prepared = await context.workspaces.prepare(other, other.branch);
    consult.push({
      fullName: other.fullName,
      dir: prepared.dir,
      branch: other.branch,
    });
  }
  // Los submódulos son de otros repos: se empieza sin cambios en ellos (por si un intento anterior los dejó) y el
  // agente sabe que no debe tocarlos.
  const submodules = await submodulePaths(workspace.dir);
  const leftovers = await discardSubmoduleChanges(workspace.dir, submodules);
  if (leftovers.length > 0) {
    context.onLog(
      `Se descartaron cambios que habían quedado en los submódulos: ${leftovers.join(', ')}`,
    );
  }
  watch.lap('repos de consulta');
  // El entorno de pruebas del proyecto, si tiene uno configurado. También lo usa Lucy al crear los tickets (así verifica el
  // plan contra el código instalado antes de que el usuario dé el visto bueno) y el desarrollador lo reutiliza después.
  // Lucy (tickets y chat) solo lee: con `dependenciesOnlyForReading` le basta con las dependencias, sin levantar contenedores.
  const readsOnly = job.kind === 'tickets' || job.kind === 'chat';
  let environment = await context.environments?.ensure({
    executionId: job.executionId,
    repo: payload.repo,
    dir: workspace.dir,
    onLog: context.onLog,
    signal: context.signal,
    lightweight: readsOnly,
  });
  // Lucy mira todos los repos de la tarea, no solo el de su ticket: los que tienen entorno se levantan también, para que
  // tengan sus dependencias instaladas. `docker compose` apunta a uno solo: el del repo principal o, si ese no tiene
  // entorno, el primero de los otros que lo tenga.
  const alsoUp: string[] = [];
  if (job.kind === 'chat' || job.kind === 'tickets') {
    for (const other of consult) {
      const handle = await context.environments?.ensure({
        executionId: job.executionId,
        repo: { fullName: other.fullName },
        dir: other.dir,
        onLog: context.onLog,
        signal: context.signal,
        lightweight: readsOnly,
      });
      if (!handle?.processEnv.COMPOSE_PROJECT_NAME) continue;
      if (environment?.processEnv.COMPOSE_PROJECT_NAME) {
        alsoUp.push(other.fullName);
      } else {
        environment = handle;
      }
    }
  }
  watch.lap('entorno');

  // El grafo del código: cada repo con índice en su clon lo lleva también en su worktree. Si algo falla el agente sigue sin él.
  const codegraph = context.config.codegraph;
  const graphed: { fullName: string; dir: string }[] = [];
  if (codegraph) {
    const places = [
      { fullName: payload.repo.fullName, dir: workspace.dir },
      ...consult,
    ];
    for (const place of places) {
      if (!codegraph.repos.includes(place.fullName)) continue;
      const ready = await prepareIndex(
        codegraph,
        {
          clone: context.workspaces.cloneDir(place.fullName),
          worktree: place.dir,
        },
        undefined,
        context.onLog,
      ).catch(() => false);
      if (ready) graphed.push({ fullName: place.fullName, dir: place.dir });
    }
  }
  watch.lap('codegraph');
  const plugins = selectPlugins(agent.allowedTools, context.config.pluginsDir);
  if (plugins.names.length > 0) {
    context.onLog(`Plugins: ${plugins.names.join(', ')}`);
  }
  if (plugins.missing.length > 0) {
    context.onLog(
      `Plugins que este PC no tiene instalados: ${plugins.missing.join(', ')}`,
    );
  }
  const aws = effectiveTools(
    agent.allowedTools,
    context.config.allowedTools[job.kind],
  ).includes(AWS_TOOL);
  const prompt =
    (graphed.length > 0 ? codegraphNotice(graphed) : '') +
    payload.prompt.replace(
      /\{\{dir:([^}]+)\}\}/g,
      (placeholder, name: string) =>
        consult.find((other) => other.fullName === name)?.dir ?? placeholder,
    ) +
    submoduleNotice(submodules, job.kind) +
    (environment?.notice ?? '') +
    (aws ? await awsNotice() : '') +
    (alsoUp.length > 0
      ? `

También se levantaron los entornos de ${alsoUp.join(', ')}, solo para que sus dependencias estén instaladas y se puedan leer: \`docker compose\` apunta al entorno de arriba.`
      : '');

  const headBefore = (
    await git(['rev-parse', 'HEAD'], { cwd: workspace.dir })
  ).trim();
  const tools = [
    ...effectiveTools(
      agent.allowedTools,
      context.config.allowedTools[job.kind],
    ),
    // Con el entorno arriba, el agente puede usar sus contenedores (y solo ellos): lo decide el runner, no el servidor.
    ...(environment?.processEnv.COMPOSE_PROJECT_NAME &&
    !context.config.allowedTools[job.kind].includes('Bash')
      ? environmentTools(job.kind)
      : []),
    // El grafo es de solo lectura: lo decide el runner, como el entorno.
    ...(graphed.length > 0 ? [CODEGRAPH_TOOL] : []),
    ...(plugins.names.length > 0 ? ['Skill'] : []),
  ];
  const dropped = agent.allowedTools.filter(
    (tool) => !tools.includes(tool) && !tool.startsWith(PLUGIN_PREFIX),
  );
  if (dropped.length > 0) {
    context.onLog(
      `Herramientas que este runner no permite y se quitaron: ${dropped.join(', ')}`,
    );
  }

  let claude: Awaited<ReturnType<typeof runClaude>>;
  try {
    claude = await runClaude({
      bin: context.config.claudeBin,
      binArgs: context.config.claudeBinArgs,
      model: agent.model,
      systemPrompt: [
        agent.systemPrompt,
        ...(graphed.length > 0 ? [CODEGRAPH_SYSTEM_RULE] : []),
        ...(plugins.names.length > 0 ? [pluginsRule(plugins.names)] : []),
      ].join('\n\n'),
      effort: agent.effort,
      tools,
      mcpConfig:
        codegraph && graphed.length > 0
          ? codegraphMcpConfig(codegraph)
          : undefined,
      addDirs: consult.map((other) => other.dir),
      pluginDirs: plugins.dirs,
      prompt,
      cwd: workspace.dir,
      env: {
        ...environment?.processEnv,
        ...(aws ? {} : NO_AWS),
        // Con plugins se cargan las skills: que sean las elegidas, no las que trae Claude Code.
        ...(plugins.names.length > 0
          ? { CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1' }
          : {}),
      },
      timeoutMs: context.config.timeoutMinutes[job.kind] * 60_000,
      maxBudgetUsd: context.config.maxBudgetUsd,
      onLog: context.onLog,
      signal: context.signal,
    });
    watch.lap('IA');
  } finally {
    await clearScratch(workspace.dir);
    // Los contenedores dejan archivos a nombre de root: se devuelven al runner antes de tocar el worktree con git.
    await context.environments?.reclaim(job.executionId, workspace.dir);
    for (const other of consult) {
      await context.environments?.reclaim(job.executionId, other.dir);
    }
    // La revisión final que pide el usuario es lo último de su ejecución: no hay más trabajos que usen el entorno (la que va
    // antes de publicar lo deja, con `keepEnvironment`). Una pregunta del chat sobre una
    // ejecución terminada deja lo que armó (carpeta y entorno): la siguiente pregunta llega a algo ya listo, y el barrido de entornos
    // inactivos lo baja solo.
    if (job.kind === 'final' && !payload.keepEnvironment)
      await context.environments?.tearDown(job.executionId, context.onLog);
  }
  watch.lap('limpieza');
  const output = claude.output.slice(0, MAX_OUTPUT_CHARS);

  // Los repos de consulta no se tocan: si el agente cambió algo ahí, se descarta.
  for (const other of consult) {
    const changed = (
      await git(['status', '--porcelain'], { cwd: other.dir })
    ).trim();
    if (changed) {
      context.onLog(
        `El agente cambió archivos de ${other.fullName}, que es solo de consulta: se descartan.`,
      );
      await git(['reset', '--hard', 'HEAD'], { cwd: other.dir });
      await git(['clean', '-fd'], { cwd: other.dir });
    }
  }

  if (
    job.kind === 'review' ||
    job.kind === 'final' ||
    job.kind === 'chat' ||
    job.kind === 'tickets'
  ) {
    // El revisor corre pruebas, lint y build, que pueden dejar archivos (un `lint --fix`, por ejemplo): no es su trabajo
    // cambiar nada, y lo que quede se colaría en el commit del próximo desarrollo.
    await discardSubmoduleChanges(workspace.dir, submodules);
    const left = (
      await git(['status', '--porcelain'], { cwd: workspace.dir })
    ).trim();
    const moved =
      (await git(['rev-parse', 'HEAD'], { cwd: workspace.dir })).trim() !==
      headBefore;
    if (left || moved) {
      context.onLog(
        'El revisor dejó archivos cambiados al correr los comandos: se descartan.',
      );
      // Con terminal puede haber hecho un commit o cambiado de rama: se vuelve a donde estaba.
      await restoreTo(workspace.dir, payload.branch, headBefore);
    }
  }

  if (job.kind !== 'develop') {
    watch.lap('cierre');
    return { result: { output }, costUsd: claude.costUsd, usage: claude.usage };
  }

  // Lo que el agente haya cambiado dentro de un submódulo no es de este repo: se descarta, y el commit lleva solo
  // lo que sí lo es (si no, git se queja de «contenido modificado» que no puede agregar).
  const touched = await discardSubmoduleChanges(workspace.dir, submodules);
  if (touched.length > 0) {
    context.onLog(
      `El agente cambió submódulos (${touched.join(', ')}), que son de otros repositorios: se descartan.`,
    );
  }

  // El agente no hace commit: lo hace el runner con lo que quedó en el worktree.
  await finishStagedDeletions(workspace.dir, context.onLog);
  const changes = (
    await git(['status', '--porcelain'], { cwd: workspace.dir })
  ).trim();
  let staged = false;
  if (changes) {
    const files = changes.split('\n').length;
    context.onLog(`Guardando ${files} archivo(s) modificados…`);
    await git(['add', '--all'], { cwd: workspace.dir });
    // `status` puede ver cambios que `add --all` deja en nada: un archivo sacado del índice (`git rm --cached`) que sigue en
    // disco se vuelve a agregar y el borrado se cancela solo. Sin nada preparado, `commit` fallaría y tiraría la ejecución.
    staged = await hasStagedChanges(workspace.dir);
  }
  if (staged) {
    await git(
      [
        'commit',
        '--no-verify',
        '-m',
        payload.commitMessage ||
          `Trabajo de la ejecución ${job.executionId.slice(0, 8)}`,
      ],
      { cwd: workspace.dir, env: commitIdentity(payload.agent) },
    );
  } else {
    context.onLog(
      changes
        ? 'Los cambios del agente no dejaron nada que guardar (por ejemplo, sacó un archivo del índice pero sigue en disco; para borrarlo hay que usar `git rm` sin `--cached`).'
        : 'El agente no dejó cambios en los archivos.',
    );
  }
  const headAfter = (
    await git(['rev-parse', 'HEAD'], { cwd: workspace.dir })
  ).trim();

  watch.lap('commit');
  const verification =
    headAfter === headBefore
      ? null
      : await verifyDeveloped(job, workspace.dir, headAfter, context, {
          broken: !!environment && !environment.processEnv.COMPOSE_PROJECT_NAME,
        });
  if (verification) watch.lap('verificación');
  return {
    result: {
      output,
      headBefore,
      headAfter,
      // El servidor la necesita para comparar la rama entera antes de publicarla.
      baseBranch: workspace.baseBranch,
      ...(verification ? { verification } : {}),
    },
    costUsd: claude.costUsd,
    usage: claude.usage,
  };
}
