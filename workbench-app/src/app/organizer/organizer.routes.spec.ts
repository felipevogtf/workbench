import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { OrganizerStore } from './data-access/organizer.store';
import { ORGANIZER_ROUTES } from './organizer.routes';

@Component({ template: '' })
class Blank {}

describe('organizer routes', () => {
  let openForTask: ReturnType<typeof vi.fn>;

  /** La guarda de verdad; las pantallas no importan aquí. */
  async function setup(sessionId: string | null): Promise<RouterTestingHarness> {
    openForTask = vi.fn(() => Promise.resolve(sessionId));
    const guarded = ORGANIZER_ROUTES.filter((route) => route.path === 'task/:issueId');
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'tasks', component: Blank },
          {
            path: 'organizer',
            children: [
              ...guarded,
              { path: '', component: Blank },
              { path: ':id', component: Blank },
            ],
          },
        ]),
        { provide: OrganizerStore, useValue: { openForTask } },
      ],
    });
    return RouterTestingHarness.create();
  }

  it('goes from a task to its conversation', async () => {
    const harness = await setup('s1');

    await harness.navigateByUrl('/organizer/task/i1');

    expect(openForTask).toHaveBeenCalledWith('i1');
    expect(TestBed.inject(Router).url).toBe('/organizer/s1');
  });

  it('stays where it was when the conversation cannot be opened', async () => {
    await setup(null);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/tasks');

    await router.navigateByUrl('/organizer/task/i1');

    expect(router.url).toBe('/tasks');
  });

  it('goes to the organizer when the address was opened directly and it fails', async () => {
    await setup(null);
    const router = TestBed.inject(Router);

    await router.navigateByUrl('/organizer/task/i1');

    expect(router.url).toBe('/organizer');
  });
});
