import { StageKey } from './execution.props';
import type { JobUsage } from '../usage';

/**
 * Las etapas de la ejecución y, aparte, la revisión final de toda la rama (`final`), las preguntas del chat de Lucy que
 * contesta el runner (`chat`) y la limpieza al detenerla (`cleanup`): estas dos no son parte de la ejecución, solo usan su rama.
 */
export type JobKind = StageKey | 'final' | 'chat' | 'cleanup';

/** Los trabajos que usan la rama de la ejecución pero no son parte de ella: no se muestran ni la mueven. */
export function isSideJob(kind: JobKind): kind is 'chat' | 'cleanup' {
  return kind === 'chat' || kind === 'cleanup';
}
export type JobStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled';

/** El agente tal como lo recibe el runner: ya resuelto por el servidor. */
export interface JobAgent {
  /** El agente (de la tabla de agentes) que hace el trabajo: así la app muestra a quién estaba asignado. */
  id: string;
  name: string;
  /** Cómo se conoce al agente (Rebecca, David…): el runner firma con él los commits que hace. Ausente = `name`. */
  displayName?: string;
  model: string;
  systemPrompt: string;
  allowedTools: string[];
  /** Esfuerzo con que trabaja (`claude --effort`); ausente = el del modelo. */
  effort?: string;
}

/** Todo lo que el runner necesita para hacer un trabajo. */
export interface JobPayload {
  /** `null` en los trabajos que no usan un agente (publicar la rama). */
  agent: JobAgent | null;
  prompt: string;
  repo: { sshUrl: string; fullName: string };
  branch: string;
  /**
   * Los otros repositorios de la tarea, con su rama: el runner deja su carpeta a la vista del agente
   * (solo para leer), con lo que ya se hizo en ellos.
   */
  context?: { sshUrl: string; fullName: string; branch: string }[];
  /** Solo en `develop`: mensaje del commit que el runner hace al terminar. */
  commitMessage?: string;
  /** Solo en `review`: commit desde el que se revisa. */
  reviewFrom?: string;
  /**
   * El nombre de la verificación del proyecto. En `publish` debe pasar antes de subir la rama; en `develop` se corre sobre lo
   * que dejó el desarrollador y se informa cómo salió.
   */
  verify?: string;
  /** Solo en `final`: todavía falta publicar, así que el runner no baja el entorno de la ejecución. */
  keepEnvironment?: boolean;
  /**
   * El entorno de pruebas de los repositorios que lo tienen en la app, por `organización/repo`. Se agrega al entregar el
   * trabajo al runner (no se guarda con él): un reintento usa el que esté puesto en ese momento.
   */
  environments?: Record<string, object>;
}

/** Lo que el runner devuelve al terminar. */
export interface JobResult {
  /** Salida final del agente. */
  output?: string;
  /** `develop`: commit antes y después de trabajar. */
  headBefore?: string;
  headAfter?: string;
  /** Rama destino de la PR: en `publish` y, en los runners que ya la informan, en `develop`. */
  baseBranch?: string;
  /** `develop`: cómo salió la verificación del proyecto; ausente si no corrió. */
  verification?: { name: string; ok: boolean; output: string };
}

export interface JobProps {
  id: string;
  executionId: string;
  kind: JobKind;
  ticketId: string | null;
  status: JobStatus;
  payload: JobPayload;
  result: JobResult | null;
  logs: string;
  error: string | null;
  runnerId: string | null;
  attempt: number;
  costUsd: number | null;
  /** Tokens que gastó y cómo iba el plan mientras corría; `null` en los trabajos anteriores a medirlo. */
  usage: JobUsage | null;
  queuedAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
