import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ProjectsApi } from '@projects/index';
import { ProposalsApi } from '@proposals/data-access/proposals.api';
import { SchedulesApi } from '../../data-access/schedules.api';
import { Schedule, ScheduleInput } from '../../models/schedule';
import { SchedulesPage } from './schedules-page';

function schedule(extra: Partial<Schedule> = {}): Schedule {
  return {
    id: 's-1',
    target: 'auditor',
    repos: ['acme/web'],
    days: [1, 4],
    time: '03:00',
    timezone: 'America/Santiago',
    firstWeekOnly: false,
    active: true,
    lastRunAt: null,
    nextRunAt: '2026-12-21T06:00:00Z',
    lastResult: null,
    createdAt: '2026-12-10T12:00:00Z',
    ...extra,
  };
}

describe('SchedulesPage', () => {
  type Mock = ReturnType<typeof vi.fn>;
  let api: {
    list: Mock;
    settings: Mock;
    setPaused: Mock;
    create: Mock;
    update: Mock;
    run: Mock;
    remove: Mock;
  };

  async function render(schedules: Schedule[], paused = false) {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
    api = {
      list: vi.fn(() => of(schedules)),
      settings: vi.fn(() => of({ paused })),
      setPaused: vi.fn((value: boolean) => of({ paused: value })),
      create: vi.fn((input: ScheduleInput) => of(schedule({ ...input, id: 's-new' }))),
      update: vi.fn((id: string, input: ScheduleInput) => of(schedule({ ...input, id }))),
      run: vi.fn((id: string) =>
        of(schedule({ id, lastRunAt: '2026-12-14T12:00:00Z', lastResult: 'acme/web: lanzada' })),
      ),
      remove: vi.fn(() => of(undefined)),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: SchedulesApi, useValue: api },
        {
          provide: ProposalsApi,
          useValue: {
            audits: () =>
              of([
                {
                  id: 'r',
                  repo: 'acme/web',
                  agent: 'auditor',
                  trigger: 'schedule',
                  status: 'done',
                  area: 'src/a',
                  fromCommit: null,
                  commit: 'c',
                  found: 0,
                  kept: 0,
                  created: 0,
                  costUsd: 1.5,
                  agentName: 'Auditor',
                  error: null,
                  startedAt: '2026-12-14T06:00:00Z',
                  finishedAt: '2026-12-14T06:02:00Z',
                },
              ]),
          },
        },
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
      ],
    });
    const fixture = TestBed.createComponent(SchedulesPage);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  async function settle(fixture: Awaited<ReturnType<typeof render>>) {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const button = (element: Element, text: string) =>
    [...element.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!;

  it('shows each schedule: agent, when, projects and its last result', async () => {
    const element: HTMLElement = (
      await render([
        schedule({ lastRunAt: '2026-12-14T06:00:00Z', lastResult: 'acme/web: lanzada' }),
      ])
    ).nativeElement;
    const card = element.querySelector('.schedule')!.textContent!.replace(/\s+/g, ' ');

    expect(card).toContain('Auditor');
    expect(card).toContain('Activo');
    expect(card).toContain('lun y jue a las 03:00');
    expect(card).toContain('Web');
    expect(card).toContain('acme/web: lanzada');
  });

  it('shows the history with what each run cost', async () => {
    const element: HTMLElement = (await render([])).nativeElement;

    expect(element.querySelector('.history')?.textContent).toContain('US$1,50');
    expect(element.textContent).toContain('Todavía no hay horarios');
  });

  it('creates a schedule with the chosen projects and days', async () => {
    const fixture = await render([]);
    const element: HTMLElement = fixture.nativeElement;

    button(element, 'Nuevo horario').click();
    await settle(fixture);
    // Con un solo proyecto con enlace ya viene elegido; los días parten en lunes y jueves.
    button(element, 'Guardar').click();
    await settle(fixture);

    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'auditor',
        repos: ['acme/web'],
        days: [1, 4],
        time: '03:00',
        firstWeekOnly: false,
        active: true,
      }),
    );
    expect(element.querySelectorAll('.schedule')).toHaveLength(1);
  });

  it('keeps the dialog open with the error when saving fails', async () => {
    const fixture = await render([]);
    const element: HTMLElement = fixture.nativeElement;
    api.create.mockReturnValueOnce(throwError(() => new Error('Unknown time zone')));

    button(element, 'Nuevo horario').click();
    await settle(fixture);
    button(element, 'Guardar').click();
    await settle(fixture);

    expect(element.querySelector('app-dialog')?.textContent).toContain('Unknown time zone');
  });

  it('runs one now and pauses or resumes everything', async () => {
    const fixture = await render([schedule()]);
    const element: HTMLElement = fixture.nativeElement;

    button(element, 'Ejecutar ahora').click();
    await settle(fixture);
    expect(api.run).toHaveBeenCalledWith('s-1');
    expect(element.textContent).toContain('acme/web: lanzada');

    button(element, 'Pausar todo').click();
    await settle(fixture);
    expect(api.setPaused).toHaveBeenCalledWith(true);
    expect(element.textContent).toContain('Todo está pausado');
    expect(element.textContent).toContain('En pausa general');

    button(element, 'Reanudar').click();
    await settle(fixture);
    expect(api.setPaused).toHaveBeenLastCalledWith(false);
  });

  it('pauses a single schedule keeping the rest of it', async () => {
    const fixture = await render([schedule()]);

    button(fixture.nativeElement, 'Pausar').click();
    await settle(fixture);

    expect(api.update).toHaveBeenCalledWith(
      's-1',
      expect.objectContaining({ active: false, days: [1, 4] }),
    );
  });
});
