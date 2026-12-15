import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { API_BASE_URL } from '@core/api/api-base-url.token';
import { AuditRun, Proposal, ProposalSource } from '../models/proposal';

@Injectable({ providedIn: 'root' })
export class ProposalsApi {
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE_URL);

  list(): Observable<Proposal[]> {
    return this.http.get<Proposal[]>(`${this.base}/proposals`);
  }

  /** La convierte en una tarea local del proyecto de tareas elegido. */
  accept(id: string, taskProjectId: string): Observable<Proposal> {
    return this.http.post<Proposal>(`${this.base}/proposals/${id}/accept`, { taskProjectId });
  }

  discard(id: string, reason: string): Observable<Proposal> {
    return this.http.post<Proposal>(`${this.base}/proposals/${id}/discard`, { reason });
  }

  audits(): Observable<AuditRun[]> {
    return this.http.get<AuditRun[]>(`${this.base}/audits`);
  }

  /** Empieza una corrida del auditor o del de ideas; responde enseguida y sigue en el servidor. */
  audit(repo: string, agent: ProposalSource): Observable<AuditRun> {
    return this.http.post<AuditRun>(`${this.base}/audits`, { repo, agent });
  }
}
