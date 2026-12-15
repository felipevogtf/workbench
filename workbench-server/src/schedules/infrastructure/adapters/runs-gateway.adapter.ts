import { Injectable } from '@nestjs/common';
import { ProposalRunsService } from '@proposals/application/proposal-runs.service';
import { ScheduleTarget } from '@schedules/domain/entities/schedule.entity';
import { RunsGatewayPort } from '@schedules/domain/ports/gateways.port';

/** Único punto del programador que conoce el módulo proposals (el auditor y el de ideas). */
@Injectable()
export class RunsGatewayAdapter implements RunsGatewayPort {
  constructor(private readonly runs: ProposalRunsService) {}

  async launch(target: ScheduleTarget, repo: string): Promise<void> {
    await this.runs.start(repo, target, 'schedule');
  }
}
