import { Proposal } from '../entities/proposal.entity';
import { ProposalStatus } from '../entities/proposal.props';

export interface ProposalFilter {
  status?: ProposalStatus;
  repo?: string;
}

export interface ProposalRepositoryPort {
  /** Las más nuevas primero. */
  find(filter: ProposalFilter, limit?: number): Promise<Proposal[]>;
  findById(id: string): Promise<Proposal | null>;
  /** Las huellas que ya existen de este repositorio, sea cual sea su estado. */
  fingerprintsOf(repo: string): Promise<Set<string>>;
  save(proposal: Proposal): Promise<void>;
}

export const PROPOSAL_REPOSITORY_PORT = Symbol('PROPOSAL_REPOSITORY_PORT');
