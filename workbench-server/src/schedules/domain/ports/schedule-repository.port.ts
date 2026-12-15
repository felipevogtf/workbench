import { Schedule } from '../entities/schedule.entity';

export interface ScheduleRepositoryPort {
  findAll(): Promise<Schedule[]>;
  findById(id: string): Promise<Schedule | null>;
  save(schedule: Schedule): Promise<void>;
  delete(id: string): Promise<void>;
}

export const SCHEDULE_REPOSITORY_PORT = Symbol('SCHEDULE_REPOSITORY_PORT');

/** El freno general: «Pausar todo» detiene todos los horarios sin tocar cada uno. */
export interface SchedulerSettingsPort {
  isPaused(): Promise<boolean>;
  setPaused(paused: boolean): Promise<void>;
}

export const SCHEDULER_SETTINGS_PORT = Symbol('SCHEDULER_SETTINGS_PORT');
