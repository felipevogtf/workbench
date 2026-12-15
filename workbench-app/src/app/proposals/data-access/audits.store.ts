import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { Observable, firstValueFrom } from 'rxjs';
import { errorMessage } from '@core/api/api-error';
import { ResourceStore } from '@shared/util/resource-store';
import { Toast } from '@shared/ui/toast/toast';
import { AuditRun, ProposalSource } from '../models/proposal';
import { ProposalsApi } from './proposals.api';

/** Cada cuánto se mira si terminó una auditoría en marcha. */
const POLL_MS = 10_000;

/** La clave de lo que no puede correr dos veces a la vez: un agente en un repositorio. */
export function runKey(agent: ProposalSource, repo: string): string {
  return `${agent}:${repo}`;
}

/** Las últimas corridas del auditor y del de ideas. Mientras alguna corre, se vuelven a pedir cada poco. */
@Injectable({ providedIn: 'root' })
export class AuditsStore extends ResourceStore<AuditRun> {
  private readonly api = inject(ProposalsApi);
  private readonly toast = inject(Toast);
  private readonly startingState = signal<string | null>(null);
  private timer: ReturnType<typeof setInterval> | null = null;

  readonly audits = this.items.asReadonly();
  /** La corrida que se está mandando a empezar (`runKey`). */
  readonly starting = this.startingState.asReadonly();
  /** Las corridas en marcha, por `runKey`. */
  readonly runningKeys = computed(
    () =>
      new Set(
        this.items()
          .filter((run) => run.status === 'running')
          .map((run) => runKey(run.agent, run.repo)),
      ),
  );

  protected fetchAll(): Observable<AuditRun[]> {
    return this.api.audits();
  }

  /** Empieza una corrida del agente sobre un repositorio; la lista la sigue mientras corre. */
  async start(repo: string, agent: ProposalSource = 'auditor'): Promise<boolean> {
    this.startingState.set(runKey(agent, repo));
    try {
      const run = await firstValueFrom(this.api.audit(repo, agent));
      this.items.update((list) => [run, ...list]);
      this.toast.success(
        agent === 'ideas'
          ? 'Buscando ideas: tarda unos minutos.'
          : 'Auditoría en marcha: tarda unos minutos.',
      );
      return true;
    } catch (error) {
      this.toast.error(errorMessage(error));
      return false;
    } finally {
      this.startingState.set(null);
    }
  }

  /**
   * Vuelve a pedir las auditorías mientras alguna corre. Llama a `onFinish` cuando una deja de
   * correr, para traer sus propuestas.
   */
  watch(destroyRef: DestroyRef, onFinish: () => void): void {
    this.stop();
    this.timer = setInterval(() => void this.poll(onFinish), POLL_MS);
    destroyRef.onDestroy(() => this.stop());
  }

  private async poll(onFinish: () => void): Promise<void> {
    if (this.runningKeys().size === 0) return;
    const before = this.runningKeys();
    try {
      this.items.set(await firstValueFrom(this.api.audits()));
    } catch {
      return; // Se reintenta en la próxima vuelta.
    }
    if ([...before].some((key) => !this.runningKeys().has(key))) onFinish();
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
