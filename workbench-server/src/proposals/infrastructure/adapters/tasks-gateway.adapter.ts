import { Injectable } from '@nestjs/common';
import { TasksFacade } from '@tasks/application/tasks-facade.service';
import { TasksGatewayPort } from '@proposals/domain/ports/gateways.port';

/** Único punto de las propuestas que conoce el módulo tasks. */
@Injectable()
export class TasksGatewayAdapter implements TasksGatewayPort {
  constructor(private readonly tasks: TasksFacade) {}

  async createLocalIssue(data: {
    name: string;
    description: string;
    taskProjectId: string;
    repo: string;
  }): Promise<string> {
    const issue = await this.tasks.createLocalIssue({
      name: data.name,
      description: data.description,
      projectId: data.taskProjectId,
      projectRepos: [data.repo],
    });
    return issue.id;
  }
}
