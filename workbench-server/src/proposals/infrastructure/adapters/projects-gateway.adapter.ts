import { Injectable } from '@nestjs/common';
import { ProjectsFacade } from '@projects/application/projects-facade.service';
import {
  AuditedProject,
  ProjectsGatewayPort,
} from '@proposals/domain/ports/gateways.port';

/** Único punto de las propuestas que conoce el módulo projects. */
@Injectable()
export class ProjectsGatewayAdapter implements ProjectsGatewayPort {
  constructor(private readonly projects: ProjectsFacade) {}

  async findByRepo(repo: string): Promise<AuditedProject | null> {
    const project = await this.projects.findByRepo(repo);
    return project
      ? {
          repo: project.repo,
          name: project.name,
          repoUrl: project.repoUrl,
          mainBranch: project.mainBranch,
          architectureRules: project.architectureRules,
        }
      : null;
  }
}
