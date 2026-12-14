import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { AgentsStore, agentLabel } from '@ai-agents/index';
import { Alert } from '@shared/ui/alert/alert';
import { Badge } from '@shared/ui/badge/badge';
import { Button } from '@shared/ui/button/button';
import { ConfirmDialog } from '@shared/ui/confirm-dialog/confirm-dialog';
import { STOP_EXECUTION_CONFIRM } from '../../components/stop-confirm';
import { Icon } from '@shared/ui/icon/icon';
import { IconButton } from '@shared/ui/icon-button/icon-button';
import { IconName } from '@shared/ui/icon/icons';
import { PageHeader } from '@shared/ui/page-header/page-header';
import { Skeleton } from '@shared/ui/skeleton/skeleton';
import { Spinner } from '@shared/ui/spinner/spinner';
import { ExecutionChat } from '../../components/execution-chat/execution-chat';
import { QuestionCard } from '../../components/question-card/question-card';
import { TicketQuestions } from '../../components/ticket-questions/ticket-questions';
import { TicketBoard } from '../../components/ticket-board/ticket-board';
import { FinalReviewPanel } from '../../components/final-review-panel/final-review-panel';
import { TicketPanel } from '../../components/ticket-panel/ticket-panel';
import { ExecutionChatStore } from '../../data-access/execution-chat.store';
import { ExecutionStore } from '../../data-access/execution.store';
import { activityOf } from '../../models/activity';
import { describeUsage } from '../../models/usage';
import {
  BoardCard,
  EXECUTION_STATUS_LABEL,
  EXECUTION_STATUS_TONE,
  ExecutionDetail,
  FinalReviewFinding,
  JobSummary,
  STAGE_LABEL,
  StageStatus,
  Worker,
  executionProgress,
} from '../../models/execution';

const STAGE_ICON: Record<StageStatus, IconName | null> = {
  pending: 'circle-dot',
  running: null,
  done: 'check',
  failed: 'x',
};

const CHAT_WIDTH_KEY = 'workbench.execution.chat-width';
const MIN_CHAT_WIDTH = 320;
const DEFAULT_CHAT_WIDTH = 420;
/** Lo más que ocupa el chat: el resto de la pantalla es de la ejecución. */
const MAX_CHAT_SHARE = 0.7;

function readChatWidth(): number {
  try {
    const saved = Number(localStorage.getItem(CHAT_WIDTH_KEY));
    if (saved >= MIN_CHAT_WIDTH) return saved;
  } catch {
    // sin almacenamiento
  }
  return DEFAULT_CHAT_WIDTH;
}

/** Lo que se abre en el panel cuando no es un ticket: el registro de crear los tickets y de subir la rama. */
const GENERAL = 'general';

/**
 * Una ejecución de tarea como un tablero de tickets: cada tarjeta muestra qué trabajador la tiene, y
 * al abrirla se ve su detalle, su historia y lo que hizo cada trabajador. Se actualiza sola mientras
 * está en marcha.
 */
@Component({
  selector: 'app-execution-page',
  imports: [
    RouterLink,
    Alert,
    Badge,
    Button,
    Icon,
    IconButton,
    PageHeader,
    Skeleton,
    Spinner,
    ExecutionChat,
    QuestionCard,
    TicketQuestions,
    TicketBoard,
    FinalReviewPanel,
    TicketPanel,
  ],
  providers: [ExecutionStore, ExecutionChatStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './execution-page.html',
  styleUrl: './execution-page.scss',
})
export class ExecutionPage {
  /** Viene de la ruta `:id`. */
  readonly id = input.required<string>();

  protected readonly store = inject(ExecutionStore);
  /** El chat de Lucy: su estado (abierto, sin leer) vive aquí, en el store que provee la página. */
  protected readonly chat = inject(ExecutionChatStore);
  private readonly agents = inject(AgentsStore);
  private readonly confirm = inject(ConfirmDialog);
  private readonly destroyRef = inject(DestroyRef);

  /** Se llegó desde la lista de ejecuciones (el enlace lo marca en el estado del historial): el botón de volver va allá. */
  protected readonly fromList = history.state?.from === 'executions';

  protected readonly statusLabel = EXECUTION_STATUS_LABEL;
  protected readonly statusTone = EXECUTION_STATUS_TONE;
  protected readonly stageLabel = STAGE_LABEL;
  protected readonly stageIcon = STAGE_ICON;

  /** Ancho del cajón del chat, en píxeles; se cambia arrastrando su borde izquierdo y se recuerda. */
  protected readonly chatWidth = signal(readChatWidth());

  /** El ticket abierto en el panel (su id), o `general`; `null` = panel cerrado. */
  protected readonly openId = signal<string | null>(null);

  /** Cómo se muestra un agente; sin conocerlo, un nombre genérico. */
  protected readonly workerName = (job: JobSummary): string =>
    this.workerOf(job)?.name ?? 'Un trabajador';

  /** El proyecto (`org/repo`) por el que se filtra el tablero; `null` = todos. */
  protected readonly repoFilter = signal<string | null>(null);

  /** Las tarjetas que muestra el tablero: todas, o las del proyecto elegido en los chips. */
  protected readonly visibleCards = computed(() => {
    const filter = this.repoFilter();
    const detail = this.store.detail();
    if (!filter || !detail) return this.cards();
    return this.cards().filter((card) => (card.ticket.repo ?? detail.repo.fullName) === filter);
  });

  /** Las tarjetas del tablero: cada ticket con quién lo tiene ahora. */
  protected readonly cards = computed<BoardCard[]>(() => {
    const detail = this.store.detail();
    if (!detail) return [];
    const defaultDeveloper = this.agents.defaultAgentOf('task-developer');
    // Los tickets que Lucy creó o cambió en el borrador y cuyo cambio sigue en pie.
    const byLucy = new Set(
      (detail.changes ?? [])
        .filter((change) => change.by === 'lucy' && !change.undone && change.kind !== 'remove')
        .map((change) => change.ticketId),
    );

    return detail.tickets.map((ticket, index) => {
      const mine = detail.jobs.filter((job) => job.ticketId === ticket.id);
      const last = (kind: 'develop' | 'review') => mine.filter((job) => job.kind === kind).at(-1);
      const job =
        ticket.status === 'developing'
          ? last('develop')
          : ticket.status === 'reviewing' || ticket.status === 'done'
            ? last('review')
            : ticket.status === 'failed'
              ? mine.at(-1)
              : undefined;

      let worker = job ? this.workerOf(job) : null;
      let upcoming = false;
      // Un ticket que espera su turno es del desarrollador de ahora, que lo tomará.
      if (!worker && ticket.status === 'pending') {
        const developer =
          this.agents.agents().find((agent) => agent.id === ticket.developerId) ?? defaultDeveloper;
        if (developer) {
          worker = { name: agentLabel(developer), avatar: developer.avatar ?? null };
          upcoming = true;
        }
      }
      // Con varios repositorios, cada tarjeta dice en cuál se desarrolla.
      const repo =
        detail.repos.length > 1 ? (ticket.repo ?? detail.repo.fullName).split('/').pop() : null;
      return { ticket, number: index + 1, worker, repo, upcoming, byLucy: byLucy.has(ticket.id) };
    });
  });

  /** Quiénes pueden desarrollar y revisar, para repartir los tickets antes de empezar. */
  protected readonly developers = computed(() =>
    this.agents
      .agents()
      .filter((agent) => agent.module === 'task-developer' && agent.provider === 'claude'),
  );
  protected readonly reviewers = computed(() =>
    this.agents
      .agents()
      .filter((agent) => agent.module === 'task-reviewer' && agent.provider === 'claude'),
  );

  /** Las tarjetas con una pregunta de un desarrollador que espera respuesta. */
  protected readonly questions = computed(() =>
    this.cards().filter((card) => !!card.ticket.question),
  );

  /** Lucy, quien escala las preguntas, con el nombre y la imagen con que se ve en la app. */
  protected readonly lucy = computed(() => this.agents.assistantOf('task-tickets'));

  /** Lo que el chat de Lucy necesita saber para avisar de una pregunta nueva. */
  /** Las dudas que dejaron los agentes al avanzar: Lucy las comenta en su chat. */
  protected readonly chatDoubts = computed(() =>
    this.cards().flatMap((card) =>
      (card.ticket.doubts ?? []).map((doubt) => ({
        id: doubt.id,
        from: doubt.from,
        ticket: card.number,
        text: doubt.text,
      })),
    ),
  );

  protected readonly chatQuestions = computed(() =>
    this.questions().flatMap((card) =>
      card.ticket.question
        ? [
            {
              id: card.ticket.question.id,
              from: card.ticket.question.from,
              ticket: card.number,
              text: card.ticket.question.text,
            },
          ]
        : [],
    ),
  );

  /** Lo que gastó la ejecución, para la franja de resumen. */
  protected readonly consumption = computed(() => describeUsage(this.store.detail()?.usage));

  protected readonly progress = computed(() => {
    const tickets = this.store.detail()?.tickets ?? [];
    const done = tickets.filter((ticket) => ticket.status === 'done').length;
    return {
      done,
      total: tickets.length,
      percent: tickets.length ? Math.round((done / tickets.length) * 100) : 0,
    };
  });

  /** El ticket abierto, o `null` si está cerrado o es el registro general. */
  protected readonly panelCard = computed(
    () => this.cards().find((card) => card.ticket.id === this.openId()) ?? null,
  );

  /** Los trabajos que muestra el panel: los del ticket o, en el general, los que no son de un ticket. */
  protected readonly panelJobs = computed(() => {
    const jobs = this.store.detail()?.jobs ?? [];
    return this.openId() === GENERAL
      ? jobs.filter(
          (job) => job.kind === 'tickets' || job.kind === 'publish' || job.kind === 'final',
        )
      : jobs.filter((job) => job.ticketId === this.openId());
  });

  protected readonly panelEvents = computed(() => {
    if (!this.panelCard()) return [];
    const jobs = this.store.detail()?.jobs ?? [];
    return activityOf(
      [...jobs.filter((job) => job.kind === 'tickets'), ...this.panelJobs()],
      this.workerName,
    );
  });

  protected readonly panelTitle = computed(
    () => this.panelCard()?.ticket.title ?? 'Registro general',
  );

  constructor() {
    void this.agents.load();

    effect(() => {
      const id = this.id();
      untracked(() => void this.store.load(id, this.destroyRef));
    });
  }

  /**
   * Los repositorios con PR. Un primario sin cambios hereda el enlace del repo que sí publicó (queda el
   * mismo en ambos), así que de los enlaces repetidos se muestra solo el último.
   */
  /** Pulsar el chip de un proyecto filtra el tablero por él; pulsarlo otra vez lo quita. */
  protected toggleRepo(fullName: string): void {
    this.repoFilter.update((current) => (current === fullName ? null : fullName));
  }

  /** Cuántos tickets tiene un proyecto (los que no dicen repo son del principal). */
  protected ticketsOf(execution: ExecutionDetail, fullName: string): number {
    return execution.tickets.filter(
      (ticket) => (ticket.repo ?? execution.repo.fullName) === fullName,
    ).length;
  }

  protected pullRequests(execution: ExecutionDetail) {
    return execution.repos.filter(
      (target, index) =>
        target.pullRequestUrl &&
        !execution.repos
          .slice(index + 1)
          .some((other) => other.pullRequestUrl === target.pullRequestUrl),
    );
  }

  /** Dónde va la ejecución, en una frase. */
  protected activity(execution: ExecutionDetail): string {
    switch (execution.status) {
      case 'running':
        return executionProgress(execution) ?? '';
      case 'draft':
        if (this.intakeQuestion()) return 'Lucy te hizo una pregunta antes de crear los tickets.';
        return this.ticketsRunning(execution)
          ? `Lucy está creando los tickets a partir ${execution.intake ? 'de la tarea' : 'del plan'}…`
          : 'Los tickets están pendientes y ya asignados. Ajústalos con Lucy, abre uno para cambiar quién lo hace y pulsa Ejecutar.';
      case 'completed':
        return 'Todos los tickets están hechos y la pull request está abierta.';
      case 'failed':
        return 'Se detuvo. Puedes reintentar desde donde quedó.';
      case 'cancelled':
        return 'Se canceló antes de terminar.';
    }
  }

  protected open(id: string): void {
    this.openId.set(id);
    const last = this.panelJobs().at(-1);
    if (last) void this.store.selectJob(last.id);
  }

  protected openGeneral(): void {
    this.open(GENERAL);
  }

  protected closePanel(): void {
    this.openId.set(null);
  }

  protected pickJob(jobId: string): void {
    void this.store.selectJob(jobId);
  }

  protected async cancel(): Promise<void> {
    const confirmed = await this.confirm.ask(STOP_EXECUTION_CONFIRM);
    if (confirmed) await this.store.cancel();
  }

  /** Una nota del usuario para quien trabaje el ticket abierto. */
  protected leaveNote(text: string): void {
    const ticketId = this.panelCard()?.ticket.id;
    if (ticketId) void this.store.addNote(ticketId, text);
  }

  /** El usuario reabre el ticket abierto (ya hecho) con una nota de lo que hay que corregir. */
  protected reopen(text: string): void {
    const ticketId = this.panelCard()?.ticket.id;
    if (ticketId) void this.store.reopenTicket(ticketId, text);
  }

  /** Descarta el ticket abierto, después de confirmarlo. */
  protected async discard(): Promise<void> {
    const ticket = this.panelCard()?.ticket;
    if (!ticket) return;
    const confirmed = await this.confirm.ask({
      title: 'Descartar el ticket',
      message: `Se quita «${ticket.title}» y la ejecución sigue sin él. Solo se puede si no dejó cambios en la rama.`,
      confirmLabel: 'Descartar',
      tone: 'danger',
    });
    if (confirmed && (await this.store.discardTicket(ticket.id))) this.closePanel();
  }

  /** Pide la revisión de toda la rama. */
  protected requestFinalReview(): void {
    void this.store.requestFinalReview();
  }

  /** Convierte un hallazgo de la revisión final en un ticket de corrección. */
  protected fixFinding(finding: FinalReviewFinding): void {
    const issue = finding.issue.replace(/\s+/g, ' ').trim();
    void this.store.addTickets([
      {
        title: `Corregir: ${issue}`.slice(0, 120),
        description: [
          finding.issue,
          finding.suggestion ? `Qué cambiar: ${finding.suggestion}` : '',
          finding.file ? `Archivo: ${finding.file}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
        level: 'medium',
        ...(finding.file ? { files: [finding.file] } : {}),
      },
    ]);
  }

  protected answer(reply: { ticketId: string; text: string }): void {
    void this.store.answer(reply.ticketId, reply.text);
  }

  /** Lo que Lucy preguntó antes de crear los tickets y todavía espera respuesta. */
  protected readonly intakeQuestion = computed(() => {
    const execution = this.store.detail();
    return execution?.status === 'draft' ? (execution.intake?.question ?? null) : null;
  });

  protected answerIntake(text: string): void {
    void this.store.answerIntake(text);
  }

  /** Lucy todavía está creando los tickets. */
  protected ticketsRunning(execution: ExecutionDetail): boolean {
    return execution.stages.some((stage) => stage.key === 'tickets' && stage.status === 'running');
  }

  /** Algo se está haciendo ahora: el desarrollo, o Lucy creando los tickets del borrador. */
  protected working(execution: ExecutionDetail): boolean {
    return execution.status === 'running' || this.ticketsRunning(execution);
  }

  /** Por qué el play no se puede pulsar todavía; `null` si se puede. */
  protected playBlocker(execution: ExecutionDetail): string | null {
    if (this.ticketsRunning(execution)) return 'Lucy todavía está creando los tickets';
    if (this.intakeQuestion()) return 'Lucy espera tu respuesta';
    if (!this.cards().some((card) => card.ticket.status === 'pending')) {
      return 'No hay tickets por ejecutar';
    }
    return null;
  }

  /** Arrastrar el borde del chat para ensancharlo o achicarlo: el cajón está pegado a la derecha, así que su ancho es lo que falta hasta el cursor. */
  protected dragChat(event: PointerEvent): void {
    event.preventDefault();
    const move = (moved: PointerEvent) =>
      this.setChatWidth(window.innerWidth - moved.clientX, false);
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      this.setChatWidth(this.chatWidth(), true);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  }

  /** Con el teclado: la flecha izquierda lo ensancha y la derecha lo achica. */
  protected nudgeChat(event: KeyboardEvent): void {
    const step = event.key === 'ArrowLeft' ? 24 : event.key === 'ArrowRight' ? -24 : 0;
    if (!step) return;
    event.preventDefault();
    this.setChatWidth(this.chatWidth() + step, true);
  }

  private setChatWidth(pixels: number, save: boolean): void {
    const max = Math.max(MIN_CHAT_WIDTH, Math.floor(window.innerWidth * MAX_CHAT_SHARE));
    const width = Math.min(max, Math.max(MIN_CHAT_WIDTH, Math.round(pixels)));
    this.chatWidth.set(width);
    if (!save) return;
    try {
      localStorage.setItem(CHAT_WIDTH_KEY, String(width));
    } catch {
      // sin almacenamiento: el ancho vale mientras la página siga abierta
    }
  }

  protected begin(): void {
    void this.store.begin();
  }

  /** Cambia quién desarrolla o revisa el ticket abierto en el modal. */
  protected assignOpen(change: { developerId?: string; reviewerId?: string }): void {
    const ticketId = this.panelCard()?.ticket.id;
    if (ticketId) void this.store.assign(ticketId, change);
  }

  protected retry(): void {
    void this.store.retry();
  }

  /** El trabajador que hizo un trabajo: por su id y, en los trabajos viejos, por su nombre técnico. */
  private workerOf(job: JobSummary): Worker | null {
    const agent = this.agents
      .agents()
      .find(
        (candidate) =>
          (job.agentId !== null && candidate.id === job.agentId) ||
          (job.agentId === null && job.agentName !== null && candidate.name === job.agentName),
      );
    return agent ? { name: agentLabel(agent), avatar: agent.avatar ?? null } : null;
  }
}
