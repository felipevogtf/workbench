// API pública del módulo (`@proposals/index`): los tickets que proponen los agentes y sus corridas. El programador muestra su
// historial con `RunList`.
export type { Proposal, AuditRun, ProposalSource } from './models/proposal';
export { SOURCE_LABELS } from './models/proposal';
export { AuditsStore } from './data-access/audits.store';
export { RunList } from './components/run-list/run-list';
