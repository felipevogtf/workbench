import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity('proposals')
@Index('IDX_proposals_repo_status', ['repo', 'status'])
export class ProposalOrmEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', nullable: true })
  run_id!: string | null;

  @Column({ type: 'varchar', default: 'auditor' })
  source!: string;

  @Column({ type: 'varchar' })
  agent_name!: string;

  @Column({ type: 'varchar' })
  repo!: string;

  @Column({ type: 'varchar' })
  kind!: string;

  @Column({ type: 'varchar' })
  severity!: string;

  @Column({ type: 'varchar' })
  effort!: string;

  @Column({ type: 'varchar' })
  title!: string;

  @Column({ type: 'text', default: '' })
  description!: string;

  @Column({ type: 'varchar', nullable: true })
  file!: string | null;

  @Column({ type: 'integer', nullable: true })
  line!: number | null;

  @Column({ type: 'varchar', nullable: true })
  commit!: string | null;

  @Column({ type: 'text', default: '' })
  evidence!: string;

  @Column({ type: 'text', default: '' })
  verify!: string;

  @Column({ type: 'varchar' })
  fingerprint!: string;

  @Column({ type: 'varchar' })
  status!: string;

  @Column({ type: 'text', nullable: true })
  discard_reason!: string | null;

  @Column({ type: 'uuid', nullable: true })
  issue_id!: string | null;

  @Column({ type: 'timestamp' })
  created_at!: Date;

  @Column({ type: 'timestamp', nullable: true })
  decided_at!: Date | null;
}
