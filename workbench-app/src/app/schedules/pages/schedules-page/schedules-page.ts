import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { catchError, of } from 'rxjs';
import { errorMessage } from '@core/api/api-error';
import { ProjectsApi } from '@projects/index';
import { AuditsStore, RunList } from '@proposals/index';
import { TimeAgoPipe } from '@shared/pipes/time-ago';
import { Alert } from '@shared/ui/alert/alert';
import { Badge } from '@shared/ui/badge/badge';
import { Button } from '@shared/ui/button/button';
import { Checkbox } from '@shared/ui/checkbox/checkbox';
import { ChipOption, ChipPicker } from '@shared/ui/chip-picker/chip-picker';
import { ConfirmDialog } from '@shared/ui/confirm-dialog/confirm-dialog';
import { Dialog } from '@shared/ui/dialog/dialog';
import { EmptyState } from '@shared/ui/empty-state/empty-state';
import { FormField } from '@shared/ui/form-field/form-field';
import { PageHeader } from '@shared/ui/page-header/page-header';
import { Select, SelectOption } from '@shared/ui/select/select';
import { Skeleton } from '@shared/ui/skeleton/skeleton';
import { TextInput } from '@shared/ui/text-input/text-input';
import { SchedulesStore } from '../../data-access/schedules.store';
import {
  DAY_OPTIONS,
  Schedule,
  ScheduleTarget,
  TARGET_OPTIONS,
  describeSchedule,
  targetLabel,
} from '../../models/schedule';

/** La zona horaria del navegador: la de quien programa. */
function localTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Santiago';
}

/** Cuántas corridas se muestran en el historial. */
const HISTORY = 20;

/**
 * El programador: cuándo corren solos los agentes nube (el auditor y el de ideas) y sobre qué proyectos. Un freno general los
 * detiene a todos; «Ejecutar ahora» lanza uno aunque esté pausado. Abajo, el historial de corridas con su costo y resultado.
 */
@Component({
  selector: 'app-schedules-page',
  imports: [
    ReactiveFormsModule,
    TimeAgoPipe,
    Alert,
    Badge,
    Button,
    Checkbox,
    ChipPicker,
    Dialog,
    EmptyState,
    FormField,
    PageHeader,
    RunList,
    Select,
    Skeleton,
    TextInput,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './schedules-page.html',
  styleUrl: './schedules-page.scss',
})
export class SchedulesPage {
  protected readonly store = inject(SchedulesStore);
  protected readonly audits = inject(AuditsStore);
  private readonly confirm = inject(ConfirmDialog);

  protected readonly targetLabel = targetLabel;
  protected readonly describe = describeSchedule;
  protected readonly targetOptions: SelectOption[] = [...TARGET_OPTIONS];
  protected readonly dayOptions: ChipOption[] = DAY_OPTIONS.map((day) => ({
    value: String(day.value),
    label: day.label,
  }));

  /** Solo los proyectos con enlace al repositorio se pueden clonar en el servidor. */
  private readonly projects = toSignal(
    inject(ProjectsApi)
      .list()
      .pipe(catchError(() => of([]))),
    { initialValue: [] },
  );
  protected readonly projectOptions = computed<ChipOption[]>(() =>
    this.projects()
      .filter((project) => project.repoUrl)
      .map((project) => ({ value: project.repo, label: project.name })),
  );
  protected readonly history = computed(() => this.audits.audits().slice(0, HISTORY));

  // El diálogo de crear o editar.
  protected readonly editing = signal<Schedule | 'new' | null>(null);
  protected readonly repos = signal<string[]>([]);
  protected readonly days = signal<string[]>([]);
  protected readonly form = new FormGroup({
    target: new FormControl<ScheduleTarget>('auditor', { nonNullable: true }),
    time: new FormControl('03:00', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/^([01]\d|2[0-3]):[0-5]\d$/)],
    }),
    timezone: new FormControl(localTimezone(), {
      nonNullable: true,
      validators: [Validators.required],
    }),
    firstWeekOnly: new FormControl(false, { nonNullable: true }),
    active: new FormControl(true, { nonNullable: true }),
  });
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);

  constructor() {
    void this.store.load(true);
    void this.store.loadSettings();
    void this.audits.load(true);
    this.audits.watch(inject(DestroyRef), () => void this.store.load(true));
  }

  protected reload(): void {
    void this.store.load(true);
  }

  protected projectNames(schedule: Schedule): string {
    const names = new Map(this.projects().map((project) => [project.repo, project.name]));
    return schedule.repos.map((repo) => names.get(repo) ?? repo).join(', ');
  }

  protected openNew(): void {
    this.form.reset({
      target: 'auditor',
      time: '03:00',
      timezone: localTimezone(),
      firstWeekOnly: false,
      active: true,
    });
    const options = this.projectOptions();
    this.repos.set(options.length === 1 ? [options[0].value] : []);
    this.days.set(['1', '4']);
    this.formError.set(null);
    this.editing.set('new');
  }

  protected openEdit(schedule: Schedule): void {
    this.form.reset({
      target: schedule.target,
      time: schedule.time,
      timezone: schedule.timezone,
      firstWeekOnly: schedule.firstWeekOnly,
      active: schedule.active,
    });
    this.repos.set([...schedule.repos]);
    this.days.set(schedule.days.map(String));
    this.formError.set(null);
    this.editing.set(schedule);
  }

  protected async submit(): Promise<void> {
    const editing = this.editing();
    if (!editing) return;
    if (this.form.invalid || this.repos().length === 0 || this.days().length === 0) {
      this.form.markAllAsTouched();
      this.formError.set('Elige al menos un proyecto, un día y una hora válida.');
      return;
    }
    this.saving.set(true);
    this.formError.set(null);
    try {
      const value = this.form.getRawValue();
      await this.store.save(
        { ...value, repos: this.repos(), days: this.days().map(Number) },
        editing === 'new' ? null : editing,
      );
      this.editing.set(null);
    } catch (error) {
      this.formError.set(errorMessage(error));
    } finally {
      this.saving.set(false);
    }
  }

  protected toggle(schedule: Schedule): void {
    void this.store.toggle(schedule);
  }

  protected async runNow(schedule: Schedule): Promise<void> {
    await this.store.runNow(schedule);
    await this.audits.load(true);
  }

  protected setPaused(paused: boolean): void {
    void this.store.setPaused(paused);
  }

  protected async remove(schedule: Schedule): Promise<void> {
    const confirmed = await this.confirm.ask({
      title: 'Eliminar horario',
      message: `¿Eliminar el horario de ${targetLabel(schedule.target)} (${describeSchedule(schedule)})? Las corridas ya hechas quedan en el historial.`,
      confirmLabel: 'Eliminar',
      tone: 'danger',
    });
    if (confirmed) await this.store.remove(schedule);
  }
}
