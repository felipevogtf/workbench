import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { API_BASE_URL } from '@core/api/api-base-url.token';
import { Schedule, ScheduleInput } from '../models/schedule';

@Injectable({ providedIn: 'root' })
export class SchedulesApi {
  private readonly http = inject(HttpClient);
  private readonly base = `${inject(API_BASE_URL)}/schedules`;

  list(): Observable<Schedule[]> {
    return this.http.get<Schedule[]>(this.base);
  }

  create(input: ScheduleInput): Observable<Schedule> {
    return this.http.post<Schedule>(this.base, input);
  }

  update(id: string, input: ScheduleInput): Observable<Schedule> {
    return this.http.patch<Schedule>(`${this.base}/${id}`, input);
  }

  remove(id: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/${id}`);
  }

  /** «Ejecutar ahora»: lanza las corridas y devuelve el horario con su resultado. */
  run(id: string): Observable<Schedule> {
    return this.http.post<Schedule>(`${this.base}/${id}/run`, {});
  }

  settings(): Observable<{ paused: boolean }> {
    return this.http.get<{ paused: boolean }>(`${this.base}/settings`);
  }

  setPaused(paused: boolean): Observable<{ paused: boolean }> {
    return this.http.put<{ paused: boolean }>(`${this.base}/settings`, { paused });
  }
}
