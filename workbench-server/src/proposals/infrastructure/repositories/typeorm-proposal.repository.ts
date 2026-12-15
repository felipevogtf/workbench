import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, Repository } from 'typeorm';
import { Proposal } from '@proposals/domain/entities/proposal.entity';
import {
  ProposalEffort,
  ProposalKind,
  ProposalSeverity,
  ProposalSource,
  ProposalStatus,
} from '@proposals/domain/entities/proposal.props';
import {
  ProposalFilter,
  ProposalRepositoryPort,
} from '@proposals/domain/ports/proposal-repository.port';
import { ProposalOrmEntity } from '@proposals/infrastructure/persistence/proposal.orm-entity';

@Injectable()
export class TypeOrmProposalRepository implements ProposalRepositoryPort {
  constructor(
    @InjectRepository(ProposalOrmEntity)
    private readonly repository: Repository<ProposalOrmEntity>,
  ) {}

  async find(filter: ProposalFilter, limit = 200): Promise<Proposal[]> {
    const where: FindOptionsWhere<ProposalOrmEntity> = {};
    if (filter.status) where.status = filter.status;
    if (filter.repo) where.repo = filter.repo;
    const rows = await this.repository.find({
      where,
      order: { created_at: 'DESC' },
      take: limit,
    });
    return rows.map((row) => this.toDomain(row));
  }

  async findById(id: string): Promise<Proposal | null> {
    const row = await this.repository.findOne({ where: { id } });
    return row ? this.toDomain(row) : null;
  }

  async fingerprintsOf(repo: string): Promise<Set<string>> {
    const rows = await this.repository.find({
      where: { repo },
      select: { fingerprint: true },
    });
    return new Set(rows.map((row) => row.fingerprint));
  }

  async save(proposal: Proposal): Promise<void> {
    await this.repository.save({
      id: proposal.id,
      run_id: proposal.runId,
      source: proposal.source,
      agent_name: proposal.agentName,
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
      fingerprint: proposal.fingerprint,
      status: proposal.status,
      discard_reason: proposal.discardReason,
      issue_id: proposal.issueId,
      created_at: proposal.createdAt,
      decided_at: proposal.decidedAt,
    });
  }

  private toDomain(row: ProposalOrmEntity): Proposal {
    return Proposal.reconstruct({
      id: row.id,
      runId: row.run_id,
      source: row.source as ProposalSource,
      agentName: row.agent_name,
      repo: row.repo,
      kind: row.kind as ProposalKind,
      severity: row.severity as ProposalSeverity,
      effort: row.effort as ProposalEffort,
      title: row.title,
      description: row.description,
      file: row.file,
      line: row.line,
      commit: row.commit,
      evidence: row.evidence,
      verify: row.verify,
      fingerprint: row.fingerprint,
      status: row.status as ProposalStatus,
      discardReason: row.discard_reason,
      issueId: row.issue_id,
      createdAt: row.created_at,
      decidedAt: row.decided_at,
    });
  }
}
