import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '@core/domain/domain.error';
import { issueDescriptionOf } from '@proposals/domain/audit';
import { Proposal } from '@proposals/domain/entities/proposal.entity';
import {
  TASKS_GATEWAY_PORT,
  type TasksGatewayPort,
} from '@proposals/domain/ports/gateways.port';
import {
  type ProposalFilter,
  PROPOSAL_REPOSITORY_PORT,
  type ProposalRepositoryPort,
} from '@proposals/domain/ports/proposal-repository.port';

const MAX_LISTED = 200;

/** Lo que el usuario decide sobre las propuestas de los agentes: aceptarlas como tareas o descartarlas con su motivo. */
@Injectable()
export class ProposalsService {
  constructor(
    @Inject(PROPOSAL_REPOSITORY_PORT)
    private readonly proposals: ProposalRepositoryPort,
    @Inject(TASKS_GATEWAY_PORT)
    private readonly tasks: TasksGatewayPort,
  ) {}

  list(filter: ProposalFilter): Promise<Proposal[]> {
    return this.proposals.find(filter, MAX_LISTED);
  }

  /** La convierte en una tarea local del proyecto de tareas elegido, con el repositorio ya puesto. */
  async accept(id: string, taskProjectId: string): Promise<Proposal> {
    const proposal = await this.get(id);
    if (proposal.status !== 'proposed') {
      throw DomainError.conflict(`The proposal was already ${proposal.status}`);
    }
    const issueId = await this.tasks.createLocalIssue({
      name: proposal.title,
      description: issueDescriptionOf(proposal),
      taskProjectId,
      repo: proposal.repo,
    });
    proposal.accept(issueId);
    await this.proposals.save(proposal);
    return proposal;
  }

  async discard(id: string, reason: string): Promise<Proposal> {
    const proposal = await this.get(id);
    proposal.discard(reason);
    await this.proposals.save(proposal);
    return proposal;
  }

  private async get(id: string): Promise<Proposal> {
    const proposal = await this.proposals.findById(id);
    if (!proposal) throw DomainError.notFound(`Proposal ${id} not found`);
    return proposal;
  }
}
