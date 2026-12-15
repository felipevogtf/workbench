import { Injectable, inject, signal } from '@angular/core';
import { Observable, firstValueFrom } from 'rxjs';
import { errorMessage } from '@core/api/api-error';
import { ResourceStore } from '@shared/util/resource-store';
import { Toast } from '@shared/ui/toast/toast';
import { Schedule, ScheduleInput } from '../models/schedule';
import { SchedulesApi } from './schedules.api';

/** Los horarios de los agentes nube y el freno general («Pausar todo»). */
@Injectable({ providedIn: 'root' })
export class SchedulesStore extends ResourceStore<Schedule> {
  private readonly api = inject(SchedulesApi);
  private readonly toast = inject(Toast);
  private readonly pausedState = signal(false);
  private readonly busyState = signal<string | null>(null);

  readonly schedules = this.items.asReadonly();
  readonly paused = this.pausedState.asReadonly();
  /** El horario (o `settings`) con una acción en curso. */
  readonly busy = this.busyState.asReadonly();

  protected fetchAll(): Observable<Schedule[]> {
    return this.api.list();
  }

  async loadSettings(): Promise<void> {
    try {
      this.pausedState.set((await firstValueFrom(this.api.settings())).paused);
    } catch (error) {
      this.toast.error(errorMessage(error));
    }
  }

  /** Si falla lanza el error, para que el diálogo lo muestre y siga abierto. */
  async save(input: ScheduleInput, existing: Schedule | null): Promise<Schedule> {
    const saved = await firstValueFrom(
      existing ? this.api.update(existing.id, input) : this.api.create(input),
    );
    if (existing) this.replace(saved);
    else this.add(saved);
    return saved;
  }

  async toggle(schedule: Schedule): Promise<void> {
    await this.act(schedule.id, async () => {
      this.replace(
        await firstValueFrom(
          this.api.update(schedule.id, { ...inputOf(schedule), active: !schedule.active }),
        ),
      );
    });
  }

  async runNow(schedule: Schedule): Promise<void> {
    await this.act(schedule.id, async () => {
      const updated = await firstValueFrom(this.api.run(schedule.id));
      this.replace(updated);
      this.toast.success('Lanzado. Su resultado aparece en el historial en unos minutos.');
    });
  }

  async remove(schedule: Schedule): Promise<void> {
    await this.act(schedule.id, async () => {
      await firstValueFrom(this.api.remove(schedule.id));
      this.drop(schedule.id);
    });
  }

  async setPaused(paused: boolean): Promise<void> {
    await this.act('settings', async () => {
      this.pausedState.set((await firstValueFrom(this.api.setPaused(paused))).paused);
    });
  }

  private async act(key: string, action: () => Promise<void>): Promise<void> {
    this.busyState.set(key);
    try {
      await action();
    } catch (error) {
      this.toast.error(errorMessage(error));
    } finally {
      this.busyState.set(null);
    }
  }
}

export function inputOf(schedule: Schedule): ScheduleInput {
  return {
    target: schedule.target,
    repos: schedule.repos,
    days: schedule.days,
    time: schedule.time,
    timezone: schedule.timezone,
    firstWeekOnly: schedule.firstWeekOnly,
    active: schedule.active,
  };
}
