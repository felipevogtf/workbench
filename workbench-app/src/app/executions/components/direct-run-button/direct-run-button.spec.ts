import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { ExecutionsApi } from '../../data-access/executions.api';
import { IssueExecutionsStore } from '../../data-access/issue-executions.store';
import { RunnerLauncher, RunnerReadiness } from '../../data-access/runner-launcher';
import { execution } from '../../testing/factories';
import { DirectRunButton } from './direct-run-button';

describe('DirectRunButton', () => {
  async function render(readiness: RunnerReadiness, running = false) {
    const start = vi.fn(() => of(execution('new', 'draft')));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        IssueExecutionsStore,
        {
          provide: ExecutionsApi,
          useValue: { start, listByIssue: () => of(running ? [execution('run', 'running')] : []) },
        },
      ],
    });
    vi.spyOn(TestBed.inject(RunnerLauncher), 'ensureOnline').mockResolvedValue(readiness);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await TestBed.inject(IssueExecutionsStore).load('i1');
    const fixture = TestBed.createComponent(DirectRunButton);
    await fixture.whenStable();
    const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    return { fixture, button, start, navigate };
  }

  afterEach(() => TestBed.inject(IssueExecutionsStore).stopPolling());

  it('runs the task without a plan and opens the execution', async () => {
    const { fixture, button, start, navigate } = await render('connected');

    button.click();
    await fixture.whenStable();

    expect(start).toHaveBeenCalledWith('i1', { direct: true });
    expect(navigate).toHaveBeenCalledWith(['/executions', 'new']);
  });

  it('does not start without a runner, nor with another execution of the task going on', async () => {
    const { fixture, button, start } = await render('no-runners');
    button.click();
    await fixture.whenStable();
    expect(start).not.toHaveBeenCalled();

    TestBed.inject(IssueExecutionsStore).stopPolling();
    TestBed.resetTestingModule();
    expect((await render('connected', true)).button.disabled).toBe(true);
  });
});
