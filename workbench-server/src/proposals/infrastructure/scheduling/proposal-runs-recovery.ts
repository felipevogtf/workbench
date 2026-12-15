import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ProposalRunsService } from '@proposals/application/proposal-runs.service';

/** Al arrancar: las corridas que un reinicio cortó quedan como fallidas, para poder lanzar otra. */
@Injectable()
export class ProposalRunsRecovery implements OnApplicationBootstrap {
  private readonly logger = new Logger(ProposalRunsRecovery.name);

  constructor(private readonly runs: ProposalRunsService) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const interrupted = await this.runs.recoverInterrupted();
      if (interrupted > 0) {
        this.logger.warn(`${interrupted} interrupted run(s) marked failed`);
      }
    } catch (error) {
      this.logger.error(
        `Could not recover the runs: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
