import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ProjectsApi } from '@projects/index';
import { TaskProjectsStore } from '@tasks/index';
import { ProposalsApi } from '../../data-access/proposals.api';
import { AuditRun, Proposal } from '../../models/proposal';
import { ProposalsPage } from './proposals-page';

function proposal(id: string, extra: Partial<Proposal> = {}): Proposal {
  return {
    id,
    runId: 'run-1',
    source: 'auditor',
    agentName: 'Auditor',
    repo: 'acme/web',
    kind: 'bug',
    severity: 'medium',
    effort: 'small',
    title: `Hallazgo ${id}`,
    description: 'Se pierde el pedido',
    file: 'src/orders.ts',
    line: 12,
    commit: 'abc',
    evidence: 'save() sin await',
    verify: 'Una prueba',
    status: 'proposed',
    discardReason: null,
    issueId: null,
    createdAt: '2026-12-10T12:00:00Z',
    decidedAt: null,
    ...extra,
  };
}

function run(extra: Partial<AuditRun> = {}): AuditRun {
  return {
    id: 'run-1',
    repo: 'acme/web',
    agent: 'auditor',
    trigger: 'manual',
    status: 'done',
    area: 'src/orders',
    fromCommit: null,
    commit: 'abc',
    found: 4,
    kept: 2,
    created: 2,
    costUsd: 0.42,
    agentName: 'Auditor',
    error: null,
    startedAt: '2026-12-10T12:00:00Z',
    finishedAt: '2026-12-10T12:10:00Z',
    ...extra,
  };
}

describe('ProposalsPage', () => {
  let api: {
    list: ReturnType<typeof vi.fn>;
    accept: ReturnType<typeof vi.fn>;
    discard: ReturnType<typeof vi.fn>;
    audits: ReturnType<typeof vi.fn>;
    audit: ReturnType<typeof vi.fn>;
  };

  async function render(proposals: Proposal[], audits: AuditRun[] = []) {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
    api = {
      list: vi.fn(() => of(proposals)),
      accept: vi.fn((id: string) =>
        of({ ...proposals.find((p) => p.id === id)!, status: 'accepted', issueId: 'i-1' }),
      ),
      discard: vi.fn((id: string, reason: string) =>
        of({ ...proposals.find((p) => p.id === id)!, status: 'discarded', discardReason: reason }),
      ),
      audits: vi.fn(() => of(audits)),
      audit: vi.fn((repo: string, agent: 'auditor' | 'ideas') =>
        of(run({ id: `run-${agent}`, repo, agent, status: 'running' })),
      ),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: ProposalsApi, useValue: api },
        {
          provide: ProjectsApi,
          useValue: {
            list: () =>
              of([
                { repo: 'acme/web', name: 'Web', repoUrl: 'https://github.com/acme/web' },
                { repo: 'acme/local', name: 'Sin enlace', repoUrl: null },
              ]),
          },
        },
        {
          provide: TaskProjectsStore,
          useValue: {
            projects: signal([{ id: 'tp-1', name: 'Workbench' }]),
            load: () => Promise.resolve(),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(ProposalsPage);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  async function settle(fixture: Awaited<ReturnType<typeof render>>) {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const titles = (element: HTMLElement) =>
    [...element.querySelectorAll('.proposal__title')].map((title) => title.textContent?.trim());

  const button = (element: Element, text: string) =>
    [...element.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!;

  it('lists the pending ones, the most serious first, with where and the evidence', async () => {
    const element: HTMLElement = (
      await render([
        proposal('a', { severity: 'low' }),
        proposal('b', { severity: 'high' }),
        proposal('c', { status: 'accepted' }),
      ])
    ).nativeElement;

    expect(titles(element)).toEqual(['Hallazgo b', 'Hallazgo a']);
    expect(element.textContent).toContain('Pendientes (2)');
    expect(element.textContent).toContain('Aceptadas (1)');
    expect(element.querySelector('.proposal__where')?.textContent).toContain('src/orders.ts:12');
    expect(element.querySelector('.proposal__evidence')?.textContent).toContain('save() sin await');
  });

  it('shows the decided ones in their tab, discarded with their reason', async () => {
    const fixture = await render([
      proposal('a'),
      proposal('d', { status: 'discarded', discardReason: 'Es intencional' }),
    ]);
    const element: HTMLElement = fixture.nativeElement;

    button(element, 'Descartadas (1)').click();
    await settle(fixture);

    expect(titles(element)).toEqual(['Hallazgo d']);
    expect(element.textContent).toContain('Descartada: Es intencional');
    expect(button(element, 'Aceptar')).toBeUndefined();
  });

  it('accepts into the chosen task project', async () => {
    const fixture = await render([proposal('a')]);
    const element: HTMLElement = fixture.nativeElement;

    button(element, 'Aceptar').click();
    await settle(fixture);
    // Con un solo proyecto de tareas, ya viene elegido.
    button(element, 'Crear la tarea').click();
    await settle(fixture);

    expect(api.accept).toHaveBeenCalledWith('a', 'tp-1');
    expect(titles(element)).toEqual([]);
    expect(element.textContent).toContain('Aceptadas (1)');
  });

  it('does not discard without a reason, and keeps the dialog open when it fails', async () => {
    const fixture = await render([proposal('a')]);
    const element: HTMLElement = fixture.nativeElement;

    button(element, 'Descartar').click();
    await settle(fixture);
    const dialog = element.querySelectorAll('app-dialog')[1];
    button(dialog, 'Descartar').click();
    await settle(fixture);
    expect(api.discard).not.toHaveBeenCalled();

    api.discard.mockReturnValueOnce(throwError(() => new Error('Sin conexión')));
    const textarea = dialog.querySelector('textarea')!;
    textarea.value = 'Ya se maneja en el filtro';
    textarea.dispatchEvent(new Event('input'));
    button(dialog, 'Descartar').click();
    await settle(fixture);
    expect(dialog.textContent).toContain('Sin conexión');

    button(dialog, 'Descartar').click();
    await settle(fixture);
    expect(api.discard).toHaveBeenLastCalledWith('a', 'Ya se maneja en el filtro');
    expect(element.textContent).toContain('Descartadas (1)');
  });

  it('audits only projects with a repository link, and shows the recent audits', async () => {
    const fixture = await render(
      [],
      [
        run(),
        run({ id: 'run-0', status: 'failed', error: 'sin cuota', area: null }),
        run({ id: 'run-x', found: 1, kept: 1, created: 1 }),
      ],
    );
    const element: HTMLElement = fixture.nativeElement;
    const select = element.querySelector<HTMLSelectElement>('#audit-repo')!;

    expect([...select.options].map((option) => option.value)).toEqual(['', 'acme/web']);
    expect(element.textContent).toContain(
      '4 hallazgos, 2 resistieron la revisión, 2 propuestas nuevas.',
    );
    expect(element.textContent).toContain('sin cuota');
    expect(element.textContent).toContain('1 hallazgo, 1 resistió la revisión, 1 propuesta nueva.');
    expect(button(element, 'Auditar').disabled).toBe(true);

    select.value = 'acme/web';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    button(element, 'Auditar').click();
    await settle(fixture);

    expect(api.audit).toHaveBeenCalledWith('acme/web', 'auditor');
    expect(element.textContent).toContain('Auditando…');
    // Mientras corre, no se lanza otra del mismo agente en el mismo proyecto; la de ideas, sí.
    expect(button(element, 'Auditar').disabled).toBe(true);
    expect(button(element, 'Pedir ideas').disabled).toBe(false);

    button(element, 'Pedir ideas').click();
    await settle(fixture);

    expect(api.audit).toHaveBeenLastCalledWith('acme/web', 'ideas');
    expect(element.textContent).toContain('Pensando ideas…');
  });

  it('shows who ran each one, how long it took and what it cost', async () => {
    const element: HTMLElement = (
      await render(
        [],
        [
          run({
            agent: 'ideas',
            trigger: 'schedule',
            found: 3,
            created: 2,
            startedAt: '2026-12-10T12:00:00Z',
            finishedAt: '2026-12-10T12:04:00Z',
          }),
        ],
      )
    ).nativeElement;
    const text = element.querySelector('.run')?.textContent?.replace(/\s+/g, ' ');

    expect(text).toContain('Ideas');
    expect(text).toContain('3 ideas, 2 nuevas.');
    expect(text).toContain('Programada');
    expect(text).toContain('4 min');
    expect(text).toContain('US$0,42');
  });

  it('labels an idea by its problem, not by evidence', async () => {
    const element: HTMLElement = (
      await render([proposal('i', { source: 'ideas', kind: 'feature' })])
    ).nativeElement;

    expect(element.querySelector('.proposal__chips')?.textContent).toContain('Ideas');
    expect(element.querySelector('summary')?.textContent).toContain('Problema y cómo medirla');
  });
});
