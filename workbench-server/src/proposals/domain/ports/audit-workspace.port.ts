/** Una copia de solo lectura del repositorio, al día con su rama principal, para que el auditor la lea. */
export interface AuditWorkspace {
  dir: string;
  commit: string;
  /** Las partes del repositorio que se recorren de a una (módulos, carpetas de `src`), en orden. */
  areas: string[];
}

export interface AuditWorkspacePort {
  /** Trae lo último del repositorio y lo deja en una carpeta propia de esta auditoría. */
  prepare(data: {
    runId: string;
    repoUrl: string;
    branch: string;
  }): Promise<AuditWorkspace>;
  /** Los archivos que cambiaron desde ese commit; vacío si el commit ya no existe. */
  changedFiles(dir: string, fromCommit: string): Promise<string[]>;
  /** Quita la carpeta. Nunca falla. */
  release(data: { repoUrl: string; dir: string }): Promise<void>;
}

export const AUDIT_WORKSPACE_PORT = Symbol('AUDIT_WORKSPACE_PORT');
