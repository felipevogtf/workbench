import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { AuditorService } from '@proposals/application/auditor.service';

/** Al arrancar: las auditorías que un reinicio cortó quedan como fallidas, para poder lanzar otra. */
@Injectable()
export class AuditorRecovery implements OnApplicationBootstrap {
  private readonly logger = new Logger(AuditorRecovery.name);

  constructor(private readonly auditor: AuditorService) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const interrupted = await this.auditor.recoverInterrupted();
      if (interrupted > 0) {
        this.logger.warn(`${interrupted} interrupted audit(s) marked failed`);
      }
    } catch (error) {
      this.logger.error(
        `Could not recover the audits: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
