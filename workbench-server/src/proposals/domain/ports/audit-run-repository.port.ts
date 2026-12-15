import { AuditRun } from '../entities/audit-run.entity';
import { ProposalSource } from '../entities/proposal.props';

export interface AuditRunFilter {
  repo?: string;
  agent?: ProposalSource;
}

export interface AuditRunRepositoryPort {
  /** Las más nuevas primero. */
  findRecent(filter: AuditRunFilter, limit: number): Promise<AuditRun[]>;
  /** La que está en marcha de ese agente en ese repositorio. */
  findRunning(repo: string, agent: ProposalSource): Promise<AuditRun | null>;
  /** Todas las que quedaron en marcha (un reinicio las cortó). */
  findAllRunning(): Promise<AuditRun[]>;
  save(run: AuditRun): Promise<void>;
}

export const AUDIT_RUN_REPOSITORY_PORT = Symbol('AUDIT_RUN_REPOSITORY_PORT');
