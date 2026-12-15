import { AuditRun } from '@proposals/domain/entities/audit-run.entity';
import { Proposal } from '@proposals/domain/entities/proposal.entity';
import { ProposalSource } from '@proposals/domain/entities/proposal.props';
import {
  AuditRunFilter,
  AuditRunRepositoryPort,
} from '@proposals/domain/ports/audit-run-repository.port';
import {
  AuditWorkspace,
  AuditWorkspacePort,
} from '@proposals/domain/ports/audit-workspace.port';
import {
  AuditorAgentPort,
  AuditorReply,
} from '@proposals/domain/ports/auditor-agent.port';
import {
  AuditedProject,
  ProjectsGatewayPort,
  TasksGatewayPort,
} from '@proposals/domain/ports/gateways.port';
import {
  ProposalFilter,
  ProposalRepositoryPort,
} from '@proposals/domain/ports/proposal-repository.port';

export class InMemoryProposals implements ProposalRepositoryPort {
  readonly items = new Map<string, Proposal>();

  find(filter: ProposalFilter, limit = 200): Promise<Proposal[]> {
    return Promise.resolve(
      [...this.items.values()]
        .filter(
          (proposal) =>
            (!filter.status || proposal.status === filter.status) &&
            (!filter.repo || proposal.repo === filter.repo),
        )
        .reverse()
        .slice(0, limit),
    );
  }
  findById(id: string): Promise<Proposal | null> {
    return Promise.resolve(this.items.get(id) ?? null);
  }
  fingerprintsOf(repo: string): Promise<Set<string>> {
    return Promise.resolve(
      new Set(
        [...this.items.values()]
          .filter((proposal) => proposal.repo === repo)
          .map((proposal) => proposal.fingerprint),
      ),
    );
  }
  save(proposal: Proposal): Promise<void> {
    this.items.set(proposal.id, proposal);
    return Promise.resolve();
  }
}

export class InMemoryAuditRuns implements AuditRunRepositoryPort {
  readonly items: AuditRun[] = [];

  findRecent(filter: AuditRunFilter, limit: number): Promise<AuditRun[]> {
    return Promise.resolve(
      [...this.items]
        .filter(
          (run) =>
            (!filter.repo || run.repo === filter.repo) &&
            (!filter.agent || run.agent === filter.agent),
        )
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
        .slice(0, limit),
    );
  }
  findRunning(repo: string, agent: ProposalSource): Promise<AuditRun | null> {
    return Promise.resolve(
      this.items.find(
        (run) =>
          run.repo === repo && run.agent === agent && run.status === 'running',
      ) ?? null,
    );
  }
  findAllRunning(): Promise<AuditRun[]> {
    return Promise.resolve(
      this.items.filter((run) => run.status === 'running'),
    );
  }
  save(run: AuditRun): Promise<void> {
    if (!this.items.includes(run)) this.items.push(run);
    return Promise.resolve();
  }
}

export class FakeWorkspace implements AuditWorkspacePort {
  commit = 'c2c2c2c2';
  areas = ['server/src/a', 'server/src/b'];
  changed = ['server/src/a/x.ts'];
  error: Error | null = null;
  readonly released: string[] = [];
  readonly asked: { fromCommit: string }[] = [];

  prepare(data: { runId: string }): Promise<AuditWorkspace> {
    if (this.error) return Promise.reject(this.error);
    return Promise.resolve({
      dir: `/audits/${data.runId}`,
      commit: this.commit,
      areas: this.areas,
    });
  }
  changedFiles(_dir: string, fromCommit: string): Promise<string[]> {
    this.asked.push({ fromCommit });
    return Promise.resolve(this.changed);
  }
  release(data: { dir: string }): Promise<void> {
    this.released.push(data.dir);
    return Promise.resolve();
  }
}

/** Contesta en orden lo que se le dé; anota los prompts y a qué agente se le pidió. Cada llamada cuesta 0,5. */
export class FakeAuditor implements AuditorAgentPort {
  readonly prompts: string[] = [];
  readonly agents: ProposalSource[] = [];
  replies: (string | Error)[] = [];

  run(data: { agent: ProposalSource; prompt: string }): Promise<AuditorReply> {
    this.prompts.push(data.prompt);
    this.agents.push(data.agent);
    const next = this.replies.shift() ?? '{"findings":[]}';
    return next instanceof Error
      ? Promise.reject(next)
      : Promise.resolve({
          output: next,
          agentName: data.agent === 'ideas' ? 'Ideas' : 'Auditor',
          costUsd: 0.5,
        });
  }
}

export class FakeProjects implements ProjectsGatewayPort {
  project: AuditedProject | null = {
    repo: 'acme/web',
    name: 'Web',
    repoUrl: 'https://github.com/acme/web',
    mainBranch: 'main',
    architectureRules: 'Los controladores no hablan con la base.',
  };
  findByRepo(repo: string): Promise<AuditedProject | null> {
    return Promise.resolve(this.project?.repo === repo ? this.project : null);
  }
}

export class FakeTasks implements TasksGatewayPort {
  readonly created: {
    name: string;
    description: string;
    taskProjectId: string;
    repo: string;
  }[] = [];
  error: Error | null = null;

  createLocalIssue(data: {
    name: string;
    description: string;
    taskProjectId: string;
    repo: string;
  }): Promise<string> {
    if (this.error) return Promise.reject(this.error);
    this.created.push(data);
    return Promise.resolve(`issue-${this.created.length}`);
  }
}
