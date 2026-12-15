import { Injectable, inject } from '@angular/core';
import { Observable, firstValueFrom } from 'rxjs';
import { errorMessage } from '@core/api/api-error';
import { ResourceStore } from '@shared/util/resource-store';
import { Toast } from '@shared/ui/toast/toast';
import { Proposal } from '../models/proposal';
import { ProposalsApi } from './proposals.api';

/** Los tickets que proponen los agentes, de todos los estados (el servidor devuelve los últimos 200). */
@Injectable({ providedIn: 'root' })
export class ProposalsStore extends ResourceStore<Proposal> {
  private readonly api = inject(ProposalsApi);
  private readonly toast = inject(Toast);

  readonly proposals = this.items.asReadonly();

  protected fetchAll(): Observable<Proposal[]> {
    return this.api.list();
  }

  /** Si falla lanza el error, para que el diálogo lo muestre y siga abierto. */
  async accept(proposal: Proposal, taskProjectId: string): Promise<Proposal> {
    const accepted = await firstValueFrom(this.api.accept(proposal.id, taskProjectId));
    this.replace(accepted);
    this.toast.success(`«${accepted.title}» ya es una tarea.`);
    return accepted;
  }

  /** Si falla lanza el error, para que el diálogo lo muestre y siga abierto. */
  async discard(proposal: Proposal, reason: string): Promise<Proposal> {
    const discarded = await firstValueFrom(this.api.discard(proposal.id, reason));
    this.replace(discarded);
    return discarded;
  }

  /** Trae las propuestas nuevas sin borrar la lista mientras tanto (al terminar una auditoría). */
  async refresh(): Promise<void> {
    try {
      this.items.set(await firstValueFrom(this.api.list()));
    } catch (error) {
      this.toast.error(errorMessage(error));
    }
  }
}
