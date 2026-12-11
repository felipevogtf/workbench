import { Execution } from '@executions/domain/entities/execution.entity';
import { ExecutionTicket } from '@executions/domain/entities/execution.props';
import { Job } from '@executions/domain/entities/job.entity';
import { ExecutionChatService } from './execution-chat.service';
import type { ExecutionsService } from './executions.service';
import type { RunnersService } from './runners.service';
import {
  FakeAgents,
  FakePlans,
  FakeRepositories,
  FakeTasks,
  InMemoryExecutions,
  InMemoryJobs,
} from './testing/fakes';

const REPO = {
  url: 'https://bitbucket.org/acme/web',
  host: 'bitbucket.org',
  fullName: 'acme/web',
  sshUrl: 'git@bitbucket.org:acme/web.git',
};

function ticket(
  id: string,
  extra: Partial<ExecutionTicket> = {},
): ExecutionTicket {
  return {
    id,
    title: `Ticket ${id}`,
    description: 'Hacer algo',
    criteria: [],
    level: 'medium',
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
    ...extra,
  };
}

describe('ExecutionChatService', () => {
  let executions: InMemoryExecutions;
  let agents: FakeAgents;
  let plans: FakePlans;
  let repositories: FakeRepositories;
  let jobs: InMemoryJobs;
  let runnerOnline: boolean;
  let service: ExecutionChatService;
  let execution: Execution;

  beforeEach(async () => {
    executions = new InMemoryExecutions();
    agents = new FakeAgents();
    plans = new FakePlans();
    repositories = new FakeRepositories();
    jobs = new InMemoryJobs();
    runnerOnline = false;
    const queue = {
      queueChat: (target: Execution, _agent: unknown, prompt: string) =>
        jobs.save(
          Job.create({
            executionId: target.id,
            kind: 'chat',
            payload: {
              agent: null,
              prompt,
              repo: { sshUrl: REPO.sshUrl, fullName: REPO.fullName },
              branch: target.branch,
            },
          }),
        ),
    } as unknown as ExecutionsService;
    const runners = {
      anyOnline: () => Promise.resolve(runnerOnline),
    } as unknown as RunnersService;
    service = new ExecutionChatService(
      executions,
      jobs,
      new FakeTasks(),
      plans,
      agents,
      repositories,
      queue,
      runners,
    );

    execution = Execution.create({
      issueId: 'issue-1',
      planId: 'plan-1',
      repo: REPO,
      branch: 'workbench/vista-1234abcd',
    });
    execution.setTickets([
      ticket('a', {
        title: 'API de órdenes',
        status: 'failed',
        developerId: 'agent-task-developer-simple',
        feedback: ['Maneja el error 404'],
        summary: 'Agregué el endpoint',
        reviewNote: 'Falta el caso vacío',
        description:
          'Crear GET /ordenes con paginación. Incluye tests en tests/Api.',
        criteria: ['Devuelve 20 por página', 'Hay un test del 404'],
      }),
      ticket('b', { title: 'Pantalla' }),
    ]);
    execution.fail('El revisor sigue pidiendo cambios');
    await executions.save(execution);

    agents.extra = [
      {
        id: 'agent-task-developer-simple',
        name: 'task-developer-simple',
        displayName: 'Rebecca',
        provider: 'claude',
        model: 'm',
        systemPrompt: 'x',
        allowedTools: [],
        effort: null,
        level: 'simple',
        isDefault: false,
      },
    ];
  });

  const ask = (text: string) =>
    service.reply(execution.id, [{ role: 'user', content: text }]);

  it('gives Lucy the whole state of the execution and returns her answer', async () => {
    agents.chatReply = 'Falló porque el revisor pidió cambios.';

    const answer = await ask('¿Por qué falló?');

    expect(answer.reply).toBe('Falló porque el revisor pidió cambios.');
    const prompt = agents.chats[0];
    expect(prompt).toContain('Vista de órdenes de carga'); // la tarea
    expect(prompt).toContain('falló'); // el estado
    expect(prompt).toContain('El revisor sigue pidiendo cambios'); // el error
    expect(prompt).toContain('API de órdenes'); // los tickets
    expect(prompt).toContain('desarrolla: Rebecca'); // por su nombre, no el técnico
    expect(prompt).toContain('Maneja el error 404'); // lo que pidió el revisor
    expect(prompt).toContain('Agregué el endpoint'); // lo que dijo el desarrollador
    expect(prompt).toContain(
      'Descripción: Crear GET /ordenes con paginación. Incluye tests en tests/Api.',
    ); // lo que pide el ticket, para poder editarlo sin pisarlo
    expect(prompt).toContain(
      'Criterios: Devuelve 20 por página ; Hay un test del 404',
    );
    expect(prompt).toContain('## Pasos'); // el plan
    expect(prompt).toContain('¿Por qué falló?'); // la pregunta
  });

  it('knows who she is and that she can only talk', async () => {
    await ask('Hola');

    const prompt = agents.chats[0];
    expect(prompt).toContain('Eres default-task-tickets');
    expect(prompt).toContain('No puedes cambiar la ejecución desde aquí');
  });

  it('lets her propose a note for an agent, which comes back apart from her text', async () => {
    agents.chatReply =
      'Le dejo esto a Rebecca.\nNOTA 1: No toques los submódulos.';

    const answer = await ask('Dile a Rebecca que no toque los submódulos');

    expect(agents.chats[0]).toContain('NOTA <número del ticket>');
    expect(answer.reply).toBe('Le dejo esto a Rebecca.');
    expect(answer.proposals).toEqual([
      {
        kind: 'note',
        ticketId: 'a',
        ticket: 1,
        title: 'API de órdenes',
        text: 'No toques los submódulos.',
        reopen: false,
      },
    ]);
  });

  it('tells her what she may propose once the execution is completed: reopen a ticket, add tickets, the final review', async () => {
    await ask('Hola');

    const prompt = agents.chats[0];
    expect(prompt).toContain('una nota para un ticket «hecho» lo REABRE');
    expect(prompt).toContain(
      'TICKET <simple|medium|complex> | <título> | <descripción',
    );
    expect(prompt).toContain('exactamente `REVISION FINAL`');
  });

  it('does not turn into a button the note she wrote for a done ticket while the execution is not completed', async () => {
    execution.ticket('a').status = 'done';
    await executions.save(execution);
    agents.chatReply = 'Hay que corregirlo.\nNOTA 1: Cambia la ruta.';

    const answer = await ask('Corrígelo');

    expect(answer.proposals).toEqual([]);
    expect(answer.reply).toContain('NOTA 1: Cambia la ruta.');
  });

  describe('once the execution is completed', () => {
    beforeEach(async () => {
      execution.ticket('a').status = 'done';
      execution.ticket('b').status = 'done';
      execution.complete('https://bitbucket.org/acme/web/pull/7');
      await executions.save(execution);
    });

    it('turns her note for a done ticket into a proposal that reopens it', async () => {
      agents.chatReply = 'Lo reabro.\nNOTA 1: Cambia la ruta.';

      const answer = await ask('Corrígelo');

      expect(answer.proposals).toEqual([
        expect.objectContaining({ kind: 'note', ticketId: 'a', reopen: true }),
      ]);
      expect(answer.reply).toBe('Lo reabro.');
    });

    it('lets her propose a new ticket and the final review', async () => {
      agents.chatReply = [
        'Propongo esto.',
        'TICKET simple | Corregir la ruta | Cambiar /ea por /secured/admin/ea',
        'REVISION FINAL',
      ].join('\n');

      const answer = await ask('Agrega un hotfix y revisa todo');

      expect(answer.proposals).toEqual([
        {
          kind: 'ticket',
          level: 'simple',
          title: 'Corregir la ruta',
          text: 'Cambiar /ea por /secured/admin/ea',
          repo: null,
        },
        { kind: 'final-review' },
      ]);
      expect(answer.reply).toBe('Propongo esto.');
    });

    it('does not offer the final review again while one is running', async () => {
      execution.startFinalReview();
      await executions.save(execution);
      agents.chatReply = 'Va en camino.\nREVISION FINAL';

      const answer = await ask('Revísalo');

      expect(answer.proposals).toEqual([]);
      expect(agents.chats[0]).toContain('Se pidió y todavía está en marcha');
    });

    it('shows her the report of the final review, to talk it over with the user', async () => {
      execution.startFinalReview();
      execution.finishFinalReview({
        summary: 'Falta cubrir una parte del plan',
        findings: [
          {
            severity: 'high',
            file: 'docker/nginx/dsy.conf',
            issue: 'La ruta /ea no existe',
            suggestion: 'Usar /secured/admin/ea',
          },
        ],
      });
      await executions.save(execution);

      await ask('¿Qué encontró la revisión final?');

      const prompt = agents.chats[0];
      expect(prompt).toContain(
        '# Revisión final (informe del revisor, ya hecho)',
      );
      expect(prompt).toContain('Falta cubrir una parte del plan');
      expect(prompt).toContain(
        '1. [high] docker/nginx/dsy.conf: La ruta /ea no existe → Usar /secured/admin/ea',
      );
    });

    it('says so when the final review failed', async () => {
      execution.startFinalReview();
      execution.failFinalReview('el runner no respondió');
      await executions.save(execution);

      await ask('¿Y la revisión final?');

      expect(agents.chats[0]).toContain('Falló: el runner no respondió');
    });
  });

  it('tells the user when she promised a button but did not write the line that makes it', async () => {
    agents.chatReply = 'Sí, hay que corregirlo. Confirma la nota con el botón.';

    const answer = await ask('Corrígelo');

    expect(answer.proposals).toEqual([]);
    expect(answer.reply).toContain('Confirma la nota con el botón.');
    expect(answer.reply).toContain('No pude armar el botón de esa propuesta');
  });

  it('does not warn when the button does exist, even if she wrote the line with bold', async () => {
    agents.chatReply =
      'Confirma la nota con el botón.\n**NOTA 1:** No toques los submódulos.';

    const answer = await ask('Dile que no toque los submódulos');

    expect(answer.proposals).toHaveLength(1);
    expect(answer.reply).toBe('Confirma la nota con el botón.');
  });

  it('does not warn about a button of the screen that is not a proposal', async () => {
    agents.chatReply = 'Usa el botón Reintentar de la pantalla.';

    const answer = await ask('¿Qué hago?');

    expect(answer.reply).toBe('Usa el botón Reintentar de la pantalla.');
  });

  it('tells her that the line is what makes the button, and where to put it', async () => {
    await ask('Hola');

    expect(agents.chats[0]).toContain('Esa línea es lo que crea el botón');
    expect(agents.chats[0]).toContain('sin viñetas ni negritas');
  });

  it('returns no proposals when she only talks', async () => {
    agents.chatReply = 'Falló por el revisor.';

    expect((await ask('¿Por qué falló?')).proposals).toEqual([]);
  });

  it('shows her the doubts that the agents left, to talk them over with the user', async () => {
    execution.ticket('a').doubts = [
      {
        id: 'd1',
        at: '2026-10-26T00:00:00Z',
        from: 'Rebecca',
        text: 'Supuse que va en el AST',
      },
    ];
    await executions.save(execution);

    await ask('Hola');

    expect(agents.chats[0]).toContain(
      'Duda de Rebecca (sin resolver con el usuario): Supuse que va en el AST',
    );
  });

  it('shows her the notes already left on a ticket', async () => {
    execution.ticket('a').notes = [
      { at: '2026-10-26T00:00:00Z', from: 'user', text: 'Usa el componente X' },
    ];
    await executions.save(execution);

    await ask('Hola');

    expect(agents.chats[0]).toContain(
      'Nota para el agente (del usuario): Usa el componente X',
    );
  });

  it('keeps the earlier turns of the conversation, with who said each one', async () => {
    await service.reply(execution.id, [
      { role: 'user', content: 'Primera pregunta' },
      { role: 'assistant', content: 'Primera respuesta' },
      { role: 'user', content: 'Segunda pregunta' },
    ]);

    const prompt = agents.chats[0];
    expect(prompt).toContain('Primera pregunta');
    expect(prompt).toContain('Primera respuesta');
    expect(prompt.indexOf('Primera pregunta')).toBeLessThan(
      prompt.indexOf('Segunda pregunta'),
    );
  });

  it('refuses a conversation whose last message is not the user’s', async () => {
    await expect(
      service.reply(execution.id, [
        { role: 'user', content: 'Hola' },
        { role: 'assistant', content: 'Hola, ¿qué necesitas?' },
      ]),
    ).rejects.toThrow('user’s');
    expect(agents.chats).toHaveLength(0);
  });

  it('fails with not found when the execution does not exist', async () => {
    await expect(
      service.reply('no-existe', [{ role: 'user', content: 'Hola' }]),
    ).rejects.toMatchObject({ kind: 'not-found' });
  });

  it('does not make up the plan when it no longer exists', async () => {
    plans.plan = null;

    await ask('¿Qué decía el plan?');

    expect(agents.chats[0]).toContain('el plan ya no existe');
  });

  describe('reading the code', () => {
    const cloned = (used = true) => ({
      path: '/cache/issue-1',
      repos: [
        {
          url: 'https://bitbucket.org/acme/web',
          folder: 'acme-web',
          used,
          note: used ? null : 'no se pudo clonar',
        },
      ],
    });

    it('lets Lucy read the cloned repositories, and warns that it is not the work in progress', async () => {
      repositories.result = cloned();

      await ask('¿Es factible el ticket 2?');

      expect(repositories.asked).toEqual(['issue-1']);
      // Los repos que lee son los de la ejecución, no los de las etiquetas: puede haber sumado alguno.
      expect(repositories.askedUrls).toEqual([[REPO.url]]);
      expect(agents.chatWorkdirs).toEqual(['/cache/issue-1']);
      const prompt = agents.chats[0];
      expect(prompt).toContain('acme-web/');
      expect(prompt).toContain('es la rama principal');
      expect(prompt).toContain('workbench/vista-1234abcd'); // dónde está el trabajo de la ejecución
    });

    it('shows the files the execution already pushed, since Lucy cannot run the diff herself', async () => {
      repositories.result = cloned();
      repositories.changes = {
        'workbench/vista-1234abcd':
          ' src/Truck.php | 12 +++++---\n 1 file changed, 8 insertions(+), 4 deletions(-)',
      };

      await ask('¿Qué archivos cambiaron?');

      expect(agents.chats[0]).toContain('src/Truck.php | 12');
      expect(agents.chats[0]).toContain('ni con `git diff`');
    });

    it('works in an empty folder, without a code section, when there is no way to read the code', async () => {
      repositories.result = null;

      await ask('¿Cómo va?');

      expect(agents.chatWorkdirs).toEqual([undefined]);
      expect(agents.chats[0]).not.toContain('# Código');
    });

    it('says so, and uses an empty folder, when no repository could be cloned', async () => {
      repositories.result = cloned(false);

      await ask('¿Dónde vive esa pantalla?');

      expect(agents.chatWorkdirs).toEqual([undefined]);
      expect(agents.chats[0]).toContain('No hay código disponible');
    });
  });
  describe('on the runner', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      runnerOnline = true;
    });
    afterEach(() => jest.useRealTimers());

    /** Hace de runner: toma la pregunta y la termina como se le diga. */
    async function runnerTakes(finish: (job: Job) => void) {
      // La pregunta llega a la cola después de unas esperas; se deja correr hasta que esté.
      for (let turn = 0; turn < 20 && jobs.items.length === 0; turn++) {
        await jest.advanceTimersByTimeAsync(0);
      }
      const job = await jobs.claimNext('runner-1');
      if (job) finish(job);
      await jest.advanceTimersByTimeAsync(1_000);
    }

    it('answers inside the branch of the execution when a runner takes the question', async () => {
      const reply = ask('¿Qué campo usa la imagen?');
      await runnerTakes((job) =>
        job.complete({ output: 'Es un FileType.' }, null),
      );

      const answer = await reply;

      expect(answer.reply).toBe('Es un FileType.');
      expect(agents.chats).toHaveLength(0);
      expect(repositories.asked).toHaveLength(0);
      const [asked] = jobs.items;
      expect(asked.kind).toBe('chat');
      expect(asked.payload.prompt).toContain('¿Qué campo usa la imagen?');
      expect(asked.payload.prompt).toContain(
        'en la rama workbench/vista-1234abcd de esta ejecución',
      );
      expect(asked.payload.prompt).not.toContain('es la rama principal');
    });

    it('answers from the server when no runner takes the question in time', async () => {
      agents.chatReply = 'Contesto desde el servidor.';
      const reply = ask('Hola');

      await jest.advanceTimersByTimeAsync(31_000);
      const answer = await reply;

      expect(answer.reply).toBe('Contesto desde el servidor.');
      expect(jobs.items[0].status).toBe('cancelled');
      expect(repositories.asked).toEqual(['issue-1']);
    });

    it('answers from the server when the runner fails', async () => {
      agents.chatReply = 'Contesto desde el servidor.';
      const reply = ask('Hola');
      await runnerTakes((job) => job.fail('Se cayó'));

      expect((await reply).reply).toBe('Contesto desde el servidor.');
    });

    it('does not use the runner when none is connected', async () => {
      runnerOnline = false;
      agents.chatReply = 'Contesto desde el servidor.';

      expect((await ask('Hola')).reply).toBe('Contesto desde el servidor.');
      expect(jobs.items).toHaveLength(0);
    });
  });

  describe('changing the tickets of the draft', () => {
    let applied: unknown[][];
    let outcome: { applied: unknown[]; rejected: unknown[] };

    /** Un borrador con los tickets ya creados, y un servicio que anota lo que se le pide aplicar. */
    async function drafted(): Promise<void> {
      execution = Execution.create({
        issueId: 'issue-1',
        planId: 'plan-1',
        repo: REPO,
        branch: 'workbench/vista-1234abcd',
      });
      execution.setTickets([
        ticket('a', { title: 'API' }),
        ticket('b', { title: 'Pantalla' }),
      ]);
      execution.setStage('tickets', 'done');
      await executions.save(execution);
      applied = [];
      outcome = { applied: [], rejected: [] };
      service = new ExecutionChatService(
        executions,
        jobs,
        new FakeTasks(),
        plans,
        agents,
        repositories,
        {
          applyLucyActions: (_id: string, actions: unknown[]) => {
            applied.push(actions);
            return Promise.resolve(outcome);
          },
        } as unknown as ExecutionsService,
        {
          anyOnline: () => Promise.resolve(false),
        } as unknown as RunnersService,
      );
    }

    it('applies the actions she writes, without asking, and takes those lines out of her answer', async () => {
      await drafted();
      outcome = {
        applied: [
          {
            changeId: 'c1',
            kind: 'remove',
            ticket: 2,
            summary: 'Eliminé el ticket «Pantalla»',
          },
        ],
        rejected: [],
      };
      agents.chatReply = 'Quité el de pantalla.\n\nELIMINAR 2\n\n¿Algo más?';

      const answer = await ask('Quita el de pantalla');

      expect(applied).toEqual([[{ kind: 'remove', ticketId: 'b', ticket: 2 }]]);
      expect(answer.reply).toBe('Quité el de pantalla.\n\n¿Algo más?');
      expect(answer.changes).toEqual(outcome.applied);
      expect(answer.proposals).toEqual([]);
    });

    it('does not call the service when she wrote no action', async () => {
      await drafted();
      agents.chatReply = 'Todo bien con los tickets.';

      const answer = await ask('¿Cómo vamos?');

      expect(applied).toEqual([]);
      expect(answer.changes).toEqual([]);
      expect(answer.reply).toBe('Todo bien con los tickets.');
    });

    it('tells the user what could not be applied, instead of losing it', async () => {
      await drafted();
      outcome = {
        applied: [],
        rejected: [
          { action: {}, reason: 'The ticket "API" is no longer pending' },
          { action: {}, reason: 'The ticket "API" is no longer pending' },
        ],
      };
      agents.chatReply = 'Listo.\nELIMINAR 1\nELIMINAR 2';

      const answer = await ask('Borra todo');

      expect(answer.reply).toContain('Listo.');
      expect(answer.reply).toContain('No pude aplicar 2 cambios');
      // El mismo motivo no se repite.
      expect(answer.reply.match(/no longer pending/g)).toHaveLength(1);
    });

    it('does not say a button is missing: in a draft there are no buttons to confirm', async () => {
      await drafted();
      agents.chatReply = 'Confírmalo con el botón de abajo.';

      const answer = await ask('Hazlo');

      expect(answer.reply).toBe('Confírmalo con el botón de abajo.');
    });

    it('teaches her the actions and who she can assign to, only in a draft with its tickets ready', async () => {
      await drafted();
      agents.chatReply = 'ok';
      await ask('Hola');

      const prompt = agents.chats.at(-1)!;
      expect(prompt).toContain('BORRADOR');
      expect(prompt).toContain('ELIMINAR <número>');
      expect(prompt).toContain('# A quién se puede asignar');
      expect(prompt).toContain('Rebecca (nivel simple)');
    });

    it('does not act while she is still creating the tickets', async () => {
      await drafted();
      execution.setStage('tickets', 'running');
      await executions.save(execution);
      agents.chatReply = 'Espera.\nELIMINAR 1';

      const answer = await ask('Quita uno');

      expect(applied).toEqual([]);
      expect(answer.reply).toContain('ELIMINAR 1');
      expect(agents.chats.at(-1)!).not.toContain('ELIMINAR <número>');
    });

    it('leaves a running execution as it was: lines stay in the answer and nothing is applied', async () => {
      await drafted();
      execution.begin();
      await executions.save(execution);
      agents.chatReply = 'No puedo.\nELIMINAR 1';

      const answer = await ask('Quita uno');

      expect(applied).toEqual([]);
      expect(answer.reply).toContain('ELIMINAR 1');
      expect(answer.changes).toEqual([]);
    });
  });
});
