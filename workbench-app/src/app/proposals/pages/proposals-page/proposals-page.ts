import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { catchError, of } from 'rxjs';
import { errorMessage } from '@core/api/api-error';
import { ProjectsApi } from '@projects/index';
import { TaskProjectsStore } from '@tasks/index';
import { TimeAgoPipe } from '@shared/pipes/time-ago';
import { Alert } from '@shared/ui/alert/alert';
import { Badge } from '@shared/ui/badge/badge';
import { Button } from '@shared/ui/button/button';
import { Dialog } from '@shared/ui/dialog/dialog';
import { EmptyState } from '@shared/ui/empty-state/empty-state';
import { FormField } from '@shared/ui/form-field/form-field';
import { PageHeader } from '@shared/ui/page-header/page-header';
import { SegmentOption, SegmentedControl } from '@shared/ui/segmented-control/segmented-control';
import { Select, SelectOption } from '@shared/ui/select/select';
import { Skeleton } from '@shared/ui/skeleton/skeleton';
import { Textarea } from '@shared/ui/textarea/textarea';
import { AuditsStore } from '../../data-access/audits.store';
import { ProposalsStore } from '../../data-access/proposals.store';
import {
  AuditRun,
  EFFORT_LABELS,
  KIND_LABELS,
  Proposal,
  ProposalStatus,
  SEVERITY_LABELS,
  SEVERITY_TONES,
  byPriority,
  locationOf,
} from '../../models/proposal';

/** Cuántas auditorías recientes se muestran. */
const RECENT_AUDITS = 5;

/**
 * Los tickets que proponen los agentes, aparte de tus tareas hasta que decides: los aceptas (se
 * vuelven una tarea local del proyecto de tareas que elijas) o los descartas con un motivo, que el
 * auditor lee para no repetirlos. Desde aquí también se lanza el auditor sobre un proyecto.
 */
@Component({
  selector: 'app-proposals-page',
  imports: [
    ReactiveFormsModule,
    TimeAgoPipe,
    Alert,
    Badge,
    Button,
    Dialog,
    EmptyState,
    FormField,
    PageHeader,
    SegmentedControl,
    Select,
    Skeleton,
    Textarea,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './proposals-page.html',
  styleUrl: './proposals-page.scss',
})
export class ProposalsPage {
  protected readonly store = inject(ProposalsStore);
  protected readonly audits = inject(AuditsStore);
  private readonly taskProjects = inject(TaskProjectsStore);

  protected readonly kindLabels = KIND_LABELS;
  protected readonly severityLabels = SEVERITY_LABELS;
  protected readonly severityTones = SEVERITY_TONES;
  protected readonly effortLabels = EFFORT_LABELS;
  protected readonly locationOf = locationOf;

  /** Solo los proyectos con enlace al repositorio se pueden clonar en el servidor. */
  private readonly projects = toSignal(
    inject(ProjectsApi)
      .list()
      .pipe(catchError(() => of([]))),
    { initialValue: [] },
  );
  protected readonly projectOptions = computed<SelectOption[]>(() =>
    this.projects()
      .filter((project) => project.repoUrl)
      .map((project) => ({ value: project.repo, label: `${project.name} (${project.repo})` })),
  );
  protected readonly repo = new FormControl('', { nonNullable: true });
  private readonly pickedRepo = toSignal(this.repo.valueChanges, { initialValue: '' });
  protected readonly canAudit = computed(
    () =>
      !!this.pickedRepo() &&
      !this.audits.runningRepos().has(this.pickedRepo()) &&
      this.audits.starting() === null,
  );
  protected readonly recentAudits = computed(() => this.audits.audits().slice(0, RECENT_AUDITS));

  protected readonly status = signal<ProposalStatus>('proposed');
  private readonly counts = computed(() => {
    const counts: Record<ProposalStatus, number> = { proposed: 0, accepted: 0, discarded: 0 };
    for (const proposal of this.store.proposals()) counts[proposal.status]++;
    return counts;
  });
  protected readonly statusOptions = computed<SegmentOption[]>(() => [
    { value: 'proposed', label: `Pendientes (${this.counts().proposed})` },
    { value: 'accepted', label: `Aceptadas (${this.counts().accepted})` },
    { value: 'discarded', label: `Descartadas (${this.counts().discarded})` },
  ]);
  protected readonly visible = computed(() =>
    this.store
      .proposals()
      .filter((proposal) => proposal.status === this.status())
      .sort(byPriority),
  );

  // Aceptar: en qué proyecto de tareas queda.
  protected readonly accepting = signal<Proposal | null>(null);
  protected readonly taskProject = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required],
  });
  protected readonly taskProjectOptions = computed<SelectOption[]>(() =>
    this.taskProjects.projects().map((project) => ({ value: project.id, label: project.name })),
  );

  // Descartar: por qué.
  protected readonly discarding = signal<Proposal | null>(null);
  protected readonly reason = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, Validators.maxLength(1000)],
  });

  protected readonly saving = signal(false);
  protected readonly dialogError = signal<string | null>(null);

  constructor() {
    void this.store.load(true);
    void this.audits.load(true);
    void this.taskProjects.load();
    this.audits.watch(inject(DestroyRef), () => void this.store.refresh());
  }

  protected reload(): void {
    void this.store.load(true);
  }

  protected setStatus(value: string): void {
    this.status.set(value as ProposalStatus);
  }

  protected async audit(): Promise<void> {
    if (this.canAudit()) await this.audits.start(this.repo.value);
  }

  protected openAccept(proposal: Proposal): void {
    this.dialogError.set(null);
    const options = this.taskProjectOptions();
    this.taskProject.reset(options.length === 1 ? String(options[0].value) : '');
    this.accepting.set(proposal);
  }

  protected openDiscard(proposal: Proposal): void {
    this.dialogError.set(null);
    this.reason.reset('');
    this.discarding.set(proposal);
  }

  protected async confirmAccept(): Promise<void> {
    const proposal = this.accepting();
    if (!proposal || this.taskProject.invalid) {
      this.taskProject.markAsTouched();
      return;
    }
    await this.run(async () => {
      await this.store.accept(proposal, this.taskProject.value);
      this.accepting.set(null);
    });
  }

  protected async confirmDiscard(): Promise<void> {
    const proposal = this.discarding();
    if (!proposal || this.reason.invalid || !this.reason.value.trim()) {
      this.reason.markAsTouched();
      return;
    }
    await this.run(async () => {
      await this.store.discard(proposal, this.reason.value.trim());
      this.discarding.set(null);
    });
  }

  protected auditSummary(run: AuditRun): string {
    if (run.status === 'running') return 'Auditando…';
    if (run.status === 'failed') return run.error ?? 'Falló.';
    if (run.found === 0) return 'No encontró nada que valga un ticket.';
    const found = run.found === 1 ? '1 hallazgo' : `${run.found} hallazgos`;
    const kept = run.kept === 1 ? '1 resistió la revisión' : `${run.kept} resistieron la revisión`;
    const created = run.created === 1 ? '1 propuesta nueva' : `${run.created} propuestas nuevas`;
    return `${found}, ${kept}, ${created}.`;
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.saving.set(true);
    this.dialogError.set(null);
    try {
      await action();
    } catch (error) {
      this.dialogError.set(errorMessage(error));
    } finally {
      this.saving.set(false);
    }
  }
}
