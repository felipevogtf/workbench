import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { git } from './git';
import {
  SUBMODULE_MIRRORS,
  SUBMODULE_URLS,
  assertSafe,
  cloneName,
} from './workspace';

/** Las direcciones de submódulos que el runner baja con sus llaves: SSH de Bitbucket o GitHub, como los repos. */
const SUBMODULE_URL =
  /^git@(bitbucket\.org|github\.com):([\w.-]+\/[\w.-]+?)(\.git)?$/;
/** Submódulos dentro de submódulos: hasta aquí se sigue. */
const MAX_SUBMODULE_DEPTH = 3;

const NO_REF = '0'.repeat(40);

/**
 * Los clones del runner cuando el agente es otro usuario: el runner los trae y los sube con sus llaves, y el agente clona de
 * ellos (sin red). El runner nunca trabaja en las carpetas del agente: sus commits le llegan en un `git bundle` (solo objetos
 * y la rama, sin configuración ni hooks) y solo los acepta si siguen la historia que ya tenía.
 */
export class Sources {
  constructor(
    private readonly workDir: string,
    private readonly overrides: Record<string, string> = {},
  ) {}

  /** Donde están los clones; el agente los lee de aquí. */
  get root(): string {
    return resolve(this.workDir, 'repos');
  }

  dir(fullName: string): string {
    return join(this.root, cloneName(fullName));
  }

  /** Clona (sin archivos: nadie trabaja aquí) o trae lo nuevo del remoto. */
  async update(
    repo: { sshUrl: string; fullName: string },
    branch: string,
  ): Promise<void> {
    const url = this.overrides[repo.fullName];
    assertSafe(repo, branch, !url);
    const dir = this.dir(repo.fullName);
    if (existsSync(join(dir, '.git'))) {
      await git(['fetch', '--no-tags', '--prune', 'origin'], { cwd: dir });
    } else {
      await mkdir(this.root, { recursive: true });
      await git(
        ['clone', '--no-tags', '--no-checkout', url ?? repo.sshUrl, dir],
        {
          timeoutMs: 30 * 60_000,
        },
      );
    }
    await this.mirrorSubmodules(dir, [
      'refs/remotes/origin/HEAD',
      `refs/remotes/origin/${branch}`,
    ]);
  }

  /**
   * Los submódulos también los baja el runner (el agente no tiene llaves): una copia de cada uno en `.submodules/`, y en
   * `urls.json` qué dirección reemplaza cada copia. Solo se leen los que trae el remoto, nunca los que agregue el agente en su
   * rama: si no, el agente podría hacer que el runner baje cualquier repo al que llegan sus llaves.
   */
  private async mirrorSubmodules(dir: string, refs: string[]): Promise<void> {
    const base = join(this.root, SUBMODULE_MIRRORS);
    const urls = await readUrls(base);
    const before = JSON.stringify(urls);
    const seen = new Set<string>();
    let pending = (await submoduleUrls(dir, refs)).map((url) => ({
      url,
      depth: 1,
    }));
    while (pending.length > 0) {
      const next: typeof pending = [];
      for (const { url, depth } of pending) {
        const match = SUBMODULE_URL.exec(url);
        if (!match || seen.has(url)) continue;
        seen.add(url);
        const fullName = match[2];
        const mirror = join(base, cloneName(fullName));
        if (existsSync(join(mirror, 'HEAD'))) {
          await git(['fetch', '--prune', 'origin'], { cwd: mirror });
        } else {
          await mkdir(base, { recursive: true });
          await git(
            [
              'clone',
              '--mirror',
              '--',
              this.overrides[fullName] ?? url,
              mirror,
            ],
            { timeoutMs: 30 * 60_000 },
          ).catch((error: Error) => {
            throw new Error(
              `No se pudo bajar el submódulo ${url}: ${error.message}`,
            );
          });
        }
        urls[url] = mirror;
        if (depth < MAX_SUBMODULE_DEPTH) {
          for (const inner of await submoduleUrls(mirror, ['HEAD']))
            next.push({ url: inner, depth: depth + 1 });
        }
      }
      pending = next;
    }
    if (JSON.stringify(urls) !== before) {
      const file = join(base, SUBMODULE_URLS);
      await writeFile(`${file}.tmp`, JSON.stringify(urls, null, 2));
      await rename(`${file}.tmp`, file);
    }
  }

  /**
   * Trae los commits que hizo el agente a la rama. Se rechazan si no siguen lo que el runner ya tenía (o, si es la primera
   * vez, lo que hay en el remoto): el agente puede agregar commits, nunca reescribir la historia.
   */
  async accept(
    repo: { sshUrl: string; fullName: string },
    branch: string,
    bundle: string,
  ): Promise<string> {
    assertSafe(repo, branch, false);
    const dir = this.dir(repo.fullName);
    const incoming = 'refs/wb/incoming';
    await git(['bundle', 'verify', '--quiet', bundle], { cwd: dir });
    await git(
      [
        'fetch',
        '--no-tags',
        '--no-write-fetch-head',
        bundle,
        `+refs/heads/${branch}:${incoming}`,
      ],
      { cwd: dir },
    );
    try {
      const next = await this.revision(dir, incoming);
      if (!next) throw new Error('El agente no entregó la rama');
      const current = await this.revision(dir, `refs/heads/${branch}`);
      const before =
        current ?? (await this.revision(dir, `refs/remotes/origin/${branch}`));
      if (before && before !== next) {
        const follows = await git(
          ['merge-base', '--is-ancestor', before, next],
          { cwd: dir },
        ).then(
          () => true,
          () => false,
        );
        if (!follows)
          throw new Error(
            `Los commits del agente no siguen la historia de ${branch} (${before.slice(0, 8)}): se rechazan`,
          );
      }
      await git(
        ['update-ref', `refs/heads/${branch}`, next, current ?? NO_REF],
        {
          cwd: dir,
        },
      );
      return next;
    } finally {
      await git(['update-ref', '-d', incoming], { cwd: dir }).catch(
        () => undefined,
      );
    }
  }

  /** Sube la rama que el runner aceptó. */
  async push(
    repo: { sshUrl: string; fullName: string },
    branch: string,
  ): Promise<string> {
    assertSafe(repo, branch, false);
    const dir = this.dir(repo.fullName);
    const head = await this.revision(dir, `refs/heads/${branch}`);
    if (!head)
      throw new Error(`El runner no tiene la rama ${branch}: no hay qué subir`);
    await git(['push', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], {
      cwd: dir,
    });
    await git(['update-ref', `refs/remotes/origin/${branch}`, head], {
      cwd: dir,
    });
    return head;
  }

  private async revision(dir: string, ref: string): Promise<string | null> {
    const out = await git(['rev-parse', '--verify', '--quiet', ref], {
      cwd: dir,
    }).catch(() => '');
    return out.trim() || null;
  }
}

/** Las direcciones de los submódulos que declara el `.gitmodules` de esas ramas (las que no existan se saltan). */
async function submoduleUrls(dir: string, refs: string[]): Promise<string[]> {
  const urls = new Set<string>();
  for (const ref of refs) {
    const out = await git(
      [
        'config',
        '--blob',
        `${ref}:.gitmodules`,
        '--get-regexp',
        '^submodule\\..*\\.url$',
      ],
      { cwd: dir },
    ).catch(() => '');
    for (const line of out.split('\n')) {
      const url = line.trim().split(/\s+/)[1];
      if (url) urls.add(url);
    }
  }
  return [...urls];
}

async function readUrls(base: string): Promise<Record<string, string>> {
  return readFile(join(base, SUBMODULE_URLS), 'utf8').then(
    (text) => JSON.parse(text) as Record<string, string>,
    () => ({}),
  );
}
