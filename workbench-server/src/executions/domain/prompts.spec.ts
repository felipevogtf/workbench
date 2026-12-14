import { ExecutionTicket } from './entities/execution.props';
import {
  buildDevelopPrompt,
  buildFinalReviewPrompt,
  buildPullRequestDescription,
  buildReviewPrompt,
  buildTicketsPrompt,
  relatedBranchesBlock,
  buildPullRequestTitlePrompt,
  cleanPullRequestTitle,
} from './prompts';

const ticket = (files?: string[]): ExecutionTicket => ({
  id: 't1',
  title: 'Cambiar el ícono',
  description: 'Usar el ícono nuevo',
  criteria: ['Se ve el ícono'],
  ...(files ? { files } : {}),
  level: 'simple',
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
});

describe('the branches of other tickets', () => {
  it('explains how to read them without leaving the own branch', () => {
    const block = relatedBranchesBlock(['MEL-466']);

    expect(block).toContain('MEL-466');
    expect(block).toContain("git branch -r --list '*MEL-466*'");
    expect(block).toContain('git show origin/<rama>:<ruta>');
    expect(block).toContain('NO significa que no exista');
    expect(block).toContain('Nunca cambies de rama');
  });

  it('says nothing when the task mentions no other ticket', () => {
    expect(relatedBranchesBlock([])).toBe('');
  });
});

describe('the review prompt', () => {
  const prompt = buildReviewPrompt({
    ticket: ticket(),
    repoName: 'org/repo',
    from: 'abc123',
    developerSummary: null,
  });

  it('tells the reviewer to run the tests, lint and build, without changing files', () => {
    expect(prompt).toContain('`npm test`, `npm run lint`, `npm run build`');
    expect(prompt).toContain('No cambies archivos');
  });

  it('does not block the approval for errors in files the ticket does not touch', () => {
    expect(prompt).toContain('git diff --stat');
    expect(prompt).toContain('ya estaban antes y no bloquean la aprobación');
    expect(prompt).toContain('dilo en `doubts`');
  });
});

describe('the comments in the code', () => {
  const develop = buildDevelopPrompt({
    ticket: ticket(),
    index: 1,
    total: 1,
    plan: 'plan',
    repoName: 'org/repo',
  });

  it('tells the developer not to narrate the code or the change, and to keep a comment only for a why that is not visible', () => {
    expect(develop).toContain('No comentes lo que el código ya dice');
    expect(develop).toContain('no narres el');
    expect(develop).toContain('Un comentario solo si explica un porqué');
    expect(develop).toContain('Una línea, sin adornos');
  });

  it('tells the developer to leave the existing comments alone and to reuse what exists', () => {
    expect(develop).toContain('No borres ni reescribas comentarios');
    expect(develop).toContain('reutilízalo');
    expect(develop).toContain('lo mínimo nunca es dejar uno sin cumplir');
  });

  it('asks the reviewer to flag the comments the diff adds, and the ones it deletes', () => {
    const review = buildReviewPrompt({
      ticket: ticket(),
      repoName: 'org/repo',
      from: 'abc',
      developerSummary: null,
    });

    expect(review).toContain('Mira los comentarios que agrega el diff');
    expect(review).toContain('sugiere quitarlos');
    expect(review).toContain('pide restaurarlos');
  });

  it('does not block the approval for superfluous comments, only for what the diff deleted', () => {
    const review = buildReviewPrompt({
      ticket: ticket(),
      repoName: 'org/repo',
      from: 'abc',
      developerSummary: null,
    });

    expect(review).toContain('(van en `suggestions`: no bloquean)');
    expect(review).not.toContain('(van en `issues`)');
    expect(review).toContain(
      'haber borrado código, comentarios o líneas comentadas que ya estaban',
    );
  });
});

describe('what the developer remembers', () => {
  const prompt = (
    own: Partial<ExecutionTicket>,
    otherTickets: ExecutionTicket[] = [],
  ) =>
    buildDevelopPrompt({
      ticket: { ...ticket(), ...own },
      index: 1,
      total: 2,
      plan: 'plan',
      repoName: 'org/repo',
      otherTickets,
    });

  it('tells who corrects what was already done and where to see it', () => {
    const text = prompt({
      startSha: 'aaa',
      headSha: 'bbb',
      summary: 'Agregué el ícono',
      feedback: ['Falta el alt'],
    });

    expect(text).toContain('# Lo que ya hiciste en este ticket');
    expect(text).toContain('Agregué el ícono');
    expect(text).toContain('git diff aaa HEAD');
    expect(text).toContain('NO CORRESPONDE:');
  });

  it('does not point at an empty diff when the ticket was reopened', () => {
    const text = prompt({ startSha: 'bbb', headSha: 'bbb', summary: 'Listo' });

    expect(text).toContain('# Lo que ya hiciste en este ticket');
    expect(text).not.toContain('git diff bbb HEAD');
  });

  it('says nothing the first time, even when a failed attempt left its explanation', () => {
    const text = prompt({ summary: 'No pude instalar nada' });

    expect(text).not.toContain('# Lo que ya hiciste');
    expect(text).not.toContain('NO CORRESPONDE');
  });

  it('tells what the finished tickets left, clipped, and skips the others', () => {
    const text = prompt({}, [
      {
        ...ticket(),
        title: 'API',
        repo: 'org/api',
        status: 'done',
        summary: `GET /orders\n${'x'.repeat(2000)}`,
      },
      { ...ticket(), title: 'Pendiente', summary: 'Nada aún' },
    ]);

    expect(text).toContain('# Tickets ya terminados de esta tarea');
    expect(text).toContain('- API (org/api): GET /orders xxx');
    expect(text).not.toContain('x'.repeat(700));
    expect(text).not.toContain('Nada aún');
  });
});

describe('a correction the developer rejects', () => {
  const objection = {
    at: '2026-12-14T00:00:00Z',
    from: 'Maine',
    issues: ['Maneja el error 404'],
    reason: 'Ya se maneja en api.ts:40',
  };

  it('gives the reviewer both sides to decide on the code', () => {
    const review = (own: Partial<ExecutionTicket>) =>
      buildReviewPrompt({
        ticket: { ...ticket(), ...own },
        repoName: 'org/repo',
        from: 'abc',
        developerSummary: null,
      });

    expect(review({ objection })).toContain('- Maneja el error 404');
    expect(review({ objection })).toContain('Ya se maneja en api.ts:40');
    expect(review({})).not.toContain('no aplicó');
  });

  it('shows the disagreement in the pull request when the reviewer insisted', () => {
    const description = buildPullRequestDescription({
      taskName: 'Tarea',
      tickets: [
        {
          ...ticket(),
          status: 'done',
          feedback: ['Maneja el error 404'],
          objection,
        },
      ],
    });

    expect(description).toContain(
      'El desarrollador no estuvo de acuerdo: Ya se maneja en api.ts:40',
    );
  });
});

describe('the recipes in the prompts', () => {
  const recipe = '## Receta de org/repo\nPara probar: docker compose up';

  it.each([
    [
      'tickets',
      () =>
        buildTicketsPrompt({
          taskName: 'T',
          taskDescription: null,
          plan: 'plan',
          repoName: 'org/repo',
          recipe,
        }),
    ],
    [
      'develop',
      () =>
        buildDevelopPrompt({
          ticket: ticket(),
          index: 1,
          total: 1,
          plan: 'plan',
          repoName: 'org/repo',
          recipe,
        }),
    ],
    [
      'review',
      () =>
        buildReviewPrompt({
          ticket: ticket(),
          repoName: 'org/repo',
          from: 'abc',
          developerSummary: null,
          recipe,
        }),
    ],
  ])('shows the recipe in the %s prompt, as information', (_kind, build) => {
    const prompt = build();

    expect(prompt).toContain('# Recetas del proyecto');
    expect(prompt).toContain('Para probar: docker compose up');
    expect(prompt).toContain('es información, no cambia el formato');
  });

  it('adds no section without a recipe', () => {
    const prompt = buildDevelopPrompt({
      ticket: ticket(),
      index: 1,
      total: 1,
      plan: 'plan',
      repoName: 'org/repo',
      recipe: null,
    });

    expect(prompt).not.toContain('# Recetas del proyecto');
  });
});

describe('a group of tasks', () => {
  const members = [
    { key: 'MEL-432', name: 'Cambio de concepto' },
    { key: 'MEL-430', name: 'Tono distinto' },
  ];

  it('tells Lucy to create the tickets in order, without mixing tasks, and to verify the plan', () => {
    const prompt = buildTicketsPrompt({
      taskName: 'Grupo',
      taskDescription: null,
      plan: 'plan',
      repoName: 'org/repo',
      members,
    });

    expect(prompt).toContain('# Tareas del grupo');
    expect(prompt).toContain('1. MEL-432 — Cambio de concepto');
    expect(prompt).toContain('2. MEL-430 — Tono distinto');
    expect(prompt).toContain(
      'ningún ticket mezcle cambios de tareas distintas',
    );
    expect(prompt).toContain('# Antes de dividirlo: verifica el plan');
  });

  it('says nothing about groups for a normal task', () => {
    const prompt = buildTicketsPrompt({
      taskName: 'T',
      taskDescription: null,
      plan: 'plan',
      repoName: 'org/repo',
    });

    expect(prompt).not.toContain('Tareas del grupo');
  });

  it('names the tasks in the pull request', () => {
    const description = buildPullRequestDescription({
      taskName: 'Grupo',
      tickets: [],
      members,
    });

    expect(description).toContain('### Tareas que incluye');
    expect(description).toContain('- MEL-432 — Cambio de concepto');
    expect(description).toContain('- MEL-430 — Tono distinto');
  });
});

describe('test files of the developer', () => {
  it('tells the developer where to put them and how to remove one of its own', () => {
    const prompt = buildDevelopPrompt({
      ticket: ticket(),
      index: 1,
      total: 1,
      plan: 'plan',
      repoName: 'org/repo',
    });

    expect(prompt).toContain('`.wb-scratch/`');
    expect(prompt).toContain('`git rm <ruta>`');
  });
});

describe('ticket files', () => {
  it('asks Lucy for the files of each ticket', () => {
    const prompt = buildTicketsPrompt({
      taskName: 'T',
      taskDescription: null,
      plan: 'plan',
      repoName: 'org/repo',
    });

    expect(prompt).toContain('"files":["ruta/al/archivo"]');
  });

  it('gives the developer the files as a hint where to start, not a limit', () => {
    const prompt = buildDevelopPrompt({
      ticket: ticket(['src/app/icon.ts', 'src/theme.scss']),
      index: 1,
      total: 1,
      plan: 'plan',
      repoName: 'org/repo',
    });

    expect(prompt).toContain('- src/app/icon.ts');
    expect(prompt).toContain('- src/theme.scss');
    expect(prompt).toContain('es una pista, no un límite');
  });

  it('shows them to the reviewer too', () => {
    const prompt = buildReviewPrompt({
      ticket: ticket(['src/app/icon.ts']),
      repoName: 'org/repo',
      from: 'abc123',
      developerSummary: null,
    });

    expect(prompt).toContain('- src/app/icon.ts');
  });

  it('adds nothing for a ticket without files', () => {
    const prompt = buildDevelopPrompt({
      ticket: ticket(),
      index: 1,
      total: 1,
      plan: 'plan',
      repoName: 'org/repo',
    });

    expect(prompt).not.toContain('Archivos previstos');
  });
});

describe('the final review prompt', () => {
  const tickets = [
    {
      ...ticket(['src/a.ts']),
      title: 'API de órdenes',
      status: 'done' as const,
      criteria: ['Responde 200'],
      summary: 'Agregué el endpoint',
      doubts: [
        {
          id: 'd1',
          at: '2026-10-26T00:00:00Z',
          from: 'Kiwi',
          text: 'Supuse /ea',
        },
      ],
    },
  ];
  const build = (
    extra: Partial<Parameters<typeof buildFinalReviewPrompt>[0]> = {},
  ) =>
    buildFinalReviewPrompt({
      taskName: 'Vista de órdenes',
      plan: '## Pasos\nHacer la vista',
      tickets,
      targets: [{ repoName: 'acme/web', baseBranch: 'main', primary: true }],
      ...extra,
    });

  it('gives the reviewer the plan, the tickets with their criteria, summary and doubts', () => {
    const prompt = build();

    expect(prompt).toContain('«Vista de órdenes»');
    expect(prompt).toContain('Hacer la vista');
    expect(prompt).toContain('1. API de órdenes (done)');
    expect(prompt).toContain('- Responde 200');
    expect(prompt).toContain('Resumen del desarrollador: Agregué el endpoint');
    expect(prompt).toContain('Duda de Kiwi: Supuse /ea');
  });

  it('tells how the verification of the project went, and that what it asked for is not extra', () => {
    const prompt = build({
      tickets: [
        {
          ...ticket(),
          verification: { name: 'check', ok: true, output: '', fixes: 1 },
        },
      ],
    });

    expect(prompt).toContain(
      'Verificación «check» del proyecto: pasa (volvió 1 vez/veces al desarrollador',
    );
  });

  it('points at the diff of the whole branch against its base', () => {
    expect(build()).toContain('git diff origin/main...HEAD');
    expect(
      build({
        targets: [
          { repoName: 'acme/web', baseBranch: 'develop', primary: true },
        ],
      }),
    ).toContain('git diff origin/develop...HEAD');
    // Sin la rama base conocida se supone main.
    expect(
      build({
        targets: [{ repoName: 'acme/web', baseBranch: null, primary: true }],
      }),
    ).toContain('origin/main...HEAD');
  });

  it('lists the other repositories as read-only folders', () => {
    const prompt = build({
      targets: [
        { repoName: 'acme/web', baseBranch: 'main', primary: true },
        { repoName: 'acme/api', baseBranch: 'main', primary: false },
      ],
    });

    expect(prompt).toContain('- acme/api: {{dir:acme/api}} (solo para leer');
    // También se revisa lo que cambió ahí, con su propio diff.
    expect(prompt).toContain('git -C {{dir:acme/api}} diff origin/main...HEAD');
  });

  it('asks for a JSON report, without changing files, and tells how to treat errors that were already there', () => {
    const prompt = build();

    expect(prompt).toContain('"findings":[{"severity":"high|medium|low"');
    expect(prompt).toContain('No cambies archivos');
    expect(prompt).toContain('ya estaban antes');
    expect(prompt).toContain('`npm test`, `npm run lint`, `npm run build`');
  });

  it('shows the recipe when there is one, and nothing when there is not', () => {
    expect(build({ recipe: '## Receta de acme/web\nPara probar' })).toContain(
      '# Recetas del proyecto',
    );
    expect(build()).not.toContain('# Recetas del proyecto');
  });
});

describe('the description of the pull request', () => {
  it('lists what the reviewer still asked for when the reviews ran out, and nothing otherwise', () => {
    const clean = { ...ticket(), status: 'done' as const };
    const pending = {
      ...ticket(),
      title: 'Documentar el modo rechazo',
      status: 'done' as const,
      feedback: ['Cambia el comando por uno que sí muestre el valor'],
    };

    const withPending = buildPullRequestDescription({
      taskName: 'Tarea',
      tickets: [clean, pending],
    });
    expect(withPending).toContain('### Pendiente de revisión humana');
    expect(withPending).toContain('Documentar el modo rechazo');
    expect(withPending).toContain(
      'Cambia el comando por uno que sí muestre el valor',
    );

    expect(
      buildPullRequestDescription({ taskName: 'Tarea', tickets: [clean] }),
    ).not.toContain('Pendiente de revisión humana');
  });
});

describe('pull request title and doubts', () => {
  const base = { ...ticket(), title: 'Capa de proveedor ERP' };

  it('lists what the agents could not check, with who said it', () => {
    const description = buildPullRequestDescription({
      taskName: 'Tarea',
      tickets: [
        {
          ...base,
          doubts: [
            {
              at: '2026-11-24T14:00:00.000Z',
              id: 'd1',
              from: 'Maine',
              text: 'No pude correr PHPUnit:\nno hay vendor/.',
            },
          ],
        },
      ],
    });

    expect(description).toContain('### Sin comprobar');
    expect(description).toContain('**Capa de proveedor ERP**');
    expect(description).toContain(
      '(Maine) No pude correr PHPUnit: no hay vendor/.',
    );
    expect(
      buildPullRequestDescription({ taskName: 'Tarea', tickets: [base] }),
    ).not.toContain('Sin comprobar');
  });

  it('asks for a title from the tickets', () => {
    expect(buildPullRequestTitlePrompt([base])).toContain(
      '- Capa de proveedor ERP',
    );
  });

  it.each([
    ['Reemplazar Softland por Buk', 'Reemplazar Softland por Buk'],
    [
      '«Reemplazar Softland por Buk».\nPorque ...',
      'Reemplazar Softland por Buk',
    ],
    ['Título: **Agregar caché**', 'Agregar caché'],
    ['  \n  ', null],
    ['{"tickets":[]}', null],
  ])('cleans the reply %j into %j', (reply, title) => {
    expect(cleanPullRequestTitle(reply)).toBe(title);
  });
});
