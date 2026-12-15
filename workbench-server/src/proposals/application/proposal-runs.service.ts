import { Inject, Injectable, Logger } from '@nestjs/common';
import { DomainError } from '@core/domain/domain.error';
import {
  AuditFinding,
  buildAuditPrompt,
  buildRefutePrompt,
  fingerprintOf,
  KnownProposal,
  nextArea,
  parseFindings,
  survivors,
} from '@proposals/domain/audit';
import {
  AuditRun,
  AuditRunTrigger,
} from '@proposals/domain/entities/audit-run.entity';
import { Proposal } from '@proposals/domain/entities/proposal.entity';
import { ProposalSource } from '@proposals/domain/entities/proposal.props';
import { buildIdeasPrompt, parseIdeas } from '@proposals/domain/ideas';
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
/** Cuántas propuestas anteriores lee el agente para no repetirlas. */
const KNOWN = 80;

/** Lo que dejó la parte de la corrida que depende del agente. */
interface Outcome {
  found: number;
  kept: AuditFinding[];
}

/**
 * Las corridas de los agentes que proponen tickets, en el servidor y sin que nadie haya abierto una PR.
 *
 * - El auditor mira primero lo que cambió desde su corrida anterior y después una parte del repositorio por turno. Una segunda
 *   pasada intenta refutar cada hallazgo: solo quedan los que sobreviven.
 * - El de ideas lee el código y los documentos y propone mejoras y funciones nuevas.
 *
 * En los dos, lo que ya se había propuesto (en cualquier estado) no se vuelve a proponer.
 */
@Injectable()
export class ProposalRunsService {
  private readonly logger = new Logger(ProposalRunsService.name);
  /** Las corridas que siguen en este proceso: los tests esperan a que terminen. */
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

  /**
   * Empieza una corrida del agente sobre el repositorio de un proyecto y responde enseguida: sigue sola y tarda minutos. Falla si ya
   * hay una de ese agente en marcha en ese repositorio.
   */
  async start(
    repo: string,
    agent: ProposalSource = 'auditor',
    trigger: AuditRunTrigger = 'manual',
  ): Promise<AuditRun> {
    const project = await this.projects.findByRepo(repo);
    if (!project) {
      throw DomainError.notFound(`There is no project for ${repo}`);
    }
    if (!project.repoUrl) {
      throw new DomainError(
        `The project ${project.repo} has no repository link to clone`,
      );
    }
    if (await this.runs.findRunning(project.repo, agent)) {
      throw DomainError.conflict(
        `A run of the ${agent} agent on ${project.repo} is already going`,
      );
    }

    const run = AuditRun.create(project.repo, agent, trigger);
    await this.runs.save(run);
    const work = this.perform(run, project, project.repoUrl).finally(() =>
      this.running.delete(run.id),
    );
    this.running.set(run.id, work);
    return run;
  }

  /** Las últimas corridas, de un repositorio o de todos. */
  recent(repo: string | null, limit = 20): Promise<AuditRun[]> {
    return this.runs.findRecent(repo ? { repo } : {}, limit);
  }

  /** Espera a que termine una corrida de este proceso (para los tests). */
  async settled(runId: string): Promise<void> {
    await this.running.get(runId);
  }

  /** Al arrancar: las corridas que un reinicio cortó quedan como fallidas. */
  async recoverInterrupted(): Promise<number> {
    const interrupted = await this.runs.findAllRunning();
    for (const run of interrupted) {
      run.fail('The server restarted while the run was going');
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
      const known: KnownProposal[] = (
        await this.proposals.find({ repo: project.repo }, KNOWN)
      ).map((proposal) => ({
        title: proposal.title,
        file: proposal.file,
        status: proposal.status,
        discardReason: proposal.discardReason,
      }));

      const outcome =
        run.agent === 'ideas'
          ? await this.ideas(run, project, workspace, known)
          : await this.audit(run, project, workspace, known);

      const taken = await this.proposals.fingerprintsOf(project.repo);
      let created = 0;
      for (const finding of outcome.kept) {
        const fingerprint = fingerprintOf(project.repo, finding);
        if (taken.has(fingerprint)) continue;
        taken.add(fingerprint);
        await this.proposals.save(
          Proposal.create({
            ...finding,
            runId: run.id,
            source: run.agent,
            agentName: run.agentName ?? run.agent,
            repo: project.repo,
            commit: workspace.commit,
            fingerprint,
          }),
        );
        created++;
      }
      run.finish({
        found: outcome.found,
        kept: outcome.kept.length,
        created,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `The ${run.agent} run on ${project.repo} failed: ${message}`,
      );
      run.fail(message);
    } finally {
      if (workspace) {
        await this.workspace.release({ repoUrl, dir: workspace.dir });
      }
      await this.runs
        .save(run)
        .catch((error: unknown) =>
          this.logger.error(
            `The run ${run.id} could not be saved: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    }
  }

  /** El auditor: lo que cambió y una parte por turno; después, la refutación. */
  private async audit(
    run: AuditRun,
    project: AuditedProject,
    workspace: AuditWorkspace,
    known: KnownProposal[],
  ): Promise<Outcome> {
    const history = (
      await this.runs.findRecent(
        { repo: project.repo, agent: 'auditor' },
        HISTORY,
      )
    ).filter((other) => other.id !== run.id);
    const previous = history.find((other) => other.status === 'done');
    const fromCommit =
      previous?.commit && previous.commit !== workspace.commit
        ? previous.commit
        : null;
    const area = nextArea(workspace.areas, history);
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

    const findings = parseFindings(
      await this.ask(
        run,
        buildAuditPrompt({
          repo: project.repo,
          branch: project.mainBranch,
          commit: workspace.commit,
          area,
          changes,
          architectureRules: project.architectureRules,
          known,
        }),
        workspace.dir,
      ),
    );
    if (findings.length === 0) return { found: 0, kept: [] };
    const kept = survivors(
      findings,
      await this.ask(
        run,
        buildRefutePrompt({ repo: project.repo, findings }),
        workspace.dir,
      ),
    );
    return { found: findings.length, kept };
  }

  /** El de ideas: una sola pasada sobre el repositorio entero. */
  private async ideas(
    run: AuditRun,
    project: AuditedProject,
    workspace: AuditWorkspace,
    known: KnownProposal[],
  ): Promise<Outcome> {
    run.focus({ area: null, fromCommit: null, commit: workspace.commit });
    await this.runs.save(run);
    const ideas = parseIdeas(
      await this.ask(
        run,
        buildIdeasPrompt({
          repo: project.repo,
          branch: project.mainBranch,
          commit: workspace.commit,
          known,
        }),
        workspace.dir,
      ),
    );
    return { found: ideas.length, kept: ideas };
  }

  /** Una llamada al agente de la corrida; anota quién respondió y lo que costó. */
  private async ask(
    run: AuditRun,
    prompt: string,
    workdir: string,
  ): Promise<string> {
    const reply = await this.agent.run({ agent: run.agent, prompt, workdir });
    run.spend(reply.agentName, reply.costUsd);
    return reply.output;
  }
}
