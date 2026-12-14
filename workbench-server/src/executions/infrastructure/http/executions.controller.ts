import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { ExecutionChatService } from '@executions/application/execution-chat.service';
import { ExecutionsService } from '@executions/application/executions.service';
import { UsageService } from '@executions/application/usage.service';
import { totalTokens } from '@executions/domain/usage';
import { RunnersService } from '@executions/application/runners.service';
import { Execution } from '@executions/domain/entities/execution.entity';
import { Job } from '@executions/domain/entities/job.entity';
import { parseReview } from '@executions/domain/json-output';
import {
  AddNoteDto,
  AddRepoDto,
  AddTicketsDto,
  AnswerQuestionDto,
  StartExecutionDto,
  AssignTicketDto,
  ExecutionChatReplyDto,
  ExecutionChatRequestDto,
  ExecutionDetailDto,
  ExecutionListItemDto,
  ExecutionResponseDto,
  JobLogsDto,
  JobSummaryDto,
  type TicketChangeView,
} from '@executions/dto/execution.dto';

/** Lo que se muestra de la respuesta de un desarrollador: su resumen, no un informe entero. */
const MAX_OUTPUT = 2000;

/** Cuántos de los últimos cambios del borrador viajan con la ejecución. */
const MAX_CHANGES_SHOWN = 50;

@Controller()
export class ExecutionsController {
  constructor(
    private readonly executions: ExecutionsService,
    private readonly chatService: ExecutionChatService,
    private readonly runners: RunnersService,
    private readonly usage: UsageService,
  ) {}

  /** Empieza a ejecutar la tarea con su último plan. El trabajo lo hace el runner en segundo plano. */
  @Post('issues/:issueId/executions')
  @HttpCode(202)
  async start(
    @Param('issueId') issueId: string,
    @Body() dto: StartExecutionDto,
  ): Promise<ExecutionResponseDto> {
    return this.toDto(
      await this.executions.start(issueId, {
        branchType: dto.branchType,
        openPullRequest: dto.openPullRequest,
        direct: dto.direct,
      }),
    );
  }

  /** Historial de ejecuciones de la tarea, de la más nueva a la más antigua. */
  @Get('issues/:issueId/executions')
  async list(
    @Param('issueId') issueId: string,
  ): Promise<ExecutionResponseDto[]> {
    const executions = await this.executions.listByIssue(issueId);
    return executions.map((execution) => this.toDto(execution));
  }

  /** El historial general: lo que se está ejecutando y lo que ya se ejecutó, de todas las tareas. */
  @Get('executions')
  async listAll(): Promise<ExecutionListItemDto[]> {
    const items = await this.executions.listRecent();
    return items.map(({ execution, issueName }) => ({
      ...this.toDto(execution),
      issueName,
    }));
  }

  @Get('executions/:id')
  async findById(@Param('id') id: string): Promise<ExecutionDetailDto> {
    const { execution, jobs } = await this.executions.get(id);
    const waiting =
      execution.isActive &&
      jobs.some((job) => job.status === 'pending') &&
      !(await this.runners.anyOnline());

    return {
      ...this.toDto(execution),
      jobs: jobs.map((job) => this.toJobDto(job)),
      waitingForRunner: waiting,
      costUsd: jobs.reduce((sum, job) => sum + (job.costUsd ?? 0), 0),
      usage: await this.usage.ofExecution(jobs),
    };
  }

  /** El registro de un trabajo (puede ser largo, por eso no viaja con el detalle). */
  @Get('executions/jobs/:jobId/logs')
  async logs(@Param('jobId') jobId: string): Promise<JobLogsDto> {
    const job = await this.executions.getJob(jobId);
    return { logs: job.logs, status: job.status };
  }

  @Post('executions/:id/cancel')
  @HttpCode(200)
  async cancel(@Param('id') id: string): Promise<ExecutionResponseDto> {
    return this.toDto(await this.executions.cancel(id));
  }

  /**
   * Conversa con Lucy sobre la ejecución. En el borrador ella también cambia los tickets pendientes (los cambios vuelven en
   * `changes` y se pueden deshacer); en lo demás solo contesta. Puede tardar.
   */
  @Post('executions/:id/chat')
  @HttpCode(200)
  chat(
    @Param('id') id: string,
    @Body() dto: ExecutionChatRequestDto,
  ): Promise<ExecutionChatReplyDto> {
    return this.chatService.reply(id, dto.messages);
  }

  /** El visto bueno tras crear los tickets: empieza el desarrollo. */
  @Post('executions/:id/begin')
  @HttpCode(202)
  async begin(@Param('id') id: string): Promise<ExecutionResponseDto> {
    return this.toDto(await this.executions.begin(id));
  }

  /** Cambia quién desarrolla o revisa un ticket, mientras se espera el visto bueno. */
  @Patch('executions/:id/tickets/:ticketId')
  async assign(
    @Param('id') id: string,
    @Param('ticketId') ticketId: string,
    @Body() dto: AssignTicketDto,
  ): Promise<ExecutionResponseDto> {
    return this.toDto(await this.executions.assign(id, ticketId, dto));
  }

  /** Deshace un cambio de los tickets del borrador (de Lucy o del usuario). */
  @Post('executions/:id/changes/:changeId/undo')
  @HttpCode(200)
  async undo(
    @Param('id') id: string,
    @Param('changeId') changeId: string,
  ): Promise<ExecutionResponseDto> {
    return this.toDto(await this.executions.undoChange(id, changeId));
  }

  /** El usuario contesta lo que Lucy preguntó antes de crear los tickets (ejecución directa). */
  @Post('executions/:id/answer')
  @HttpCode(202)
  async answerIntake(
    @Param('id') id: string,
    @Body() dto: AnswerQuestionDto,
  ): Promise<ExecutionResponseDto> {
    return this.toDto(await this.executions.answerIntake(id, dto.text));
  }

  /** El usuario contesta la pregunta de un desarrollador (o acepta la recomendación de Lucy). */
  @Post('executions/:id/tickets/:ticketId/answer')
  @HttpCode(202)
  async answer(
    @Param('id') id: string,
    @Param('ticketId') ticketId: string,
    @Body() dto: AnswerQuestionDto,
  ): Promise<ExecutionResponseDto> {
    return this.toDto(await this.executions.answer(id, ticketId, dto.text));
  }

  /** El usuario deja una nota para quien trabaje el ticket la próxima vez. */
  @Post('executions/:id/tickets/:ticketId/notes')
  @HttpCode(201)
  async addNote(
    @Param('id') id: string,
    @Param('ticketId') ticketId: string,
    @Body() dto: AddNoteDto,
  ): Promise<ExecutionResponseDto> {
    return this.toDto(await this.executions.addNote(id, ticketId, dto.text));
  }

  /** Reabre un ticket terminado de una ejecución completada, con una nota del usuario. */
  @Post('executions/:id/tickets/:ticketId/reopen')
  @HttpCode(202)
  async reopenTicket(
    @Param('id') id: string,
    @Param('ticketId') ticketId: string,
    @Body() dto: AddNoteDto,
  ): Promise<ExecutionResponseDto> {
    return this.toDto(
      await this.executions.reopenTicket(id, ticketId, dto.text),
    );
  }

  /** Quita el ticket que hizo fallar la ejecución (sin commits) y sigue sin él. */
  @Post('executions/:id/tickets/:ticketId/discard')
  @HttpCode(202)
  async discardTicket(
    @Param('id') id: string,
    @Param('ticketId') ticketId: string,
  ): Promise<ExecutionResponseDto> {
    return this.toDto(await this.executions.discardTicket(id, ticketId));
  }

  /** Suma tickets (un hotfix, lo que no se consideró) a una ejecución completada. */
  @Post('executions/:id/tickets')
  @HttpCode(202)
  async addTickets(
    @Param('id') id: string,
    @Body() dto: AddTicketsDto,
  ): Promise<ExecutionResponseDto> {
    return this.toDto(await this.executions.addTickets(id, dto.tickets));
  }

  /** Suma un repositorio a la ejecución sin tocar las etiquetas de la tarea; los tickets que lo usen se suman aparte. */
  @Post('executions/:id/repos')
  @HttpCode(201)
  async addRepo(
    @Param('id') id: string,
    @Body() dto: AddRepoDto,
  ): Promise<ExecutionResponseDto> {
    return this.toDto(await this.executions.addRepo(id, dto.url));
  }

  /** Pide la revisión de toda la rama, con la ejecución terminada. El informe llega más tarde. */
  @Post('executions/:id/final-review')
  @HttpCode(202)
  async finalReview(@Param('id') id: string): Promise<ExecutionResponseDto> {
    return this.toDto(await this.executions.requestFinalReview(id));
  }

  @Post('executions/:id/retry')
  @HttpCode(202)
  async retry(@Param('id') id: string): Promise<ExecutionResponseDto> {
    return this.toDto(await this.executions.retry(id));
  }

  private toDto(execution: Execution): ExecutionResponseDto {
    return {
      id: execution.id,
      issueId: execution.issueId,
      repo: execution.repo,
      branch: execution.branch,
      baseBranch: execution.baseBranch,
      repos: execution.targets(),
      status: execution.status,
      stages: execution.stages,
      tickets: execution.tickets,
      pullRequestUrl: execution.pullRequestUrl,
      openPullRequest: execution.opensPullRequest,
      error: execution.error,
      finalReview: execution.finalReview,
      intake: execution.intake,
      changes: execution.changes
        .slice(-MAX_CHANGES_SHOWN)
        .map((change): TicketChangeView => ({
          id: change.id,
          at: change.at,
          by: change.by,
          kind: change.kind,
          ticketId: change.ticketId,
          title: change.title,
          summary: change.summary,
          undone: change.undone,
        })),
      createdAt: execution.createdAt.toISOString(),
      updatedAt: execution.updatedAt.toISOString(),
      finishedAt: execution.finishedAt?.toISOString() ?? null,
    };
  }

  /** El veredicto del revisor, si el trabajo es una revisión terminada con una respuesta válida. */
  private reviewOf(job: Job, output: string): JobSummaryDto['review'] {
    if (job.kind !== 'review' || job.status !== 'done') return null;
    try {
      return parseReview(output);
    } catch {
      return null;
    }
  }

  private toJobDto(job: Job): JobSummaryDto {
    const output = job.result?.output ?? '';
    return {
      agentId: job.payload.agent?.id ?? null,
      agentName: job.payload.agent?.name ?? null,
      output:
        job.kind === 'develop' && output ? output.slice(0, MAX_OUTPUT) : null,
      review: this.reviewOf(job, output),
      id: job.id,
      kind: job.kind,
      ticketId: job.ticketId,
      status: job.status,
      attempt: job.attempt,
      costUsd: job.costUsd,
      tokens: job.usage ? totalTokens(job.usage.tokens) : null,
      error: job.error,
      runnerId: job.runnerId,
      startedAt: job.startedAt?.toISOString() ?? null,
      finishedAt: job.finishedAt?.toISOString() ?? null,
    };
  }
}
