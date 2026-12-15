import { Column, Entity, PrimaryColumn } from 'typeorm';

/** Una sola fila (`id` = 1): el freno general del programador. */
@Entity('scheduler_settings')
export class SchedulerSettingsOrmEntity {
  @PrimaryColumn('smallint')
  id!: number;

  @Column({ type: 'boolean', default: false })
  paused!: boolean;
}
