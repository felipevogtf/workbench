import { Injectable } from '@nestjs/common';
import { TimeEntriesService } from '@time-tracking/application/time-entries.service';
import { TimeEntriesGatewayPort } from '@issue-transfer/domain/ports/gateways.port';

/** Único punto del traspaso que conoce al módulo time-tracking. */
@Injectable()
export class TimeEntriesGatewayAdapter implements TimeEntriesGatewayPort {
  constructor(private readonly timeEntries: TimeEntriesService) {}

  moveEntries(fromIssueId: string, toIssueId: string): Promise<number> {
    return this.timeEntries.moveEntries(fromIssueId, toIssueId);
  }
}
