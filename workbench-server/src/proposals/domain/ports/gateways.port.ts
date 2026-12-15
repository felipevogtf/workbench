/** Lo que el auditor necesita de un proyecto (un repositorio con su receta y sus reglas). */
export interface AuditedProject {
  repo: string;
  name: string;
  repoUrl: string | null;
  mainBranch: string;
  architectureRules: string;
}

export interface ProjectsGatewayPort {
  findByRepo(repo: string): Promise<AuditedProject | null>;
}

export const PROJECTS_GATEWAY_PORT = Symbol('PROPOSALS_PROJECTS_GATEWAY_PORT');

export interface TasksGatewayPort {
  /** Crea una tarea local (nunca en Plane) y devuelve su id. Falla si el proyecto de tareas no existe. */
  createLocalIssue(data: {
    name: string;
    description: string;
    taskProjectId: string;
    repo: string;
  }): Promise<string>;
}

export const TASKS_GATEWAY_PORT = Symbol('PROPOSALS_TASKS_GATEWAY_PORT');
