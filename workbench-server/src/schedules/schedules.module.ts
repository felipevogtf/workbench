import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProposalsModule } from '@proposals/proposals.module';
import { SchedulesService } from './application/schedules.service';
import { RUNS_GATEWAY_PORT } from './domain/ports/gateways.port';
import {
  SCHEDULE_REPOSITORY_PORT,
  SCHEDULER_SETTINGS_PORT,
} from './domain/ports/schedule-repository.port';
import { RunsGatewayAdapter } from './infrastructure/adapters/runs-gateway.adapter';
import { SchedulesController } from './infrastructure/http/schedules.controller';
import { ScheduleOrmEntity } from './infrastructure/persistence/schedule.orm-entity';
import { SchedulerSettingsOrmEntity } from './infrastructure/persistence/scheduler-settings.orm-entity';
import {
  TypeOrmScheduleRepository,
  TypeOrmSchedulerSettings,
} from './infrastructure/repositories/typeorm-schedule.repository';
import { SchedulesScheduler } from './infrastructure/scheduling/schedules.scheduler';

/** El programador: horarios de los agentes nube (auditor e ideas), con un freno general. */
@Module({
  imports: [
    TypeOrmModule.forFeature([ScheduleOrmEntity, SchedulerSettingsOrmEntity]),
    ProposalsModule,
  ],
  controllers: [SchedulesController],
  providers: [
    SchedulesService,
    SchedulesScheduler,
    { provide: SCHEDULE_REPOSITORY_PORT, useClass: TypeOrmScheduleRepository },
    { provide: SCHEDULER_SETTINGS_PORT, useClass: TypeOrmSchedulerSettings },
    { provide: RUNS_GATEWAY_PORT, useClass: RunsGatewayAdapter },
  ],
})
export class SchedulesModule {}
