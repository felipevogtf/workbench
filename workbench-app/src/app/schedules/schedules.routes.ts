import { Routes } from '@angular/router';

export const SCHEDULES_ROUTES: Routes = [
  {
    path: '',
    title: 'Programador · Workbench',
    loadComponent: () =>
      import('./pages/schedules-page/schedules-page').then((m) => m.SchedulesPage),
  },
];
