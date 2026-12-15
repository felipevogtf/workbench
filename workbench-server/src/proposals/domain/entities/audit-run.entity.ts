import { DomainError } from '@core/domain/domain.error';
import { ProposalSource } from './proposal.props';

export type AuditRunStatus = 'running' | 'done' | 'failed';
/** Quién la lanzó: el usuario con un botón o el programador. */
export type AuditRunTrigger = 'manual' | 'schedule';

/**
 * Una corrida de un agente que propone tickets (el auditor o el de ideas) sobre un repositorio. Se llaman «auditorías» por
 * historia: la tabla es `audit_runs` y la API `audits`.
 */
export interface AuditRunProps {
  id: string;
  /** `organización/repo`. */
  repo: string;
  agent: ProposalSource;
  trigger: AuditRunTrigger;
  status: AuditRunStatus;
  /** La parte del repositorio que le tocó al auditor esta vez; `null` hasta saberlo, sin partes que recorrer o en las de ideas. */
  area: string | null;
  /** Desde qué commit se miraron los cambios (el de la auditoría anterior); `null` en la primera. */
  fromCommit: string | null;
  /** El commit revisado. */
  commit: string | null;
  /** Cuántos hallazgos dio la primera pasada, cuántos sobrevivieron a la refutación y cuántas propuestas nuevas quedaron. */
  found: number;
  kept: number;
  created: number;
  /** Lo que costaron sus llamadas a la IA, a precio de lista. */
  costUsd: number;
  agentName: string | null;
  error: string | null;
  startedAt: Date;
  finishedAt: Date | null;
}

export class AuditRun {
  private constructor(private props: AuditRunProps) {}

  static create(
    repo: string,
    agent: ProposalSource = 'auditor',
    trigger: AuditRunTrigger = 'manual',
  ): AuditRun {
    return new AuditRun({
      id: crypto.randomUUID(),
      repo,
      agent,
      trigger,
      status: 'running',
      area: null,
      fromCommit: null,
      commit: null,
      found: 0,
      kept: 0,
      created: 0,
      costUsd: 0,
      agentName: null,
      error: null,
      startedAt: new Date(),
      finishedAt: null,
    });
  }

  static reconstruct(props: AuditRunProps): AuditRun {
    return new AuditRun(props);
  }

  get id() {
    return this.props.id;
  }
  get repo() {
    return this.props.repo;
  }
  get agent() {
    return this.props.agent;
  }
  get trigger() {
    return this.props.trigger;
  }
  get status() {
    return this.props.status;
  }
  get area() {
    return this.props.area;
  }
  get fromCommit() {
    return this.props.fromCommit;
  }
  get commit() {
    return this.props.commit;
  }
  get found() {
    return this.props.found;
  }
  get kept() {
    return this.props.kept;
  }
  get created() {
    return this.props.created;
  }
  get costUsd() {
    return this.props.costUsd;
  }
  get agentName() {
    return this.props.agentName;
  }
  get error() {
    return this.props.error;
  }
  get startedAt() {
    return this.props.startedAt;
  }
  get finishedAt() {
    return this.props.finishedAt;
  }

  /** Qué se mira: los cambios desde `fromCommit` y la parte `area`, en el commit `commit`. */
  focus(data: {
    area: string | null;
    fromCommit: string | null;
    commit: string;
  }): void {
    this.assertRunning();
    this.props.area = data.area;
    this.props.fromCommit = data.fromCommit;
    this.props.commit = data.commit;
  }

  /** Suma lo que costó una llamada del agente, también si la corrida termina fallando. */
  spend(agentName: string, costUsd: number): void {
    this.props.agentName = agentName;
    if (costUsd > 0) this.props.costUsd += costUsd;
  }

  finish(data: { found: number; kept: number; created: number }): void {
    this.assertRunning();
    this.props.status = 'done';
    this.props.found = data.found;
    this.props.kept = data.kept;
    this.props.created = data.created;
    this.props.finishedAt = new Date();
  }

  fail(message: string): void {
    if (this.props.status !== 'running') return;
    this.props.status = 'failed';
    this.props.error = message.slice(0, 2_000);
    this.props.finishedAt = new Date();
  }

  private assertRunning(): void {
    if (this.props.status !== 'running') {
      throw DomainError.conflict('The run is not running');
    }
  }
}
