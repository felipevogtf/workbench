#!/usr/bin/env node
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ServerApi } from './api';
import { serveCommands } from './commands';
import { acquireLock } from './lock';
import { install, remove, userStartupDir } from './windows';
import { loadConfig } from './config';
import { AgentExecutor } from './agent-executor';
import { Environments } from './environment';
import { Sources } from './sources';
import { VERSION, Worker } from './worker';
import { Workspaces } from './workspace';

/** `node dist/main.js check`: comprueba lo que el runner necesita antes de dejarlo trabajando. */
async function check(): Promise<number> {
  let problems = 0;
  const ok = (message: string) => console.log(`  ✔ ${message}`);
  const bad = (message: string) => {
    problems++;
    console.log(`  ✖ ${message}`);
  };

  const config = loadConfig();
  ok(`configuración leída (${config.serverUrl})`);

  const tool = (name: string, args: string[], hint: string) => {
    const result = spawnSync(name, args, { encoding: 'utf8' });
    if (result.error || result.status !== 0)
      bad(`${name} no responde. ${hint}`);
    else
      ok(`${name}: ${(result.stdout || result.stderr).split('\n')[0].trim()}`);
  };
  tool('git', ['--version'], 'Instala Git for Windows');
  tool(
    config.claudeBin,
    ['--version'],
    'Instala Claude Code o configura claudeBin',
  );

  // Los commits los hace quien trabaja: el agente, si corre aparte.
  const asAgent = (...args: string[]) => {
    const [program, ...rest] = [...(config.agent?.command ?? []), ...args];
    return spawnSync(program, rest, { encoding: 'utf8' });
  };
  const identity = asAgent('git', 'config', 'user.email');
  if ((identity.stdout ?? '').trim())
    ok(`git firma los commits como ${identity.stdout.trim()}`);
  else
    bad(
      'git no tiene user.email: `git config --global user.email "tu@correo"` (los commits lo necesitan)',
    );

  await mkdir(config.workDir, { recursive: true });
  ok(`carpeta de trabajo: ${config.workDir}`);

  if (config.agent) {
    const command = config.agent.command;
    const who = asAgent('id', '-un');
    if (who.status !== 0)
      bad(`no se puede correr como el agente: ${(who.stderr || '').trim()}`);
    else ok(`el agente trabaja como ${who.stdout.trim()}`);
    if (command.length > 0) {
      const configFile = resolve(
        process.env.WORKBENCH_RUNNER_CONFIG ?? 'runner.config.json',
      );
      if (asAgent('cat', configFile).status === 0)
        bad(`el agente puede leer ${configFile} (y el token)`);
      else ok('el agente no puede leer la configuración del runner');
      const ssh = resolve(homedir(), '.ssh');
      if (asAgent('ls', ssh).status === 0)
        bad(`el agente puede ver las llaves (${ssh})`);
      else ok('el agente no puede ver las llaves del runner');
      const groups = asAgent('id', '-Gn').stdout ?? '';
      if (/\bdocker\b/.test(groups))
        bad('el agente está en el grupo docker (sería root en la máquina)');
      else ok('el agente no usa el Docker con root');
      const docker = asAgent(
        'docker',
        'info',
        '--format',
        '{{json .SecurityOptions}}',
      );
      if (docker.status !== 0)
        bad(
          `el Docker del agente no responde: ${(docker.stderr || '').trim()}`,
        );
      else if (!docker.stdout.includes('rootless'))
        bad('el Docker del agente no es sin root');
      else ok('el agente tiene su Docker sin root');
      const claude = asAgent(config.claudeBin, '--version');
      if (claude.status !== 0) bad('claude no responde como el agente');
      else ok(`claude como el agente: ${claude.stdout.trim()}`);
    }
  }

  try {
    await new ServerApi(config.serverUrl, config.token).hello({
      version: VERSION,
      host: 'check',
    });
    ok('el servidor acepta el token');
  } catch (error) {
    bad(`no se pudo hablar con el servidor: ${(error as Error).message}`);
  }

  console.log(
    problems === 0
      ? '\nTodo listo. Lánzalo con: npm start'
      : `\n${problems} problema(s) por resolver.`,
  );
  return problems === 0 ? 0 : 1;
}

/** `autostart install|remove [--dry-run]`: arranque con Windows y enlace `workbench-runner://`. */
function autostart(): number {
  const action = process.argv[3];
  if (action !== 'install' && action !== 'remove') {
    console.error('Uso: autostart install|remove [--dry-run]');
    return 1;
  }
  if (process.platform !== 'win32') {
    console.error('El arranque automático solo está resuelto para Windows.');
    return 1;
  }

  const setup = {
    runnerDir: resolve(__dirname, '..'),
    nodePath: process.execPath,
    startupDir: userStartupDir(),
    dryRun: process.argv.includes('--dry-run'),
  };
  if (action === 'install') {
    install(setup);
    console.log(
      [
        '',
        'Listo. El runner arrancará solo al iniciar sesión, y el botón «Ejecutar» de la app podrá abrirlo.',
        'La primera vez el navegador pregunta si abrir «workbench-runner»: elige permitir siempre.',
      ].join('\n'),
    );
  } else {
    remove(setup);
  }
  return 0;
}

async function main(): Promise<number> {
  if (process.argv[2] === 'check') return check();
  if (process.argv[2] === 'autostart') return autostart();

  const config = loadConfig();
  await mkdir(config.workDir, { recursive: true });

  // Solo un runner por carpeta: el enlace de la app y el arranque con Windows lo lanzan sin mirar.
  const lock = acquireLock(config.workDir);
  if (!lock.ok) {
    console.log(
      `Ya hay un runner corriendo (PID ${lock.busyPid}); no se inicia otro.`,
    );
    return 0;
  }
  process.on('exit', () => lock.release());

  const workspaces = new Workspaces(
    config.workDir,
    config.remoteOverrides,
    config.copyFiles,
  );

  // El agente es otro usuario: los trabajos los hace su ejecutor, y el runner solo trae, recibe y sube las ramas.
  if (config.agent) {
    const executor = new AgentExecutor(
      config,
      config.agent,
      new Sources(config.workDir, config.remoteOverrides),
    );
    const api = new ServerApi(config.serverUrl, config.token);
    const worker = new Worker(
      api,
      config,
      workspaces,
      console.log,
      undefined,
      undefined,
      executor,
    );
    const stopping = new AbortController();
    const stop = () => {
      console.log('\nDeteniendo…');
      stopping.abort();
      worker.stop();
    };
    // Las consultas de AWS del servidor, solo si el agente es otro usuario: son sus llaves, no las del runner.
    if (config.agent.command.length > 0)
      void serveCommands(api, config.agent.command, stopping.signal);
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    console.log(
      `workbench-runner ${VERSION} · clones en ${config.workDir} · el agente trabaja en ${config.agent.workDir}`,
    );
    await worker.run();
    await executor.close();
    return 0;
  }

  const removed = await workspaces.sweep();
  if (removed.length > 0)
    console.log(
      `Se borraron ${removed.length} carpeta(s) de trabajo abandonadas`,
    );

  // Los entornos de prueba solo existen si la configuración define alguno.
  let environments: Environments | undefined;
  if (
    Object.keys(config.environment.environments).length > 0 ||
    Object.keys(config.environment.services).length > 0
  ) {
    environments = new Environments({
      workDir: config.workDir,
      ...config.environment,
    });
    // Un runner que arranca no tiene ejecuciones en curso: lo que haya con nuestra marca quedó huérfano.
    const orphans = await environments.sweepOrphans();
    if (orphans > 0)
      console.log(
        `Se borraron ${orphans} contenedor(es) de entornos huérfanos`,
      );
  }

  const worker = new Worker(
    new ServerApi(config.serverUrl, config.token),
    config,
    workspaces,
    console.log,
    undefined,
    environments,
  );
  const stop = () => {
    console.log('\nDeteniendo…');
    worker.stop();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  console.log(
    `workbench-runner ${VERSION} · carpeta de trabajo ${config.workDir}`,
  );
  await worker.run();
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
