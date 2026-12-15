import type { BadgeTone } from '@shared/ui/badge/badge';

export type ProposalKind =
  'bug' | 'security' | 'architecture' | 'tests' | 'improvement' | 'feature';
export type ProposalSeverity = 'high' | 'medium' | 'low';
export type ProposalEffort = 'small' | 'medium' | 'large';
export type ProposalStatus = 'proposed' | 'accepted' | 'discarded';

/** Un ticket que propone un agente (el auditor). No es una tarea hasta que lo aceptas. */
export interface Proposal {
  id: string;
  runId: string | null;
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

/** Una corrida del auditor sobre un repositorio. */
export interface AuditRun {
  id: string;
  repo: string;
  status: AuditStatus;
  /** La parte del repositorio que le tocó. */
  area: string | null;
  fromCommit: string | null;
  commit: string | null;
  /** Hallazgos de la primera pasada, los que sobrevivieron a la refutación y las propuestas nuevas. */
  found: number;
  kept: number;
  created: number;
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
