import { DomainError } from '@core/domain/domain.error';
import {
  PlanChatMessage,
  PlanKind,
  PlanProps,
  PlanRepoInfo,
  PlanStatus,
} from './plan.props';

export class Plan {
  private constructor(private props: PlanProps) {}

  static create(data: {
    issueId: string;
    agentId?: string;
    model?: string;
    conversation?: PlanChatMessage[];
    basedOnPlanId?: string | null;
  }): Plan {
    const now = new Date();
    return new Plan({
      id: crypto.randomUUID(),
      issueId: data.issueId,
      kind: 'planned',
      status: 'pending',
      content: null,
      requestedAgentId: data.agentId?.trim() || null,
      requestedModel: data.model?.trim() || null,
      agentId: null,
      agentName: null,
      model: null,
      repos: [],
      conversation: data.conversation?.length ? data.conversation : null,
      basedOnPlanId: data.basedOnPlanId ?? null,
      error: null,
      queuedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  }

  /** El encargo del usuario, listo para ejecutarse sin pasar por el planificador. */
  static direct(data: { issueId: string; content: string }): Plan {
    const content = data.content.trim();
    if (!content) throw new DomainError('A direct request cannot be empty');
    const plan = Plan.create({ issueId: data.issueId });
    plan.props.kind = 'direct';
    plan.props.status = 'ready';
    plan.props.content = content;
    return plan;
  }

  static reconstruct(props: PlanProps): Plan {
    return new Plan(props);
  }

  /** Lo toma un worker. */
  markGenerating(): void {
    if (this.props.status !== 'pending') {
      throw new DomainError(
        `A plan in status ${this.props.status} cannot start generating`,
        'conflict',
      );
    }
    this.props.status = 'generating';
    this.touch();
  }

  complete(result: {
    content: string;
    agentId: string;
    agentName: string;
    model: string;
    repos: PlanRepoInfo[];
  }): void {
    if (!result.content.trim()) {
      throw new DomainError('A plan cannot be empty');
    }
    this.props.status = 'ready';
    this.props.content = result.content;
    this.props.agentId = result.agentId;
    this.props.agentName = result.agentName;
    this.props.model = result.model;
    this.props.repos = result.repos;
    this.props.error = null;
    this.touch();
  }

  fail(message: string, repos: PlanRepoInfo[] = this.props.repos): void {
    this.props.status = 'failed';
    this.props.error = message.slice(0, 2000);
    this.props.repos = repos;
    this.touch();
  }

  /** En cola o generándose: no se puede borrar ni pedir otro para la misma tarea. */
  get isActive(): boolean {
    return (
      this.props.status === 'pending' || this.props.status === 'generating'
    );
  }

  private touch(): void {
    this.props.updatedAt = new Date();
  }

  get id(): string {
    return this.props.id;
  }
  get issueId(): string {
    return this.props.issueId;
  }
  get kind(): PlanKind {
    return this.props.kind;
  }
  get status(): PlanStatus {
    return this.props.status;
  }
  get content(): string | null {
    return this.props.content;
  }
  get requestedAgentId(): string | null {
    return this.props.requestedAgentId;
  }
  get requestedModel(): string | null {
    return this.props.requestedModel;
  }
  get agentId(): string | null {
    return this.props.agentId;
  }
  get agentName(): string | null {
    return this.props.agentName;
  }
  get model(): string | null {
    return this.props.model;
  }
  get repos(): PlanRepoInfo[] {
    return [...this.props.repos];
  }
  get conversation(): PlanChatMessage[] | null {
    return this.props.conversation ? [...this.props.conversation] : null;
  }
  get basedOnPlanId(): string | null {
    return this.props.basedOnPlanId;
  }
  get error(): string | null {
    return this.props.error;
  }
  get queuedAt(): Date {
    return this.props.queuedAt;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get updatedAt(): Date {
    return this.props.updatedAt;
  }
}
