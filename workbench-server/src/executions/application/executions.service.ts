import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DomainError } from '@core/domain/domain.error';
import { Execution } from '@executions/domain/entities/execution.entity';
import { ExecutionTarget } from '@executions/domain/entities/execution.props';
import {
  ExecutionTicket,
  StageKey,
} from '@executions/domain/entities/execution.props';
import {
  type AppliedAction,
  type LucyAction,
  type RejectedAction,
} from '@executions/domain/chat-actions';
import { Job } from '@executions/domain/entities/job.entity';
import {
  isSideJob,
  JobKind,
  JobPayload,
} from '@executions/domain/entities/job.props';
import {
  parseDecision,
  parseDoubts,
  parseObjection,
  parseFinalReview,
  parseIntakeQuestion,
  parseQuestion,
  parseReview,
  parseTickets,
  type TicketDraft,
} from '@executions/domain/json-output';
import {
  buildBranchNamePrompt,
  buildDevelopPrompt,
  buildFinalReviewPrompt,
  buildPullRequestDescription,
  buildPullRequestTitlePrompt,
  buildQuestionPrompt,
  buildReviewPrompt,
  buildTicketsPrompt,
  directRequestOf,
  MAX_INTAKE_QUESTIONS,
  MAX_REVIEW_ROUNDS,
  MAX_VERIFICATION_FIXES,
  cleanPullRequestTitle,
  MAX_TICKETS,
  referenceText,
  relatedBranchesBlock,
} from '@executions/domain/prompts';
import { mentionedTicketKeys } from '@core/text/ticket-mentions';
import {
  branchNameFor,
  branchTypeOf,
  MAX_REPOS,
  parseRepo,
  type BranchType,
} from '@executions/domain/repo';
import {
  EXECUTION_REPOSITORY_PORT,
  type ExecutionRepositoryPort,
} from '@executions/domain/ports/execution-repository.port';
import {
  JOB_REPOSITORY_PORT,
  type JobRepositoryPort,
} from '@executions/domain/ports/job-repository.port';
import {
  AGENTS_GATEWAY_PORT,
  PLANS_GATEWAY_PORT,
  PULL_REQUESTS_GATEWAY_PORT,
  RECIPES_GATEWAY_PORT,
  TASKS_GATEWAY_PORT,
  type AgentsGatewayPort,
  type ExecutionAgentModule,
  type PlansGatewayPort,
  type PullRequestsGatewayPort,
  type RecipesGatewayPort,
  type ExecutionTask,
  type ResolvedAgent,
  type TasksGatewayPort,
} from '@executions/domain/ports/gateways.port';

const MAX_SUMMARY_CHARS = 4000;
/** Preguntas que un desarrollador puede hacer en un mismo ticket: a la tercera se falla con lo que pasó. */
const MAX_QUESTIONS = 2;
/** Cuánto de la salida de la verificación se guarda en el ticket; el runner ya manda solo el final. */
const MAX_VERIFICATION_CHARS = 4000;
/** Cuántas dudas se guardan por ticket: las más recientes. */
const MAX_DOUBTS = 5;

/** Cuántos tickets se pueden sumar de una vez a una ejecución terminada, y cuántos puede tener en total. */
const MAX_ADDED_TICKETS = 5;
const MAX_TICKETS_IN_TOTAL = 15;

const AGENT_OF: Record<
  Exclude<JobKind, 'publish' | 'chat' | 'cleanup'>,
  ExecutionAgentModule
> = {
  tickets: 'task-tickets',
  develop: 'task-developer',
  review: 'task-reviewer',
  final: 'task-final',
};

/**
 * Ejecuta una tarea con agentes: crea los tickets del plan, desarrolla cada uno en una misma rama,
 * lo hace revisar y abre una PR. El servidor solo decide qué sigue; el trabajo lo hace el runner.
 *
 * Es una máquina de estados guiada por eventos: cada trabajo que termina (`handleFinished`) decide
 * el siguiente. No hay bucles ni temporizadores aquí, así que sobrevive a un reinicio del servidor.
 */
@Injectable()
export class ExecutionsService {
  private readonly logger = new Logger(ExecutionsService.name);

  constructor(
    @Inject(EXECUTION_REPOSITORY_PORT)
    private readonly executions: ExecutionRepositoryPort,
    @Inject(JOB_REPOSITORY_PORT)
    private readonly jobs: JobRepositoryPort,
    @Inject(TASKS_GATEWAY_PORT)
    private readonly tasks: TasksGatewayPort,
    @Inject(PLANS_GATEWAY_PORT)
    private readonly plans: PlansGatewayPort,
    @Inject(AGENTS_GATEWAY_PORT)
    private readonly agents: AgentsGatewayPort,
    @Inject(PULL_REQUESTS_GATEWAY_PORT)
    private readonly pullRequests: PullRequestsGatewayPort,
    @Optional() private readonly config?: ConfigService,
    @Optional()
    @Inject(RECIPES_GATEWAY_PORT)
    private readonly recipes?: RecipesGatewayPort,
  ) {}

  /** Preguntas recién escaladas: Lucy las decide en segundo plano cuando ya se guardó la ejecución. */
  private readonly toDecide = new Map<string, string>();

  /**
   * Empieza a ejecutar la tarea con su último plan o, con `direct`, con lo que dice la tarea: Lucy la investiga y crea los
   * tickets sin pasar por el planificador. Revisa todo lo que puede fallar antes de encolar.
   */
  async start(
    issueId: string,
    options: {
      branchType?: BranchType;
      openPullRequest?: boolean;
      direct?: boolean;
    } = {},
  ): Promise<Execution> {
    const task = await this.tasks.getTask(issueId);
    if (!task) throw DomainError.notFound(`Issue with id ${issueId} not found`);

    if (await this.executions.findActiveByIssueId(issueId)) {
      throw DomainError.conflict('This task is already being executed');
    }
    if (task.groupId) {
      throw DomainError.conflict(
        'This task belongs to a group: the group is what gets executed',
      );
    }

    const ready = options.direct
      ? null
      : await this.plans.getLatestReadyPlan(issueId);
    if (!options.direct && !ready) {
      throw new DomainError('The task needs a ready plan before it can run');
    }

    if (task.repoUrls.length === 0) {
      throw new DomainError(
        'The task has no repository: add a project to the task or to its session',
      );
    }
    // Un mismo repositorio en dos etiquetas cuenta una vez.
    const repos = [
      ...new Map(
        task.repoUrls.map((url) => {
          const parsed = parseRepo(url);
          return [parsed.fullName, parsed] as const;
        }),
      ).values(),
    ];
    if (repos.length > MAX_REPOS) {
      throw new DomainError(
        `The task has ${repos.length} repositories; a task can run on up to ${MAX_REPOS}`,
      );
    }

    // Que no falte ningún agente (ni sea de otro CLI) antes de gastar tiempo en la primera etapa.
    for (const module of Object.values(AGENT_OF)) {
      await this.agents.getDefault(module);
    }

    const id = crypto.randomUUID();
    // Cada ejecución de la tarea lleva su propia rama: la de las anteriores sigue en el remoto con su PR.
    const attempt = (await this.executions.findByIssueId(issueId)).length + 1;
    const name = await this.branchSubject(
      task,
      ready?.content ?? directRequestOf(task),
    );
    const branch = branchNameFor({
      taskName: name,
      type: options.branchType ?? branchTypeOf(name),
      key: task.key,
      attempt,
    });
    // El encargo se guarda recién aquí: si algo de lo anterior falla, no queda nada a medias.
    const plan =
      ready ?? (await this.plans.createDirect(issueId, directRequestOf(task)));
    const execution = Execution.create({
      id,
      issueId,
      planId: plan.id,
      repo: repos[0],
      branch,
      extraRepos: repos.slice(1).map((repo) => ({ repo, branch })),
      openPullRequest: options.openPullRequest,
      direct: options.direct,
    });
    execution.setStage('tickets', 'running');

    const job = await this.buildJob(execution, 'tickets');
    await this.executions.save(execution);
    await this.jobs.save(job);
    return execution;
  }

  /**
   * Las ejecuciones más recientes de todas las tareas (las en curso y el historial), cada una con el
   * nombre de su tarea. Si la tarea ya no existe, el nombre va en `null`.
   */
  async listRecent(
    limit = 100,
  ): Promise<{ execution: Execution; issueName: string | null }[]> {
    const executions = await this.executions.findRecent(limit);

    const names = new Map<string, string | null>();
    for (const issueId of new Set(executions.map((e) => e.issueId))) {
      names.set(issueId, (await this.tasks.getTask(issueId))?.name ?? null);
    }
    return executions.map((execution) => ({
      execution,
      issueName: names.get(execution.issueId) ?? null,
    }));
  }

  listByIssue(issueId: string): Promise<Execution[]> {
    return this.executions.findByIssueId(issueId);
  }

  async get(id: string): Promise<{ execution: Execution; jobs: Job[] }> {
    const execution = await this.executions.findById(id);
    if (!execution) {
      throw DomainError.notFound(`Execution with id ${id} not found`);
    }
    // Las preguntas del chat de Lucy que contestó el runner y la limpieza al detenerla no son parte de la ejecución.
    const jobs = await this.jobs.findByExecutionId(id);
    return { execution, jobs: jobs.filter((job) => !isSideJob(job.kind)) };
  }

  async getJob(id: string): Promise<Job> {
    const job = await this.jobs.findById(id);
    if (!job) throw DomainError.notFound(`Job with id ${id} not found`);
    return job;
  }

  /**
   * Detiene la ejecución: lo pendiente se descarta y lo que corre se cancela en el runner. Además se le pide al runner que
   * baje el entorno y quite las carpetas de trabajo: aunque no hubiera nada corriendo (la ejecución esperaba al usuario),
   * el proyecto puede haber quedado levantado.
   */
  async cancel(id: string): Promise<Execution> {
    const { execution, jobs } = await this.get(id);
    if (!execution.isActive) {
      throw DomainError.conflict('Only a running execution can be cancelled');
    }

    for (const job of jobs.filter((candidate) => candidate.isOpen)) {
      job.cancel();
      await this.jobs.save(job);
    }
    execution.cancel();
    const saved = await this.executions.save(execution);
    await this.jobs.save(this.cleanupJob(execution));
    return saved;
  }

  /** El trabajo con que el runner limpia lo que dejó una ejecución: su entorno y las carpetas de trabajo de sus repos. */
  private cleanupJob(execution: Execution): Job {
    const [target, ...others] = execution.targets();
    return Job.create({
      executionId: execution.id,
      kind: 'cleanup',
      payload: {
        agent: null,
        prompt: '',
        repo: { sshUrl: target.repo.sshUrl, fullName: target.repo.fullName },
        branch: target.branch,
        ...(others.length > 0
          ? {
              context: others.map((other) => ({
                sshUrl: other.repo.sshUrl,
                fullName: other.repo.fullName,
                branch: other.branch,
              })),
            }
          : {}),
      },
    });
  }

  /** Reintenta lo que falló, sin repetir lo que ya salió bien. */
  async retry(id: string): Promise<Execution> {
    const { execution, jobs } = await this.get(id);
    // La revisión final es un informe aparte: no es lo que se reintenta.
    const last = jobs.filter((job) => job.kind !== 'final').at(-1);
    if (!last || isSideJob(last.kind)) {
      throw DomainError.conflict('The execution has nothing to retry');
    }
    execution.resume();

    // La PR falló pero la rama ya está subida: solo se repite la apertura de la PR.
    if (last.kind === 'publish' && last.status === 'done') {
      execution.setStage('publish', 'running');
      await this.executions.save(execution);
      const [first] = this.publishTargets(execution);
      const lastRepo = last.payload.repo.fullName;
      if (
        !this.publishTargets(execution).some(
          (target) => target.repo.fullName === lastRepo,
        )
      ) {
        // Falló un repositorio sin cambios (versión anterior): se publica desde el primero que sí los tiene.
        await this.jobs.save(
          await this.buildJob(
            execution,
            'publish',
            undefined,
            last.attempt + 1,
            first.repo.fullName,
          ),
        );
        return (await this.executions.findById(id)) ?? execution;
      }
      await this.handleFinished(last);
      return (await this.executions.findById(id)) ?? execution;
    }

    const ticket = last.ticketId ? execution.ticket(last.ticketId) : null;
    let next: Job;
    if (ticket?.status === 'failed') {
      // El revisor seguía pidiendo cambios: se da otra vuelta de corrección y una revisión más.
      ticket.status = 'developing';
      ticket.rounds = Math.max(0, MAX_REVIEW_ROUNDS - 1);
      this.refreshStages(execution);
      next = await this.buildJob(execution, 'develop', ticket);
    } else {
      // Se arma de nuevo, no se copia el viejo: así recoge los cambios hechos a los agentes (su prompt y
      // sus herramientas) desde que falló, que suele ser justo lo que se arregló antes de reintentar.
      this.refreshStages(execution);
      next = await this.buildJob(
        execution,
        last.kind,
        ticket ?? undefined,
        last.attempt + 1,
        last.payload.repo.fullName,
      );
    }
    if (next.kind === 'tickets' || next.kind === 'publish') {
      execution.setStage(next.kind, 'running');
    }

    await this.executions.save(execution);
    await this.jobs.save(next);
    return execution;
  }

  /**
   * Un trabajo terminó (bien o mal): decide qué sigue. Nunca lanza por un mal resultado del agente;
   * lo deja como fallo de la ejecución para que el usuario lo vea y pueda reintentar.
   */
  async handleFinished(job: Job): Promise<void> {
    // Una pregunta del chat no mueve la ejecución: quien la hizo espera la respuesta y la lee del trabajo. La limpieza llega
    // con la ejecución ya detenida.
    if (isSideJob(job.kind)) return;
    // La revisión final llega con la ejecución ya terminada: no mueve su estado, solo deja su informe.
    if (job.kind === 'final') {
      await this.finishFinalReview(job);
      return;
    }
    const execution = await this.executions.findById(job.executionId);
    if (!execution?.isActive) return;

    try {
      if (job.status === 'failed') {
        this.fail(execution, job, job.error ?? 'The job failed');
      } else if (job.status === 'done') {
        await this.advance(execution, job);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Execution ${execution.id} stopped: ${message}`);
      this.fail(execution, job, message);
    }
    await this.executions.save(execution);

    const ticketId = this.toDecide.get(execution.id);
    if (ticketId) {
      this.toDecide.delete(execution.id);
      void this.lucyDecides(execution.id, ticketId);
    }
  }

  /**
   * El usuario contesta la pregunta de un desarrollador: queda como decisión del ticket y el desarrollador
   * retoma con ella. También sirve para aceptar lo que recomendó Lucy.
   */
  async answer(
    executionId: string,
    ticketId: string,
    text: string,
  ): Promise<Execution> {
    const execution = await this.executions.findById(executionId);
    if (!execution) {
      throw DomainError.notFound(`Execution with id ${executionId} not found`);
    }
    if (!execution.isActive) {
      throw DomainError.conflict('The execution is not running');
    }
    const ticket = execution.ticket(ticketId);
    if (ticket.status !== 'waiting' || !ticket.question) {
      throw DomainError.conflict('That ticket is not waiting for an answer');
    }
    const answer = text.trim();
    if (!answer) throw new DomainError('The answer cannot be empty');

    await this.resolveQuestion(execution, ticket, 'user', answer);
    return this.executions.save(execution);
  }

  /** El usuario contesta lo que Lucy preguntó antes de crear los tickets, y ella los crea con su respuesta. */
  async answerIntake(executionId: string, text: string): Promise<Execution> {
    const execution = await this.executions.findById(executionId);
    if (!execution) {
      throw DomainError.notFound(`Execution with id ${executionId} not found`);
    }
    execution.answerBeforeTickets(text);
    const job = await this.buildJob(execution, 'tickets');
    await this.executions.save(execution);
    await this.jobs.save(job);
    return execution;
  }

  /**
   * Reabre un ticket terminado de una ejecución completada para corregirlo con una nota del usuario. Vuelve a desarrollo y
   * revisión (la revisión ve solo la corrección) y, al terminar, se sube de nuevo la misma rama: la PR abierta se actualiza.
   */
  async reopenTicket(
    executionId: string,
    ticketId: string,
    text: string,
  ): Promise<Execution> {
    const execution = await this.executions.findById(executionId);
    if (!execution) {
      throw DomainError.notFound(`Execution with id ${executionId} not found`);
    }
    const ticket = execution.ticket(ticketId);
    if (execution.status !== 'completed') {
      throw DomainError.conflict(
        'A ticket can only be reopened once the execution is completed',
      );
    }
    if (ticket.status !== 'done') {
      throw DomainError.conflict('Only a finished ticket can be reopened');
    }
    const note = text.trim();
    if (!note) throw new DomainError('The note cannot be empty');

    execution.reopen();
    ticket.notes = [
      ...(ticket.notes ?? []),
      { at: new Date().toISOString(), from: 'user', text: note },
    ];
    ticket.status = 'developing';
    ticket.rounds = 0;
    ticket.feedback = null;
    ticket.objection = null;
    ticket.verification = null;
    ticket.reviewNote = null;
    // La revisión compara contra el estado en que se reabrió: ve la corrección y no todo el ticket de nuevo.
    ticket.startSha = ticket.headSha;
    this.refreshStages(execution);
    const job = await this.buildJob(execution, 'develop', ticket);
    await this.executions.save(execution);
    await this.jobs.save(job);
    return execution;
  }

  /**
   * Descarta el ticket que hizo fallar la ejecución y sigue sin él: con el próximo ticket pendiente o, si no queda ninguno,
   * publicando la rama (si ya tenía PR, la actualiza). Así se sale de un ticket mal creado sin perder lo demás.
   */
  async discardTicket(
    executionId: string,
    ticketId: string,
  ): Promise<Execution> {
    const execution = await this.executions.findById(executionId);
    if (!execution) {
      throw DomainError.notFound(`Execution with id ${executionId} not found`);
    }
    execution.discardFailedTicket(ticketId);
    execution.resume();
    await this.startNextTicket(execution);
    return this.executions.save(execution);
  }

  /**
   * Suma tickets (un hotfix, algo que no se consideró al inicio) a una ejecución completada: se desarrollan y se revisan como
   * los demás, en la misma rama, y al terminar se sube de nuevo para que la PR abierta se actualice.
   */
  async addTickets(
    executionId: string,
    drafts: readonly Partial<TicketDraft>[],
  ): Promise<Execution> {
    const execution = await this.executions.findById(executionId);
    if (!execution) {
      throw DomainError.notFound(`Execution with id ${executionId} not found`);
    }
    const queueing = this.isQueueing(execution);
    if (execution.status !== 'completed' && !queueing) {
      throw DomainError.conflict(
        'Tickets can only be added once the execution is completed, or while it is running and has not started publishing',
      );
    }
    if (drafts.length === 0) {
      throw new DomainError('Add at least one ticket');
    }
    if (
      drafts.length > MAX_ADDED_TICKETS ||
      execution.tickets.length + drafts.length > MAX_TICKETS_IN_TOTAL
    ) {
      throw new DomainError(
        `At most ${MAX_ADDED_TICKETS} tickets can be added at once, and ${MAX_TICKETS_IN_TOTAL} in total`,
      );
    }

    // Se normalizan igual que los que crea el agente (nivel, criterios, archivos y repositorio válidos).
    const added = parseTickets(
      JSON.stringify({ tickets: drafts }),
      MAX_ADDED_TICKETS,
      execution.targets().map((target) => target.repo.fullName),
    ).map((draft) => this.ticketFrom(draft));

    execution.addTickets(added);
    await this.assignTickets(execution, added);
    if (queueing) return this.executions.save(execution);
    execution.reopen();
    await this.startNextTicket(execution);
    return this.executions.save(execution);
  }

  /**
   * Con la ejecución corriendo (p. ej. el primer ticket sumado ya la reabrió) se puede seguir sumando mientras no se
   * haya empezado a publicar: el siguiente ticket pendiente lo recoge solo.
   */
  private isQueueing(execution: Execution): boolean {
    const stageOf = (key: string) =>
      execution.stages.find((stage) => stage.key === key)?.status;
    return (
      execution.status === 'running' &&
      stageOf('tickets') === 'done' &&
      stageOf('publish') === 'pending'
    );
  }

  /**
   * Suma un repositorio a una ejecución que ya empezó (p. ej. una integración con otro proyecto), sin tocar las etiquetas de
   * la tarea. Con la misma rama que los demás; no lanza nada: queda a la espera de los tickets que lo usen, que se suman
   * aparte. Mientras no tenga tickets no se publica ni abre PR.
   */
  async addRepo(executionId: string, url: string): Promise<Execution> {
    const execution = await this.executions.findById(executionId);
    if (!execution) {
      throw DomainError.notFound(`Execution with id ${executionId} not found`);
    }
    if (execution.status !== 'completed' && !this.isQueueing(execution)) {
      throw DomainError.conflict(
        'A repository can only be added once the execution is completed, or while it is running and has not started publishing',
      );
    }

    const repo = parseRepo(url);
    if (execution.targets().some((t) => t.repo.fullName === repo.fullName)) {
      throw DomainError.conflict(
        `${repo.fullName} is already part of this execution`,
      );
    }
    if (execution.targets().length >= MAX_REPOS) {
      throw new DomainError(
        `An execution can have up to ${MAX_REPOS} repositories`,
      );
    }

    execution.addRepo(repo);
    return this.executions.save(execution);
  }

  /**
   * El usuario pide la revisión final: un agente revisor lee toda la rama contra el plan, los tickets y las recetas y deja un
   * informe. Solo con la ejecución terminada; el informe no cambia nada por sí solo.
   */
  async requestFinalReview(executionId: string): Promise<Execution> {
    const execution = await this.executions.findById(executionId);
    if (!execution) {
      throw DomainError.notFound(`Execution with id ${executionId} not found`);
    }
    execution.startFinalReview();
    const job = await this.buildJob(execution, 'final');
    await this.executions.save(execution);
    await this.jobs.save(job);
    return execution;
  }

  /**
   * Lanza la revisión de toda la rama antes de publicarla; `false` si no se pudo (p. ej. no hay un agente que sirva): queda
   * dicho en la ejecución y se publica sin ella.
   */
  private async launchFinalReview(execution: Execution): Promise<boolean> {
    execution.startFinalReview({ automatic: true });
    try {
      await this.enqueue(execution, 'final');
      return true;
    } catch (error) {
      execution.failFinalReview(
        error instanceof Error ? error.message : String(error),
      );
      return false;
    }
  }

  /**
   * El revisor final terminó, bien o mal: queda en la ejecución. Si la pidió el usuario, nada más se mueve; si la lanzó la
   * ejecución, ahora se publica.
   */
  private async finishFinalReview(job: Job): Promise<void> {
    const execution = await this.executions.findById(job.executionId);
    if (execution?.finalReview?.status !== 'running') return;

    if (job.status === 'failed') {
      execution.failFinalReview(job.error ?? 'The final review failed');
    } else if (job.status === 'done') {
      try {
        execution.finishFinalReview(parseFinalReview(job.result?.output ?? ''));
      } catch (error) {
        execution.failFinalReview(
          error instanceof Error ? error.message : String(error),
        );
      }
    } else {
      return;
    }

    if (execution.finalReview?.automatic && execution.status === 'running') {
      if (execution.nextPendingTicket()) execution.dropFinalReview();
      try {
        await this.startNextTicket(execution);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.fail(execution, job, message);
      }
    }
    await this.executions.save(execution);
  }

  /**
   * El usuario deja una instrucción para quien trabaje el ticket (por ejemplo «no toques los submódulos»).
   * No interrumpe un trabajo en curso: entra al prompt la próxima vez que se desarrolle o revise, incluido un
   * reintento.
   */
  async addNote(
    executionId: string,
    ticketId: string,
    text: string,
  ): Promise<Execution> {
    const execution = await this.executions.findById(executionId);
    if (!execution) {
      throw DomainError.notFound(`Execution with id ${executionId} not found`);
    }
    const ticket = execution.ticket(ticketId);
    if (ticket.status === 'done') {
      throw DomainError.conflict('That ticket is already done');
    }
    const note = text.trim();
    if (!note) throw new DomainError('The note cannot be empty');

    ticket.notes = [
      ...(ticket.notes ?? []),
      { at: new Date().toISOString(), from: 'user', text: note },
    ];
    return this.executions.save(execution);
  }

  /** La respuesta queda como decisión y el desarrollador retoma el ticket con ella. */
  private async resolveQuestion(
    execution: Execution,
    ticket: ExecutionTicket,
    from: 'user' | 'lucy',
    text: string,
  ): Promise<void> {
    ticket.decisions.push({
      at: new Date().toISOString(),
      from,
      question: ticket.question?.text ?? '',
      text,
    });
    ticket.question = null;
    ticket.status = 'developing';
    this.refreshStages(execution);
    await this.enqueue(execution, 'develop', ticket);
  }

  /** El nombre con que se ve al agente de un trabajo (David, Maine…), no el técnico. */
  private agentLabel(
    agent: { displayName?: string | null; name: string } | null,
    job: Job,
  ): string {
    return (
      agent?.displayName?.trim() ||
      agent?.name ||
      job.payload.agent?.name ||
      'Un agente'
    );
  }

  /** Lo que un agente dejó dudoso sin detenerse: queda en el ticket para que Lucy se lo comente al usuario. */
  private async addDoubt(
    ticket: ExecutionTicket,
    job: Job,
    text: string,
  ): Promise<void> {
    const agent = job.payload.agent
      ? await this.agents.getById(job.payload.agent.id)
      : null;
    ticket.doubts = [
      ...(ticket.doubts ?? []),
      {
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        from: this.agentLabel(agent, job),
        text,
      },
    ].slice(-MAX_DOUBTS);
  }

  /** Guarda el desacuerdo del desarrollador con lo que se le pidió corregir, y dice si lo hubo. Solo vale al corregir. */
  private async objects(
    ticket: ExecutionTicket,
    job: Job,
    output: string,
  ): Promise<boolean> {
    const issues = [
      ...(ticket.feedback ?? []),
      ...(ticket.verification?.ok === false
        ? [`Que pase la verificación «${ticket.verification.name}»`]
        : []),
    ];
    const reason = issues.length > 0 ? parseObjection(output) : null;
    if (!reason) return false;
    const agent = job.payload.agent
      ? await this.agents.getById(job.payload.agent.id)
      : null;
    ticket.objection = {
      at: new Date().toISOString(),
      from: this.agentLabel(agent, job),
      issues,
      reason,
    };
    return true;
  }

  /**
   * Anota cómo salió la verificación del proyecto sobre lo que se acaba de desarrollar. Si falló, el ticket vuelve al
   * desarrollador sin gastar una revisión (`true`), hasta un tope; después pasa al revisor con el fallo a la vista.
   */
  private async returnsForVerification(
    execution: Execution,
    ticket: ExecutionTicket,
    job: Job,
  ): Promise<boolean> {
    const result = job.result?.verification;
    if (!result) return false;
    const fixes = ticket.verification?.fixes ?? 0;
    ticket.verification = {
      name: result.name,
      ok: result.ok,
      output: result.output.slice(0, MAX_VERIFICATION_CHARS),
      fixes,
    };
    if (result.ok) return false;

    if (fixes >= MAX_VERIFICATION_FIXES) {
      await this.addDoubt(
        ticket,
        job,
        `La verificación «${result.name}» sigue fallando tras ${fixes} correcciones.`,
      );
      return false;
    }
    ticket.verification.fixes += 1;
    // Lo que pidió el revisor ya se trabajó en esta vuelta: ahora solo falta que pase la verificación.
    ticket.feedback = null;
    this.refreshStages(execution);
    await this.enqueue(execution, 'develop', ticket);
    return true;
  }

  private async sendToReview(
    execution: Execution,
    ticket: ExecutionTicket,
  ): Promise<void> {
    ticket.feedback = null;
    ticket.status = 'reviewing';
    this.refreshStages(execution);
    await this.enqueue(execution, 'review', ticket);
  }

  /** Lo que el revisor dijo: su resumen y, aparte, las sugerencias que no bloquean. */
  private reviewNoteOf(verdict: {
    summary: string;
    suggestions: string[];
  }): string | null {
    const suggestions = verdict.suggestions.length
      ? `Sugerencias (no bloquean):\n${verdict.suggestions.map((item) => `- ${item}`).join('\n')}`
      : '';
    return [verdict.summary, suggestions].filter(Boolean).join('\n\n') || null;
  }

  /** El desarrollador preguntó: el ticket espera y, cuando se guarde, Lucy decide qué hacer con la pregunta. */
  private async ask(
    execution: Execution,
    ticket: ExecutionTicket,
    job: Job,
    text: string,
  ): Promise<void> {
    const agent = job.payload.agent
      ? await this.agents.getById(job.payload.agent.id)
      : null;
    ticket.questionsAsked += 1;
    ticket.question = {
      id: crypto.randomUUID(),
      from: this.agentLabel(agent, job),
      agentId: agent?.id ?? null,
      text,
      recommendation: null,
      askedAt: new Date().toISOString(),
    };
    ticket.status = 'waiting';
    this.refreshStages(execution);
    this.toDecide.set(execution.id, ticket.id);
  }

  /**
   * Lucy lee la pregunta con el plan y el ticket: si ya están respondidos, contesta ella (solo si
   * `EXECUTIONS_LUCY_ANSWERS=true`); si no, deja su recomendación y la pregunta espera al usuario.
   */
  private async lucyDecides(
    executionId: string,
    ticketId: string,
  ): Promise<void> {
    try {
      const execution = await this.executions.findById(executionId);
      const ticket = execution?.tickets.find((t) => t.id === ticketId);
      const question = ticket?.question;
      if (!execution || !ticket || !question || ticket.status !== 'waiting')
        return;

      const [task, plan, lucy] = await Promise.all([
        this.tasks.getTask(execution.issueId),
        this.planOf(execution).catch(() => null),
        this.agents.getDefault('task-tickets'),
      ]);
      const reply = await this.agents.chat({
        prompt: buildQuestionPrompt({
          assistantName: lucy.displayName?.trim() || lucy.name,
          askerName: question.from,
          taskName: task?.name ?? execution.branch,
          plan,
          direct: execution.intake !== null,
          ticket,
          question: question.text,
        }),
      });
      const decision = parseDecision(reply.reply);

      // Mientras Lucy pensaba, el usuario pudo contestar o cancelar: solo se sigue si todo está igual.
      const fresh = await this.executions.findById(executionId);
      const current = fresh?.tickets.find((t) => t.id === ticketId);
      if (!fresh?.isActive || !current || current.question?.id !== question.id)
        return;

      if (
        decision?.kind === 'answer' &&
        this.config?.get('EXECUTIONS_LUCY_ANSWERS') === 'true'
      ) {
        await this.resolveQuestion(fresh, current, 'lucy', decision.text);
      } else {
        // Sin permiso para contestar, su respuesta se vuelve una recomendación para el usuario.
        current.question.recommendation = decision?.text ?? null;
      }
      await this.executions.save(fresh);
    } catch (error) {
      // Sin Lucy la pregunta igual espera al usuario.
      this.logger.warn(
        `Lucy could not decide the question of ${executionId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async advance(execution: Execution, job: Job): Promise<void> {
    const output = job.result?.output ?? '';

    switch (job.kind) {
      case 'tickets': {
        const asked = this.canAskBeforeTickets(execution)
          ? parseIntakeQuestion(output)
          : null;
        if (asked) {
          execution.askBeforeTickets(asked);
          return;
        }
        const drafts = parseTickets(
          output,
          MAX_TICKETS,
          execution.targets().map((target) => target.repo.fullName),
        );
        execution.setTickets(drafts.map((draft) => this.ticketFrom(draft)));
        // Lo que Lucy supuso queda como duda en su ticket: el usuario lo ve antes del play, y la PR también lo dice.
        for (const [index, draft] of drafts.entries()) {
          for (const assumption of draft.assumptions ?? []) {
            await this.addDoubt(
              execution.tickets[index],
              job,
              `Supuse esto: ${assumption}`,
            );
          }
        }
        await this.assignTickets(execution);
        // Sigue siendo un borrador: el usuario ajusta los tickets y quién los hace, y empieza con el play.
        execution.setStage('tickets', 'done');
        return;
      }

      case 'develop': {
        const ticket = execution.ticket(job.ticketId);
        const { headBefore, headAfter } = job.result ?? {};
        if (!headAfter || headAfter === headBefore) {
          // No hizo cambios porque no podía seguir sin una respuesta: se la pregunta a Lucy (hasta un tope).
          const asked = parseQuestion(output);
          if (asked && ticket.questionsAsked < MAX_QUESTIONS) {
            await this.ask(execution, ticket, job, asked);
            return;
          }
          // No cambió nada porque las correcciones le parecen equivocadas: lo resuelve el revisor en su siguiente ronda.
          if (await this.objects(ticket, job, output)) {
            await this.sendToReview(execution, ticket);
            return;
          }
          // Se le devolvió porque fallaba la verificación y no encontró qué cambiar: lo que había sigue valiendo.
          if (ticket.verification?.ok === false) {
            await this.addDoubt(
              ticket,
              job,
              `La verificación «${ticket.verification.name}» fallaba y el desarrollador no encontró qué cambiar.`,
            );
            await this.sendToReview(execution, ticket);
            return;
          }
          // Casi siempre es porque no pudo hacer algo (un comando sin permiso, por ejemplo): su
          // explicación es lo que le sirve a quien lee el error.
          ticket.summary = output.slice(0, MAX_SUMMARY_CHARS) || null;
          const why = output.replace(/\s+/g, ' ').trim().slice(0, 400);
          throw new DomainError(
            `The developer made no changes for the ticket "${ticket.title}"${why ? `: ${why}` : ''}`,
          );
        }
        const developedIn = execution.targetOf(ticket.repo);
        if (job.result?.baseBranch && !developedIn.baseBranch) {
          // La revisión final compara con ella antes de que se publique nada.
          execution.setTargetBaseBranch(
            developedIn.repo.fullName,
            job.result.baseBranch,
          );
        }
        ticket.startSha ??= headBefore ?? null;
        ticket.headSha = headAfter;
        ticket.summary = output.slice(0, MAX_SUMMARY_CHARS) || null;
        const doubt = parseDoubts(output);
        if (doubt) await this.addDoubt(ticket, job, doubt);
        await this.objects(ticket, job, output);
        if (await this.returnsForVerification(execution, ticket, job)) return;
        await this.sendToReview(execution, ticket);
        return;
      }

      case 'review': {
        const ticket = execution.ticket(job.ticketId);
        let verdict: ReturnType<typeof parseReview>;
        try {
          verdict = parseReview(output);
        } catch (error) {
          // A veces el revisor deja el JSON roto (comillas sin escapar, corte a medias): una segunda lectura casi
          // siempre sale bien, así que no se tira la ejecución por eso la primera vez.
          if (job.attempt >= 2) throw error;
          await this.jobs.save(
            await this.buildJob(
              execution,
              'review',
              ticket,
              job.attempt + 1,
              job.payload.repo.fullName,
            ),
          );
          return;
        }
        ticket.rounds += 1;
        ticket.reviewNote = this.reviewNoteOf(verdict);
        if (verdict.doubts) await this.addDoubt(ticket, job, verdict.doubts);

        if (verdict.approved) {
          ticket.status = 'done';
          ticket.feedback = null;
          ticket.objection = null;
          await this.startNextTicket(execution);
          return;
        }

        const issues = verdict.issues.length
          ? verdict.issues
          : [verdict.summary || 'The reviewer asked for changes'];
        if (ticket.rounds >= MAX_REVIEW_ROUNDS) {
          // Se acabaron las revisiones: el ticket pasa con lo pendiente a la vista (en el ticket, en sus dudas y en la
          // descripción de la PR) en vez de tirar la ejecución y el trabajo de los demás tickets. Si importa, se reabre
          // con una nota después.
          ticket.status = 'done';
          ticket.feedback = issues;
          await this.addDoubt(
            ticket,
            job,
            `Quedó pendiente tras ${ticket.rounds} revisiones: ${issues.join('; ')}` +
              (ticket.objection
                ? `. El desarrollador no estuvo de acuerdo: ${ticket.objection.reason}`
                : ''),
          );
          await this.startNextTicket(execution);
          return;
        }
        ticket.status = 'developing';
        ticket.feedback = issues;
        // El revisor ya lo resolvió: si el desarrollador sigue en desacuerdo, lo dirá de nuevo.
        ticket.objection = null;
        this.refreshStages(execution);
        await this.enqueue(execution, 'develop', ticket);
        return;
      }

      case 'publish': {
        const baseBranch = job.result?.baseBranch;
        if (!baseBranch) {
          throw new DomainError('The runner did not report the base branch');
        }
        // Cada repositorio sube su rama y abre su PR, uno tras otro.
        const targets = this.publishTargets(execution);
        const target = execution.targetOf(job.payload.repo.fullName);
        execution.setTargetBaseBranch(target.repo.fullName, baseBranch);

        // Tras reabrir un ticket o sumar otros la PR ya existe: subir la rama la actualiza, no se abre otra.
        const task = await this.tasks.getTask(execution.issueId);
        // Una ejecución de prueba sube la rama y no abre la PR.
        const title =
          execution.opensPullRequest && !target.pullRequestUrl
            ? await this.pullRequestTitle(
                execution,
                task?.isConversation && !task.key ? undefined : task?.name,
                target.branch,
              )
            : '';
        const url = !execution.opensPullRequest
          ? null
          : (target.pullRequestUrl ??
            (
              await this.pullRequests
                .create({
                  host: target.repo.host,
                  repo: target.repo.fullName,
                  sourceBranch: target.branch,
                  destBranch: baseBranch,
                  title,
                  description: buildPullRequestDescription({
                    taskName: title,
                    tickets: execution.tickets.filter(
                      (ticket) =>
                        execution.targetOf(ticket.repo).repo.fullName ===
                        target.repo.fullName,
                    ),
                    otherRepos: targets
                      .map((other) => other.repo.fullName)
                      .filter((name) => name !== target.repo.fullName),
                    members: task?.members,
                    finalReview: execution.finalReview,
                  }),
                })
                .catch((error: unknown) => {
                  const message =
                    error instanceof Error ? error.message : String(error);
                  throw new DomainError(
                    `The branch was pushed but the pull request could not be opened: ${message}`,
                  );
                })
            ).url);

        if (url) execution.setTargetPullRequest(target.repo.fullName, url);

        const next =
          targets[
            targets.findIndex((t) => t.repo.fullName === target.repo.fullName) +
              1
          ];
        if (next) {
          await this.jobs.save(
            await this.buildJob(
              execution,
              'publish',
              undefined,
              1,
              next.repo.fullName,
            ),
          );
          return;
        }
        execution.setStage('publish', 'done');
        execution.complete(
          execution.targetOf(targets[0].repo.fullName).pullRequestUrl ?? url,
        );
        return;
      }
    }
  }

  /**
   * De qué se llama la rama: el nombre de la tarea. Una conversación sin ticket se llama como su primer mensaje («necesito
   * revisar esto»), así que Claude le pone nombre leyendo el plan; si no se puede, queda el de la conversación.
   */
  private async branchSubject(
    task: ExecutionTask,
    plan: string,
  ): Promise<string> {
    if (!task.isConversation || task.key) return task.name;
    try {
      const { reply } = await this.agents.chat({
        prompt: buildBranchNamePrompt(plan),
      });
      return cleanPullRequestTitle(reply) ?? task.name;
    } catch {
      return task.name;
    }
  }

  /**
   * El título de la PR: el nombre de la tarea; si no tiene (o es una conversación sin ticket), uno que define Claude a partir
   * de los tickets, y si tampoco se puede, la rama. Nunca hace fallar la publicación.
   */
  private async pullRequestTitle(
    execution: Execution,
    taskName: string | undefined,
    branch: string,
  ): Promise<string> {
    const named = taskName?.trim();
    if (named) return named;

    try {
      const { reply } = await this.agents.chat({
        prompt: buildPullRequestTitlePrompt(execution.tickets),
      });
      return cleanPullRequestTitle(reply) ?? branch;
    } catch {
      return branch;
    }
  }

  /**
   * Los repositorios que llevan cambios: uno sin tickets (p. ej. el primario que solo se consultó) no tiene
   * nada que subir y Bitbucket rechaza una PR sin diferencias.
   */
  private publishTargets(execution: Execution): ExecutionTarget[] {
    const targets = execution.targets();
    const withChanges = targets.filter((target) =>
      execution.tickets.some((ticket) => {
        return (
          execution.targetOf(ticket.repo).repo.fullName === target.repo.fullName
        );
      }),
    );
    return withChanges.length > 0 ? withChanges : targets;
  }

  /** Un ticket nuevo, sin trabajo hecho, a partir de lo que dio el agente o el usuario. */
  private ticketFrom(draft: TicketDraft): ExecutionTicket {
    const { title, description, level, repo, criteria, files } = draft;
    return {
      id: crypto.randomUUID(),
      title,
      description,
      level,
      ...(repo ? { repo } : {}),
      criteria,
      files,
      developerId: null,
      reviewerId: null,
      status: 'pending',
      rounds: 0,
      feedback: null,
      startSha: null,
      headSha: null,
      summary: null,
      reviewNote: null,
      question: null,
      decisions: [],
      questionsAsked: 0,
    };
  }

  /** Sigue con el próximo ticket sin desarrollar o, si no quedan, revisa la rama completa (si hace falta) y la publica. */
  private async startNextTicket(execution: Execution): Promise<void> {
    const ticket = execution.nextPendingTicket();
    if (!ticket) {
      this.refreshStages(execution);
      if (
        execution.needsFinalReview &&
        (await this.launchFinalReview(execution))
      ) {
        return;
      }
      execution.setStage('publish', 'running');
      await this.jobs.save(
        await this.buildJob(
          execution,
          'publish',
          undefined,
          1,
          this.publishTargets(execution)[0].repo.fullName,
        ),
      );
      return;
    }

    ticket.status = 'developing';
    this.refreshStages(execution);
    await this.enqueue(execution, 'develop', ticket);
  }

  private async enqueue(
    execution: Execution,
    kind: StageKey | 'final',
    ticket?: ExecutionTicket,
  ): Promise<void> {
    await this.jobs.save(await this.buildJob(execution, kind, ticket));
  }

  private async buildJob(
    execution: Execution,
    kind: Exclude<JobKind, 'chat' | 'cleanup'>,
    ticket?: ExecutionTicket,
    attempt = 1,
    publishRepo?: string,
  ): Promise<Job> {
    // El trabajo corre en el repositorio de su ticket (o el que se publica); los demás quedan de consulta.
    const target = execution.targetOf(
      kind === 'publish' ? publishRepo : ticket?.repo,
    );
    const others = execution
      .targets()
      .filter((other) => other.repo.fullName !== target.repo.fullName);
    const base = {
      repo: {
        sshUrl: target.repo.sshUrl,
        fullName: target.repo.fullName,
      },
      branch: target.branch,
      ...(kind !== 'publish' && others.length > 0
        ? {
            context: others.map((other) => ({
              sshUrl: other.repo.sshUrl,
              fullName: other.repo.fullName,
              branch: other.branch,
            })),
          }
        : {}),
    };
    const otherRepos = others.map((other) => other.repo.fullName);

    if (kind === 'publish') {
      // Subir la rama no necesita un agente: lo hace el runner solo. Si el proyecto tiene una verificación, el runner
      // la corre antes de subir (el comando es de su configuración; aquí solo va el nombre).
      const verify = await this.verifyOf(target.repo.fullName);
      return Job.create({
        executionId: execution.id,
        kind,
        payload: {
          ...base,
          prompt: '',
          agent: null,
          ...(verify ? { verify } : {}),
        },
        attempt,
      });
    }

    const agent = await this.agentFor(kind, ticket);
    const plan = await this.planOf(execution);
    const direct = execution.intake !== null;
    const task = await this.tasks.getTask(execution.issueId);
    const repoName = target.repo.fullName;
    const recipe = await this.recipeOf([repoName, ...otherRepos]);
    const payload: JobPayload = {
      ...base,
      agent: this.toJobAgent(agent),
      prompt: '',
    };

    if (kind === 'final') {
      if (execution.finalReview?.automatic) payload.keepEnvironment = true;
      payload.prompt = buildFinalReviewPrompt({
        taskName: task?.name ?? execution.branch,
        plan,
        direct,
        tickets: execution.tickets,
        targets: execution.targets().map((each) => ({
          repoName: each.repo.fullName,
          baseBranch: each.baseBranch,
          primary: each.primary,
        })),
        recipe,
        members: task?.members,
      });
    } else if (kind === 'tickets') {
      payload.prompt = buildTicketsPrompt({
        taskName: task?.name ?? execution.branch,
        taskDescription: task?.description ?? null,
        plan,
        ...(direct
          ? { direct: { canAsk: this.canAskBeforeTickets(execution) } }
          : {}),
        repoName,
        otherRepos,
        recipe,
        members: task?.members,
      });
    } else if (ticket) {
      const index = execution.tickets.indexOf(ticket) + 1;
      if (kind === 'develop') {
        payload.prompt = buildDevelopPrompt({
          ticket,
          index,
          total: execution.tickets.length,
          plan,
          direct,
          repoName,
          otherTickets: execution.tickets.filter((other) => other !== ticket),
          otherRepos,
          recipe,
        });
        const verify = await this.verifyOf(repoName);
        if (verify) payload.verify = verify;
        payload.commitMessage = `${ticket.title}\n\nTicket ${index}/${execution.tickets.length} de la ejecución ${execution.id.slice(0, 8)} del workbench.`;
      } else {
        payload.prompt = buildReviewPrompt({
          ticket,
          repoName,
          from: ticket.startSha ?? 'HEAD~1',
          developerSummary: ticket.summary,
          otherRepos,
          recipe,
        });
        payload.reviewFrom = ticket.startSha ?? undefined;
      }
    }

    // Si la tarea menciona otros tickets, sus ramas se pueden leer para verificar lo que de ellos depende.
    payload.prompt += relatedBranchesBlock(
      mentionedTicketKeys([task?.name, task?.description, plan]).filter(
        (key) => !execution.branch.toUpperCase().includes(key),
      ),
    );

    return Job.create({
      executionId: execution.id,
      kind,
      ticketId: ticket?.id ?? null,
      payload,
      attempt,
    });
  }

  /**
   * Una pregunta del chat de Lucy para que la conteste el runner, dentro de la rama de la ejecución (con su trabajo y,
   * si el proyecto tiene entorno, con las dependencias instaladas). En el prompt, `{{dir:organización/repo}}` es la carpeta
   * de cada uno de los otros repos de la tarea.
   */
  async queueChat(
    execution: Execution,
    agent: ResolvedAgent,
    prompt: string,
  ): Promise<Job> {
    const [target, ...others] = execution.targets();
    const job = Job.create({
      executionId: execution.id,
      kind: 'chat',
      payload: {
        agent: this.toJobAgent(agent),
        prompt,
        repo: { sshUrl: target.repo.sshUrl, fullName: target.repo.fullName },
        branch: target.branch,
        ...(others.length > 0
          ? {
              context: others.map((other) => ({
                sshUrl: other.repo.sshUrl,
                fullName: other.repo.fullName,
                branch: other.branch,
              })),
            }
          : {}),
      },
    });
    return this.jobs.save(job);
  }

  /** Lo que se le entrega al runner: el trabajo más los entornos de sus repositorios que estén en la app. */
  async withEnvironments(payload: JobPayload): Promise<JobPayload> {
    const environments: Record<string, object> = {};
    for (const { fullName } of [payload.repo, ...(payload.context ?? [])]) {
      try {
        const environment = await this.recipes?.environmentOf(fullName);
        if (environment) environments[fullName] = environment;
      } catch (error) {
        this.logger.warn(
          `The environment of ${fullName} could not be read: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return Object.keys(environments).length > 0
      ? { ...payload, environments }
      : payload;
  }

  /** La verificación del proyecto antes de publicar; si no se puede leer se publica sin ella (el aviso queda en el log). */
  private async verifyOf(repo: string): Promise<string | null> {
    try {
      return (await this.recipes?.verifyOf(repo)) ?? null;
    } catch (error) {
      this.logger.warn(
        `The verification of ${repo} could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /** Las recetas de los repositorios del trabajo; sin ellas se sigue: son una ayuda, no una condición. */
  private async recipeOf(repos: readonly string[]): Promise<string | null> {
    try {
      return (await this.recipes?.contextFor(repos)) ?? null;
    } catch (error) {
      this.logger.warn(
        `The recipes could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /** El agente asignado al ticket para esa etapa y, si ya no existe o no sirve, el que esté por defecto. */
  private async agentFor(
    kind: Exclude<JobKind, 'publish' | 'chat' | 'cleanup'>,
    ticket?: ExecutionTicket,
  ): Promise<ResolvedAgent> {
    const assigned =
      kind === 'develop'
        ? ticket?.developerId
        : kind === 'review'
          ? ticket?.reviewerId
          : null;
    if (assigned) {
      const agent = await this.agents.getById(assigned);
      if (agent) return agent;
    }
    return this.agents.getDefault(AGENT_OF[kind]);
  }

  /**
   * Reparte los tickets: cada uno al desarrollador de su nivel (o al que esté por defecto si no hay uno de ese nivel) y a un
   * revisor de su nivel; si no hay, a los que no tienen nivel, por turnos y empezando por el que está por defecto.
   */
  private async assignTickets(
    execution: Execution,
    tickets: readonly ExecutionTicket[] = execution.tickets,
  ): Promise<void> {
    const developers = (
      await this.agents.listByModule('task-developer')
    ).filter((agent) => agent.provider === 'claude');
    const reviewers = (await this.agents.listByModule('task-reviewer')).filter(
      (agent) => agent.provider === 'claude',
    );
    const fallback =
      developers.find((agent) => agent.isDefault) ?? developers[0];

    tickets.forEach((ticket) => {
      // Los revisores se turnan por la posición del ticket en la ejecución, también al sumar tickets después.
      const index = execution.tickets.indexOf(ticket);
      const ofLevel = developers.find((agent) => agent.level === ticket.level);
      ticket.developerId = (ofLevel ?? fallback)?.id ?? null;
      const suited = [ticket.level, null]
        .map((level) => reviewers.filter((agent) => agent.level === level))
        .find((group) => group.length > 0);
      const turns = suited ?? reviewers;
      ticket.reviewerId =
        turns.length > 0 ? turns[index % turns.length].id : null;
    });
  }

  /** Cambia quién desarrolla o revisa un ticket. Solo en el borrador, antes del play. */
  async assign(
    id: string,
    ticketId: string,
    data: { developerId?: string; reviewerId?: string },
  ): Promise<Execution> {
    const execution = await this.executions.findById(id);
    if (!execution) {
      throw DomainError.notFound(`Execution with id ${id} not found`);
    }
    if (!execution.isDraft) {
      throw DomainError.conflict(
        'Tickets can only be reassigned while the execution is a draft',
      );
    }

    const ticket = execution.ticket(ticketId);
    // Quien ya tiene el ticket no cambia nada: no queda en el historial.
    const who = {
      ...(data.developerId && data.developerId !== ticket.developerId
        ? { developerId: data.developerId }
        : {}),
      ...(data.reviewerId && data.reviewerId !== ticket.reviewerId
        ? { reviewerId: data.reviewerId }
        : {}),
    };
    if (!who.developerId && !who.reviewerId) return execution;

    const names: { developer?: string; reviewer?: string } = {};
    if (who.developerId) {
      await this.assertAgent(who.developerId, 'task-developer');
      names.developer = await this.workerName(who.developerId);
    }
    if (who.reviewerId) {
      await this.assertAgent(who.reviewerId, 'task-reviewer');
      names.reviewer = await this.workerName(who.reviewerId);
    }
    execution.assignTicket(ticketId, who, 'user', names);
    return this.executions.save(execution);
  }

  private async workerName(agentId: string): Promise<string> {
    const agent = await this.agents.getById(agentId);
    return agent?.displayName?.trim() || agent?.name || 'otro agente';
  }

  /** Deshace un cambio del historial del borrador (los de Lucy y los del usuario). */
  async undoChange(id: string, changeId: string): Promise<Execution> {
    const execution = await this.executions.findById(id);
    if (!execution) {
      throw DomainError.notFound(`Execution with id ${id} not found`);
    }
    execution.undo(changeId);
    return this.executions.save(execution);
  }

  /**
   * Aplica lo que Lucy hizo sobre los tickets del borrador, una acción tras otra y sin pedir confirmación: cada una queda en el
   * historial para poder deshacerla. Lo que no se puede (el ticket ya empezó, el borrador ya empezó a correr, el agente no existe)
   * no se aplica y se devuelve con su motivo; el resto sigue.
   */
  async applyLucyActions(
    executionId: string,
    actions: readonly LucyAction[],
  ): Promise<{ applied: AppliedAction[]; rejected: RejectedAction[] }> {
    const execution = await this.executions.findById(executionId);
    if (!execution) {
      throw DomainError.notFound(`Execution with id ${executionId} not found`);
    }
    const workers = {
      developer: (await this.agents.listByModule('task-developer')).filter(
        (agent) => agent.provider === 'claude',
      ),
      reviewer: (await this.agents.listByModule('task-reviewer')).filter(
        (agent) => agent.provider === 'claude',
      ),
    };

    const applied: AppliedAction[] = [];
    const rejected: RejectedAction[] = [];
    for (const action of actions) {
      try {
        const change = await this.applyAction(execution, action, workers);
        applied.push({
          changeId: change.id,
          kind: change.kind,
          ticket: 'ticket' in action ? action.ticket : null,
          summary: change.summary,
        });
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        rejected.push({ action, reason: error.message });
      }
    }
    if (applied.length > 0) await this.executions.save(execution);
    return { applied, rejected };
  }

  private async applyAction(
    execution: Execution,
    action: LucyAction,
    workers: {
      developer: readonly ResolvedAgent[];
      reviewer: readonly ResolvedAgent[];
    },
  ) {
    switch (action.kind) {
      case 'create': {
        if (execution.tickets.length >= MAX_TICKETS_IN_TOTAL) {
          throw new DomainError(
            `An execution can have up to ${MAX_TICKETS_IN_TOTAL} tickets`,
          );
        }
        // Solo una tarea con varios repositorios dice en cuál se desarrolla cada ticket.
        const repo = execution.targets().length > 1 ? action.repo : null;
        const ticket = this.ticketFrom({
          title: action.title,
          description: action.text,
          level: action.level,
          criteria: [],
          files: [],
          ...(repo ? { repo } : {}),
        });
        const change = execution.createTicket(ticket, 'lucy');
        await this.assignTickets(execution, [ticket]);
        return change;
      }
      case 'update': {
        if (action.field === 'repo' && execution.targets().length < 2) {
          throw new DomainError('This execution has a single repository');
        }
        return execution.updateTicket(
          action.ticketId,
          { [action.field]: action.value },
          'lucy',
        );
      }
      case 'remove':
        return execution.removeTicket(action.ticketId, 'lucy');
      case 'assign': {
        // Lucy a veces copia el nombre con su nivel entre paréntesis, tal como lo ve en la lista: «Rebecca (nivel simple)».
        const wanted = normalizedName(
          action.agent.replace(/\s*\([^)]*\)\s*$/, ''),
        );
        const pool = workers[action.role];
        const agent =
          pool.find(
            (each) => normalizedName(each.displayName ?? each.name) === wanted,
          ) ??
          pool.find((each) => normalizedName(each.name) === wanted) ??
          pool.find((each) =>
            normalizedName(each.displayName ?? each.name).startsWith(wanted),
          );
        if (!agent) {
          throw new DomainError(
            `There is no ${action.role === 'developer' ? 'developer' : 'reviewer'} named "${action.agent}"`,
          );
        }
        const label = agent.displayName?.trim() || agent.name;
        return action.role === 'developer'
          ? execution.assignTicket(
              action.ticketId,
              { developerId: agent.id },
              'lucy',
              {
                developer: label,
              },
            )
          : execution.assignTicket(
              action.ticketId,
              { reviewerId: agent.id },
              'lucy',
              {
                reviewer: label,
              },
            );
      }
      case 'note':
        return execution.leaveNote(action.ticketId, action.text, 'lucy');
    }
  }

  /** El play: el borrador empieza a desarrollar los tickets, uno a uno. */
  async begin(id: string): Promise<Execution> {
    const execution = await this.executions.findById(id);
    if (!execution) {
      throw DomainError.notFound(`Execution with id ${id} not found`);
    }
    execution.begin();
    await this.startNextTicket(execution);
    return this.executions.save(execution);
  }

  private async assertAgent(
    agentId: string,
    module: ExecutionAgentModule,
  ): Promise<void> {
    const agent = await this.agents.getById(agentId);
    const valid = (await this.agents.listByModule(module)).some(
      (candidate) => candidate.id === agent?.id,
    );
    if (!agent || !valid) {
      throw new DomainError(`That agent cannot work as ${module}`);
    }
    if (agent.provider !== 'claude') {
      throw new DomainError(
        `The agent "${agent.name}" uses ${agent.provider}; the runner can only run claude agents`,
      );
    }
  }

  private toJobAgent(agent: {
    id: string;
    name: string;
    displayName?: string | null;
    provider: string;
    model: string;
    systemPrompt: string;
    allowedTools: string[];
    effort: string | null;
  }) {
    if (agent.provider !== 'claude') {
      throw new DomainError(
        `The agent "${agent.name}" uses ${agent.provider}; the runner can only run claude agents`,
      );
    }
    return {
      id: agent.id,
      name: agent.name,
      ...(agent.displayName?.trim()
        ? { displayName: agent.displayName.trim() }
        : {}),
      model: agent.model,
      systemPrompt: agent.systemPrompt,
      allowedTools: agent.allowedTools,
      ...(agent.effort ? { effort: agent.effort } : {}),
    };
  }

  private async planOf(execution: Execution): Promise<string> {
    const plan = await this.plans.getPlan(execution.planId);
    if (!plan) throw new DomainError('The plan of this execution was deleted');
    return referenceText(plan.content, execution.intake);
  }

  /** Solo sin plan, y con un tope: después Lucy crea los tickets con lo que sabe y deja dicho lo que supuso. */
  private canAskBeforeTickets(execution: Execution): boolean {
    return (
      execution.intake !== null &&
      execution.intake.answers.length < MAX_INTAKE_QUESTIONS
    );
  }

  /** Marca la etapa del trabajo como fallida y la ejecución con el motivo. */
  private fail(execution: Execution, job: Job, message: string): void {
    this.refreshStages(execution);
    if (job.kind !== 'final' && !isSideJob(job.kind)) {
      execution.setStage(job.kind, 'failed');
    }
    execution.fail(message);
  }

  /**
   * El estado de cada etapa sale de los tickets, y solo «corre» la que se está haciendo ahora:
   * desarrollo mientras algún ticket se desarrolla, revisión mientras alguno se revisa. Con varios
   * tickets las dos etapas se repiten; una que espera su próxima vuelta queda en «pendiente».
   */
  private refreshStages(execution: Execution): void {
    const tickets = execution.tickets;
    if (tickets.length === 0) return;

    const developing = tickets.some((ticket) => ticket.status === 'developing');
    const developed = tickets.every(
      (ticket) => ticket.status === 'reviewing' || ticket.status === 'done',
    );
    execution.setStage(
      'develop',
      developing ? 'running' : developed ? 'done' : 'pending',
    );

    const reviewing = tickets.some((ticket) => ticket.status === 'reviewing');
    const reviewed = tickets.every((ticket) => ticket.status === 'done');
    execution.setStage(
      'review',
      reviewing ? 'running' : reviewed ? 'done' : 'pending',
    );
  }
}

/** El nombre de un agente para compararlo: sin mayúsculas, tildes ni espacios de más. */
function normalizedName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}
