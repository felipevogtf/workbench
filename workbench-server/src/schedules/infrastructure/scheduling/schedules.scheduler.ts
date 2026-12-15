import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { SchedulesService } from '@schedules/application/schedules.service';

/** Un solo cron por minuto que mira la tabla de horarios: más simple que uno por fila y sobrevive a un reinicio. */
@Injectable()
export class SchedulesScheduler {
  private readonly logger = new Logger(SchedulesScheduler.name);

  constructor(private readonly schedules: SchedulesService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<void> {
    try {
      const launched = await this.schedules.tick();
      if (launched > 0) this.logger.log(`${launched} schedule(s) launched`);
    } catch (error) {
      this.logger.error(
        `The scheduler failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
