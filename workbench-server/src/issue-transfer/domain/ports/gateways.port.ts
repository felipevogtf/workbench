/** Lo que el traspaso necesita saber de una tarea. */
export interface TransferableIssue {
  /** Es solo del workbench; las demás vienen de Plane. */
  isLocal: boolean;
  stateId: string | null;
}

export interface TasksGatewayPort {
  /** `null` si la tarea no existe. */
  findIssue(id: string): Promise<TransferableIssue | null>;
  setIssueState(issueId: string, stateId: string): Promise<void>;
  /** Elimina una tarea local. */
  deleteIssue(issueId: string): Promise<void>;
}
export const TASKS_GATEWAY_PORT = Symbol('ISSUE_TRANSFER_TASKS_GATEWAY_PORT');

export interface TimeEntriesGatewayPort {
  /** Pasa las horas de una tarea a otra y devuelve cuántos registros movió. */
  moveEntries(fromIssueId: string, toIssueId: string): Promise<number>;
}
export const TIME_ENTRIES_GATEWAY_PORT = Symbol(
  'ISSUE_TRANSFER_TIME_ENTRIES_GATEWAY_PORT',
);

export interface BoardsGatewayPort {
  /** Pasa la tarjeta del tablero de una tarea a otra; si la primera no está en ninguno, no hace nada. */
  reassignIssue(fromIssueId: string, toIssueId: string): Promise<void>;
}
export const BOARDS_GATEWAY_PORT = Symbol('ISSUE_TRANSFER_BOARDS_GATEWAY_PORT');
