import {
  Schedule,
  ScheduleTarget,
} from '@schedules/domain/entities/schedule.entity';
import { RunsGatewayPort } from '@schedules/domain/ports/gateways.port';
import {
  ScheduleRepositoryPort,
  SchedulerSettingsPort,
} from '@schedules/domain/ports/schedule-repository.port';

export class InMemorySchedules implements ScheduleRepositoryPort {
  readonly items = new Map<string, Schedule>();
  saves = 0;

  findAll(): Promise<Schedule[]> {
    return Promise.resolve([...this.items.values()]);
  }
  findById(id: string): Promise<Schedule | null> {
    return Promise.resolve(this.items.get(id) ?? null);
  }
  save(schedule: Schedule): Promise<void> {
    this.saves++;
    this.items.set(schedule.id, schedule);
    return Promise.resolve();
  }
  delete(id: string): Promise<void> {
    this.items.delete(id);
    return Promise.resolve();
  }
}

export class InMemorySettings implements SchedulerSettingsPort {
  paused = false;
  isPaused(): Promise<boolean> {
    return Promise.resolve(this.paused);
  }
  setPaused(paused: boolean): Promise<void> {
    this.paused = paused;
    return Promise.resolve();
  }
}

/** Anota cada corrida lanzada; falla en los repositorios de `failing`. */
export class FakeRuns implements RunsGatewayPort {
  readonly launched: { target: ScheduleTarget; repo: string }[] = [];
  readonly failing = new Map<string, string>();

  launch(target: ScheduleTarget, repo: string): Promise<void> {
    const error = this.failing.get(repo);
    if (error) return Promise.reject(new Error(error));
    this.launched.push({ target, repo });
    return Promise.resolve();
  }
}
