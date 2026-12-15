import type { NavItem } from '@core/navigation/nav-item';

/** Los tickets que proponen los agentes (el auditor), antes de volverse tareas. */
export const PROPOSALS_NAV: NavItem = {
  label: 'Propuestas',
  icon: 'inbox',
  path: '/proposals',
  order: 17,
};
