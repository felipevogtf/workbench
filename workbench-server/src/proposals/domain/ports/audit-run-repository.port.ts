import { AuditRun } from '../entities/audit-run.entity';

export interface AuditRunRepositoryPort {
  /** Las más nuevas primero; de un repositorio o de todos. */
  findRecent(repo: string | null, limit: number): Promise<AuditRun[]>;
  findRunning(repo: string): Promise<AuditRun | null>;
  /** Todas las que quedaron en marcha (un reinicio las cortó). */
  findAllRunning(): Promise<AuditRun[]>;
  save(run: AuditRun): Promise<void>;
}

export const AUDIT_RUN_REPOSITORY_PORT = Symbol('AUDIT_RUN_REPOSITORY_PORT');
