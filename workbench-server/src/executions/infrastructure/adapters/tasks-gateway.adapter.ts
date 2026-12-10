import { Injectable } from '@nestjs/common';
import { htmlToText } from '@core/text/html-to-text';
import { TasksFacade } from '@tasks/application/tasks-facade.service';
import { ProjectsFacade } from '@projects/application/projects-facade.service';
import {
  ExecutionTask,
  TasksGatewayPort,
} from '@executions/domain/ports/gateways.port';

const MAX_TEXT_CHARS = 20_000;

/** Único punto de la ejecución que conoce al módulo tasks. */
@Injectable()
export class TasksGatewayAdapter implements TasksGatewayPort {
  constructor(
    private readonly tasks: TasksFacade,
    private readonly projects: ProjectsFacade,
  ) {}

  async getTask(issueId: string): Promise<ExecutionTask | null> {
    const issue = await this.tasks.findIssue(issueId);
    if (!issue) return null;

    // Un grupo se compone de sus tareas: su descripción, sus repositorios y su código salen de ellas.
    const group = await this.tasks.groupContext(issueId);
    const labels = [
      ...(await this.tasks.findLabels(issue.labelIds)),
      ...(group?.labels ?? []),
    ];
    // Los proyectos de la tarea mandan; si no tiene (o ninguno tiene enlace), los repositorios salen de sus etiquetas.
    const own = [
      ...new Set([...issue.projectRepos, ...(group?.projectRepos ?? [])]),
    ];
    // Sin proyectos propios, valen los que su proyecto de tareas trae por defecto.
    const projectRepos =
      own.length > 0
        ? own
        : ((await this.tasks.findProject(issue.projectId))
            ?.defaultProjectRepos ?? []);
    const fromProjects = (await this.projects.linksFor(projectRepos)).map(
      (link) => link.repoUrl,
    );
    const repoUrls =
      fromProjects.length > 0
        ? fromProjects
        : (
            await this.projects.linksFor(
              [...labels]
                .sort((a, b) => a.name.localeCompare(b.name, 'es'))
                .flatMap((label) =>
                  label.projectRepo ? [label.projectRepo] : [],
                ),
            )
          ).map((link) => link.repoUrl);

    // El código de Plane (MEL-12) solo existe si la tarea viene de allá: una tarea local no lo tiene.
    const project = issue.isLocal
      ? null
      : await this.tasks.findProject(issue.projectId);
    const key =
      project?.identifier && issue.remoteSequence !== null
        ? `${project.identifier}-${issue.remoteSequence}`
        : null;

    // Los códigos de un grupo van unidos con `_` (`MEL-430_MEL-431`): así el nombre de la rama los conserva todos.
    const groupKey =
      group?.members
        .map((member) => member.key)
        .filter((code): code is string => !!code)
        .join('_') || null;

    return {
      id: issue.id,
      name: issue.name,
      description: group
        ? group.description
        : htmlToText(issue.description, MAX_TEXT_CHARS) || null,
      repoUrls: [...new Set(repoUrls)],
      key: group ? groupKey : key,
      members:
        group?.members.map((member) => ({
          key: member.key,
          name: member.name,
        })) ?? [],
      groupId: await this.tasks.groupOf(issueId),
      // No sirve mirar `group`: una conversación sin tickets no tiene miembros y llega en `null`.
      isConversation: issue.isGroup,
    };
  }
}
