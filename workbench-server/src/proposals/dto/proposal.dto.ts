import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { PROPOSAL_STATUSES } from '@proposals/domain/entities/proposal.props';

export class ListProposalsQueryDto {
  @IsOptional()
  @IsIn(PROPOSAL_STATUSES)
  status?: (typeof PROPOSAL_STATUSES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  repo?: string;
}

export class AcceptProposalDto {
  /** El proyecto de tareas donde queda la tarea. */
  @IsUUID()
  taskProjectId!: string;
}

export class DiscardProposalDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

export class StartAuditDto {
  /** `organización/repo` de un proyecto. */
  @IsString()
  @Matches(/^[\w.-]+\/[\w.-]+$/)
  repo!: string;
}

export class ListAuditsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  repo?: string;
}

export interface ProposalResponseDto {
  id: string;
  runId: string | null;
  agentName: string;
  repo: string;
  kind: string;
  severity: string;
  effort: string;
  title: string;
  description: string;
  file: string | null;
  line: number | null;
  commit: string | null;
  evidence: string;
  verify: string;
  status: string;
  discardReason: string | null;
  issueId: string | null;
  createdAt: Date;
  decidedAt: Date | null;
}

export interface AuditRunResponseDto {
  id: string;
  repo: string;
  status: string;
  area: string | null;
  fromCommit: string | null;
  commit: string | null;
  found: number;
  kept: number;
  created: number;
  agentName: string | null;
  error: string | null;
  startedAt: Date;
  finishedAt: Date | null;
}
