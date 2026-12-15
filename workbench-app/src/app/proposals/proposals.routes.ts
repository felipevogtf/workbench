import { Routes } from '@angular/router';

export const PROPOSALS_ROUTES: Routes = [
  {
    path: '',
    title: 'Propuestas · Workbench',
    loadComponent: () =>
      import('./pages/proposals-page/proposals-page').then((m) => m.ProposalsPage),
  },
];
