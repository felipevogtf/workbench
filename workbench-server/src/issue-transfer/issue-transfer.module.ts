import { Module } from '@nestjs/common';
import { KanbanModule } from '@kanban/kanban.module';
import { TasksModule } from '@tasks/tasks.module';
import { TimeTrackingModule } from '@time-tracking/time-tracking.module';
import { IssueTransferService } from './application/issue-transfer.service';
import {
  BOARDS_GATEWAY_PORT,
  TASKS_GATEWAY_PORT,
  TIME_ENTRIES_GATEWAY_PORT,
} from './domain/ports/gateways.port';
import { BoardsGatewayAdapter } from './infrastructure/adapters/boards-gateway.adapter';
import { TasksGatewayAdapter } from './infrastructure/adapters/tasks-gateway.adapter';
import { TimeEntriesGatewayAdapter } from './infrastructure/adapters/time-entries-gateway.adapter';
import { IssueTransferController } from './infrastructure/http/issue-transfer.controller';

@Module({
  imports: [TasksModule, TimeTrackingModule, KanbanModule],
  controllers: [IssueTransferController],
  providers: [
    IssueTransferService,
    { provide: TASKS_GATEWAY_PORT, useClass: TasksGatewayAdapter },
    { provide: TIME_ENTRIES_GATEWAY_PORT, useClass: TimeEntriesGatewayAdapter },
    { provide: BOARDS_GATEWAY_PORT, useClass: BoardsGatewayAdapter },
  ],
})
export class IssueTransferModule {}
