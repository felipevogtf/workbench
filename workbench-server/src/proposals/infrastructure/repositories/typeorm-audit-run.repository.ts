import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, Repository } from 'typeorm';
import {
  AuditRun,
  AuditRunStatus,
  AuditRunTrigger,
} from '@proposals/domain/entities/audit-run.entity';
import { ProposalSource } from '@proposals/domain/entities/proposal.props';
import {
  AuditRunFilter,
  AuditRunRepositoryPort,
} from '@proposals/domain/ports/audit-run-repository.port';
import { AuditRunOrmEntity } from '@proposals/infrastructure/persistence/audit-run.orm-entity';

@Injectable()
export class TypeOrmAuditRunRepository implements AuditRunRepositoryPort {
  constructor(
    @InjectRepository(AuditRunOrmEntity)
    private readonly repository: Repository<AuditRunOrmEntity>,
  ) {}

  async findRecent(filter: AuditRunFilter, limit: number): Promise<AuditRun[]> {
    const where: FindOptionsWhere<AuditRunOrmEntity> = {};
    if (filter.repo) where.repo = filter.repo;
    if (filter.agent) where.agent = filter.agent;
    const rows = await this.repository.find({
      where,
      order: { started_at: 'DESC' },
      take: limit,
    });
    return rows.map((row) => this.toDomain(row));
  }

  async findRunning(
    repo: string,
    agent: ProposalSource,
  ): Promise<AuditRun | null> {
    const row = await this.repository.findOne({
      where: { repo, agent, status: 'running' },
    });
    return row ? this.toDomain(row) : null;
  }

  async findAllRunning(): Promise<AuditRun[]> {
    const rows = await this.repository.find({ where: { status: 'running' } });
    return rows.map((row) => this.toDomain(row));
  }

  async save(run: AuditRun): Promise<void> {
    await this.repository.save({
      id: run.id,
      repo: run.repo,
      agent: run.agent,
      trigger: run.trigger,
      status: run.status,
      area: run.area,
      from_commit: run.fromCommit,
      commit: run.commit,
      found: run.found,
      kept: run.kept,
      created: run.created,
      cost_usd: run.costUsd,
      agent_name: run.agentName,
      error: run.error,
      started_at: run.startedAt,
      finished_at: run.finishedAt,
    });
  }

  private toDomain(row: AuditRunOrmEntity): AuditRun {
    return AuditRun.reconstruct({
      id: row.id,
      repo: row.repo,
      agent: row.agent as ProposalSource,
      trigger: row.trigger as AuditRunTrigger,
      status: row.status as AuditRunStatus,
      area: row.area,
      fromCommit: row.from_commit,
      commit: row.commit,
      found: row.found,
      kept: row.kept,
      created: row.created,
      costUsd: Number(row.cost_usd),
      agentName: row.agent_name,
      error: row.error,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    });
  }
}
