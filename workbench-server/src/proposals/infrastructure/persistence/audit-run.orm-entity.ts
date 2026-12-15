import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity('audit_runs')
@Index('IDX_audit_runs_repo_started', ['repo', 'started_at'])
export class AuditRunOrmEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'varchar' })
  repo!: string;

  @Column({ type: 'varchar', default: 'auditor' })
  agent!: string;

  @Column({ type: 'varchar', default: 'manual' })
  trigger!: string;

  @Column({ type: 'varchar' })
  status!: string;

  @Column({ type: 'varchar', nullable: true })
  area!: string | null;

  @Column({ type: 'varchar', nullable: true })
  from_commit!: string | null;

  @Column({ type: 'varchar', nullable: true })
  commit!: string | null;

  @Column({ type: 'integer', default: 0 })
  found!: number;

  @Column({ type: 'integer', default: 0 })
  kept!: number;

  @Column({ type: 'integer', default: 0 })
  created!: number;

  @Column({ type: 'double precision', default: 0 })
  cost_usd!: number;

  @Column({ type: 'varchar', nullable: true })
  agent_name!: string | null;

  @Column({ type: 'text', nullable: true })
  error!: string | null;

  @Column({ type: 'timestamp' })
  started_at!: Date;

  @Column({ type: 'timestamp', nullable: true })
  finished_at!: Date | null;
}
