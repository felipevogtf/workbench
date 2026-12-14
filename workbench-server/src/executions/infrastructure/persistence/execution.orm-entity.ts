import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  ExecutionExtraRepo,
  ExecutionIntake,
  ExecutionRepo,
  ExecutionTicket,
  FinalReview,
  StageRun,
  TicketHistory,
} from '@executions/domain/entities/execution.props';

@Entity('executions')
export class ExecutionOrmEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ type: 'uuid' })
  issue_id!: string;

  @Column({ type: 'uuid' })
  plan_id!: string;

  @Column({ type: 'jsonb' })
  repo!: ExecutionRepo;

  @Column({ type: 'varchar' })
  branch!: string;

  @Column({ type: 'varchar', nullable: true })
  base_branch!: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  extra_repos!: ExecutionExtraRepo[];

  @Column({ type: 'varchar' })
  status!: string;

  @Column({ type: 'jsonb' })
  stages!: StageRun[];

  @Column({ type: 'jsonb', default: () => "'[]'" })
  tickets!: ExecutionTicket[];

  @Column({ type: 'varchar', nullable: true })
  pull_request_url!: string | null;

  @Column({ type: 'boolean', default: true })
  open_pull_request!: boolean;

  @Column({ type: 'text', nullable: true })
  error!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  final_review!: FinalReview | null;

  /** Lo que Lucy preguntó antes de crear los tickets; `null` si la ejecución sigue un plan. */
  @Column({ type: 'jsonb', nullable: true })
  intake!: ExecutionIntake | null;

  /** Los cambios a los tickets del borrador y los tickets eliminados. */
  @Column({ type: 'jsonb', nullable: true })
  ticket_history!: TicketHistory | null;

  @CreateDateColumn()
  created_at!: Date;

  @UpdateDateColumn()
  updated_at!: Date;

  @Column({ type: 'timestamp', nullable: true })
  finished_at!: Date | null;
}
