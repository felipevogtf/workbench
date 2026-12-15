import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ProposalRunsService } from '@proposals/application/proposal-runs.service';
import { ProposalsService } from '@proposals/application/proposals.service';
import { AuditRun } from '@proposals/domain/entities/audit-run.entity';
import { Proposal } from '@proposals/domain/entities/proposal.entity';
import {
  AcceptProposalDto,
  AuditRunResponseDto,
  DiscardProposalDto,
  ListAuditsQueryDto,
  ListProposalsQueryDto,
  ProposalResponseDto,
  StartAuditDto,
} from '@proposals/dto/proposal.dto';

@Controller()
export class ProposalsController {
  constructor(
    private readonly proposals: ProposalsService,
    private readonly runs: ProposalRunsService,
  ) {}

  @Get('proposals')
  async list(
    @Query() query: ListProposalsQueryDto,
  ): Promise<ProposalResponseDto[]> {
    const proposals = await this.proposals.list({
      status: query.status,
      repo: query.repo,
    });
    return proposals.map((proposal) => toProposalDto(proposal));
  }

  @Post('proposals/:id/accept')
  async accept(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AcceptProposalDto,
  ): Promise<ProposalResponseDto> {
    return toProposalDto(await this.proposals.accept(id, dto.taskProjectId));
  }

  @Post('proposals/:id/discard')
  async discard(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DiscardProposalDto,
  ): Promise<ProposalResponseDto> {
    return toProposalDto(await this.proposals.discard(id, dto.reason));
  }

  @Get('audits')
  async audits(
    @Query() query: ListAuditsQueryDto,
  ): Promise<AuditRunResponseDto[]> {
    const runs = await this.runs.recent(query.repo ?? null);
    return runs.map((run) => toAuditDto(run));
  }

  /** Empieza una corrida del auditor o del de ideas y responde enseguida: tarda minutos y la app la sigue con `GET audits`. */
  @Post('audits')
  @HttpCode(202)
  async start(@Body() dto: StartAuditDto): Promise<AuditRunResponseDto> {
    return toAuditDto(await this.runs.start(dto.repo, dto.agent ?? 'auditor'));
  }
}

function toProposalDto(proposal: Proposal): ProposalResponseDto {
  return {
    id: proposal.id,
    runId: proposal.runId,
    source: proposal.source,
    agentName: proposal.agentName,
    repo: proposal.repo,
    kind: proposal.kind,
    severity: proposal.severity,
    effort: proposal.effort,
    title: proposal.title,
    description: proposal.description,
    file: proposal.file,
    line: proposal.line,
    commit: proposal.commit,
    evidence: proposal.evidence,
    verify: proposal.verify,
    status: proposal.status,
    discardReason: proposal.discardReason,
    issueId: proposal.issueId,
    createdAt: proposal.createdAt,
    decidedAt: proposal.decidedAt,
  };
}

function toAuditDto(run: AuditRun): AuditRunResponseDto {
  return {
    id: run.id,
    repo: run.repo,
    agent: run.agent,
    trigger: run.trigger,
    status: run.status,
    area: run.area,
    fromCommit: run.fromCommit,
    commit: run.commit,
    found: run.found,
    kept: run.kept,
    created: run.created,
    costUsd: run.costUsd,
    agentName: run.agentName,
    error: run.error,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
  };
}
