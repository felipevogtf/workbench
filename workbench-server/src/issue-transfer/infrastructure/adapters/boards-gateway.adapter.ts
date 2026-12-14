import { Injectable } from '@nestjs/common';
import { BoardIssueService } from '@kanban/application/board-issue.service';
import { BoardsGatewayPort } from '@issue-transfer/domain/ports/gateways.port';

/** Único punto del traspaso que conoce al módulo kanban. */
@Injectable()
export class BoardsGatewayAdapter implements BoardsGatewayPort {
  constructor(private readonly boards: BoardIssueService) {}

  reassignIssue(fromIssueId: string, toIssueId: string): Promise<void> {
    return this.boards.reassignIssue(fromIssueId, toIssueId);
  }
}
