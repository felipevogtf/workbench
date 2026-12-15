import { DomainError } from '@core/domain/domain.error';

export type AuditRunStatus = 'running' | 'done' | 'failed';

/** Una corrida del auditor sobre un repositorio. */
export interface AuditRunProps {
  id: string;
  /** `organización/repo`. */
  repo: string;
  status: AuditRunStatus;
  /** La parte del repositorio que le tocó esta vez; `null` hasta saberlo o si el repositorio no tiene partes que recorrer. */
  area: string | null;
  /** Desde qué commit se miraron los cambios (el de la auditoría anterior); `null` en la primera. */
  fromCommit: string | null;
  /** El commit auditado. */
  commit: string | null;
  /** Cuántos hallazgos dio la primera pasada, cuántos sobrevivieron a la refutación y cuántas propuestas nuevas quedaron. */
  found: number;
  kept: number;
  created: number;
  agentName: string | null;
  error: string | null;
  startedAt: Date;
  finishedAt: Date | null;
}

export class AuditRun {
  private constructor(private props: AuditRunProps) {}

  static create(repo: string): AuditRun {
    return new AuditRun({
      id: crypto.randomUUID(),
      repo,
      status: 'running',
      area: null,
      fromCommit: null,
      commit: null,
      found: 0,
      kept: 0,
      created: 0,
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

  finish(data: {
    found: number;
    kept: number;
    created: number;
    agentName: string | null;
  }): void {
    this.assertRunning();
    this.props.status = 'done';
    this.props.found = data.found;
    this.props.kept = data.kept;
    this.props.created = data.created;
    this.props.agentName = data.agentName;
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
      throw DomainError.conflict('The audit is not running');
    }
  }
}
