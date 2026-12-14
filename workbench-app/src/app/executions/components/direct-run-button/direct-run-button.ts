import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Button } from '@shared/ui/button/button';
import { Icon } from '@shared/ui/icon/icon';
import { IssueExecutionsStore } from '../../data-access/issue-executions.store';
import { RunnerLauncher } from '../../data-access/runner-launcher';

/**
 * «Directo a Lucy»: ejecuta la tarea sin planificarla. Lucy lee el código, crea los tickets y espera el visto bueno, así que nada
 * se desarrolla hasta que el usuario los revisa. El estado vive en `IssueExecutionsStore`, que provee la página.
 */
@Component({
  selector: 'app-direct-run-button',
  imports: [Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      app-button
      variant="secondary"
      type="button"
      title="Sin planificar: Lucy lee la tarea y el código, crea los tickets y espera tu visto bueno. Para errores y cambios chicos."
      [loading]="launching() || store.starting()"
      [disabled]="!!store.active()"
      (click)="run()"
    >
      <app-icon name="play" size="1em" />
      {{ launching() ? 'Iniciando el runner…' : 'Directo a Lucy' }}
    </button>
  `,
})
export class DirectRunButton {
  protected readonly store = inject(IssueExecutionsStore);
  private readonly router = inject(Router);
  private readonly launcher = inject(RunnerLauncher);

  /** Se está despertando al runner antes de ejecutar. */
  protected readonly launching = signal(false);

  protected async run(): Promise<void> {
    this.launching.set(true);
    try {
      if (!(await this.launcher.prepare())) return;
    } finally {
      this.launching.set(false);
    }
    const execution = await this.store.start({ direct: true });
    if (execution) await this.router.navigate(['/executions', execution.id]);
  }
}
