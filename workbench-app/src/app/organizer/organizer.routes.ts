import { inject } from '@angular/core';
import { CanActivateFn, Router, Routes, UrlMatchResult, UrlSegment } from '@angular/router';
import { OrganizerStore } from './data-access/organizer.store';

/** `/organizer` (un chat nuevo) y `/organizer/:id` (una conversación) son la misma pantalla: así pasar de una a otra no la recrea. */
function conversation(segments: UrlSegment[]): UrlMatchResult | null {
  if (segments.length > 1) return null;
  return {
    consumed: segments,
    posParams: segments.length === 1 ? { id: segments[0] } : {},
  };
}

/**
 * `/organizer/task/:issueId` lleva a la conversación de esa tarea (se crea la primera vez y después se reabre la misma): así
 * quien quiera abrirla solo necesita un enlace. Si no se puede, el store avisa y la app se queda donde estaba; si se entró
 * directo por la dirección, va al organizador.
 */
const openForTask: CanActivateFn = async (route) => {
  const store = inject(OrganizerStore);
  const router = inject(Router);
  const id = await store.openForTask(route.params['issueId']);
  if (id) return router.createUrlTree(['/organizer', id]);
  return router.navigated ? false : router.createUrlTree(['/organizer']);
};

export const ORGANIZER_ROUTES: Routes = [
  { path: 'task/:issueId', canActivate: [openForTask], children: [] },
  {
    matcher: conversation,
    title: 'Organizador · Workbench',
    // El chat usa todo el ancho, con el menú como panel flotante (como un tablero).
    data: { immersive: true },
    loadComponent: () =>
      import('./pages/organizer-page/organizer-page').then((m) => m.OrganizerPage),
  },
];
