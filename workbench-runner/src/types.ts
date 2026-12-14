import type { EnvironmentConfig } from './environment';

/**
 * `final` es la revisión de toda la rama, antes de publicarla o cuando el usuario la pide; `chat` es una pregunta del
 * usuario a Lucy, que contesta mirando la rama de la ejecución sin cambiarla; `cleanup` llega al detener una ejecución: baja
 * su entorno y quita sus carpetas de trabajo, sin agente.
 */
export type JobKind =
  'tickets' | 'develop' | 'review' | 'publish' | 'final' | 'chat' | 'cleanup';

/** Un trabajo tal como lo manda el servidor (`runner/jobs/claim`). */
export interface RunnerJob {
  id: string;
  executionId: string;
  kind: JobKind;
  attempt: number;
  payload: JobPayload;
}

export interface JobPayload {
  /** Entornos de prueba definidos en la app, por `organización/repo`; mandan sobre los del archivo del runner. */
  environments?: Record<string, EnvironmentConfig>;
  /** `null` en los trabajos que no usan un agente (publicar la rama). */
  agent: JobAgent | null;
  prompt: string;
  repo: { sshUrl: string; fullName: string };
  branch: string;
  /** Los otros repositorios de la tarea: se dejan a la vista del agente, solo para leer. */
  context?: { sshUrl: string; fullName: string; branch: string }[];
  commitMessage?: string;
  reviewFrom?: string;
  /**
   * El nombre de la verificación del proyecto: en `publish` debe pasar antes de subir la rama; en `develop` se corre sobre lo
   * que dejó el agente y solo se informa cómo salió.
   */
  verify?: string;
  /** Solo en `final`: todavía falta publicar, así que el entorno de la ejecución se queda arriba. */
  keepEnvironment?: boolean;
}

export interface JobAgent {
  name: string;
  /** El nombre con que se conoce al agente (Rebecca, David…); firma sus commits. Ausente = se usa `name`. */
  displayName?: string;
  model: string;
  systemPrompt: string;
  allowedTools: string[];
  /** Esfuerzo con que trabaja (`claude --effort`); ausente = el del modelo. */
  effort?: string;
}

/** Lo que se devuelve al servidor al terminar un trabajo. */
export interface JobResult {
  output?: string;
  headBefore?: string;
  headAfter?: string;
  baseBranch?: string;
  /** `develop`: cómo salió la verificación del proyecto sobre lo desarrollado; ausente si no corrió. */
  verification?: { name: string; ok: boolean; output: string };
}

/** Tokens que gastó una llamada a Claude. */
export interface UsageTokens {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

/** Una ventana del plan (5 horas o semanal): qué fracción (0 a 1) se lleva usada y cuándo se reinicia. */
export interface UsageWindow {
  used: number;
  resetsAt: string;
}

export interface UsageLimits {
  fiveHour: UsageWindow | null;
  sevenDay: UsageWindow | null;
}

/** Lo que gastó un trabajo y cómo iba el plan mientras corría. */
export interface JobUsage {
  tokens: UsageTokens;
  limits: UsageLimits | null;
}

export interface JobOutcome {
  result: JobResult;
  costUsd: number | null;
  usage?: JobUsage;
}
