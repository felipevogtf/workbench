import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { Observable, firstValueFrom } from 'rxjs';
import { errorMessage } from '@core/api/api-error';
import { ResourceStore } from '@shared/util/resource-store';
import { Toast } from '@shared/ui/toast/toast';
import { AuditRun } from '../models/proposal';
import { ProposalsApi } from './proposals.api';

/** Cada cuánto se mira si terminó una auditoría en marcha. */
const POLL_MS = 10_000;

/** Las últimas auditorías. Mientras alguna corre, se vuelven a pedir cada poco. */
@Injectable({ providedIn: 'root' })
export class AuditsStore extends ResourceStore<AuditRun> {
  private readonly api = inject(ProposalsApi);
  private readonly toast = inject(Toast);
  private readonly startingState = signal<string | null>(null);
  private timer: ReturnType<typeof setInterval> | null = null;

  readonly audits = this.items.asReadonly();
  /** El repositorio que se está mandando a auditar. */
  readonly starting = this.startingState.asReadonly();
  /** Los repositorios con una auditoría en marcha. */
  readonly runningRepos = computed(
    () =>
      new Set(
        this.items()
          .filter((run) => run.status === 'running')
          .map((run) => run.repo),
      ),
  );

  protected fetchAll(): Observable<AuditRun[]> {
    return this.api.audits();
  }

  /** Empieza a auditar un repositorio; la lista la sigue mientras corre. */
  async start(repo: string): Promise<boolean> {
    this.startingState.set(repo);
    try {
      const run = await firstValueFrom(this.api.audit(repo));
      this.items.update((list) => [run, ...list]);
      this.toast.success('Auditoría en marcha: tarda unos minutos.');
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
    if (this.runningRepos().size === 0) return;
    const before = this.runningRepos();
    try {
      this.items.set(await firstValueFrom(this.api.audits()));
    } catch {
      return; // Se reintenta en la próxima vuelta.
    }
    if ([...before].some((repo) => !this.runningRepos().has(repo))) onFinish();
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
