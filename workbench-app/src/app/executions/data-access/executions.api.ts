import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { API_BASE_URL } from '@core/api/api-base-url.token';
import { ChatMessage } from '@shared/chat/chat.models';
import { UsageOverview } from '../models/usage';
import {
  AppliedChange,
  CreatedRunner,
  Execution,
  ExecutionDetail,
  ExecutionListItem,
  JobLogs,
  ChatProposal,
  NewTicketInput,
  Runner,
} from '../models/execution';

export interface StartOptions {
  /** `false`: solo sube la rama, sin abrir la PR. */
  openPullRequest?: boolean;
  /** Sin plan: Lucy crea los tickets a partir de lo que dice la tarea. */
  direct?: boolean;
}

/** Llamadas HTTP de las ejecuciones de tareas y de los runners (sin estado: el estado vive en los stores). */
@Injectable({ providedIn: 'root' })
export class ExecutionsApi {
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE_URL);

  /** Empieza a ejecutar la tarea; el trabajo lo hace el runner en segundo plano. */
  start(issueId: string, options: StartOptions = {}): Observable<Execution> {
    return this.http.post<Execution>(`${this.base}/issues/${issueId}/executions`, options);
  }

  /** El historial general: las ejecuciones más recientes de todas las tareas. */
  listAll(): Observable<ExecutionListItem[]> {
    return this.http.get<ExecutionListItem[]>(`${this.base}/executions`);
  }

  listByIssue(issueId: string): Observable<Execution[]> {
    return this.http.get<Execution[]>(`${this.base}/issues/${issueId}/executions`);
  }

  get(id: string): Observable<ExecutionDetail> {
    return this.http.get<ExecutionDetail>(`${this.base}/executions/${id}`);
  }

  logs(jobId: string): Observable<JobLogs> {
    return this.http.get<JobLogs>(`${this.base}/executions/jobs/${jobId}/logs`);
  }

  cancel(id: string): Observable<Execution> {
    return this.http.post<Execution>(`${this.base}/executions/${id}/cancel`, {});
  }

  retry(id: string): Observable<Execution> {
    return this.http.post<Execution>(`${this.base}/executions/${id}/retry`, {});
  }

  /** El visto bueno tras crear los tickets: empieza el desarrollo. */
  begin(id: string): Observable<Execution> {
    return this.http.post<Execution>(`${this.base}/executions/${id}/begin`, {});
  }

  /** Cambia quién desarrolla o revisa un ticket (solo mientras se espera el visto bueno). */
  assign(
    id: string,
    ticketId: string,
    body: { developerId?: string; reviewerId?: string },
  ): Observable<Execution> {
    return this.http.patch<Execution>(`${this.base}/executions/${id}/tickets/${ticketId}`, body);
  }

  /** El usuario contesta lo que Lucy preguntó antes de crear los tickets. */
  answerIntake(id: string, text: string): Observable<Execution> {
    return this.http.post<Execution>(`${this.base}/executions/${id}/answer`, { text });
  }

  /** El usuario contesta la pregunta de un desarrollador (o acepta la recomendación de Lucy). */
  answer(id: string, ticketId: string, text: string): Observable<Execution> {
    return this.http.post<Execution>(`${this.base}/executions/${id}/tickets/${ticketId}/answer`, {
      text,
    });
  }

  /** Cómo va el plan y lo que gastó el Workbench cada día (en la zona horaria de quien mira). */
  usage(timeZone: string, days: number): Observable<UsageOverview> {
    return this.http.get<UsageOverview>(`${this.base}/usage`, {
      params: { tz: timeZone, days },
    });
  }

  /** Pide medir de nuevo cómo va el plan: lo hace el runner con su próximo latido. */
  refreshUsage(): Observable<{ requested: true }> {
    return this.http.post<{ requested: true }>(`${this.base}/usage/refresh`, {});
  }

  /** Conversa con Lucy sobre la ejecución; ella lee su estado completo. Puede tardar. */
  chat(
    id: string,
    messages: readonly ChatMessage[],
  ): Observable<{ reply: string; proposals: ChatProposal[]; changes?: AppliedChange[] }> {
    return this.http.post<{ reply: string; proposals: ChatProposal[]; changes?: AppliedChange[] }>(
      `${this.base}/executions/${id}/chat`,
      { messages },
    );
  }

  /** Deshace un cambio de los tickets del borrador (de Lucy o del usuario). */
  undo(id: string, changeId: string): Observable<Execution> {
    return this.http.post<Execution>(`${this.base}/executions/${id}/changes/${changeId}/undo`, {});
  }

  /** Reabre un ticket terminado de una ejecución completada, con una nota del usuario. */
  discardTicket(id: string, ticketId: string): Observable<Execution> {
    return this.http.post<Execution>(
      `${this.base}/executions/${id}/tickets/${ticketId}/discard`,
      {},
    );
  }

  reopenTicket(id: string, ticketId: string, text: string): Observable<Execution> {
    return this.http.post<Execution>(`${this.base}/executions/${id}/tickets/${ticketId}/reopen`, {
      text,
    });
  }

  /** Suma tickets (un hotfix, lo que no se consideró) a una ejecución completada. */
  addTickets(id: string, tickets: readonly NewTicketInput[]): Observable<Execution> {
    return this.http.post<Execution>(`${this.base}/executions/${id}/tickets`, { tickets });
  }

  /** Suma un repositorio a la ejecución sin tocar las etiquetas de la tarea. */
  addRepo(id: string, url: string): Observable<Execution> {
    return this.http.post<Execution>(`${this.base}/executions/${id}/repos`, { url });
  }

  /** Pide la revisión de toda la rama; el informe llega más tarde. */
  requestFinalReview(id: string): Observable<Execution> {
    return this.http.post<Execution>(`${this.base}/executions/${id}/final-review`, {});
  }

  /** Deja una nota para quien trabaje el ticket la próxima vez. */
  addNote(id: string, ticketId: string, text: string): Observable<Execution> {
    return this.http.post<Execution>(`${this.base}/executions/${id}/tickets/${ticketId}/notes`, {
      text,
    });
  }

  listRunners(): Observable<Runner[]> {
    return this.http.get<Runner[]>(`${this.base}/runners`);
  }

  createRunner(name: string): Observable<CreatedRunner> {
    return this.http.post<CreatedRunner>(`${this.base}/runners`, { name });
  }

  /** Elige el runner predeterminado; devuelve todos los runners ya actualizados. */
  setDefaultRunner(id: string): Observable<Runner[]> {
    return this.http.post<Runner[]>(`${this.base}/runners/${id}/default`, {});
  }

  deleteRunner(id: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/runners/${id}`);
  }
}
