import { Injectable } from '@nestjs/common';
import { TasksFacade } from '@tasks/application/tasks-facade.service';
import {
  TasksGatewayPort,
  TransferableIssue,
} from '@issue-transfer/domain/ports/gateways.port';

/** Único punto del traspaso que conoce al módulo tasks. */
@Injectable()
export class TasksGatewayAdapter implements TasksGatewayPort {
  constructor(private readonly tasks: TasksFacade) {}

  async findIssue(id: string): Promise<TransferableIssue | null> {
    const issue = await this.tasks.findIssue(id);
    return issue && { isLocal: issue.isLocal, stateId: issue.stateId };
  }

  setIssueState(issueId: string, stateId: string): Promise<void> {
    return this.tasks.setIssueState(issueId, stateId);
  }

  deleteIssue(issueId: string): Promise<void> {
    return this.tasks.deleteIssue(issueId);
  }
}
