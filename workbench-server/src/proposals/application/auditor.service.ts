import { Inject, Injectable, Logger } from '@nestjs/common';
import { DomainError } from '@core/domain/domain.error';
import {
  buildAuditPrompt,
  buildRefutePrompt,
  fingerprintOf,
  KnownProposal,
  nextArea,
  parseFindings,
  survivors,
} from '@proposals/domain/audit';
import { AuditRun } from '@proposals/domain/entities/audit-run.entity';
import { Proposal } from '@proposals/domain/entities/proposal.entity';
import {
  AUDIT_RUN_REPOSITORY_PORT,
  type AuditRunRepositoryPort,
} from '@proposals/domain/ports/audit-run-repository.port';
import {
  AUDIT_WORKSPACE_PORT,
  type AuditWorkspace,
  type AuditWorkspacePort,
} from '@proposals/domain/ports/audit-workspace.port';
import {
  AUDITOR_AGENT_PORT,
  type AuditorAgentPort,
} from '@proposals/domain/ports/auditor-agent.port';
import {
  type AuditedProject,
  PROJECTS_GATEWAY_PORT,
  type ProjectsGatewayPort,
} from '@proposals/domain/ports/gateways.port';
import {
  PROPOSAL_REPOSITORY_PORT,
  type ProposalRepositoryPort,
} from '@proposals/domain/ports/proposal-repository.port';

/** Cuántas corridas se miran para decidir qué parte toca. */
const HISTORY = 200;
/** Cuántas propuestas anteriores lee el auditor para no repetirlas. */
const KNOWN = 60;

/**
 * El auditor: revisa un repositorio en el servidor, sin que nadie haya abierto una PR, y deja lo que encuentra como propuestas.
 * Mira primero lo que cambió desde la corrida anterior y después una parte del repositorio por turno. Una segunda pasada intenta
 * refutar cada hallazgo: solo quedan los que sobreviven y que no se habían propuesto antes.
 */
@Injectable()
export class AuditorService {
  private readonly logger = new Logger(AuditorService.name);
  /** Las auditorías que corren en este proceso: los tests esperan a que terminen. */
  private readonly running = new Map<string, Promise<void>>();

  constructor(
    @Inject(AUDIT_RUN_REPOSITORY_PORT)
    private readonly runs: AuditRunRepositoryPort,
    @Inject(PROPOSAL_REPOSITORY_PORT)
    private readonly proposals: ProposalRepositoryPort,
    @Inject(PROJECTS_GATEWAY_PORT)
    private readonly projects: ProjectsGatewayPort,
    @Inject(AUDIT_WORKSPACE_PORT)
    private readonly workspace: AuditWorkspacePort,
    @Inject(AUDITOR_AGENT_PORT)
    private readonly agent: AuditorAgentPort,
  ) {}

  /** Empieza a auditar el repositorio de un proyecto y responde enseguida: la auditoría sigue sola y tarda minutos. */
  async start(repo: string): Promise<AuditRun> {
    const project = await this.projects.findByRepo(repo);
    if (!project) {
      throw DomainError.notFound(`There is no project for ${repo}`);
    }
    if (!project.repoUrl) {
      throw new DomainError(
        `The project ${project.repo} has no repository link to clone`,
      );
    }
    if (await this.runs.findRunning(project.repo)) {
      throw DomainError.conflict(
        `An audit of ${project.repo} is already running`,
      );
    }

    const run = AuditRun.create(project.repo);
    await this.runs.save(run);
    const work = this.perform(run, project, project.repoUrl).finally(() =>
      this.running.delete(run.id),
    );
    this.running.set(run.id, work);
    return run;
  }

  /** Las últimas corridas, de un repositorio o de todos. */
  recent(repo: string | null, limit = 20): Promise<AuditRun[]> {
    return this.runs.findRecent(repo, limit);
  }

  /** Espera a que termine una auditoría que corre en este proceso (para los tests). */
  async settled(runId: string): Promise<void> {
    await this.running.get(runId);
  }

  /** Al arrancar: las auditorías que un reinicio cortó quedan como fallidas. */
  async recoverInterrupted(): Promise<number> {
    const interrupted = await this.runs.findAllRunning();
    for (const run of interrupted) {
      run.fail('The server restarted while the audit was running');
      await this.runs.save(run);
    }
    return interrupted.length;
  }

  private async perform(
    run: AuditRun,
    project: AuditedProject,
    repoUrl: string,
  ): Promise<void> {
    let workspace: AuditWorkspace | null = null;
    try {
      workspace = await this.workspace.prepare({
        runId: run.id,
        repoUrl,
        branch: project.mainBranch,
      });
      const history = await this.runs.findRecent(project.repo, HISTORY);
      const previous = history.find(
        (other) => other.id !== run.id && other.status === 'done',
      );
      const fromCommit =
        previous?.commit && previous.commit !== workspace.commit
          ? previous.commit
          : null;
      const area = nextArea(
        workspace.areas,
        history.filter((other) => other.id !== run.id),
      );
      run.focus({ area, fromCommit, commit: workspace.commit });
      await this.runs.save(run);

      const changes = previous?.commit
        ? {
            fromCommit: previous.commit,
            files: fromCommit
              ? await this.workspace.changedFiles(workspace.dir, fromCommit)
              : [],
          }
        : null;
      const known: KnownProposal[] = (
        await this.proposals.find({ repo: project.repo }, KNOWN)
      ).map((proposal) => ({
        title: proposal.title,
        file: proposal.file,
        status: proposal.status,
        discardReason: proposal.discardReason,
      }));

      const first = await this.agent.run({
        prompt: buildAuditPrompt({
          repo: project.repo,
          branch: project.mainBranch,
          commit: workspace.commit,
          area,
          changes,
          architectureRules: project.architectureRules,
          known,
        }),
        workdir: workspace.dir,
      });
      const findings = parseFindings(first.output);
      const kept =
        findings.length > 0
          ? survivors(
              findings,
              (
                await this.agent.run({
                  prompt: buildRefutePrompt({ repo: project.repo, findings }),
                  workdir: workspace.dir,
                })
              ).output,
            )
          : [];

      const taken = await this.proposals.fingerprintsOf(project.repo);
      let created = 0;
      for (const finding of kept) {
        const fingerprint = fingerprintOf(project.repo, finding);
        if (taken.has(fingerprint)) continue;
        taken.add(fingerprint);
        await this.proposals.save(
          Proposal.create({
            ...finding,
            runId: run.id,
            agentName: first.agentName,
            repo: project.repo,
            commit: workspace.commit,
            fingerprint,
          }),
        );
        created++;
      }
      run.finish({
        found: findings.length,
        kept: kept.length,
        created,
        agentName: first.agentName,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`The audit of ${project.repo} failed: ${message}`);
      run.fail(message);
    } finally {
      if (workspace) {
        await this.workspace.release({ repoUrl, dir: workspace.dir });
      }
      await this.runs
        .save(run)
        .catch((error: unknown) =>
          this.logger.error(
            `The audit ${run.id} could not be saved: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    }
  }
}
