import { Inject, Injectable, Logger } from '@nestjs/common';
import { DomainError } from '@core/domain/domain.error';
import {
  Schedule,
  type ScheduleInput,
} from '@schedules/domain/entities/schedule.entity';
import {
  RUNS_GATEWAY_PORT,
  type RunsGatewayPort,
} from '@schedules/domain/ports/gateways.port';
import {
  SCHEDULE_REPOSITORY_PORT,
  SCHEDULER_SETTINGS_PORT,
  type ScheduleRepositoryPort,
  type SchedulerSettingsPort,
} from '@schedules/domain/ports/schedule-repository.port';

/**
 * El programador: los horarios de los agentes nube y el freno general. Un cron por minuto llama a `tick`, que lanza lo que toca;
 * las corridas mismas (y su historial con costo y resultado) son del módulo de cada agente.
 */
@Injectable()
export class SchedulesService {
  private readonly logger = new Logger(SchedulesService.name);
  /** Un minuto no empieza mientras el anterior sigue lanzando. */
  private ticking = false;

  constructor(
    @Inject(SCHEDULE_REPOSITORY_PORT)
    private readonly schedules: ScheduleRepositoryPort,
    @Inject(SCHEDULER_SETTINGS_PORT)
    private readonly settings: SchedulerSettingsPort,
    @Inject(RUNS_GATEWAY_PORT)
    private readonly runs: RunsGatewayPort,
  ) {}

  list(): Promise<Schedule[]> {
    return this.schedules.findAll();
  }

  async create(input: ScheduleInput, now = new Date()): Promise<Schedule> {
    const schedule = Schedule.create(input, now);
    await this.schedules.save(schedule);
    return schedule;
  }

  async update(
    id: string,
    input: ScheduleInput,
    now = new Date(),
  ): Promise<Schedule> {
    const schedule = await this.get(id);
    schedule.update(input, now);
    await this.schedules.save(schedule);
    return schedule;
  }

  async remove(id: string): Promise<void> {
    await this.get(id);
    await this.schedules.delete(id);
  }

  /** «Ejecutar ahora»: corre aunque esté pausado, y no mueve la próxima corrida. */
  async runNow(id: string, now = new Date()): Promise<Schedule> {
    const schedule = await this.get(id);
    schedule.ranNow(now);
    schedule.record(await this.launch(schedule));
    await this.schedules.save(schedule);
    return schedule;
  }

  isPaused(): Promise<boolean> {
    return this.settings.isPaused();
  }

  /** «Pausar todo» y «Reanudar»: cada horario conserva si estaba activo. */
  async setPaused(paused: boolean): Promise<void> {
    await this.settings.setPaused(paused);
  }

  /**
   * Lanza los horarios a los que les tocó. Cada uno se marca como lanzado antes de lanzar, así un error o un reinicio a mitad no lo
   * repite; si estaba atrasado (el servidor estuvo apagado), corre una sola vez.
   */
  async tick(now = new Date()): Promise<number> {
    if (this.ticking) return 0;
    this.ticking = true;
    try {
      if (await this.settings.isPaused()) return 0;
      const due = (await this.schedules.findAll()).filter((schedule) =>
        schedule.isDue(now),
      );
      for (const schedule of due) {
        schedule.started(now);
        await this.schedules.save(schedule);
        schedule.record(await this.launch(schedule));
        await this.schedules.save(schedule);
      }
      return due.length;
    } finally {
      this.ticking = false;
    }
  }

  /** Lanza la corrida en cada proyecto; un proyecto que falla no impide los demás. Devuelve el resumen para el usuario. */
  private async launch(schedule: Schedule): Promise<string> {
    const lines: string[] = [];
    for (const repo of schedule.repos) {
      try {
        await this.runs.launch(schedule.target, repo);
        lines.push(`${repo}: lanzada`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `The ${schedule.target} schedule could not run on ${repo}: ${message}`,
        );
        lines.push(`${repo}: ${message}`);
      }
    }
    return lines.join('\n');
  }

  private async get(id: string): Promise<Schedule> {
    const schedule = await this.schedules.findById(id);
    if (!schedule) throw DomainError.notFound(`Schedule ${id} not found`);
    return schedule;
  }
}
