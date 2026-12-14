import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { Agent, agentLabel, levelLabel } from '@ai-agents/index';
import { TimeAgoPipe } from '@shared/pipes/time-ago';
import { Alert } from '@shared/ui/alert/alert';
import { Avatar } from '@shared/ui/avatar/avatar';
import { Badge } from '@shared/ui/badge/badge';
import { Button } from '@shared/ui/button/button';
import { Icon } from '@shared/ui/icon/icon';
import { IconButton } from '@shared/ui/icon-button/icon-button';
import { MarkdownViewer } from '@shared/ui/markdown-viewer/markdown-viewer';
import { ActivityEvent } from '../../models/activity';
import {
  BoardCard,
  JOB_STATUS_LABEL,
  JOB_STATUS_TONE,
  JobSummary,
  JOB_LABEL,
  TICKET_STATUS_LABEL,
  TICKET_STATUS_TONE,
  TicketVerification,
} from '../../models/execution';

export type PanelTab = 'detail' | 'activity' | 'logs';

/**
 * El modal de un ticket (o del «registro general»): su detalle, su historia y el registro de lo que hizo cada
 * trabajador. Sin ticket solo muestra el registro.
 */
@Component({
  selector: 'app-ticket-panel',
  imports: [TimeAgoPipe, Alert, Avatar, Badge, Button, Icon, IconButton, MarkdownViewer],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'dismissed.emit()' },
  templateUrl: './ticket-panel.html',
  styleUrl: './ticket-panel.scss',
})
export class TicketPanel {
  /** El ticket abierto; `null` = registro general. */
  readonly card = input<BoardCard | null>(null);
  readonly title = input.required<string>();
  readonly branch = input('');
  /** Los trabajos que se pueden ver en el registro. */
  readonly jobs = input.required<readonly JobSummary[]>();
  readonly events = input<readonly ActivityEvent[]>([]);
  readonly logs = input('');
  readonly selectedJobId = input<string | null>(null);
  /** Cómo se muestra el agente que hizo un trabajo. */
  readonly workerName = input<(job: JobSummary) => string>(() => '');

  /** Mientras se guarda algo, para no mandar dos veces la misma nota. */
  readonly busy = input(false);
  /** La ejecución terminó: un ticket hecho se puede reabrir con una nota. */
  readonly reopenable = input(false);
  /** Quiénes pueden desarrollar y revisar, y si se puede cambiar quién lo hace (solo un ticket pendiente de un borrador). */
  readonly developers = input<readonly Agent[]>([]);
  readonly reviewers = input<readonly Agent[]>([]);
  readonly assignable = input(false);

  readonly dismissed = output();
  /** El usuario cambió quién desarrolla o revisa este ticket. */
  readonly assigned = output<{ developerId?: string; reviewerId?: string }>();
  readonly selectJob = output<string>();
  /** El usuario deja una nota para el agente de este ticket. */
  readonly noteAdded = output<string>();
  /** El usuario reabre este ticket (ya hecho) con una nota de lo que hay que corregir. */
  readonly reopened = output<string>();
  /** La ejecución falló: un ticket sin terminar y sin commits se puede descartar para seguir sin él. */
  readonly discardable = input(false);
  readonly discarded = output();

  private readonly picked = signal<PanelTab | null>(null);
  /** Sin ticket no hay detalle ni historia: solo el registro. */
  protected readonly tab = computed<PanelTab>(() =>
    this.card() ? (this.picked() ?? 'detail') : 'logs',
  );
  protected readonly tabs = computed<{ id: PanelTab; label: string }[]>(() =>
    this.card()
      ? [
          { id: 'detail', label: 'Detalle' },
          { id: 'activity', label: 'Actividad' },
          { id: 'logs', label: 'Registro' },
        ]
      : [{ id: 'logs', label: 'Registro' }],
  );

  protected readonly selectedJob = computed(
    () => this.jobs().find((job) => job.id === this.selectedJobId()) ?? null,
  );

  /** «Rebecca · Simple», para que se sepa para qué sirve cada uno. */
  protected describe(agent: Agent): string {
    const level = levelLabel(agent.level);
    return level ? `${agentLabel(agent)} · ${level}` : agentLabel(agent);
  }

  protected pickWorker(field: 'developerId' | 'reviewerId', event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    if (value && value !== this.card()?.ticket[field]) this.assigned.emit({ [field]: value });
  }

  protected readonly statusLabel = TICKET_STATUS_LABEL;
  protected readonly statusTone = TICKET_STATUS_TONE;
  protected readonly jobStatusLabel = JOB_STATUS_LABEL;
  protected readonly jobStatusTone = JOB_STATUS_TONE;

  protected pick(tab: PanelTab): void {
    this.picked.set(tab);
  }

  protected sendNote(box: HTMLTextAreaElement, reopen: boolean): void {
    const text = box.value.trim();
    if (!text) return;
    if (reopen) this.reopened.emit(text);
    else this.noteAdded.emit(text);
    box.value = '';
  }

  /** Una lista de textos como lista de Markdown (los criterios y las correcciones traen formato). */
  protected list(items: readonly string[]): string {
    return items.map((item) => `- ${item}`).join('\n');
  }

  /** Qué pasó con el ticket por una verificación que falla. */
  protected verificationNote(verification: TicketVerification): string {
    if (verification.fixes === 0) return 'Se corrió sobre lo último que se desarrolló.';
    const times = verification.fixes === 1 ? 'una vez' : `${verification.fixes} veces`;
    return `El ticket volvió ${times} al desarrollador para arreglarla, sin gastar una revisión.`;
  }

  /** Las rutas, en código para que los guiones bajos no se lean como énfasis. */
  protected paths(files: readonly string[] | undefined): string {
    return this.list((files ?? []).map((file) => `\`${file}\``));
  }

  /** «Desarrollo · David (intento 2)». */
  protected jobLabel(job: JobSummary): string {
    const who = this.workerName()(job);
    const retry = job.attempt > 1 ? ` (intento ${job.attempt})` : '';
    return `${JOB_LABEL[job.kind]}${who ? ` · ${who}` : ''}${retry}`;
  }
}
