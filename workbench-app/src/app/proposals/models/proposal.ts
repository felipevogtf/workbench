import type { BadgeTone } from '@shared/ui/badge/badge';

export type ProposalKind =
  'bug' | 'security' | 'architecture' | 'tests' | 'improvement' | 'feature';
export type ProposalSeverity = 'high' | 'medium' | 'low';
export type ProposalEffort = 'small' | 'medium' | 'large';
export type ProposalStatus = 'proposed' | 'accepted' | 'discarded';
/** El agente que propone: el auditor busca lo que está mal; el de ideas, lo que podría valer la pena. */
export type ProposalSource = 'auditor' | 'ideas';

export const SOURCE_LABELS: Record<ProposalSource, string> = {
  auditor: 'Auditor',
  ideas: 'Ideas',
};

/** Un ticket que propone un agente (el auditor). No es una tarea hasta que lo aceptas. */
export interface Proposal {
  id: string;
  runId: string | null;
  source: ProposalSource;
  agentName: string;
  repo: string;
  kind: ProposalKind;
  severity: ProposalSeverity;
  effort: ProposalEffort;
  title: string;
  description: string;
  file: string | null;
  line: number | null;
  commit: string | null;
  evidence: string;
  verify: string;
  status: ProposalStatus;
  discardReason: string | null;
  issueId: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export type AuditStatus = 'running' | 'done' | 'failed';

/** Una corrida del auditor o del de ideas sobre un repositorio. */
export interface AuditRun {
  id: string;
  repo: string;
  agent: ProposalSource;
  /** `schedule` si la lanzó el programador. */
  trigger: 'manual' | 'schedule';
  status: AuditStatus;
  /** La parte del repositorio que le tocó. */
  area: string | null;
  fromCommit: string | null;
  commit: string | null;
  /** Hallazgos de la primera pasada, los que sobrevivieron a la refutación y las propuestas nuevas. */
  found: number;
  kept: number;
  created: number;
  /** Lo que costó, a precio de lista (con la suscripción es una medida, no un cobro). */
  costUsd: number;
  agentName: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export const KIND_LABELS: Record<ProposalKind, string> = {
  bug: 'Error',
  security: 'Seguridad',
  architecture: 'Arquitectura',
  tests: 'Pruebas',
  improvement: 'Mejora',
  feature: 'Función nueva',
};

export const SEVERITY_LABELS: Record<ProposalSeverity, string> = {
  high: 'Alta',
  medium: 'Media',
  low: 'Baja',
};

export const SEVERITY_TONES: Record<ProposalSeverity, BadgeTone> = {
  high: 'danger',
  medium: 'warning',
  low: 'neutral',
};

export const EFFORT_LABELS: Record<ProposalEffort, string> = {
  small: 'Esfuerzo bajo',
  medium: 'Esfuerzo medio',
  large: 'Esfuerzo alto',
};

const SEVERITY_ORDER: readonly ProposalSeverity[] = ['high', 'medium', 'low'];

/** Las más graves primero; a igual gravedad, las más nuevas. */
export function byPriority(a: Proposal, b: Proposal): number {
  return (
    SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
    b.createdAt.localeCompare(a.createdAt)
  );
}

/** `ruta:línea`, o solo la ruta; `null` si no es de un archivo. */
export function locationOf(proposal: Proposal): string | null {
  if (!proposal.file) return null;
  return proposal.line ? `${proposal.file}:${proposal.line}` : proposal.file;
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${count} ${many}`;
}

/** Qué dejó una corrida, en una frase. */
export function runSummary(run: AuditRun): string {
  if (run.status === 'running') return run.agent === 'ideas' ? 'Pensando ideas…' : 'Auditando…';
  if (run.status === 'failed') return run.error ?? 'Falló.';
  if (run.agent === 'ideas') {
    if (run.found === 0) return 'No encontró ideas que valgan un ticket.';
    return `${plural(run.found, 'idea', 'ideas')}, ${plural(run.created, 'nueva', 'nuevas')}.`;
  }
  if (run.found === 0) return 'No encontró nada que valga un ticket.';
  return [
    plural(run.found, 'hallazgo', 'hallazgos'),
    run.kept === 1 ? '1 resistió la revisión' : `${run.kept} resistieron la revisión`,
    `${plural(run.created, 'propuesta nueva', 'propuestas nuevas')}.`,
  ].join(', ');
}

/** Cuánto tardó, en minutos; `null` si sigue corriendo. */
export function runMinutes(run: AuditRun): number | null {
  if (!run.finishedAt) return null;
  const ms = new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime();
  return Math.max(1, Math.round(ms / 60_000));
}

/** `US$0,42`; `null` si no informó costo. */
export function formatCost(costUsd: number): string | null {
  if (!costUsd) return null;
  return `US$${costUsd.toLocaleString('es-CL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
