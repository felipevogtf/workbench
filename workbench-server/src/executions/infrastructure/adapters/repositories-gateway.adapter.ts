import { join } from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { runGit } from '@core/git/run-git';
import { TaskReposService } from '@planner/application/task-repos.service';
import {
  ReadableRepo,
  RepositoriesGatewayPort,
} from '@executions/domain/ports/gateways.port';

const MAX_CHANGES_CHARS = 6_000;

/** Único punto de la ejecución que lee la caché de repos del planificador. */
@Injectable()
export class RepositoriesGatewayAdapter implements RepositoriesGatewayPort {
  private readonly logger = new Logger(RepositoriesGatewayAdapter.name);

  constructor(private readonly repos: TaskReposService) {}

  async ensure(
    issueId: string,
    repoUrls?: readonly string[],
  ): Promise<{ path: string; repos: ReadableRepo[] } | null> {
    try {
      const cached = await this.repos.ensure(issueId, repoUrls);
      if (!cached) return null;
      return {
        path: cached.path,
        repos: cached.repos.map((repo) => ({
          url: repo.url,
          folder: repo.name,
          used: repo.used,
          note: repo.note,
        })),
      };
    } catch (error) {
      // Sin el código Lucy sigue contestando con el estado de la ejecución.
      this.logger.warn(
        `Could not read the repositories of the task: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  async changesOf(
    path: string,
    folder: string,
    branch: string,
    baseBranch: string | null,
  ): Promise<string | null> {
    // El worktree de la caché comparte las ramas del mirror, que trae todas las del remoto. Sin base, la rama principal es
    // la que tiene puesta el worktree.
    const base = baseBranch ? `refs/remotes/origin/${baseBranch}` : 'HEAD';
    try {
      const stat = await runGit(
        [
          'diff',
          '--stat=160',
          '--find-renames',
          `${base}...refs/remotes/origin/${branch}`,
          '--',
        ],
        { cwd: join(path, folder), timeoutMs: 30_000 },
      );
      const text = stat.trim();
      if (!text) return null;
      return text.length > MAX_CHANGES_CHARS
        ? `${text.slice(0, MAX_CHANGES_CHARS)}\n…`
        : text;
    } catch {
      return null;
    }
  }
}
