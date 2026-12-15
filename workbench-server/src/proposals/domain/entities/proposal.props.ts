/** De qué se trata una propuesta: los cuatro primeros son del auditor; las mejoras y funciones nuevas, del agente de ideas. */
export const PROPOSAL_KINDS = [
  'bug',
  'security',
  'architecture',
  'tests',
  'improvement',
  'feature',
] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

export const PROPOSAL_SEVERITIES = ['high', 'medium', 'low'] as const;
export type ProposalSeverity = (typeof PROPOSAL_SEVERITIES)[number];

export const PROPOSAL_EFFORTS = ['small', 'medium', 'large'] as const;
export type ProposalEffort = (typeof PROPOSAL_EFFORTS)[number];

/** Qué agente la propuso: el auditor busca lo que está mal; el de ideas, lo que podría valer la pena. */
export const PROPOSAL_SOURCES = ['auditor', 'ideas'] as const;
export type ProposalSource = (typeof PROPOSAL_SOURCES)[number];

/** `proposed` espera que el usuario decida; `accepted` ya es una tarea; `discarded` no se hará, con su motivo. */
export const PROPOSAL_STATUSES = ['proposed', 'accepted', 'discarded'] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/**
 * Un ticket que propone un agente. No es una tarea hasta que el usuario lo acepta: así no se mezcla con las suyas, y al aceptarlo
 * se crea la tarea local con todo lo de aquí.
 */
export interface ProposalProps {
  id: string;
  /** La auditoría que la encontró. */
  runId: string | null;
  /** El agente que la propuso. */
  source: ProposalSource;
  /** El nombre del agente que la propuso, tal como se ve (Auditor). */
  agentName: string;
  /** `organización/repo`. */
  repo: string;
  kind: ProposalKind;
  severity: ProposalSeverity;
  effort: ProposalEffort;
  title: string;
  /** Qué pasa y por qué importa. */
  description: string;
  /** Ruta dentro del repositorio; `null` si no es de un archivo en particular. */
  file: string | null;
  line: number | null;
  /** El commit que se miró. */
  commit: string | null;
  /** Lo que lo demuestra: el fragmento de código o el razonamiento. */
  evidence: string;
  /** Cómo comprobar que existe y, después, que se corrigió. */
  verify: string;
  /** Para no proponer dos veces lo mismo. */
  fingerprint: string;
  status: ProposalStatus;
  /** Por qué se descartó; el auditor lo lee para no repetirla. */
  discardReason: string | null;
  /** La tarea que se creó al aceptarla. */
  issueId: string | null;
  createdAt: Date;
  decidedAt: Date | null;
}
