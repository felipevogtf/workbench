import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RepoMirrorService } from '@core/git/repo-mirror';
import {
  mirrorKeyOf,
  parseRepoUrl,
  REPO_BRANCHES,
  repoCredentials,
} from '@core/git/repo-remote';
import { runGit } from '@core/git/run-git';
import {
  AuditWorkspace,
  AuditWorkspacePort,
} from '@proposals/domain/ports/audit-workspace.port';

/** Carpetas que no son código del proyecto, o que no vale la pena auditar por turno. */
const SKIPPED = new Set([
  'node_modules',
  'dist',
  'build',
  'vendor',
  'coverage',
  'docs',
  'deploy',
  'public',
  'assets',
  'test',
  'tests',
  'e2e',
  'scripts',
  'migrations',
  'test-support',
]);

/**
 * La copia del repositorio que lee el auditor: un worktree desprendido del mirror compartido del servidor, propio de cada
 * auditoría y en lo último de la rama principal. Se borra al terminar.
 */
@Injectable()
export class AuditWorkspaceAdapter implements AuditWorkspacePort {
  private readonly logger = new Logger(AuditWorkspaceAdapter.name);

  constructor(
    private readonly config: ConfigService,
    private readonly mirror: RepoMirrorService,
  ) {}

  async prepare(data: {
    runId: string;
    repoUrl: string;
    branch: string;
  }): Promise<AuditWorkspace> {
    const parsed = parseRepoUrl(data.repoUrl);
    const key = mirrorKeyOf(data.repoUrl);
    if (!parsed || !key) {
      throw new Error(`Not a valid repository link: ${data.repoUrl}`);
    }
    const credentials = repoCredentials(this.config, parsed);
    if (!credentials) {
      throw new Error(`There is no token configured for ${parsed.host}`);
    }
    // Auditar código viejo daría hallazgos que ya no existen: sin lo último, no se audita.
    const { path } = await this.mirror.sync(
      { key, ...credentials },
      { requireFresh: true },
    );
    const branch = await this.branchOf(path, data.branch);
    const dir = join(this.root(), data.runId);
    await this.mirror.addWorktree(path, dir, branch);
    return {
      dir,
      commit: await this.mirror.head(dir),
      areas: await areasOf(dir),
    };
  }

  async changedFiles(dir: string, fromCommit: string): Promise<string[]> {
    try {
      const listing = await runGit(
        ['diff', '--name-only', fromCommit, 'HEAD'],
        { cwd: dir },
      );
      return listing.split('\n').filter(Boolean);
    } catch {
      // El commit anterior ya no existe (se reescribió la historia): se audita solo la parte del turno.
      return [];
    }
  }

  async release(data: { repoUrl: string; dir: string }): Promise<void> {
    const key = mirrorKeyOf(data.repoUrl);
    if (!key) return;
    await this.mirror
      .removeWorktree(this.mirror.pathOf(key), data.dir)
      .catch((error: unknown) =>
        this.logger.warn(
          `Could not remove the audit folder ${data.dir}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
  }

  /** La rama del proyecto o, si el mirror no la tiene, `main` o `master`. */
  private async branchOf(mirrorPath: string, wanted: string): Promise<string> {
    for (const branch of [wanted, ...REPO_BRANCHES]) {
      if (await this.mirror.hasBranch(mirrorPath, branch)) return branch;
    }
    throw new Error(`The repository has no branch ${wanted}`);
  }

  private root(): string {
    return (
      this.config.get<string>('AUDITS_DIR') ||
      join(tmpdir(), 'workbench-audits')
    );
  }
}

async function dirsIn(path: string): Promise<string[]> {
  try {
    return (await readdir(path, { withFileTypes: true }))
      .filter(
        (entry) =>
          entry.isDirectory() &&
          !entry.name.startsWith('.') &&
          !SKIPPED.has(entry.name),
      )
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Las partes del repositorio que el auditor recorre de a una. En cada carpeta de primer nivel con `src/` (o `src/app/`, como
 * en Angular), cada subcarpeta es una parte: los módulos. Una carpeta sin subcarpetas es una parte entera.
 */
export async function areasOf(dir: string): Promise<string[]> {
  const areas: string[] = [];
  const split = async (relative: string) => {
    const subs = await dirsIn(join(dir, relative));
    if (subs.length === 0) areas.push(relative);
    else areas.push(...subs.map((sub) => `${relative}/${sub}`));
  };
  for (const top of await dirsIn(dir)) {
    if (top === 'src') {
      await split('src');
      continue;
    }
    const inner = await dirsIn(join(dir, top));
    if (inner.includes('src')) {
      const app = await dirsIn(join(dir, top, 'src'));
      await split(app.includes('app') ? `${top}/src/app` : `${top}/src`);
    } else {
      areas.push(top);
    }
  }
  return areas;
}
