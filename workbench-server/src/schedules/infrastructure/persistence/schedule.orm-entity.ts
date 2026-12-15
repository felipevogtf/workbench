import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('schedules')
export class ScheduleOrmEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'varchar' })
  target!: string;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  repos!: string[];

  @Column({ type: 'jsonb', default: () => "'[]'" })
  days!: number[];

  @Column({ type: 'varchar' })
  time!: string;

  @Column({ type: 'varchar' })
  timezone!: string;

  @Column({ type: 'boolean', default: false })
  first_week_only!: boolean;

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @Column({ type: 'timestamp', nullable: true })
  last_run_at!: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  next_run_at!: Date | null;

  @Column({ type: 'text', nullable: true })
  last_result!: string | null;

  @Column({ type: 'timestamp' })
  created_at!: Date;
}
