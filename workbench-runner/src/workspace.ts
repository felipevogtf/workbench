import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { git } from './git';

const SSH_URL = /^git@(bitbucket\.org|github\.com):[\w.-]+\/[\w.-]+\.git$/;
const FULL_NAME = /^\w[\w.-]*\/\w[\w.-]*$/;
const BRANCH = /^[\w][\w./-]*$/;

/** Donde el runner guarda la copia de los submódulos, dentro de la carpeta de sus clones (no choca: los clones llevan `__`). */
export const SUBMODULE_MIRRORS = '.submodules';
/** Dirección del submódulo → su copia en el runner. */
export const SUBMODULE_URLS = 'urls.json';

/** Los worktrees sin tocar por más de esto se borran al arrancar. */
const WORKTREE_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

export interface Workspace {
  /** Carpeta del worktree: donde trabaja el agente. */
  dir: string;
  /** Rama a la que apunta la PR (la principal del repo). */
  baseBranch: string;
}

/**
 * Lo que llega del servidor termina en rutas y argumentos de git: se valida antes de usarlo para que
 * un nombre de repo o de rama no pueda salirse de la carpeta de trabajo ni inyectar opciones.
 */
export function assertSafe(
  repo: { sshUrl: string; fullName: string },
  branch: string,
  checkUrl = true,
): void {
  if (
    !FULL_NAME.test(repo.fullName) ||
    repo.fullName.split('/').some((part) => /^\.+$/.test(part))
  ) {
    throw new Error(`Nombre de repositorio no permitido: ${repo.fullName}`);
  }
  if (checkUrl && !SSH_URL.test(repo.sshUrl)) {
    throw new Error(`Dirección del repositorio no permitida: ${repo.sshUrl}`);
  }
  if (!BRANCH.test(branch) || branch.includes('..') || branch.endsWith('/')) {
    throw new Error(`Nombre de rama no permitido: ${branch}`);
  }
}

/**
 * Cómo se llama el clon de un repo dentro de una carpeta de trabajo: el mismo nombre en la del runner y en la del agente, para
 * que el agente encuentre el del runner.
 */
export function cloneName(fullName: string): string {
  return fullName.replace('/', '__');
}

/** Repos clonados y una rama de trabajo (worktree) por ejecución, todo dentro de `workDir`. */
export class Workspaces {
  constructor(
    private readonly workDir: string,
    private readonly overrides: Record<string, string> = {},
    private readonly copyFiles: Record<
      string,
      { from: string; to: string }[]
    > = {},
    /**
     * Con esto, los clones salen de los del runner (`<source>/<organización>__<repo>`), sin red ni llaves: así trabaja el
     * agente cuando es otro usuario. Su `origin/*` es lo que el runner trajo del remoto y `runner/*`, las ramas que el runner
     * ya aceptó. Nada se sube desde aquí: lo sube el runner.
     */
    private readonly source?: string,
  ) {}

  /** La carpeta del clon de un repo (donde se guardan cosas por repo, como el índice del código). */
  cloneDir(fullName: string): string {
    return this.inside('repos', fullName.replace('/', '__'));
  }

  /** Deja listo el worktree de la rama de la ejecución: la primera vez la crea y después la reutiliza. */
  async prepare(
    repo: { sshUrl: string; fullName: string },
    branch: string,
  ): Promise<Workspace> {
    // Un repo con otra dirección configurada (espejo local) no usa la que manda el servidor.
    const url = this.source ? undefined : this.overrides[repo.fullName];
    assertSafe(repo, branch, !url && !this.source);

    const clone = this.inside('repos', repo.fullName.replace('/', '__'));
    await mkdir(resolve(clone, '..'), { recursive: true });

    // El worktree que ya tiene esta rama se reutiliza, esté donde esté; uno nuevo lleva el nombre del
    // repo, porque varios repos de una misma tarea usan el mismo nombre de rama.
    let existing = existsSync(join(clone, '.git'))
      ? await this.worktreeOf(clone, branch)
      : null;
    if (existing && !existsSync(existing)) {
      // La carpeta se borró a mano: git sigue creyendo que la rama está ocupada.
      await git(['worktree', 'prune'], { cwd: clone }).catch(() => undefined);
      existing = null;
    }

    // Traer lo del remoto solo hace falta para armar un worktree nuevo: uno que ya existe sigue de su rama local, y subirla no
    // necesita el fetch. Con varios trabajos por ticket, se ahorra una ida a Bitbucket por cada uno.
    if (!existing) {
      if (existsSync(join(clone, '.git'))) {
        await git(['fetch', '--prune', 'origin'], { cwd: clone });
      } else if (this.source) {
        await this.cloneFromRunner(repo.fullName, clone);
      } else {
        await git(['clone', '--no-tags', url ?? repo.sshUrl, clone]);
      }
    }

    const baseBranch = await this.defaultBranch(clone);
    const dir =
      existing ?? this.inside('worktrees', this.worktreeName(repo, branch));

    if (!existsSync(dir)) {
      await mkdir(resolve(dir, '..'), { recursive: true });
      const refExists = (ref: string) =>
        git(['rev-parse', '--verify', '--quiet', ref], { cwd: clone }).then(
          () => true,
          () => false,
        );
      const exists = await refExists(`refs/heads/${branch}`);
      // Una rama que este clon no tiene se parte de lo último que se sabe de ella, no de la rama base: si no, se perdería el
      // trabajo hecho. Primero lo que el runner ya aceptó y todavía no subió; después lo que hay en el remoto (otro PC, o el
      // clon se rehízo).
      const start = exists
        ? null
        : (await refExists(`refs/remotes/runner/${branch}`))
          ? `runner/${branch}`
          : (await refExists(`refs/remotes/origin/${branch}`))
            ? `origin/${branch}`
            : `origin/${baseBranch}`;
      await git(
        start === null
          ? ['worktree', 'add', dir, branch]
          : ['worktree', 'add', '--no-track', '-b', branch, dir, start],
        { cwd: clone },
      );
      // Si la rama ya estaba en el remoto y alguien le sumó commits (una corrección a mano en la PR), se adelanta a ellos:
      // si no, al subir de nuevo git rechazaría el push.
      if (exists && (await refExists(`refs/remotes/origin/${branch}`))) {
        await git(['merge', '--ff-only', `origin/${branch}`], {
          cwd: dir,
        }).catch(() => undefined);
      }
      await this.setUp(repo.fullName, dir);
    }
    return { dir, baseBranch };
  }

  /**
   * Lo que un worktree nuevo necesita para poder compilar: los submódulos (git no los trae solo) y los
   * archivos que el repo no versiona y se configuran en `copyFiles`.
   */
  private async setUp(fullName: string, dir: string): Promise<void> {
    if (existsSync(join(dir, '.gitmodules'))) {
      await git(
        [
          ...(await this.submoduleRedirects()),
          'submodule',
          'update',
          '--init',
          '--recursive',
        ],
        { cwd: dir },
      );
    }
    for (const file of this.copyFiles[fullName] ?? []) {
      const from = this.insideDir(dir, file.from);
      if (!existsSync(from)) continue;
      const to = this.insideDir(dir, file.to);
      if (existsSync(to)) continue;
      await mkdir(dirname(to), { recursive: true });
      await copyFile(from, to);
    }
  }

  /**
   * Cuando los clones salen del runner, los submódulos también: cada dirección se reemplaza por la copia que bajó el runner
   * (`url.<copia>.insteadOf`, que git aplica también a los submódulos de los submódulos). Git solo deja clonar un submódulo
   * desde una carpeta si se permite el protocolo `file`.
   */
  private async submoduleRedirects(): Promise<string[]> {
    if (!this.source) return [];
    const file = join(this.source, SUBMODULE_MIRRORS, SUBMODULE_URLS);
    const urls = await readFile(file, 'utf8').then(
      (text) => JSON.parse(text) as Record<string, string>,
      () => ({}) as Record<string, string>,
    );
    return [
      '-c',
      'protocol.file.allow=always',
      ...Object.entries(urls).flatMap(([url, mirror]) => [
        '-c',
        `url.${mirror}.insteadOf=${url}`,
      ]),
    ];
  }

  /** Si la rama de la ejecución ya tiene su carpeta de trabajo en este equipo. */
  async has(repo: { fullName: string }, branch: string): Promise<boolean> {
    const clone = this.inside('repos', repo.fullName.replace('/', '__'));
    const dir = await this.worktreeOf(clone, branch);
    return dir !== null && existsSync(dir);
  }

  /** Sube la rama al remoto (por SSH, con las llaves de este PC). Si el clon sale del runner, la sube el runner. */
  async push(dir: string, branch: string): Promise<void> {
    if (this.source) return;
    await git(['push', '--set-upstream', 'origin', branch], { cwd: dir });
  }

  /**
   * Los commits de la rama que el runner todavía no tiene, en un archivo (`git bundle`): solo objetos y la rama, sin
   * configuración ni hooks, que el runner trae a su clon. `false` si no hay nada nuevo.
   */
  async exportBranch(
    repo: { fullName: string },
    branch: string,
    file: string,
  ): Promise<boolean> {
    const clone = this.inside('repos', cloneName(repo.fullName));
    const head = await git(['rev-parse', '--verify', `refs/heads/${branch}`], {
      cwd: clone,
    }).catch(() => '');
    if (!head.trim()) return false;
    const fresh = await git(
      ['rev-list', '--count', `refs/heads/${branch}`, '--not', '--remotes'],
      { cwd: clone },
    );
    if (Number(fresh.trim()) === 0) return false;
    await mkdir(dirname(file), { recursive: true });
    await git(
      ['bundle', 'create', file, `refs/heads/${branch}`, '--not', '--remotes'],
      { cwd: clone },
    );
    return true;
  }

  /**
   * Un clon que sale del del runner: no copia sus ramas como propias. `origin/*` es lo que el runner trajo del remoto y
   * `runner/*` lo que el runner ya aceptó. `HEAD` se deja fuera: lo arma `defaultBranch`.
   */
  private async cloneFromRunner(fullName: string, clone: string) {
    const from = resolve(this.source as string, cloneName(fullName));
    if (!existsSync(from))
      throw new Error(
        `El runner no tiene el clon de ${fullName} (${from}): no se puede preparar la carpeta`,
      );
    await mkdir(clone, { recursive: true });
    await git(['init', '--quiet'], { cwd: clone });
    await git(['config', 'remote.origin.url', from], { cwd: clone });
    for (const refspec of [
      '+refs/remotes/origin/*:refs/remotes/origin/*',
      '^refs/remotes/origin/HEAD',
      '+refs/heads/*:refs/remotes/runner/*',
    ])
      await git(['config', '--add', 'remote.origin.fetch', refspec], {
        cwd: clone,
      });
    await git(['fetch', '--no-tags', '--prune', 'origin'], {
      cwd: clone,
      timeoutMs: 30 * 60_000,
    });
  }

  /** La carpeta de trabajo de una rama en este equipo, o `null` si no tiene. */
  async dirOf(
    repo: { fullName: string },
    branch: string,
  ): Promise<string | null> {
    const clone = this.inside('repos', repo.fullName.replace('/', '__'));
    if (!existsSync(clone)) return null;
    const dir = await this.worktreeOf(clone, branch);
    return dir && existsSync(dir) ? dir : null;
  }

  /** Quita el worktree de una rama ya publicada; la rama y el clon se conservan. */
  async release(repo: { fullName: string }, branch: string): Promise<void> {
    const clone = this.inside('repos', repo.fullName.replace('/', '__'));
    const dir = await this.worktreeOf(clone, branch);
    if (!dir) return;
    await git(['worktree', 'remove', '--force', dir], { cwd: clone }).catch(
      () => undefined,
    );
  }

  /** El nombre de la carpeta de un worktree nuevo: el repo (sin la organización) y la rama. */
  private worktreeName(repo: { fullName: string }, branch: string): string {
    const name = repo.fullName.split('/')[1] ?? repo.fullName;
    return `${name}__${branch.replaceAll('/', '__')}`;
  }

  /** La carpeta del worktree que tiene la rama en ese clon, o `null` si no hay. */
  private async worktreeOf(
    clone: string,
    branch: string,
  ): Promise<string | null> {
    const list = await git(['worktree', 'list', '--porcelain'], {
      cwd: clone,
    }).catch(() => '');
    for (const block of list.split(/\r?\n\r?\n/)) {
      const lines = block.split(/\r?\n/);
      const path = lines.find((line) => line.startsWith('worktree '));
      const head = lines.find((line) => line.startsWith('branch '));
      if (path && head === `branch refs/heads/${branch}`) {
        // Git escribe las rutas con `/` también en Windows.
        return resolve(path.slice('worktree '.length).trim());
      }
    }
    return null;
  }

  /** Borra los worktrees abandonados (ejecuciones canceladas o que fallaron y nadie retomó). */
  async sweep(now = Date.now()): Promise<string[]> {
    const root = this.inside('worktrees');
    if (!existsSync(root)) return [];

    const removed: string[] = [];
    for (const name of await readdir(root)) {
      const path = join(root, name);
      const info = await stat(path).catch(() => null);
      if (info && now - info.mtimeMs > WORKTREE_MAX_AGE_MS) {
        // Una carpeta con archivos de root (de un contenedor) no se puede borrar: se deja para otra vuelta.
        const gone = await rm(path, { recursive: true, force: true }).then(
          () => true,
          () => false,
        );
        if (gone) removed.push(name);
      }
    }
    // Lo que quedó apuntando a carpetas borradas se limpia en cada clon.
    for (const name of existsSync(this.inside('repos'))
      ? await readdir(this.inside('repos'))
      : []) {
      await git(['worktree', 'prune'], {
        cwd: this.inside('repos', name),
      }).catch(() => undefined);
    }
    return removed;
  }

  private async defaultBranch(clone: string): Promise<string> {
    const head = await git(
      ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
      {
        cwd: clone,
      },
    ).catch(() => '');
    const name = head.trim().replace(/^origin\//, '');
    if (name) return name;

    // Los clones sin `origin/HEAD` (remotos recién creados) se resuelven preguntándole al remoto.
    await git(['remote', 'set-head', 'origin', '--auto'], { cwd: clone }).catch(
      () => undefined,
    );
    const retry = await git(
      ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
      {
        cwd: clone,
      },
    ).catch(() => '');
    const resolved = retry.trim().replace(/^origin\//, '');
    if (!resolved)
      throw new Error(
        'No se pudo saber cuál es la rama principal del repositorio',
      );
    return resolved;
  }

  /** Una ruta relativa dentro de un worktree; nunca fuera de él. */
  private insideDir(dir: string, relative: string): string {
    const path = resolve(dir, relative);
    if (isAbsolute(relative) || !path.startsWith(dir + sep)) {
      throw new Error(`Ruta fuera del repositorio: ${relative}`);
    }
    return path;
  }

  /** Una ruta dentro de `workDir`; nunca fuera de ella. */
  private inside(...parts: string[]): string {
    const root = resolve(this.workDir);
    const path = resolve(root, ...parts);
    if (path !== root && !path.startsWith(root + sep)) {
      throw new Error(`Ruta fuera de la carpeta de trabajo: ${path}`);
    }
    return path;
  }
}
