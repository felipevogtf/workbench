import { ConfigService } from '@nestjs/config';
import { DomainError } from '@core/domain/domain.error';
import { Job } from '@executions/domain/entities/job.entity';
import { JobResult } from '@executions/domain/entities/job.props';
import { Runner } from '@executions/domain/entities/runner.entity';
import type { ExecutionTask } from '@executions/domain/ports/gateways.port';
import { ExecutionsService } from './executions.service';
import { RunnerJobsService, STALE_JOB_MS } from './runner-jobs.service';
import { RunnersService } from './runners.service';
import {
  FakeAgents,
  FakePlans,
  FakePullRequests,
  FakeTasks,
  InMemoryExecutions,
  InMemoryJobs,
  InMemoryRunners,
} from './testing/fakes';

const TICKETS_OUTPUT =
  'Aquí están:\n```json\n' +
  JSON.stringify({
    tickets: [
      { title: 'API de órdenes', description: 'Endpoint', criteria: ['200'] },
      { title: 'Vista', description: 'Pantalla', criteria: [] },
    ],
  }) +
  '\n```';
const APPROVED = JSON.stringify({
  approved: true,
  summary: 'Bien',
  issues: [],
});
const REJECTED = JSON.stringify({
  approved: false,
  summary: 'Falta algo',
  issues: ['Maneja el error 404'],
});
/** El informe de una revisión final que no encontró nada. */
const NO_FINDINGS = JSON.stringify({ summary: 'Todo cubierto', findings: [] });

describe('ExecutionsService', () => {
  let executions: InMemoryExecutions;
  let jobs: InMemoryJobs;
  let tasks: FakeTasks;
  let plans: FakePlans;
  let agents: FakeAgents;
  let pullRequests: FakePullRequests;
  let runners: InMemoryRunners;
  let settings: Record<string, string>;
  /** Lo que devuelve la fake de recetas y a qué repositorios se las pidieron. */
  let recipeText: string | null;
  let recipeError: Error | null;
  let recipeRequests: string[][];
  /** La verificación que la fake de recetas dice que tiene el proyecto. */
  let verifyName: string | null;
  let verifyError: Error | null;
  let service: ExecutionsService;
  let runnerJobs: RunnerJobsService;
  let runner: Runner;

  beforeEach(async () => {
    settings = {};
    recipeText = null;
    recipeError = null;
    recipeRequests = [];
    verifyName = null;
    verifyError = null;
    executions = new InMemoryExecutions();
    jobs = new InMemoryJobs();
    tasks = new FakeTasks();
    plans = new FakePlans();
    agents = new FakeAgents();
    pullRequests = new FakePullRequests();
    runners = new InMemoryRunners();
    service = new ExecutionsService(
      executions,
      jobs,
      tasks,
      plans,
      agents,
      pullRequests,
      { get: (key: string) => settings[key] } as unknown as ConfigService,
      {
        contextFor: (repos: readonly string[]) => {
          recipeRequests.push([...repos]);
          if (recipeError) return Promise.reject(recipeError);
          return Promise.resolve(recipeText);
        },
        verifyOf: () =>
          verifyError
            ? Promise.reject(verifyError)
            : Promise.resolve(verifyName),
        environmentOf: (repo: string) =>
          Promise.resolve(repo === 'acme/web' ? { ports: [] } : null),
      },
    );
    runnerJobs = new RunnerJobsService(
      jobs,
      runners,
      new RunnersService(runners),
      service,
    );
    runner = await runners.save(Runner.create({ name: 'pc', tokenHash: 'x' }));
  });

  /** El runner toma el siguiente trabajo y lo entrega con este resultado. */
  async function answer(result: JobResult, ok = true, error?: string) {
    let job = (await runnerJobs.claim(runner, 0)) as Job;
    // La limpieza de una ejecución detenida la hace el runner como cualquier trabajo: aquí se da por hecha.
    while (job?.kind === 'cleanup') {
      await runnerJobs.finish(runner, job.id, { ok: true, result: {} });
      job = (await runnerJobs.claim(runner, 0)) as Job;
    }
    expect(job).not.toBeNull();
    await runnerJobs.finish(runner, job.id, {
      ok,
      result,
      error,
      costUsd: 0.1,
    });
    return job;
  }

  const developed = (before: string, after: string) => ({
    output: 'Hecho',
    headBefore: before,
    headAfter: after,
  });

  describe('the history of all the tasks', () => {
    it('lists the most recent executions first, each with the name of its task', async () => {
      const first = await service.start('issue-1');
      await service.cancel(first.id);
      tasks.task = { ...tasks.task!, id: 'issue-2', name: 'Otra tarea' };
      const second = await service.start('issue-2');

      const items = await service.listRecent();

      expect(items.map((i) => i.execution.id)).toEqual([second.id, first.id]);
      expect(items.map((i) => i.issueName)).toEqual([
        'Otra tarea',
        'Otra tarea',
      ]);
    });

    it('caps how many it returns', async () => {
      for (let i = 0; i < 3; i++) {
        const started = await service.start('issue-1');
        await service.cancel(started.id);
      }

      expect(await service.listRecent(2)).toHaveLength(2);
    });

    it('leaves the name empty when the task no longer exists', async () => {
      const started = await service.start('issue-1');
      await service.cancel(started.id);
      tasks.task = null;

      expect((await service.listRecent())[0].issueName).toBeNull();
    });
  });

  describe('questions to Lucy answered by a runner', () => {
    it('queue a job on the branch that does not move the execution nor show up in it', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: '{"tickets":[]}' }).catch(() => undefined);
      const before = await executions.findById(execution.id);
      const stages = before?.stages.map((stage) => stage.status);

      const lucy = await agents.getDefault('task-tickets');
      const chat = await service.queueChat(execution, lucy, 'Pregunta');
      const claimed = (await runnerJobs.claim(runner, 0)) as Job;
      expect(claimed.id).toBe(chat.id);
      expect(claimed.kind).toBe('chat');
      expect(claimed.payload.branch).toBe(execution.branch);
      expect(claimed.payload.prompt).toBe('Pregunta');
      await runnerJobs.finish(runner, claimed.id, {
        ok: true,
        result: { output: 'Respuesta' },
      });

      const after = await executions.findById(execution.id);
      expect(after?.stages.map((stage) => stage.status)).toEqual(stages);
      const { jobs: listed } = await service.get(execution.id);
      expect(listed.some((job) => job.kind === 'chat')).toBe(false);
    });
  });

  describe('start', () => {
    it('queues the tickets job with the plan, the repo and a branch of its own', async () => {
      const execution = await service.start('issue-1');

      expect(execution.status).toBe('draft');
      expect(execution.branch).toBe('feature/vista-de-ordenes-de-carga');
      expect(execution.repo).toMatchObject({
        fullName: 'acme/web',
        sshUrl: 'git@bitbucket.org:acme/web.git',
      });
      expect(execution.stages.map((s) => [s.key, s.status])).toEqual([
        ['tickets', 'running'],
        ['develop', 'pending'],
        ['review', 'pending'],
        ['publish', 'pending'],
      ]);

      expect(jobs.items).toHaveLength(1);
      const [job] = jobs.items;
      expect(job.kind).toBe('tickets');
      expect(job.payload.prompt).toContain('Hacer todo');
      expect(job.payload.prompt).toContain('Vista de órdenes de carga');
      expect(job.payload.agent?.name).toBe('default-task-tickets');
      expect(job.payload.repo.sshUrl).toBe('git@bitbucket.org:acme/web.git');
    });

    it('rejects a task that does not exist', async () => {
      tasks.task = null;
      await expect(service.start('issue-1')).rejects.toMatchObject({
        kind: 'not-found',
      });
    });

    it('does not run a task that belongs to a group: the group is what gets executed', async () => {
      tasks.task = { ...(tasks.task as ExecutionTask), groupId: 'group-1' };

      await expect(service.start('issue-1')).rejects.toMatchObject({
        kind: 'conflict',
      });
      expect(jobs.items).toHaveLength(0);
    });

    it('lets Claude name the branch of a conversation without a ticket, reading its plan', async () => {
      tasks.task = {
        ...tasks.task!,
        name: 'necesito revisar esto',
        isConversation: true,
      };
      agents.chatReply = '«Corregir rutas de PREVSIS»';

      const execution = await service.start('issue-1');

      expect(execution.branch).toBe('fix/corregir-rutas-de-prevsis');
      expect(agents.chats[0]).toContain('Hacer todo');
    });

    it('runs a group as one task: its codes name the branch and its tasks go to the agents', async () => {
      tasks.task = {
        ...(tasks.task as ExecutionTask),
        key: 'MEL-430_MEL-431',
        members: [
          { key: 'MEL-430', name: 'Tono' },
          { key: 'MEL-431', name: 'Bloqueo' },
        ],
      };

      const execution = await service.start('issue-1');

      expect(execution.branch).toContain('MEL-430_MEL-431');
      expect(jobs.items[0].payload.prompt).toContain('# Tareas del grupo');
      expect(jobs.items[0].payload.prompt).toContain('MEL-431 — Bloqueo');
    });

    it('rejects a second execution while one is running', async () => {
      await service.start('issue-1');
      await expect(service.start('issue-1')).rejects.toMatchObject({
        kind: 'conflict',
      });
    });

    it('needs a ready plan', async () => {
      plans.plan = null;
      await expect(service.start('issue-1')).rejects.toThrow('ready plan');
    });

    it('needs at least one repository, and no more than three', async () => {
      tasks.task!.repoUrls = [];
      await expect(service.start('issue-1')).rejects.toThrow('no repository');

      tasks.task!.repoUrls = [
        'https://bitbucket.org/acme/a',
        'https://bitbucket.org/acme/b',
        'https://bitbucket.org/acme/c',
        'https://bitbucket.org/acme/d',
      ];
      await expect(service.start('issue-1')).rejects.toThrow('up to 3');
    });

    it('accepts a repository on GitHub', async () => {
      tasks.task!.repoUrls = ['https://github.com/acme/web'];
      const execution = await service.start('issue-1');
      expect(execution.repo.host).toBe('github.com');
    });

    it('refuses agents that the runner cannot run', async () => {
      agents.provider = 'copilot';
      const error = await service.start('issue-1').catch((e: unknown) => e);
      // El agente se resuelve al armar el primer trabajo, antes de guardar nada.
      expect(error).toBeInstanceOf(DomainError);
      expect(executions.items.size).toBe(0);
      expect(jobs.items).toHaveLength(0);
    });
  });

  describe('the full flow', () => {
    it('creates tickets, develops and reviews each one on the same branch and opens the pull request', async () => {
      const execution = await service.start('issue-1');

      await answer({ output: TICKETS_OUTPUT });
      await service.begin(execution.id);
      let current = (await service.get(execution.id)).execution;
      expect(current.tickets.map((t) => [t.title, t.status])).toEqual([
        ['API de órdenes', 'developing'],
        ['Vista', 'pending'],
      ]);
      expect(jobs.items.at(-1)).toMatchObject({
        kind: 'develop',
        ticketId: current.tickets[0].id,
      });
      expect(jobs.items.at(-1)!.payload.prompt).toContain('API de órdenes');
      expect(jobs.items.at(-1)!.payload.commitMessage).toContain(
        'API de órdenes',
      );

      await answer(developed('aaa', 'bbb'));
      const review = jobs.items.at(-1)!;
      expect(review.kind).toBe('review');
      expect(review.payload.reviewFrom).toBe('aaa');
      expect(review.payload.prompt).toContain('git diff aaa HEAD');

      await answer({ output: APPROVED });
      current = (await service.get(execution.id)).execution;
      expect(current.tickets.map((t) => t.status)).toEqual([
        'done',
        'developing',
      ]);

      await answer(developed('bbb', 'ccc'));
      await answer({ output: APPROVED });
      await answer({ output: NO_FINDINGS });

      const publish = jobs.items.at(-1)!;
      expect(publish.kind).toBe('publish');
      expect(publish.payload.agent).toBeNull();
      current = (await service.get(execution.id)).execution;
      expect(current.status).toBe('running');

      await answer({ baseBranch: 'main' });
      current = (await service.get(execution.id)).execution;

      expect(current.status).toBe('completed');
      expect(current.pullRequestUrl).toBe(
        'https://bitbucket.org/acme/web/pull/7',
      );
      expect(current.stages.every((s) => s.status === 'done')).toBe(true);
      expect(pullRequests.created).toEqual([
        expect.objectContaining({
          host: 'bitbucket.org',
          repo: 'acme/web',
          sourceBranch: execution.branch,
          destBranch: 'main',
          title: 'Vista de órdenes de carga',
        }),
      ]);
      expect(pullRequests.created[0].description).toContain('API de órdenes');
    });

    it('pushes the branch but opens no pull request when asked not to', async () => {
      const execution = await service.start('issue-1', {
        openPullRequest: false,
      });

      await answer({ output: TICKETS_OUTPUT });
      await service.begin(execution.id);
      await answer(developed('aaa', 'bbb'));
      await answer({ output: APPROVED });
      await answer(developed('bbb', 'ccc'));
      await answer({ output: APPROVED });
      await answer({ output: NO_FINDINGS });
      expect(jobs.items.at(-1)!.kind).toBe('publish');
      await answer({ baseBranch: 'main' });

      const current = (await service.get(execution.id)).execution;
      expect(current.status).toBe('completed');
      expect(current.pullRequestUrl).toBeNull();
      expect(current.opensPullRequest).toBe(false);
      expect(pullRequests.created).toEqual([]);
    });

    describe('the title of the pull request when the task has no name', () => {
      const publish = async () => {
        tasks.task = { ...tasks.task!, name: '' };
        const execution = await service.start('issue-1');
        await answer({ output: TICKETS_OUTPUT });
        await service.begin(execution.id);
        await answer(developed('aaa', 'bbb'));
        await answer({ output: APPROVED });
        await answer(developed('bbb', 'ccc'));
        await answer({ output: APPROVED });
        await answer({ output: NO_FINDINGS });
        await answer({ baseBranch: 'main' });
        return execution;
      };

      it('asks Claude for one', async () => {
        agents.chatReply = '«Mostrar las órdenes de carga».';

        await publish();

        expect(pullRequests.created[0].title).toBe(
          'Mostrar las órdenes de carga',
        );
        expect(agents.chats.at(-1)).toContain('- API de órdenes');
      });

      it('falls back to the branch when Claude fails', async () => {
        agents.chat = () => Promise.reject(new Error('sin IA'));

        const execution = await publish();

        expect(pullRequests.created[0].title).toBe(execution.branch);
      });
    });

    it('reports the total cost of the jobs', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: TICKETS_OUTPUT });
      await service.begin(execution.id);

      const { jobs: summary } = await service.get(execution.id);
      expect(summary.reduce((sum, job) => sum + (job.costUsd ?? 0), 0)).toBe(
        0.1,
      );
    });
  });

  describe('when the developer makes no changes', () => {
    it('fails the execution and lets the user retry the same job', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: TICKETS_OUTPUT });
      await service.begin(execution.id);
      await answer(developed('aaa', 'aaa'));

      let current = (await service.get(execution.id)).execution;
      expect(current.status).toBe('failed');
      expect(current.error).toContain('no changes');
      expect(current.stages.find((s) => s.key === 'develop')!.status).toBe(
        'failed',
      );

      await service.retry(execution.id);
      current = (await service.get(execution.id)).execution;
      expect(current.status).toBe('running');
      expect(jobs.items.at(-1)).toMatchObject({
        kind: 'develop',
        status: 'pending',
        attempt: 2,
      });
    });
  });

  describe('the environments sent to the runner', () => {
    const payload = (fullName: string) => ({
      agent: null,
      prompt: '',
      repo: { sshUrl: 'git@x:y.git', fullName },
      branch: 'b',
      context: [{ sshUrl: 'git@x:z.git', fullName: 'acme/api', branch: 'b' }],
    });

    it('adds the one of each repository that has it in the app', async () => {
      await expect(
        service.withEnvironments(payload('acme/web')),
      ).resolves.toMatchObject({ environments: { 'acme/web': { ports: [] } } });
    });

    it('leaves the job as it was when no repository has one', async () => {
      const before = payload('acme/otro');
      await expect(service.withEnvironments(before)).resolves.toBe(before);
    });
  });

  describe('retrying after the agents were fixed', () => {
    it('uses the agents as they are now, not as they were when the job failed', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: TICKETS_OUTPUT });
      await service.begin(execution.id);
      const before = jobs.items.at(-1)!;
      expect(before.payload.agent?.allowedTools).toEqual(['Read']);
      await answer({}, false, 'permiso denegado');

      // Se le dio a los agentes lo que faltaba y se reintenta.
      agents.tools = ['Read', 'Bash(npm install:*)'];
      await service.retry(execution.id);

      const retried = jobs.items.at(-1)!;
      expect(retried).toMatchObject({
        kind: 'develop',
        status: 'pending',
        attempt: 2,
      });
      expect(retried.id).not.toBe(before.id);
      expect(retried.payload.agent?.allowedTools).toEqual([
        'Read',
        'Bash(npm install:*)',
      ]);
      expect(retried.ticketId).toBe(before.ticketId);
    });
  });

  describe('straight to Lucy, without a plan', () => {
    const ASKS = JSON.stringify({ question: '¿Por correo o por Slack?' });
    const ONE = JSON.stringify({
      tickets: [
        {
          title: 'Avisar',
          description: 'Enviar el aviso',
          criteria: ['Llega'],
          assumptions: ['Solo en días hábiles'],
        },
      ],
    });
    beforeEach(() => {
      plans.plan = null;
      tasks.task = {
        ...tasks.task!,
        name: 'Avisar al terminar',
        description: 'Quiero un aviso cuando termine',
      };
    });

    it('runs the request of the task itself, with no plan, and lets Lucy investigate it', async () => {
      const execution = await service.start('issue-1', { direct: true });

      expect(plans.plan?.content).toBe(
        'Avisar al terminar\n\nQuiero un aviso cuando termine',
      );
      expect(execution.planId).toBe(plans.plan?.id);
      const prompt = jobs.items.at(-1)!.payload.prompt;
      expect(prompt).toContain('# Encargo del usuario');
      expect(prompt).toContain('Nadie planificó esta tarea');
      expect(prompt).toContain('{"question":"..."}');
      expect(prompt).not.toContain('Plan aprobado');
      expect(prompt).not.toContain('verifica el plan');
      expect(prompt.split('Quiero un aviso cuando termine')).toHaveLength(2);
    });

    it('still needs a plan otherwise, and ignores the ready one when asked to go direct', async () => {
      await expect(service.start('issue-1')).rejects.toThrow('ready plan');

      plans.plan = { id: 'plan-1', content: '## Pasos' };
      await service.start('issue-1', { direct: true });
      expect(jobs.items.at(-1)!.payload.prompt).not.toContain('## Pasos');
    });

    it('saves nothing when the task cannot run', async () => {
      tasks.task = { ...tasks.task!, repoUrls: [] };

      await expect(service.start('issue-1', { direct: true })).rejects.toThrow(
        'no repository',
      );
      expect(plans.plan).toBeNull();
    });

    it('shows what Lucy supposed before the play, and keeps the request in every prompt', async () => {
      const { id } = await service.start('issue-1', { direct: true });
      await answer({ output: ONE });

      const ticket = (await service.get(id)).execution.tickets[0];
      expect(ticket.doubts?.map((doubt) => doubt.text)).toEqual([
        'Supuse esto: Solo en días hábiles',
      ]);
      expect(ticket).not.toHaveProperty('assumptions');

      await service.begin(id);
      expect(jobs.items.at(-1)!.payload.prompt).toContain(
        '# Encargo del usuario (solo de contexto',
      );
    });

    it('waits for the user when Lucy asks, and creates the tickets with the answer', async () => {
      const { id } = await service.start('issue-1', { direct: true });
      await answer({ output: ASKS });

      const waiting = (await service.get(id)).execution;
      expect(waiting.status).toBe('draft');
      expect(waiting.intake?.question?.text).toBe('¿Por correo o por Slack?');
      expect(waiting.stages[0].status).toBe('pending');
      expect(jobs.items.filter((job) => job.isOpen)).toHaveLength(0);
      await expect(service.begin(id)).rejects.toMatchObject({
        kind: 'conflict',
      });

      await service.answerIntake(id, '  Por Slack  ');
      const job = jobs.items.at(-1)!;
      expect(job).toMatchObject({ kind: 'tickets', status: 'pending' });
      expect(job.payload.prompt).toContain('## Lo que el usuario aclaró');
      expect(job.payload.prompt).toContain('Respuesta: Por Slack');

      await answer({ output: ONE });
      await service.begin(id);
      // Quien desarrolla también ve lo que se aclaró.
      expect(jobs.items.at(-1)!.payload.prompt).toContain(
        'Respuesta: Por Slack',
      );
    });

    it('stops asking after two answers', async () => {
      const { id } = await service.start('issue-1', { direct: true });
      for (const reply of ['Uno', 'Dos']) {
        await answer({ output: ASKS });
        await service.answerIntake(id, reply);
      }
      expect(jobs.items.at(-1)!.payload.prompt).toContain('no hagas otra');

      await answer({ output: ASKS });
      expect((await service.get(id)).execution.status).toBe('failed');
    });

    it('only takes an answer when there is a question, and not an empty one', async () => {
      const { id } = await service.start('issue-1', { direct: true });
      await expect(service.answerIntake(id, 'Hola')).rejects.toMatchObject({
        kind: 'conflict',
      });
      await answer({ output: ASKS });
      await expect(service.answerIntake(id, '  ')).rejects.toThrow('empty');

      await service.cancel(id);
      await expect(service.answerIntake(id, 'Hola')).rejects.toMatchObject({
        kind: 'conflict',
      });
    });

    it('does not take a question from Lucy as valid when there is a plan', async () => {
      plans.plan = { id: 'plan-1', content: '## Pasos' };
      const { id } = await service.start('issue-1');
      await answer({ output: ASKS });

      const { execution } = await service.get(id);
      expect(execution.status).toBe('failed');
      expect(execution.intake).toBeNull();
    });
  });

  describe('when the developer cannot do what the reviewer asked', () => {
    it('fails with the explanation of the developer, and leaves no stage spinning', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: TICKETS_OUTPUT });
      await service.begin(execution.id);
      await answer(developed('aaa', 'bbb'));
      await answer({ output: REJECTED }); // el revisor pide correcciones: otra vuelta de desarrollo
      await answer({
        output:
          'No pude instalar el paquete: el permiso para npm i fue denegado.',
        headBefore: 'bbb',
        headAfter: 'bbb',
      });

      const current = (await service.get(execution.id)).execution;
      expect(current.status).toBe('failed');
      expect(current.error).toContain('made no changes');
      expect(current.error).toContain('No pude instalar el paquete');
      expect(current.tickets[0].summary).toContain(
        'No pude instalar el paquete',
      );
      // La ejecución ya no está en marcha: ninguna etapa debe seguir «corriendo».
      expect(current.stages.map((s) => s.status)).not.toContain('running');
      expect(current.stages.find((s) => s.key === 'develop')!.status).toBe(
        'failed',
      );
    });
  });

  describe('which stage is running', () => {
    const states = async (id: string) =>
      Object.fromEntries(
        (await service.get(id)).execution.stages.map((s) => [s.key, s.status]),
      );

    async function twoTickets() {
      const execution = await service.start('issue-1');
      await answer({ output: TICKETS_OUTPUT }); // 2 tickets; el primero pasa a desarrollo
      await service.begin(execution.id);
      return execution;
    }

    it('only development runs while a ticket is being developed', async () => {
      const execution = await twoTickets();

      expect(await states(execution.id)).toMatchObject({
        tickets: 'done',
        develop: 'running',
        review: 'pending',
      });
    });

    it('only review runs while a ticket is being reviewed, even with others waiting', async () => {
      const execution = await twoTickets();
      await answer(developed('aaa', 'bbb'));

      expect(await states(execution.id)).toMatchObject({
        develop: 'pending',
        review: 'running',
      });
    });

    it('goes back to development alone when the reviewer asks for changes', async () => {
      const execution = await twoTickets();
      await answer(developed('aaa', 'bbb'));
      await answer({ output: REJECTED });

      expect(await states(execution.id)).toMatchObject({
        develop: 'running',
        review: 'pending',
      });
    });

    it('finishes both when every ticket is done', async () => {
      const execution = await twoTickets();
      await answer(developed('aaa', 'bbb'));
      await answer({ output: APPROVED });
      await answer(developed('bbb', 'ccc'));
      await answer({ output: APPROVED });
      await answer({ output: NO_FINDINGS });

      expect(await states(execution.id)).toMatchObject({
        develop: 'done',
        review: 'done',
        publish: 'running',
      });
    });
  });

  describe('a task that touches several repositories', () => {
    const MULTI = JSON.stringify({
      tickets: [
        {
          title: 'API',
          description: 'Backend',
          repo: 'acme/web',
          criteria: [],
        },
        {
          title: 'Pantalla',
          description: 'App',
          repo: 'acme/app',
          criteria: [],
        },
        { title: 'Sin repo', description: 'Nada', criteria: [] },
        {
          title: 'Repo raro',
          description: 'Otro',
          repo: 'otro/x',
          criteria: [],
        },
      ],
    });

    beforeEach(() => {
      tasks.task!.repoUrls = [
        'https://bitbucket.org/acme/web',
        'https://bitbucket.org/acme/app',
      ];
    });

    it('opens a branch with the same name in each repository, and lets Lucy read them all', async () => {
      const execution = await service.start('issue-1');

      const targets = execution.targets();
      expect(targets).toHaveLength(2);
      expect(targets.map((t) => t.repo.fullName)).toEqual([
        'acme/web',
        'acme/app',
      ]);
      expect(targets[1].branch).toBe(targets[0].branch);

      const job = jobs.items.at(-1)!;
      expect(job.payload.repo.fullName).toBe('acme/web');
      expect(job.payload.context).toEqual([
        {
          sshUrl: 'git@bitbucket.org:acme/app.git',
          fullName: 'acme/app',
          branch: targets[0].branch,
        },
      ]);
      expect(job.payload.prompt).toContain('{{dir:acme/app}}');
      expect(job.payload.prompt).toContain('"repo"');
    });

    it('puts each ticket in the repository it names, and in the first one when it names none or an unknown one', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: MULTI });

      const tickets = (await service.get(execution.id)).execution.tickets;
      expect(tickets.map((t) => t.repo)).toEqual([
        'acme/web',
        'acme/app',
        'acme/web',
        'acme/web',
      ]);
    });

    it('develops and reviews each ticket in its repository, with the other one to read', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: MULTI });
      await service.begin(execution.id);
      await answer(developed('aaa', 'bbb'));
      await answer({ output: APPROVED });

      const develop = jobs.items.at(-1)!;
      expect(develop.kind).toBe('develop');
      expect(develop.payload.repo.fullName).toBe('acme/app');
      expect(develop.payload.context?.map((c) => c.fullName)).toEqual([
        'acme/web',
      ]);
      expect(develop.payload.prompt).toContain('{{dir:acme/web}}');
      expect(develop.payload.prompt).toContain('NO modifiques');
    });

    it('pushes each repository and opens one pull request for each, then completes', async () => {
      tasks.task!.repoUrls = [
        'https://bitbucket.org/acme/web',
        'https://bitbucket.org/acme/app',
      ];
      const execution = await service.start('issue-1');
      await answer({
        output: JSON.stringify({
          tickets: [
            { title: 'API', description: 'Backend', repo: 'acme/web' },
            { title: 'Pantalla', description: 'App', repo: 'acme/app' },
          ],
        }),
      });
      await service.begin(execution.id);
      await answer(developed('a1', 'a2'));
      await answer({ output: APPROVED });
      await answer(developed('b1', 'b2'));
      await answer({ output: APPROVED });
      await answer({ output: NO_FINDINGS });

      const first = jobs.items.at(-1)!;
      expect([first.kind, first.payload.repo.fullName]).toEqual([
        'publish',
        'acme/web',
      ]);
      expect(first.payload.context).toBeUndefined();
      await answer({ baseBranch: 'main' });

      const second = jobs.items.at(-1)!;
      expect([second.kind, second.payload.repo.fullName]).toEqual([
        'publish',
        'acme/app',
      ]);
      expect((await service.get(execution.id)).execution.status).toBe(
        'running',
      );
      await answer({ baseBranch: 'develop' });

      const done = (await service.get(execution.id)).execution;
      expect(done.status).toBe('completed');
      expect(
        done.targets().map((t) => [t.repo.fullName, t.baseBranch]),
      ).toEqual([
        ['acme/web', 'main'],
        ['acme/app', 'develop'],
      ]);
      expect(
        pullRequests.created.map((pr) => [pr.repo, pr.destBranch]),
      ).toEqual([
        ['acme/web', 'main'],
        ['acme/app', 'develop'],
      ]);
      // Cada PR cuenta solo sus tickets y avisa de la otra.
      expect(pullRequests.created[0].description).toContain('API');
      expect(pullRequests.created[0].description).not.toContain('Pantalla');
      expect(pullRequests.created[0].description).toContain('acme/app');
      expect(done.targets().every((t) => t.pullRequestUrl)).toBe(true);
    });

    it('does not give context to a task with a single repository', async () => {
      tasks.task!.repoUrls = ['https://bitbucket.org/acme/web'];
      await service.start('issue-1');

      expect(jobs.items.at(-1)!.payload.context).toBeUndefined();
    });
  });

  describe('when the developer cannot go on without an answer', () => {
    const ONE = JSON.stringify({
      tickets: [
        { title: 'Banner', description: 'Mostrar el banner', criteria: [] },
      ],
    });
    const ASK = {
      output:
        'No hice cambios.\nPREGUNTA: ¿El banner va en todas las pantallas del AST o solo en el formulario?',
      headBefore: 'aaa',
      headAfter: 'aaa',
    };
    /** Deja pasar el trabajo en segundo plano de Lucy. */
    const flush = async () => {
      for (let i = 0; i < 20; i++)
        await new Promise((resolve) => setImmediate(resolve));
    };

    async function asked() {
      const execution = await service.start('issue-1');
      await answer({ output: ONE });
      await service.begin(execution.id);
      await answer(ASK);
      await flush();
      return execution.id;
    }
    const ticketOf = async (id: string) =>
      (await service.get(id)).execution.tickets[0];

    it('waits on that ticket with the question, instead of failing, and queues nothing meanwhile', async () => {
      agents.chatReply = 'ESCALAR: Recomiendo todas las pantallas del AST.';
      const id = await asked();

      const { execution } = await service.get(id);
      const ticket = execution.tickets[0];
      expect(execution.status).toBe('running');
      expect(ticket.status).toBe('waiting');
      expect(ticket.questionsAsked).toBe(1);
      expect(ticket.question?.text).toContain(
        '¿El banner va en todas las pantallas',
      );
      expect(jobs.items.filter((job) => job.isOpen)).toHaveLength(0);
    });

    it('lets Lucy read the question with the plan and leave her recommendation for the user', async () => {
      agents.chatReply = 'ESCALAR: Recomiendo todas las pantallas del AST.';
      const id = await asked();

      expect((await ticketOf(id)).question?.recommendation).toBe(
        'Recomiendo todas las pantallas del AST.',
      );
      expect(agents.chats.at(-1)).toContain(
        '¿El banner va en todas las pantallas',
      );
      expect(agents.chats.at(-1)).toContain('## Pasos'); // el plan
    });

    it('keeps waiting for the user, with her answer as a recommendation, unless Lucy may answer', async () => {
      agents.chatReply =
        'RESPUESTA: El plan dice que va en todas las pantallas.';
      const id = await asked();

      const ticket = await ticketOf(id);
      expect(ticket.status).toBe('waiting');
      expect(ticket.question?.recommendation).toBe(
        'El plan dice que va en todas las pantallas.',
      );
    });

    it('answers by herself when the plan says so and she is allowed to', async () => {
      settings.EXECUTIONS_LUCY_ANSWERS = 'true';
      agents.chatReply =
        'RESPUESTA: El plan dice que va en todas las pantallas.';
      const id = await asked();

      const ticket = await ticketOf(id);
      expect(ticket.status).toBe('developing');
      expect(ticket.question).toBeNull();
      expect(ticket.decisions).toMatchObject([
        { from: 'lucy', text: 'El plan dice que va en todas las pantallas.' },
      ]);
      const develop = jobs.items.at(-1)!;
      expect(develop.kind).toBe('develop');
      expect(develop.payload.prompt).toContain(
        'Decisiones tomadas para este ticket',
      );
      expect(develop.payload.prompt).toContain(
        'El plan dice que va en todas las pantallas.',
      );
    });

    it('still escalates when she is allowed to answer but is not sure', async () => {
      settings.EXECUTIONS_LUCY_ANSWERS = 'true';
      agents.chatReply = 'ESCALAR: El plan no lo dice.';
      const id = await asked();

      expect((await ticketOf(id)).status).toBe('waiting');
    });

    it('waits for the user when Lucy fails or answers in no format', async () => {
      agents.chatReply = 'No sé qué hacer.';
      const id = await asked();

      const ticket = await ticketOf(id);
      expect(ticket.status).toBe('waiting');
      expect(ticket.question?.recommendation).toBeNull();
    });

    it('resumes the developer with the answer of the user, and keeps it as a decision', async () => {
      const id = await asked();
      const ticket = await ticketOf(id);

      await service.answer(id, ticket.id, 'Solo en el formulario del AST.');

      const after = await ticketOf(id);
      expect(after.status).toBe('developing');
      expect(after.question).toBeNull();
      expect(after.decisions).toHaveLength(1);
      expect(after.decisions[0]).toMatchObject({
        from: 'user',
        text: 'Solo en el formulario del AST.',
      });
      expect(after.decisions[0].question).toContain(
        '¿El banner va en todas las pantallas',
      );
      const develop = jobs.items.at(-1)!;
      expect(develop.kind).toBe('develop');
      expect(develop.payload.prompt).toContain(
        'Solo en el formulario del AST.',
      );
    });

    it('does not take an answer for a ticket that is not waiting, or an empty one', async () => {
      const id = await asked();
      const ticket = await ticketOf(id);

      await expect(service.answer(id, ticket.id, '   ')).rejects.toThrow(
        'empty',
      );
      await service.answer(id, ticket.id, 'Solo en el formulario.');
      await expect(
        service.answer(id, ticket.id, 'Otra vez'),
      ).rejects.toMatchObject({
        kind: 'conflict',
      });
    });

    it('fails with what happened once the developer has asked twice', async () => {
      const id = await asked();
      const first = await ticketOf(id);
      await service.answer(id, first.id, 'Solo en el formulario.');
      await answer(ASK); // vuelve a preguntar (2.ª)
      await flush();
      const second = await ticketOf(id);
      expect(second.status).toBe('waiting');
      await service.answer(id, second.id, 'Sí, solo ahí.');

      await answer(ASK); // la 3.ª ya no se permite

      const { execution } = await service.get(id);
      expect(execution.status).toBe('failed');
      expect(execution.error).toContain('made no changes');
    });

    it('lets Lucy and the user cancel the execution while the ticket waits', async () => {
      const id = await asked();

      expect((await service.cancel(id)).status).toBe('cancelled');
    });

    it('does not count it as a question when the developer made changes', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: ONE });
      await service.begin(execution.id);

      await answer({
        ...developed('aaa', 'bbb'),
        output: 'Hecho.\nPREGUNTA: ¿algo más?',
      });

      expect((await ticketOf(execution.id)).status).toBe('reviewing');
    });
  });

  describe('the recipes of the project', () => {
    const ONE = JSON.stringify({
      tickets: [
        { title: 'Banner', description: 'Mostrar el banner', criteria: [] },
      ],
    });
    const RECIPE = '## Receta de acme/web\nPara probar: docker compose up';

    it('gives Lucy the recipe when she splits the plan', async () => {
      recipeText = RECIPE;

      await service.start('issue-1');

      const prompt = jobs.items.at(-1)!.payload.prompt;
      expect(prompt).toContain('# Recetas del proyecto');
      expect(prompt).toContain('Para probar: docker compose up');
      expect(recipeRequests[0]).toEqual(['acme/web']);
    });

    it('gives it to the developer and the reviewer too', async () => {
      recipeText = RECIPE;
      const execution = await service.start('issue-1');
      await answer({ output: ONE });
      await service.begin(execution.id);
      expect(jobs.items.at(-1)!.payload.prompt).toContain('Para probar:');

      await answer(developed('aaa', 'bbb'));

      const review = jobs.items.at(-1)!;
      expect(review.kind).toBe('review');
      expect(review.payload.prompt).toContain('Para probar: docker compose up');
    });

    describe('the verification before publishing', () => {
      const toPublish = async () => {
        const execution = await service.start('issue-1');
        await answer({ output: ONE });
        await service.begin(execution.id);
        await answer(developed('aaa', 'bbb'));
        await answer({ output: APPROVED });
        return jobs.items.at(-1)!;
      };

      it('names the verification of the project in the publish job', async () => {
        verifyName = 'arch';

        const publish = await toPublish();

        expect(publish.kind).toBe('publish');
        expect(publish.payload.verify).toBe('arch');
      });

      it('sends none when the project has no verification', async () => {
        const publish = await toPublish();

        expect(publish.kind).toBe('publish');
        expect(publish.payload.verify).toBeUndefined();
      });

      it('publishes without it when it cannot be read', async () => {
        verifyError = new Error('db caída');

        const publish = await toPublish();

        expect(publish.kind).toBe('publish');
        expect(publish.payload.verify).toBeUndefined();
      });
    });

    it('adds nothing when there is no recipe', async () => {
      await service.start('issue-1');

      expect(jobs.items.at(-1)!.payload.prompt).not.toContain(
        '# Recetas del proyecto',
      );
    });

    it('goes on without the recipe when it cannot be read', async () => {
      recipeError = new Error('db caída');

      await service.start('issue-1');

      const job = jobs.items.at(-1)!;
      expect(job.kind).toBe('tickets');
      expect(job.payload.prompt).not.toContain('# Recetas del proyecto');
    });
  });

  describe('what the agents leave in doubt', () => {
    const ONE = JSON.stringify({
      tickets: [
        { title: 'Banner', description: 'Mostrar el banner', criteria: [] },
      ],
    });
    const ticketOf = async (id: string) =>
      (await service.get(id)).execution.tickets[0];

    async function developing() {
      const execution = await service.start('issue-1');
      await answer({ output: ONE });
      await service.begin(execution.id);
      return execution.id;
    }

    it('keeps the developer doubt on the ticket without stopping the execution', async () => {
      const id = await developing();

      await answer({
        ...developed('aaa', 'bbb'),
        output:
          'Agregué el banner.\nDUDAS: Supuse que va solo en el formulario.',
      });

      const { execution } = await service.get(id);
      expect(execution.status).toBe('running');
      expect(execution.tickets[0].status).toBe('reviewing');
      expect(execution.tickets[0].doubts).toEqual([
        {
          id: expect.any(String) as string,
          at: expect.any(String) as string,
          from: expect.any(String) as string,
          text: 'Supuse que va solo en el formulario.',
        },
      ]);
    });

    it('keeps the reviewer doubt too', async () => {
      const id = await developing();
      await answer(developed('aaa', 'bbb'));

      await answer({
        output:
          '{"approved":true,"summary":"ok","issues":[],"doubts":"No pude probar el modo oscuro"}',
      });

      const ticket = await ticketOf(id);
      expect(ticket.status).toBe('done');
      expect(ticket.doubts?.map((doubt) => doubt.text)).toEqual([
        'No pude probar el modo oscuro',
      ]);
    });

    it('leaves nothing when nobody doubted', async () => {
      const id = await developing();
      await answer(developed('aaa', 'bbb'));

      expect((await ticketOf(id)).doubts).toBeUndefined();
    });

    it('gives the developer the instruction to report doubts', async () => {
      await developing();

      expect(jobs.items.at(-1)!.payload.prompt).toContain('DUDAS:');
    });
  });

  describe('correcting an execution that already finished', () => {
    /** Dos tickets desarrollados, revisados y publicados: la ejecución queda completada con su PR abierta. */
    async function finished() {
      const execution = await service.start('issue-1');
      await answer({ output: TICKETS_OUTPUT });
      await service.begin(execution.id);
      await answer(developed('aaa', 'bbb'));
      await answer({ output: APPROVED });
      await answer(developed('bbb', 'ccc'));
      await answer({ output: APPROVED });
      await answer({ output: NO_FINDINGS });
      await answer({ baseBranch: 'main' });
      return execution.id;
    }
    const current = async (id: string) => (await service.get(id)).execution;
    const HOTFIX = {
      title: 'Hotfix de la ruta',
      description: 'Cambiar la ruta del multipart',
      level: 'simple' as const,
      criteria: ['Responde 200'],
    };

    describe('discarding the ticket that made it fail', () => {
      it('goes on without it, updates the pull request and completes again', async () => {
        const id = await finished();
        const prUrl = (await current(id)).pullRequestUrl;
        await service.addTickets(id, [HOTFIX]);
        await answer({}, false, 'no hizo cambios');
        expect((await current(id)).status).toBe('failed');
        const wrong = (await current(id)).tickets[2];

        await service.discardTicket(id, wrong.id);

        expect((await current(id)).tickets).toHaveLength(2);
        expect(jobs.items.at(-1)?.kind).toBe('publish');
        await answer({ baseBranch: 'main' });
        const execution = await current(id);
        expect(execution.status).toBe('completed');
        expect(execution.pullRequestUrl).toBe(prUrl);
      });

      it('refuses a ticket that is done, or an execution that did not fail', async () => {
        const id = await finished();
        const done = (await current(id)).tickets[0];

        await expect(service.discardTicket(id, done.id)).rejects.toThrow(
          'failed',
        );
      });
    });

    describe('reopening a ticket', () => {
      it('sends it back to development with the note, reviews only the correction and updates the pull request', async () => {
        const id = await finished();
        const first = (await current(id)).tickets[0];
        const prUrl = (await current(id)).pullRequestUrl;

        await service.reopenTicket(id, first.id, '  Corrige la ruta  ');

        let execution = await current(id);
        expect(execution.status).toBe('running');
        expect(execution.tickets[0]).toMatchObject({
          status: 'developing',
          rounds: 0,
          startSha: 'bbb',
          reviewNote: null,
        });
        expect(execution.tickets[0].notes?.map((n) => n.text)).toEqual([
          'Corrige la ruta',
        ]);
        expect(
          execution.stages.find((stage) => stage.key === 'publish')?.status,
        ).toBe('pending');
        const develop = jobs.items.at(-1)!;
        expect(develop).toMatchObject({ kind: 'develop', ticketId: first.id });
        expect(develop.payload.prompt).toContain('Corrige la ruta');

        await answer(developed('ccc', 'ddd'));
        const review = jobs.items.at(-1)!;
        expect(review.kind).toBe('review');
        // La revisión parte del estado en que se reabrió: ve la corrección y no todo el ticket otra vez.
        expect(review.payload.prompt).toContain('git diff bbb HEAD');
        expect(review.payload.prompt).toContain('Corrige la ruta');

        await answer({ output: APPROVED });
        expect(jobs.items.at(-1)!.kind).toBe('publish');
        await answer({ baseBranch: 'main' });

        execution = await current(id);
        expect(execution.status).toBe('completed');
        expect(execution.pullRequestUrl).toBe(prUrl);
        // Subir la rama actualiza la PR abierta: no se abre otra.
        expect(pullRequests.created).toHaveLength(1);
      });

      it('gives the corrected ticket two new reviews, not the ones it had already used', async () => {
        const id = await finished();
        const first = (await current(id)).tickets[0];
        await service.reopenTicket(id, first.id, 'Corrige');
        await answer(developed('ccc', 'ddd'));

        await answer({ output: REJECTED });

        const ticket = (await current(id)).tickets[0];
        expect(ticket.status).toBe('developing');
        expect(ticket.rounds).toBe(1);
        expect(jobs.items.at(-1)!.kind).toBe('develop');
      });

      it('only reopens a ticket of a completed execution, that is done, with a note', async () => {
        const running = await service.start('issue-1');
        await answer({ output: TICKETS_OUTPUT });
        await service.begin(running.id);
        const ticket = (await current(running.id)).tickets[0];
        await expect(
          service.reopenTicket(running.id, ticket.id, 'Corrige'),
        ).rejects.toMatchObject({ kind: 'conflict' });

        await service.cancel(running.id);
        const id = await finished();
        const done = (await current(id)).tickets[0];
        await expect(service.reopenTicket(id, done.id, '   ')).rejects.toThrow(
          'empty',
        );
        await expect(
          service.reopenTicket(id, 'no-existe', 'Corrige'),
        ).rejects.toMatchObject({ kind: 'not-found' });
        await expect(
          service.reopenTicket('no-existe', done.id, 'Corrige'),
        ).rejects.toMatchObject({ kind: 'not-found' });
        expect((await current(id)).status).toBe('completed');
      });
    });

    describe('adding tickets', () => {
      it('develops and reviews them on the same branch, and updates the pull request', async () => {
        const id = await finished();
        const branch = (await current(id)).branch;
        const prUrl = (await current(id)).pullRequestUrl;

        await service.addTickets(id, [HOTFIX]);

        let execution = await current(id);
        expect(execution.status).toBe('running');
        expect(execution.branch).toBe(branch);
        expect(execution.tickets).toHaveLength(3);
        expect(execution.tickets[2]).toMatchObject({
          title: 'Hotfix de la ruta',
          status: 'developing',
          level: 'simple',
          criteria: ['Responde 200'],
        });
        const develop = jobs.items.at(-1)!;
        expect(develop).toMatchObject({
          kind: 'develop',
          ticketId: execution.tickets[2].id,
        });
        expect(develop.payload.prompt).toContain('Hotfix de la ruta');

        await answer(developed('ccc', 'ddd'));
        expect(jobs.items.at(-1)!.kind).toBe('review');
        await answer({ output: APPROVED });
        expect(jobs.items.at(-1)!.kind).toBe('publish');
        await answer({ baseBranch: 'main' });

        execution = await current(id);
        expect(execution.status).toBe('completed');
        expect(execution.tickets.every((t) => t.status === 'done')).toBe(true);
        expect(execution.pullRequestUrl).toBe(prUrl);
        expect(pullRequests.created).toHaveLength(1);
      });

      it('does not reassign the tickets that already had a worker', async () => {
        const id = await finished();
        const before = (await current(id)).tickets.map((t) => [
          t.developerId,
          t.reviewerId,
        ]);

        await service.addTickets(id, [HOTFIX]);

        const after = (await current(id)).tickets.map((t) => [
          t.developerId,
          t.reviewerId,
        ]);
        expect(after.slice(0, 2)).toEqual(before);
      });

      it('adds several at once, one after the other', async () => {
        const id = await finished();

        await service.addTickets(id, [
          HOTFIX,
          { title: 'Otro ajuste', description: 'Ajustar otra cosa' },
        ]);

        const tickets = (await current(id)).tickets;
        expect(tickets.map((t) => [t.title, t.status])).toEqual([
          ['API de órdenes', 'done'],
          ['Vista', 'done'],
          ['Hotfix de la ruta', 'developing'],
          ['Otro ajuste', 'pending'],
        ]);
        expect(tickets[3].level).toBe('medium');
      });

      it('keeps adding while the reopened execution has not started publishing', async () => {
        const id = await finished();
        await service.addTickets(id, [HOTFIX]);

        await service.addTickets(id, [
          { title: 'Otro ajuste', description: 'Ajustar otra cosa' },
        ]);

        const execution = await current(id);
        expect(execution.status).toBe('running');
        expect(execution.tickets.map((t) => [t.title, t.status])).toEqual([
          ['API de órdenes', 'done'],
          ['Vista', 'done'],
          ['Hotfix de la ruta', 'developing'],
          ['Otro ajuste', 'pending'],
        ]);
      });

      it('only adds to a completed execution, at least one ticket, a valid one, and not too many', async () => {
        const running = await service.start('issue-1');
        await expect(
          service.addTickets(running.id, [HOTFIX]),
        ).rejects.toMatchObject({ kind: 'conflict' });
        await service.cancel(running.id);

        const id = await finished();
        await expect(service.addTickets(id, [])).rejects.toThrow(
          'at least one',
        );
        await expect(
          service.addTickets(id, [{ title: '  ', description: 'x' }]),
        ).rejects.toThrow('valid ticket');
        await expect(
          service.addTickets(
            id,
            Array.from({ length: 6 }, () => HOTFIX),
          ),
        ).rejects.toThrow('At most 5');
        await expect(
          service.addTickets('no-existe', [HOTFIX]),
        ).rejects.toMatchObject({ kind: 'not-found' });
        expect((await current(id)).status).toBe('completed');
        expect((await current(id)).tickets).toHaveLength(2);
      });
    });

    describe('adding a repository', () => {
      const BILLING = 'https://github.com/acme/billing.git';

      it('adds it with the same branch, without reopening the execution or opening a pull request', async () => {
        const id = await finished();
        const before = await current(id);

        await service.addRepo(id, BILLING);

        const execution = await current(id);
        expect(execution.status).toBe('completed');
        expect(execution.targets().map((t) => t.repo.fullName)).toEqual([
          before.repo.fullName,
          'acme/billing',
        ]);
        expect(execution.extraRepos[0]).toMatchObject({
          branch: before.branch,
          baseBranch: null,
          pullRequestUrl: null,
          repo: { sshUrl: 'git@github.com:acme/billing.git' },
        });
        expect(pullRequests.created).toHaveLength(1);
      });

      it('lets the tickets that come after it work and publish there', async () => {
        const id = await finished();
        await service.addRepo(id, BILLING);

        await service.addTickets(id, [{ ...HOTFIX, repo: 'acme/billing' }]);

        const develop = jobs.items.at(-1)!;
        expect(develop).toMatchObject({ kind: 'develop' });
        expect(develop.payload.repo.fullName).toBe('acme/billing');
        expect(develop.payload.context?.map((c) => c.fullName)).toContain(
          (await current(id)).repo.fullName,
        );

        await answer(developed('ccc', 'ddd'));
        await answer({ output: APPROVED });
        // Primero se sube el repo de siempre (su PR ya existe y solo se actualiza) y después el nuevo, donde se abre.
        const first = jobs.items.at(-1)!;
        expect(first.kind).toBe('publish');
        expect(first.payload.repo.fullName).toBe(
          (await current(id)).repo.fullName,
        );
        await answer({ baseBranch: 'main' });
        expect(pullRequests.created).toHaveLength(1);

        const second = jobs.items.at(-1)!;
        expect(second.kind).toBe('publish');
        expect(second.payload.repo.fullName).toBe('acme/billing');
        await answer({ baseBranch: 'main' });

        const execution = await current(id);
        expect(execution.status).toBe('completed');
        expect(pullRequests.created).toHaveLength(2);
        expect(execution.targetOf('acme/billing').pullRequestUrl).toBeTruthy();
      });

      it('rejects a repeated one, an invalid link, one beyond the limit and one in an execution that is running', async () => {
        const running = await service.start('issue-1');
        await expect(
          service.addRepo(running.id, BILLING),
        ).rejects.toMatchObject({ kind: 'conflict' });
        await service.cancel(running.id);

        const id = await finished();
        const primary = (await current(id)).repo.url;
        await expect(service.addRepo(id, primary)).rejects.toMatchObject({
          kind: 'conflict',
        });
        await expect(service.addRepo(id, 'acme/billing')).rejects.toThrow(
          'not valid',
        );
        await service.addRepo(id, BILLING);
        await service.addRepo(id, 'https://github.com/acme/ledger');
        await expect(
          service.addRepo(id, 'https://github.com/acme/extra'),
        ).rejects.toThrow('up to 3');
        await expect(
          service.addRepo('no-existe', BILLING),
        ).rejects.toMatchObject({ kind: 'not-found' });
        expect((await current(id)).targets()).toHaveLength(3);
      });
    });

    describe('the final review', () => {
      const REPORT = JSON.stringify({
        summary: 'Falta cubrir una parte del plan',
        findings: [
          { severity: 'low', issue: 'Un detalle', suggestion: 'Cámbialo' },
          {
            severity: 'high',
            file: 'docker/nginx/dsy.conf',
            issue: 'La ruta no existe',
            suggestion: 'Usar /secured/admin/ea',
          },
        ],
      });

      it('is asked once the execution is completed, as a job of its own that does not move the execution', async () => {
        const id = await finished();

        await service.requestFinalReview(id);

        const execution = await current(id);
        expect(execution.status).toBe('completed');
        expect(execution.finalReview).toMatchObject({
          status: 'running',
          findings: [],
        });
        const job = jobs.items.at(-1)!;
        expect(job).toMatchObject({ kind: 'final', ticketId: null });
        expect(job.payload.agent).not.toBeNull();
        expect(job.payload.prompt).toContain('revisión final');
        expect(job.payload.prompt).toContain('## Pasos');
        expect(job.payload.prompt).toContain('git diff origin/main...HEAD');
        expect(job.payload.prompt).toContain('API de órdenes');
      });

      it('keeps the report and leaves the execution as it was', async () => {
        const id = await finished();
        const before = await current(id);
        await service.requestFinalReview(id);

        await answer({ output: REPORT });

        const execution = await current(id);
        expect(execution.status).toBe('completed');
        expect(execution.pullRequestUrl).toBe(before.pullRequestUrl);
        expect(execution.stages.every((s) => s.status === 'done')).toBe(true);
        expect(execution.finalReview).toMatchObject({
          status: 'done',
          summary: 'Falta cubrir una parte del plan',
        });
        expect(execution.finalReview?.findings.map((f) => f.severity)).toEqual([
          'high',
          'low',
        ]);
        expect(execution.finalReview?.finishedAt).not.toBeNull();
      });

      it('fails the review, not the execution, when the report is not valid', async () => {
        const id = await finished();
        await service.requestFinalReview(id);

        await answer({ output: 'No encontré nada que decir' });

        const execution = await current(id);
        expect(execution.status).toBe('completed');
        expect(execution.finalReview?.status).toBe('failed');
        expect(execution.finalReview?.error).toContain('valid JSON');
      });

      it('fails the review, not the execution, when the job fails', async () => {
        const id = await finished();
        await service.requestFinalReview(id);

        await answer({}, false, 'el runner murió');

        const execution = await current(id);
        expect(execution.status).toBe('completed');
        expect(execution.finalReview).toMatchObject({
          status: 'failed',
          error: 'el runner murió',
        });
      });

      it('can be asked again after it finished or failed, but not while it runs', async () => {
        const id = await finished();
        await service.requestFinalReview(id);
        await expect(service.requestFinalReview(id)).rejects.toMatchObject({
          kind: 'conflict',
        });

        await answer({ output: 'sin JSON' });
        await service.requestFinalReview(id);
        await answer({ output: REPORT });
        await service.requestFinalReview(id);

        expect((await current(id)).finalReview?.status).toBe('running');
        expect(jobs.items.filter((job) => job.kind === 'final')).toHaveLength(
          // La automática y las tres que pidió el usuario.
          4,
        );
      });

      it('is only asked of a completed execution that exists', async () => {
        const running = await service.start('issue-1');
        await expect(
          service.requestFinalReview(running.id),
        ).rejects.toMatchObject({ kind: 'conflict' });
        await expect(
          service.requestFinalReview('no-existe'),
        ).rejects.toMatchObject({ kind: 'not-found' });
      });

      it('does not get in the way of retrying an execution that failed after being reopened', async () => {
        const id = await finished();
        await service.requestFinalReview(id);
        await answer({ output: REPORT });
        const first = (await current(id)).tickets[0];
        await service.reopenTicket(id, first.id, 'Corrige');

        await answer({}, false, 'falló el desarrollo');
        expect((await current(id)).status).toBe('failed');
        await service.retry(id);

        expect((await current(id)).status).toBe('running');
        expect(jobs.items.at(-1)).toMatchObject({
          kind: 'develop',
          ticketId: first.id,
        });
      });
    });
  });

  describe('the final review before publishing', () => {
    const ONE = (level = 'medium') =>
      JSON.stringify({
        tickets: [{ title: 'Banner', description: 'd', level, criteria: [] }],
      });
    const REPORT = JSON.stringify({
      summary: 'Falta una parte',
      findings: [
        {
          severity: 'high',
          file: 'src/api.ts',
          issue: 'Nadie validó la fecha',
          suggestion: 'Validarla al entrar',
        },
      ],
    });
    const current = async (id: string) => (await service.get(id)).execution;
    const last = () => jobs.items.at(-1)!;

    /** Con los tickets ya aprobados: lo que sigue es la revisión final, si hace falta, o publicar. */
    async function approved(output: string, count: number) {
      const execution = await service.start('issue-1');
      await answer({ output });
      await service.begin(execution.id);
      for (let index = 0; index < count; index++) {
        await answer({
          ...developed(`a${index}`, `a${index + 1}`),
          baseBranch: 'master',
        });
        await answer({ output: APPROVED });
      }
      return execution.id;
    }

    it('reads the whole branch with an agent of its own when there are several tickets', async () => {
      const id = await approved(TICKETS_OUTPUT, 2);

      expect(last()).toMatchObject({ kind: 'final', status: 'pending' });
      expect(last().payload.agent?.id).toBe('agent-task-final');
      // Todavía falta publicar, y la verificación de ese paso usa el mismo entorno.
      expect(last().payload.keepEnvironment).toBe(true);
      // La rama base la informó el runner al desarrollar: aún no se ha publicado nada.
      expect(last().payload.prompt).toContain('git diff origin/master...HEAD');
      expect((await current(id)).status).toBe('running');
      expect((await current(id)).finalReview?.status).toBe('running');
    });

    it('also does it for a single complex ticket, and not for a single simpler one', async () => {
      await approved(ONE('complex'), 1);
      expect(last().kind).toBe('final');

      tasks.task = { ...tasks.task!, id: 'issue-2' };
      const execution = await service.start('issue-2');
      jobs.items.splice(0, jobs.items.length - 1);
      await answer({ output: ONE() });
      await service.begin(execution.id);
      await answer(developed('a', 'b'));
      await answer({ output: APPROVED });
      expect(last().kind).toBe('publish');
    });

    it('puts what it found in the pull request, and does not stop it', async () => {
      const id = await approved(TICKETS_OUTPUT, 2);

      await answer({ output: REPORT });
      expect(last().kind).toBe('publish');
      await answer({ baseBranch: 'main' });

      expect((await current(id)).status).toBe('completed');
      const { description } = pullRequests.created[0];
      expect(description).toContain('### Revisión final');
      expect(description).toContain('Falta una parte');
      expect(description).toContain('Nadie validó la fecha');
    });

    it('publishes anyway when the review fails, and the pull request says so', async () => {
      const id = await approved(TICKETS_OUTPUT, 2);

      await answer({}, false, 'se acabó el tiempo');
      expect(last().kind).toBe('publish');
      await answer({ baseBranch: 'main' });

      expect((await current(id)).status).toBe('completed');
      expect(pullRequests.created[0].description).toContain(
        'No se pudo hacer, así que nadie revisó la rama completa: se acabó el tiempo',
      );
    });

    it('publishes without it when there is no agent that can do it', async () => {
      const execution = await service.start('issue-1');
      agents.missing = 'task-final';
      await answer({ output: ONE('complex') });
      await service.begin(execution.id);
      await answer(developed('a', 'b'));
      await answer({ output: APPROVED });

      expect(last().kind).toBe('publish');
      expect((await current(execution.id)).finalReview).toMatchObject({
        status: 'failed',
        error: 'no default agent',
      });
    });

    it('starts over when tickets were added meanwhile: the report would not cover them', async () => {
      const id = await approved(TICKETS_OUTPUT, 2);
      await service.addTickets(id, [{ title: 'Otro', description: 'd' }]);

      await answer({ output: REPORT });
      expect(last().kind).toBe('develop');
      expect((await current(id)).finalReview).toBeNull();

      await answer(developed('x', 'y'));
      await answer({ output: APPROVED });
      expect(last().kind).toBe('final');
    });

    it('is not repeated for what is corrected after the pull request is open', async () => {
      const id = await approved(ONE(), 1);
      await answer({ baseBranch: 'main' });
      await service.addTickets(id, [{ title: 'Otro', description: 'd' }]);
      await answer(developed('x', 'y'));
      await answer({ output: APPROVED });

      expect(last().kind).toBe('publish');
    });

    it('does not stay running when the execution is cancelled', async () => {
      const id = await approved(TICKETS_OUTPUT, 2);

      await service.cancel(id);

      expect((await current(id)).finalReview?.status).toBe('failed');
    });

    it('asked by the user, it does not move an execution that was reopened meanwhile', async () => {
      const id = await approved(ONE(), 1);
      await answer({ baseBranch: 'main' });
      await service.requestFinalReview(id);
      const [ticket] = (await current(id)).tickets;
      await service.reopenTicket(id, ticket.id, 'Corrige');

      await answer({ output: REPORT });

      expect((await current(id)).finalReview?.status).toBe('done');
      expect(jobs.items.filter((job) => job.kind === 'publish')).toHaveLength(
        1,
      );
    });
  });

  describe('the verification after developing', () => {
    const ONE = JSON.stringify({
      tickets: [{ title: 'Banner', description: 'd', criteria: [] }],
    });
    const checked = (after: string, ok: boolean, output = 'Hecho') => ({
      ...developed('aaa', after),
      output,
      verification: { name: 'check', ok, output: ok ? '' : '1 test falló' },
    });
    const last = () => jobs.items.at(-1)!;
    const ticketOf = async (id: string) =>
      (await service.get(id)).execution.tickets[0];

    async function developing() {
      verifyName = 'check';
      const execution = await service.start('issue-1');
      await answer({ output: ONE });
      await service.begin(execution.id);
      return execution.id;
    }

    it('is asked to the runner by its name, only when the project has one', async () => {
      await developing();
      expect(last()).toMatchObject({ kind: 'develop' });
      expect(last().payload.verify).toBe('check');
    });

    it('goes to review when it passes, telling the reviewer', async () => {
      const id = await developing();
      await answer(checked('bbb', true));

      expect(last().kind).toBe('review');
      expect(last().payload.prompt).toContain('# Verificación «check»');
      expect((await ticketOf(id)).verification).toMatchObject({
        ok: true,
        fixes: 0,
      });
    });

    it('goes back to the developer with the output when it fails, without spending a review', async () => {
      const id = await developing();
      await answer(checked('bbb', false));

      expect(last()).toMatchObject({ kind: 'develop', status: 'pending' });
      expect(last().payload.prompt).toContain('La verificación «check» falla');
      expect(last().payload.prompt).toContain('1 test falló');
      expect(await ticketOf(id)).toMatchObject({
        status: 'developing',
        rounds: 0,
        startSha: 'aaa',
      });

      await answer(checked('ccc', true));
      expect(last().kind).toBe('review');
      expect(last().payload.reviewFrom).toBe('aaa');
      // Lo que agregó para que pase no es un cambio de más.
      expect(last().payload.prompt).toContain('lo exige el proyecto');
    });

    it('goes to review after two corrections, with the failure in sight', async () => {
      const id = await developing();
      await answer(checked('bbb', false));
      await answer(checked('ccc', false));
      await answer(checked('ddd', false));

      expect(last().kind).toBe('review');
      expect(last().payload.prompt).toContain('1 test falló');
      expect((await ticketOf(id)).doubts?.at(-1)?.text).toContain(
        'sigue fallando tras 2 correcciones',
      );
    });

    it('lets the developer say that the failure is not his', async () => {
      const id = await developing();
      await answer(checked('bbb', false));
      await answer({
        output: 'NO CORRESPONDE: ya fallaba en la rama principal',
        headBefore: 'bbb',
        headAfter: 'bbb',
      });

      expect(last().kind).toBe('review');
      expect(last().payload.prompt).toContain(
        'ya fallaba en la rama principal',
      );
      expect((await ticketOf(id)).objection?.issues).toEqual([
        'Que pase la verificación «check»',
      ]);
    });

    it('does not fail the execution when there was nothing to change', async () => {
      const id = await developing();
      await answer(checked('bbb', false));
      await answer({ output: 'Ya pasa', headBefore: 'bbb', headAfter: 'bbb' });

      expect(last().kind).toBe('review');
      expect((await service.get(id)).execution.status).toBe('running');
    });

    it('keeps the disagreement with the reviewer while the verification is fixed', async () => {
      const id = await developing();
      await answer(checked('bbb', true));
      await answer({ output: REJECTED });
      await answer(
        checked('ccc', false, 'NO CORRESPONDE: el 404 ya se maneja'),
      );
      await answer(checked('ddd', true));

      expect(last().kind).toBe('review');
      expect(last().payload.prompt).toContain('el 404 ya se maneja');
      expect((await ticketOf(id)).rounds).toBe(1);
    });

    it('works as before with a runner that does not report it', async () => {
      const id = await developing();
      await answer(developed('aaa', 'bbb'));

      expect(last().kind).toBe('review');
      expect((await ticketOf(id)).verification ?? null).toBeNull();
    });
  });

  describe('the name of the branch', () => {
    it('starts with the type and keeps the code of the Plane ticket when the task is not local', async () => {
      tasks.task = { ...tasks.task!, key: 'MEL-12' };

      const execution = await service.start('issue-1');

      expect(execution.branch).toBe('feature/MEL-12/vista-de-ordenes-de-carga');
    });

    it('is fix/ for a task that is about correcting something, and the user can choose another type', async () => {
      tasks.task = { ...tasks.task!, name: 'Corregir el login' };
      const fix = await service.start('issue-1');
      expect(fix.branch).toBe('fix/corregir-el-login');
      await service.cancel(fix.id);

      const hotfix = await service.start('issue-1', { branchType: 'hotfix' });
      expect(hotfix.branch).toMatch(/^hotfix\/corregir-el-login/);
    });

    it('is different for each execution of the same task, because the earlier branch is still there', async () => {
      const first = await service.start('issue-1');
      await service.cancel(first.id);
      const second = await service.start('issue-1');
      await service.cancel(second.id);
      const third = await service.start('issue-1');

      expect(first.branch).toBe('feature/vista-de-ordenes-de-carga');
      expect(second.branch).toBe('feature/vista-de-ordenes-de-carga-2');
      expect(third.branch).toBe('feature/vista-de-ordenes-de-carga-3');
    });

    it('never starts with workbench/', async () => {
      const execution = await service.start('issue-1');

      expect(execution.branch.startsWith('workbench/')).toBe(false);
    });
  });

  describe('notes for the agents', () => {
    const ONE = JSON.stringify({
      tickets: [
        { title: 'Banner', description: 'Mostrar el banner', criteria: [] },
      ],
    });
    const NOTE = 'No toques los submódulos: todo cambio ahí se descarta.';

    /** Los tickets ya están creados y la ejecución sigue en borrador, esperando el play. */
    async function drafted() {
      const execution = await service.start('issue-1');
      await answer({ output: ONE });
      return execution.id;
    }
    const ticketOf = async (id: string) =>
      (await service.get(id)).execution.tickets[0];

    it('keeps the note on the ticket', async () => {
      const id = await drafted();
      const ticket = await ticketOf(id);

      await service.addNote(id, ticket.id, `  ${NOTE}  `);

      expect((await ticketOf(id)).notes).toEqual([
        { at: expect.any(String) as string, from: 'user', text: NOTE },
      ]);
    });

    it('gives the developer the note when the ticket is worked on', async () => {
      const id = await drafted();
      const ticket = await ticketOf(id);
      await service.addNote(id, ticket.id, NOTE);

      await service.begin(id);

      const develop = jobs.items.at(-1)!;
      expect(develop.kind).toBe('develop');
      expect(develop.payload.prompt).toContain('# Notas para este ticket');
      expect(develop.payload.prompt).toContain(`(del usuario) ${NOTE}`);
    });

    it('gives the note to the reviewer too', async () => {
      const id = await drafted();
      const ticket = await ticketOf(id);
      await service.addNote(id, ticket.id, NOTE);
      await service.begin(id);

      await answer(developed('aaa', 'bbb'));

      const review = jobs.items.at(-1)!;
      expect(review.kind).toBe('review');
      expect(review.payload.prompt).toContain(NOTE);
    });

    it('does not take an empty note, one for a ticket that is done, or one for an unknown ticket', async () => {
      const id = await drafted();
      const ticket = await ticketOf(id);

      await expect(service.addNote(id, ticket.id, '   ')).rejects.toThrow(
        'empty',
      );
      await expect(
        service.addNote(id, 'no-existe', NOTE),
      ).rejects.toMatchObject({ kind: 'not-found' });
      await expect(
        service.addNote('no-existe', ticket.id, NOTE),
      ).rejects.toMatchObject({ kind: 'not-found' });

      await service.begin(id);
      await answer(developed('aaa', 'bbb'));
      await answer({ output: '{"approved":true,"summary":"ok","issues":[]}' });
      expect((await ticketOf(id)).status).toBe('done');
      await expect(service.addNote(id, ticket.id, NOTE)).rejects.toMatchObject({
        kind: 'conflict',
      });
    });
  });

  describe('assigning the tickets to workers', () => {
    const worker = (
      id: string,
      data: Partial<{ level: string; effort: string; model: string }>,
    ) => ({
      id,
      name: id,
      displayName: null,
      provider: 'claude',
      model: data.model ?? 'claude-haiku-4-5-20251001',
      systemPrompt: 'prompt',
      allowedTools: ['Read'],
      effort: data.effort ?? null,
      level: data.level ?? null,
      isDefault: false,
    });
    const LEVELED = JSON.stringify({
      tickets: [
        { title: 'Texto', description: 'd', level: 'simple', criteria: [] },
        { title: 'Lógica', description: 'd', level: 'medium', criteria: [] },
        { title: 'Sin nivel', description: 'd', criteria: [] },
      ],
    });

    beforeEach(() => {
      agents.extra = [
        worker('agent-task-developer-simple', {
          level: 'simple',
          effort: 'low',
        }),
        worker('agent-task-reviewer-2', {}),
      ];
    });

    it('stays a draft once the tickets exist, without developing anything until play', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: LEVELED });

      const { execution: current } = await service.get(execution.id);
      expect(current.status).toBe('draft');
      expect(current.isActive).toBe(true);
      expect(current.stages.map((s) => [s.key, s.status])).toEqual([
        ['tickets', 'done'],
        ['develop', 'pending'],
        ['review', 'pending'],
        ['publish', 'pending'],
      ]);
      expect(jobs.items.filter((job) => job.isOpen)).toHaveLength(0);
      await expect(service.start('issue-1')).rejects.toMatchObject({
        kind: 'conflict',
      });
    });

    describe('the draft and the play', () => {
      it('is born a draft, while Lucy creates the tickets, and play is refused until they exist', async () => {
        const execution = await service.start('issue-1');

        const { execution: current } = await service.get(execution.id);
        expect(current.status).toBe('draft');
        expect(current.isActive).toBe(true);
        await expect(service.begin(execution.id)).rejects.toMatchObject({
          kind: 'conflict',
        });
        expect(jobs.items.at(-1)!.kind).toBe('tickets');
      });

      it('play starts the development: it is no longer a draft, and cannot be played twice', async () => {
        const execution = await service.start('issue-1');
        await answer({ output: LEVELED });

        await service.begin(execution.id);

        const { execution: current } = await service.get(execution.id);
        expect(current.status).toBe('running');
        expect(jobs.items.at(-1)!.kind).toBe('develop');
        await expect(service.begin(execution.id)).rejects.toMatchObject({
          kind: 'conflict',
        });
      });

      it('lets the user change who does each ticket only while it is a draft', async () => {
        const execution = await service.start('issue-1');
        await answer({ output: LEVELED });
        const ticket = (await service.get(execution.id)).execution.tickets[0];

        await service.assign(execution.id, ticket.id, {
          developerId: 'agent-task-developer-simple',
        });
        await service.begin(execution.id);

        await expect(
          service.assign(execution.id, ticket.id, {
            developerId: 'agent-task-developer',
          }),
        ).rejects.toMatchObject({ kind: 'conflict' });
      });

      it('a retry after failing to create the tickets is still a draft', async () => {
        const execution = await service.start('issue-1');
        await answer({ output: '' }, false, 'se cayó');
        expect((await service.get(execution.id)).execution.status).toBe(
          'failed',
        );

        await service.retry(execution.id);

        expect((await service.get(execution.id)).execution.status).toBe(
          'draft',
        );
      });

      it('a retry after the development began goes back to running', async () => {
        const execution = await service.start('issue-1');
        await answer({ output: LEVELED });
        await service.begin(execution.id);
        await answer({ output: '' }, false, 'se cayó');

        await service.retry(execution.id);

        expect((await service.get(execution.id)).execution.status).toBe(
          'running',
        );
      });
    });

    it('sends the display name of the worker to the runner, which signs its commits with it', async () => {
      agents.extra = [
        {
          ...worker('agent-task-developer-simple', { level: 'simple' }),
          displayName: ' Rebecca ',
        },
      ];
      const execution = await service.start('issue-1');
      await answer({ output: LEVELED });
      await service.begin(execution.id);

      // El primer ticket es «simple»: lo desarrolla Rebecca; el ticket por defecto no tiene nombre visible.
      expect(jobs.items.at(-1)!.payload.agent).toMatchObject({
        id: 'agent-task-developer-simple',
        displayName: 'Rebecca',
      });
      expect((await agents.getDefault('task-reviewer')).displayName).toBeNull();
    });

    it('gives each ticket the developer of its level, and the default developer when there is none', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: LEVELED });

      const tickets = (await service.get(execution.id)).execution.tickets;
      expect(tickets.map((t) => t.level)).toEqual([
        'simple',
        'medium',
        'medium',
      ]);
      expect(tickets.map((t) => t.developerId)).toEqual([
        'agent-task-developer-simple',
        'agent-task-developer',
        'agent-task-developer',
      ]);
    });

    it('takes turns among the reviewers, starting with the default one', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: LEVELED });

      const tickets = (await service.get(execution.id)).execution.tickets;
      expect(tickets.map((t) => t.reviewerId)).toEqual([
        'agent-task-reviewer',
        'agent-task-reviewer-2',
        'agent-task-reviewer',
      ]);
    });

    it('gives a ticket to the reviewer of its level, and the rest to the ones without a level', async () => {
      agents.extra = [
        worker('agent-task-reviewer-2', { level: 'complex', effort: 'high' }),
      ];
      const execution = await service.start('issue-1');
      await answer({
        output: JSON.stringify({
          tickets: [
            { title: 'A', description: 'd', level: 'simple' },
            { title: 'B', description: 'd', level: 'medium' },
            { title: 'C', description: 'd', level: 'complex' },
          ],
        }),
      });

      const tickets = (await service.get(execution.id)).execution.tickets;
      expect(tickets.map((t) => t.reviewerId)).toEqual([
        'agent-task-reviewer',
        'agent-task-reviewer',
        'agent-task-reviewer-2',
      ]);
    });

    it('lets the user change who works on a ticket before it starts', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: LEVELED });
      const [first] = (await service.get(execution.id)).execution.tickets;

      await service.assign(execution.id, first.id, {
        developerId: 'agent-task-developer',
        reviewerId: 'agent-task-reviewer-2',
      });

      const [changed] = (await service.get(execution.id)).execution.tickets;
      expect(changed.developerId).toBe('agent-task-developer');
      expect(changed.reviewerId).toBe('agent-task-reviewer-2');
    });

    it('refuses an agent that is not a developer or a reviewer as asked', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: LEVELED });
      const [first] = (await service.get(execution.id)).execution.tickets;

      await expect(
        service.assign(execution.id, first.id, {
          developerId: 'agent-task-reviewer',
        }),
      ).rejects.toThrow('cannot work as');
      await expect(
        service.assign(execution.id, first.id, { developerId: 'no-existe' }),
      ).rejects.toThrow('cannot work as');
    });

    it('does not change the assignment once the development has started', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: LEVELED });
      await service.begin(execution.id);
      const [first] = (await service.get(execution.id)).execution.tickets;

      await expect(
        service.assign(execution.id, first.id, {
          developerId: 'agent-task-developer',
        }),
      ).rejects.toMatchObject({ kind: 'conflict' });
      await expect(service.begin(execution.id)).rejects.toMatchObject({
        kind: 'conflict',
      });
    });

    it('develops with the assigned worker and its effort, and reviews with the assigned reviewer', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: LEVELED });
      await service.begin(execution.id);

      const develop = jobs.items.at(-1)!;
      expect(develop.kind).toBe('develop');
      expect(develop.payload.agent).toMatchObject({
        id: 'agent-task-developer-simple',
        model: 'claude-haiku-4-5-20251001',
        effort: 'low',
      });

      await answer(developed('aaa', 'bbb'));
      const review = jobs.items.at(-1)!;
      expect(review.kind).toBe('review');
      expect(review.payload.agent?.id).toBe('agent-task-reviewer');
    });

    it('can be cancelled while it waits for the go-ahead', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: LEVELED });

      const cancelled = await service.cancel(execution.id);

      expect(cancelled.status).toBe('cancelled');
    });

    it('asks the reviewer to read the review rules of the repository', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: LEVELED });
      await service.begin(execution.id);
      await answer(developed('aaa', 'bbb'));

      expect(jobs.items.at(-1)!.payload.prompt).toContain('REVIEW_RULES.md');
    });
  });

  describe('the review loop', () => {
    async function reachFirstReview() {
      const execution = await service.start('issue-1');
      await answer({ output: TICKETS_OUTPUT });
      await service.begin(execution.id);
      await answer(developed('aaa', 'bbb'));
      return execution;
    }

    it('tells every agent about the branches of the other tickets the task mentions', async () => {
      tasks.task = {
        ...tasks.task!,
        description: 'Necesita la rama MEL-466 del backend, que ya está lista',
      };
      await reachFirstReview();
      const review = jobs.items.at(-1)!;

      expect(review.payload.prompt).toContain('# Ramas de otros tickets');
      expect(review.payload.prompt).toContain('MEL-466');
      expect(jobs.items[0].payload.prompt).toContain('MEL-466');
    });

    it('does not mention the own ticket as if it were another one', async () => {
      tasks.task = {
        ...tasks.task!,
        key: 'MEL-12',
        description: 'Ticket MEL-12 de la tarea',
      };
      await reachFirstReview();

      expect(jobs.items.at(-1)!.payload.prompt).not.toContain(
        '# Ramas de otros tickets',
      );
    });

    it('tells the reviewer to ask only for what the developer can do', async () => {
      await reachFirstReview();
      const review = jobs.items.at(-1)!;

      expect(review.payload.prompt).toContain('comprobaciones manuales');
    });

    it('tells the developer to install the dependencies and not to stop on a denied command', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: TICKETS_OUTPUT });
      await service.begin(execution.id);
      const develop = jobs.items.at(-1)!;

      expect(develop.payload.prompt).toContain('npm install');
      expect(develop.payload.prompt).toContain('no te detengas');
      // El lockfile no debe quedar con cambios ajenos al ticket tras instalar.
      expect(develop.payload.prompt).toContain('git restore package-lock.json');
    });

    it('sends the reviewer feedback back to the developer', async () => {
      const execution = await reachFirstReview();
      await answer({ output: REJECTED });

      const next = jobs.items.at(-1)!;
      expect(next.kind).toBe('develop');
      expect(next.payload.prompt).toContain('Maneja el error 404');
      expect(
        (await service.get(execution.id)).execution.tickets[0],
      ).toMatchObject({ status: 'developing', rounds: 1 });
    });

    it('lets the ticket through with what is pending when the reviews run out, and keeps going', async () => {
      const execution = await reachFirstReview();
      await answer({ output: REJECTED });
      await answer(developed('bbb', 'ccc'));
      await answer({ output: REJECTED });

      const current = (await service.get(execution.id)).execution;
      expect(current.status).toBe('running');
      expect(current.tickets[0]).toMatchObject({
        status: 'done',
        rounds: 2,
        feedback: ['Maneja el error 404'],
      });
      expect(current.tickets[0].doubts?.at(-1)?.text).toContain(
        'Quedó pendiente tras 2 revisiones: Maneja el error 404',
      );
      // Sigue con lo que viene: el ticket siguiente.
      expect(jobs.items.at(-1)).toMatchObject({
        kind: 'develop',
        status: 'pending',
      });
      expect(jobs.items.at(-1)!.ticketId).not.toBe(current.tickets[0].id);
    });

    describe('when the developer thinks the reviewer is wrong', () => {
      const refused = (before: string, after: string) => ({
        output: 'NO CORRESPONDE: el 404 ya se maneja en api.ts:40',
        headBefore: before,
        headAfter: after,
      });
      const first = async (id: string) =>
        (await service.get(id)).execution.tickets[0];

      it('goes back to the reviewer with the reason instead of failing, and keeps the summary of the work', async () => {
        const execution = await reachFirstReview();
        await answer({ output: REJECTED });
        await answer(refused('bbb', 'bbb'));

        const review = jobs.items.at(-1)!;
        expect(review).toMatchObject({ kind: 'review', status: 'pending' });
        expect(review.payload.prompt).toContain('Maneja el error 404');
        expect(review.payload.prompt).toContain('ya se maneja en api.ts:40');
        expect(review.payload.reviewFrom).toBe('aaa');
        expect((await service.get(execution.id)).execution.status).toBe(
          'running',
        );
        expect(await first(execution.id)).toMatchObject({
          status: 'reviewing',
          feedback: null,
          summary: 'Hecho',
          headSha: 'bbb',
        });
      });

      it('forgets the disagreement when the reviewer accepts it', async () => {
        const execution = await reachFirstReview();
        await answer({ output: REJECTED });
        await answer(refused('bbb', 'bbb'));
        await answer({ output: APPROVED });

        const ticket = await first(execution.id);
        expect(ticket).toMatchObject({ status: 'done', feedback: null });
        expect(ticket.objection).toBeNull();
      });

      it('lets the ticket through with the disagreement in sight when the reviewer insists', async () => {
        const execution = await reachFirstReview();
        await answer({ output: REJECTED });
        await answer(refused('bbb', 'bbb'));
        await answer({ output: REJECTED });

        const ticket = await first(execution.id);
        expect(ticket.status).toBe('done');
        expect(ticket.feedback).toEqual(['Maneja el error 404']);
        expect(ticket.objection?.reason).toContain('api.ts:40');
        expect(ticket.doubts?.at(-1)?.text).toContain(
          'El desarrollador no estuvo de acuerdo: el 404 ya se maneja',
        );
      });

      it('also passes it on when he corrected the rest', async () => {
        await reachFirstReview();
        await answer({ output: REJECTED });
        await answer(refused('bbb', 'ccc'));

        expect(jobs.items.at(-1)!.payload.prompt).toContain(
          'ya se maneja en api.ts:40',
        );
      });

      it('is not a way out of a ticket nobody has reviewed yet', async () => {
        const execution = await service.start('issue-1');
        await answer({ output: TICKETS_OUTPUT });
        await service.begin(execution.id);
        await answer(refused('aaa', 'aaa'));

        const current = (await service.get(execution.id)).execution;
        expect(current.status).toBe('failed');
        expect(current.error).toContain('made no changes');
      });
    });

    it('tells the next developer what the finished tickets left', async () => {
      await reachFirstReview();
      await answer({ output: APPROVED });

      const next = jobs.items.at(-1)!;
      expect(next.kind).toBe('develop');
      expect(next.payload.prompt).toContain('- API de órdenes: Hecho');
    });

    it('keeps the reviewer suggestions apart: they do not block and they stay in the note', async () => {
      const execution = await reachFirstReview();
      await answer({
        output: JSON.stringify({
          approved: true,
          summary: 'Cumple',
          issues: [],
          suggestions: ['Podría explicarse mejor la sección 2'],
        }),
      });

      const ticket = (await service.get(execution.id)).execution.tickets[0];
      expect(ticket.status).toBe('done');
      expect(ticket.reviewNote).toContain('Cumple');
      expect(ticket.reviewNote).toContain('Sugerencias (no bloquean)');
      expect(ticket.reviewNote).toContain('Podría explicarse mejor');
    });

    it('tells the reviewer what blocks and what is only a suggestion, and to check things itself', async () => {
      await reachFirstReview();
      const prompt = jobs.items.at(-1)!.payload.prompt;

      expect(prompt).toContain('Qué bloquea');
      expect(prompt).toContain('suggestions');
      expect(prompt).toContain('ejecuta tú las verificaciones');
    });

    it('reads the review again once when the verdict is broken, and fails the second time', async () => {
      const execution = await reachFirstReview();
      await answer({ output: 'Se ve bien' });

      const retried = jobs.items.at(-1)!;
      expect(retried).toMatchObject({ kind: 'review', attempt: 2 });
      expect((await service.get(execution.id)).execution.status).toBe(
        'running',
      );

      await answer({ output: 'Se ve bien' });

      const current = (await service.get(execution.id)).execution;
      expect(current.status).toBe('failed');
      expect(current.error).toContain('JSON');
    });
  });

  describe('bad answers from the tickets agent', () => {
    it('fails when there is no valid JSON', async () => {
      const execution = await service.start('issue-1');
      await answer({ output: 'No sé qué hacer' });

      const current = (await service.get(execution.id)).execution;
      expect(current.status).toBe('failed');
      expect(current.stages.find((s) => s.key === 'tickets')!.status).toBe(
        'failed',
      );
    });

    it('caps the number of tickets', async () => {
      const execution = await service.start('issue-1');
      const many = Array.from({ length: 9 }, (_, i) => ({
        title: `T${i}`,
        description: 'd',
        criteria: [],
      }));
      await answer({ output: JSON.stringify({ tickets: many }) });

      expect((await service.get(execution.id)).execution.tickets).toHaveLength(
        5,
      );
    });
  });

  describe('when the pull request cannot be opened', () => {
    it('keeps the pushed branch and retries only the pull request', async () => {
      const execution = await service.start('issue-1');
      await answer({
        output: JSON.stringify({
          tickets: [{ title: 'Único', description: 'd', criteria: [] }],
        }),
      });
      await service.begin(execution.id);
      await answer(developed('aaa', 'bbb'));
      await answer({ output: APPROVED });

      pullRequests.failWith = 'token sin permiso';
      await answer({ baseBranch: 'main' });

      let current = (await service.get(execution.id)).execution;
      expect(current.status).toBe('failed');
      expect(current.error).toContain('token sin permiso');
      expect(current.error).toContain('pushed');
      const jobsBefore = jobs.items.length;

      pullRequests.failWith = null;
      await service.retry(execution.id);

      current = (await service.get(execution.id)).execution;
      expect(current.status).toBe('completed');
      expect(jobs.items).toHaveLength(jobsBefore);
      expect(pullRequests.created).toHaveLength(1);
    });
  });

  describe('failures reported by the runner', () => {
    it('fail the execution with its message', async () => {
      const execution = await service.start('issue-1');
      await answer({}, false, 'git clone failed');

      const current = (await service.get(execution.id)).execution;
      expect(current.status).toBe('failed');
      expect(current.error).toBe('git clone failed');
    });

    it('only a failed execution can be retried', async () => {
      const execution = await service.start('issue-1');
      await expect(service.retry(execution.id)).rejects.toMatchObject({
        kind: 'conflict',
      });
    });
  });

  describe('cancel', () => {
    it('stops the execution, drops the open jobs and ignores late results', async () => {
      const execution = await service.start('issue-1');
      const job = (await runnerJobs.claim(runner, 0)) as Job;

      await service.cancel(execution.id);
      expect((await service.get(execution.id)).execution.status).toBe(
        'cancelled',
      );
      expect(job.status).toBe('cancelled');

      // El runner no se entera hasta su próxima señal de vida y entrega igual.
      await runnerJobs.finish(runner, job.id, {
        ok: true,
        result: { output: TICKETS_OUTPUT },
      });
      // Lo único nuevo es la limpieza que pidió la cancelación.
      expect(jobs.items.map((item) => [item.kind, item.status])).toEqual([
        ['tickets', 'cancelled'],
        ['cleanup', 'pending'],
      ]);
      expect(await runnerJobs.heartbeat(runner, [job.id])).toEqual([job.id]);
    });

    it('asks the runner to clean up every repo of the execution, without showing it as part of it', async () => {
      const execution = await service.start('issue-1');
      await service.cancel(execution.id);

      const cleanup = (await runnerJobs.claim(runner, 0)) as Job;
      expect(cleanup.kind).toBe('cleanup');
      expect(cleanup.payload).toMatchObject({
        agent: null,
        repo: { fullName: execution.repo.fullName },
        branch: execution.branch,
      });
      expect(
        (await service.get(execution.id)).jobs.map((item) => item.kind),
      ).toEqual(['tickets']);

      // Que termine (bien o mal) no cambia la ejecución.
      await runnerJobs.finish(runner, cleanup.id, {
        ok: false,
        error: 'docker no responde',
      });
      expect((await service.get(execution.id)).execution.status).toBe(
        'cancelled',
      );
      expect(await runnerJobs.claim(runner, 0)).toBeNull();
    });

    it('cannot cancel what is not running', async () => {
      const execution = await service.start('issue-1');
      await service.cancel(execution.id);
      await expect(service.cancel(execution.id)).rejects.toMatchObject({
        kind: 'conflict',
      });
    });
  });

  describe('several runners', () => {
    /** `runner` (el de siempre) es el predeterminado; `other` es un segundo PC. */
    async function twoRunners() {
      await runners.save(
        Runner.reconstruct({ ...runner.toProps(), isDefault: true }),
      );
      const other = await runners.save(
        Runner.create({ name: 'Portátil', tokenHash: 'y' }),
      );
      return { other };
    }

    it('give the work to the default one while it is connected', async () => {
      const { other } = await twoRunners();
      await new RunnersService(runners).touch(runner); // el predeterminado está conectado
      await service.start('issue-1');

      expect(await runnerJobs.claim(other, 0)).toBeNull();
      expect(jobs.items[0].status).toBe('pending');

      expect(await runnerJobs.claim(runner, 0)).not.toBeNull();
    });

    it('let another one take the work when the default is not connected', async () => {
      const { other } = await twoRunners();
      await service.start('issue-1');

      expect(await runnerJobs.claim(other, 0)).not.toBeNull();
    });
  });

  describe('a revoked runner', () => {
    it('gets no more work from a poll that was still waiting', async () => {
      await service.start('issue-1');
      await runners.delete(runner.id);

      expect(await runnerJobs.claim(runner, 0)).toBeNull();
      expect(jobs.items[0].status).toBe('pending');
    });

    it('is told to stop everything it was doing', async () => {
      await service.start('issue-1');
      const job = (await runnerJobs.claim(runner, 0)) as Job;
      await runners.delete(runner.id);

      expect(await runnerJobs.heartbeat(runner, [job.id])).toEqual([job.id]);
    });
  });

  describe('lost runners', () => {
    it('fails the jobs of a runner that stopped answering', async () => {
      const execution = await service.start('issue-1');
      await runnerJobs.claim(runner, 0);

      const later = new Date(Date.now() + STALE_JOB_MS + 1000);
      expect(await runnerJobs.failStaleJobs(later)).toBe(1);

      const current = (await service.get(execution.id)).execution;
      expect(current.status).toBe('failed');
      expect(current.error).toContain('stopped answering');
    });

    it('leaves alone the jobs of a runner that is still alive', async () => {
      await service.start('issue-1');
      await runnerJobs.claim(runner, 0);

      expect(await runnerJobs.failStaleJobs()).toBe(0);
    });
  });

  describe('Lucy changing the tickets of the draft', () => {
    const worker = (id: string, level: string | null = null) => ({
      id,
      name: id,
      displayName: id === 'agent-task-developer-simple' ? 'Rebecca' : null,
      provider: 'claude',
      model: 'claude-haiku-4-5-20251001',
      systemPrompt: 'prompt',
      allowedTools: ['Read'],
      effort: null,
      level,
      isDefault: false,
    });
    const THREE = JSON.stringify({
      tickets: [
        { title: 'Texto', description: 'd', level: 'simple', criteria: [] },
        { title: 'Lógica', description: 'd', level: 'medium', criteria: [] },
        { title: 'Pantalla', description: 'd', level: 'medium', criteria: [] },
      ],
    });
    const state = async (id: string) => (await service.get(id)).execution;
    const draftOf = async () => {
      const execution = await service.start('issue-1');
      await answer({ output: THREE });
      return execution.id;
    };

    beforeEach(() => {
      agents.extra = [
        worker('agent-task-developer-simple', 'simple'),
        worker('agent-task-reviewer-2'),
      ];
    });

    it('creates a ticket, assigns it by its level and records the change', async () => {
      const id = await draftOf();

      const { applied, rejected } = await service.applyLucyActions(id, [
        {
          kind: 'create',
          title: 'Pruebas',
          text: 'Escribir pruebas',
          level: 'simple',
          repo: null,
        },
      ]);

      expect(rejected).toEqual([]);
      expect(applied).toEqual([
        {
          changeId: expect.any(String) as string,
          kind: 'create',
          ticket: null,
          summary: expect.stringContaining('Pruebas') as string,
        },
      ]);
      const created = (await state(id)).tickets.at(-1)!;
      expect(created).toMatchObject({
        title: 'Pruebas',
        status: 'pending',
        level: 'simple',
        developerId: 'agent-task-developer-simple',
      });
      expect(created.reviewerId).not.toBeNull();
    });

    it('edits, reassigns, leaves a note and removes, each recorded as Lucy', async () => {
      const id = await draftOf();
      const [a, b, c] = (await state(id)).tickets;

      const { applied, rejected } = await service.applyLucyActions(id, [
        {
          kind: 'update',
          ticketId: a.id,
          ticket: 1,
          field: 'title',
          value: 'Textos de la app',
        },
        {
          kind: 'update',
          ticketId: a.id,
          ticket: 1,
          field: 'criteria',
          value: ['Sin typos'],
        },
        {
          kind: 'assign',
          ticketId: a.id,
          ticket: 1,
          role: 'reviewer',
          agent: 'agent-task-reviewer-2',
        },
        {
          kind: 'note',
          ticketId: b.id,
          ticket: 2,
          text: 'Usa el helper existente',
        },
        { kind: 'remove', ticketId: c.id, ticket: 3 },
      ]);

      expect(rejected).toEqual([]);
      expect(applied.map((each) => each.kind)).toEqual([
        'update',
        'update',
        'assign',
        'note',
        'remove',
      ]);
      const now = await state(id);
      expect(now.tickets.map((each) => each.title)).toEqual([
        'Textos de la app',
        'Lógica',
      ]);
      expect(now.tickets[0].criteria).toEqual(['Sin typos']);
      expect(now.tickets[0].reviewerId).toBe('agent-task-reviewer-2');
      expect(now.tickets[1].notes?.[0]).toMatchObject({
        from: 'lucy',
        text: 'Usa el helper existente',
      });
      expect(now.changes.every((change) => change.by === 'lucy')).toBe(true);
      expect(now.removedTickets.map((each) => each.id)).toEqual([c.id]);
    });

    it('finds the agent by the name it is shown with, ignoring case, accents and the level in parentheses', async () => {
      const id = await draftOf();
      const [, b] = (await state(id)).tickets;

      const { applied, rejected } = await service.applyLucyActions(id, [
        {
          kind: 'assign',
          ticketId: b.id,
          ticket: 2,
          role: 'developer',
          agent: 'REBECCA (nivel simple)',
        },
      ]);

      expect(rejected).toEqual([]);
      expect(applied[0].summary).toContain('Rebecca');
      expect((await state(id)).tickets[1].developerId).toBe(
        'agent-task-developer-simple',
      );
    });

    it('rejects what it cannot do with the reason, and still applies the rest', async () => {
      const id = await draftOf();
      const [a, b] = (await state(id)).tickets;

      const { applied, rejected } = await service.applyLucyActions(id, [
        {
          kind: 'assign',
          ticketId: a.id,
          ticket: 1,
          role: 'developer',
          agent: 'Nadie',
        },
        { kind: 'remove', ticketId: b.id, ticket: 2 },
        {
          kind: 'update',
          ticketId: a.id,
          ticket: 1,
          field: 'repo',
          value: 'acme/otro',
        },
        { kind: 'remove', ticketId: 'no-existe', ticket: 9 },
      ]);

      expect(applied.map((each) => each.kind)).toEqual(['remove']);
      expect(rejected.map((each) => each.reason)).toEqual([
        expect.stringContaining('no developer named "Nadie"'),
        expect.stringContaining('single repository'),
        expect.stringContaining('not found'),
      ]);
      expect((await state(id)).tickets).toHaveLength(2);
    });

    it('applies nothing once the development began: it is no longer a draft', async () => {
      const id = await draftOf();
      const [a] = (await state(id)).tickets;
      await service.begin(id);

      const { applied, rejected } = await service.applyLucyActions(id, [
        { kind: 'remove', ticketId: a.id, ticket: 1 },
        { kind: 'create', title: 'X', text: 'x', level: 'simple', repo: null },
      ]);

      expect(applied).toEqual([]);
      expect(rejected).toHaveLength(2);
      expect(rejected[0].reason).toContain('draft');
      expect((await state(id)).tickets).toHaveLength(3);
    });

    it('does not let an execution grow past fifteen tickets', async () => {
      const id = await draftOf();
      const many = Array.from({ length: 13 }, (_, n) => ({
        kind: 'create' as const,
        title: `Extra ${n}`,
        text: 'x',
        level: 'simple' as const,
        repo: null,
      }));

      const { applied, rejected } = await service.applyLucyActions(id, many);

      expect(applied).toHaveLength(12);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toContain('15 tickets');
      expect((await state(id)).tickets).toHaveLength(15);
    });

    it('undoes any change, in any order, and the ticket is as it was', async () => {
      const id = await draftOf();
      const [a, b] = (await state(id)).tickets;
      const { applied } = await service.applyLucyActions(id, [
        {
          kind: 'update',
          ticketId: a.id,
          ticket: 1,
          field: 'title',
          value: 'Otro título',
        },
        { kind: 'remove', ticketId: b.id, ticket: 2 },
        {
          kind: 'create',
          title: 'Nuevo',
          text: 'x',
          level: 'simple',
          repo: null,
        },
      ]);

      for (const change of [...applied].reverse()) {
        await service.undoChange(id, change.changeId);
      }

      const now = await state(id);
      expect(now.tickets.map((each) => each.title)).toEqual([
        'Texto',
        'Lógica',
        'Pantalla',
      ]);
      expect(now.changes.every((change) => change.undone)).toBe(true);
    });

    it('cannot undo after the play, nor twice', async () => {
      const id = await draftOf();
      const [a] = (await state(id)).tickets;
      const { applied } = await service.applyLucyActions(id, [
        { kind: 'remove', ticketId: a.id, ticket: 1 },
        {
          kind: 'update',
          ticketId: (await state(id)).tickets[1].id,
          ticket: 2,
          field: 'title',
          value: 'Otro',
        },
      ]);
      await service.undoChange(id, applied[0].changeId);
      await expect(
        service.undoChange(id, applied[0].changeId),
      ).rejects.toMatchObject({
        kind: 'conflict',
      });

      await service.begin(id);

      await expect(
        service.undoChange(id, applied[1].changeId),
      ).rejects.toMatchObject({
        kind: 'conflict',
      });
    });

    it('records the reassignment the user makes from the screen, and ignores assigning the same worker', async () => {
      const id = await draftOf();
      const [a] = (await state(id)).tickets;

      await service.assign(id, a.id, { reviewerId: 'agent-task-reviewer-2' });
      await service.assign(id, a.id, { reviewerId: 'agent-task-reviewer-2' });

      const now = await state(id);
      expect(now.changes).toHaveLength(1);
      expect(now.changes[0]).toMatchObject({ kind: 'assign', by: 'user' });
    });
  });
});
