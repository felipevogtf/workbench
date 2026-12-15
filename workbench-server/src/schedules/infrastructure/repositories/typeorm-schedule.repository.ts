import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  Schedule,
  ScheduleTarget,
} from '@schedules/domain/entities/schedule.entity';
import {
  ScheduleRepositoryPort,
  SchedulerSettingsPort,
} from '@schedules/domain/ports/schedule-repository.port';
import { ScheduleOrmEntity } from '@schedules/infrastructure/persistence/schedule.orm-entity';
import { SchedulerSettingsOrmEntity } from '@schedules/infrastructure/persistence/scheduler-settings.orm-entity';

@Injectable()
export class TypeOrmScheduleRepository implements ScheduleRepositoryPort {
  constructor(
    @InjectRepository(ScheduleOrmEntity)
    private readonly repository: Repository<ScheduleOrmEntity>,
  ) {}

  async findAll(): Promise<Schedule[]> {
    const rows = await this.repository.find({ order: { created_at: 'ASC' } });
    return rows.map((row) => this.toDomain(row));
  }

  async findById(id: string): Promise<Schedule | null> {
    const row = await this.repository.findOne({ where: { id } });
    return row ? this.toDomain(row) : null;
  }

  async save(schedule: Schedule): Promise<void> {
    await this.repository.save({
      id: schedule.id,
      target: schedule.target,
      repos: [...schedule.repos],
      days: [...schedule.days],
      time: schedule.time,
      timezone: schedule.timezone,
      first_week_only: schedule.firstWeekOnly,
      active: schedule.active,
      last_run_at: schedule.lastRunAt,
      next_run_at: schedule.nextRunAt,
      last_result: schedule.lastResult,
      created_at: schedule.createdAt,
    });
  }

  async delete(id: string): Promise<void> {
    await this.repository.delete({ id });
  }

  private toDomain(row: ScheduleOrmEntity): Schedule {
    return Schedule.reconstruct({
      id: row.id,
      target: row.target as ScheduleTarget,
      repos: row.repos,
      days: row.days,
      time: row.time,
      timezone: row.timezone,
      firstWeekOnly: row.first_week_only,
      active: row.active,
      lastRunAt: row.last_run_at,
      nextRunAt: row.next_run_at,
      lastResult: row.last_result,
      createdAt: row.created_at,
    });
  }
}

const SETTINGS_ID = 1;

@Injectable()
export class TypeOrmSchedulerSettings implements SchedulerSettingsPort {
  constructor(
    @InjectRepository(SchedulerSettingsOrmEntity)
    private readonly repository: Repository<SchedulerSettingsOrmEntity>,
  ) {}

  async isPaused(): Promise<boolean> {
    const row = await this.repository.findOne({ where: { id: SETTINGS_ID } });
    return row?.paused ?? false;
  }

  async setPaused(paused: boolean): Promise<void> {
    await this.repository.save({ id: SETTINGS_ID, paused });
  }
}
