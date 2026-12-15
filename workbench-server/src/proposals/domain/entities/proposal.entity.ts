import { DomainError } from '@core/domain/domain.error';
import {
  PROPOSAL_EFFORTS,
  PROPOSAL_KINDS,
  PROPOSAL_SEVERITIES,
  ProposalProps,
} from './proposal.props';

const MAX_TITLE = 120;
const MAX_REASON = 1_000;

export class Proposal {
  private constructor(private props: ProposalProps) {}

  static create(
    data: Omit<
      ProposalProps,
      'id' | 'status' | 'discardReason' | 'issueId' | 'createdAt' | 'decidedAt'
    >,
  ): Proposal {
    const title = data.title.trim();
    if (!title) throw new DomainError('A proposal needs a title');
    if (!PROPOSAL_KINDS.includes(data.kind)) {
      throw new DomainError(`Unknown proposal kind: ${data.kind}`);
    }
    if (!PROPOSAL_SEVERITIES.includes(data.severity)) {
      throw new DomainError(`Unknown proposal severity: ${data.severity}`);
    }
    if (!PROPOSAL_EFFORTS.includes(data.effort)) {
      throw new DomainError(`Unknown proposal effort: ${data.effort}`);
    }
    return new Proposal({
      ...data,
      title: title.slice(0, MAX_TITLE),
      id: crypto.randomUUID(),
      status: 'proposed',
      discardReason: null,
      issueId: null,
      createdAt: new Date(),
      decidedAt: null,
    });
  }

  static reconstruct(props: ProposalProps): Proposal {
    return new Proposal(props);
  }

  get id() {
    return this.props.id;
  }
  get runId() {
    return this.props.runId;
  }
  get source() {
    return this.props.source;
  }
  get agentName() {
    return this.props.agentName;
  }
  get repo() {
    return this.props.repo;
  }
  get kind() {
    return this.props.kind;
  }
  get severity() {
    return this.props.severity;
  }
  get effort() {
    return this.props.effort;
  }
  get title() {
    return this.props.title;
  }
  get description() {
    return this.props.description;
  }
  get file() {
    return this.props.file;
  }
  get line() {
    return this.props.line;
  }
  get commit() {
    return this.props.commit;
  }
  get evidence() {
    return this.props.evidence;
  }
  get verify() {
    return this.props.verify;
  }
  get fingerprint() {
    return this.props.fingerprint;
  }
  get status() {
    return this.props.status;
  }
  get discardReason() {
    return this.props.discardReason;
  }
  get issueId() {
    return this.props.issueId;
  }
  get createdAt() {
    return this.props.createdAt;
  }
  get decidedAt() {
    return this.props.decidedAt;
  }

  /** La tarea que se creó con ella. */
  accept(issueId: string): void {
    this.assertProposed();
    this.props.status = 'accepted';
    this.props.issueId = issueId;
    this.props.decidedAt = new Date();
  }

  /** No se hará. El motivo es obligatorio: es lo que el auditor lee para no volver a proponerla. */
  discard(reason: string): void {
    this.assertProposed();
    const clean = reason.trim();
    if (!clean) throw new DomainError('Say why the proposal is discarded');
    this.props.status = 'discarded';
    this.props.discardReason = clean.slice(0, MAX_REASON);
    this.props.decidedAt = new Date();
  }

  private assertProposed(): void {
    if (this.props.status !== 'proposed') {
      throw DomainError.conflict(
        `The proposal was already ${this.props.status}`,
      );
    }
  }
}
