import { ScheduleInput } from '@schedules/domain/entities/schedule.entity';
import { SchedulesService } from './schedules.service';
import { FakeRuns, InMemorySchedules, InMemorySettings } from './testing/fakes';

const input = (extra: Partial<ScheduleInput> = {}): ScheduleInput => ({
  target: 'auditor',
  repos: ['acme/web'],
  days: [1, 4],
  time: '03:00',
  timezone: 'America/Santiago',
  firstWeekOnly: false,
  active: true,
  ...extra,
});

// Domingo 13 de diciembre de 2026, mediodía en Santiago.
const SUNDAY = new Date('2026-12-13T15:00:00Z');
const MONDAY_3AM = new Date('2026-12-14T06:00:00Z');
const minutes = (date: Date, count: number) =>
  new Date(date.getTime() + count * 60_000);

describe('SchedulesService', () => {
  let schedules: InMemorySchedules;
  let settings: InMemorySettings;
  let runs: FakeRuns;
  let service: SchedulesService;

  beforeEach(() => {
    schedules = new InMemorySchedules();
    settings = new InMemorySettings();
    runs = new FakeRuns();
    service = new SchedulesService(schedules, settings, runs);
  });

  it('knows its next run when it is created, and none while inactive', async () => {
    const active = await service.create(input(), SUNDAY);
    const inactive = await service.create(input({ active: false }), SUNDAY);

    expect(active.nextRunAt).toEqual(MONDAY_3AM);
    expect(inactive.nextRunAt).toBeNull();
  });

  it('launches what is due, once, on every project, and plans the next one', async () => {
    const schedule = await service.create(
      input({ repos: ['acme/web', 'acme/api'] }),
      SUNDAY,
    );

    expect(await service.tick(minutes(MONDAY_3AM, -1))).toBe(0);
    expect(await service.tick(MONDAY_3AM)).toBe(1);
    expect(await service.tick(minutes(MONDAY_3AM, 1))).toBe(0);

    expect(runs.launched).toEqual([
      { target: 'auditor', repo: 'acme/web' },
      { target: 'auditor', repo: 'acme/api' },
    ]);
    expect(schedule.lastRunAt).toEqual(MONDAY_3AM);
    expect(schedule.nextRunAt).toEqual(new Date('2026-12-17T06:00:00Z'));
    expect(schedule.lastResult).toBe('acme/web: lanzada\nacme/api: lanzada');
  });

  it('after the server was off, runs only once and not every missed run', async () => {
    const schedule = await service.create(input(), SUNDAY);
    // Apagado hasta el viernes 18: se perdieron el lunes y el jueves.
    const friday = new Date('2026-12-18T15:00:00Z');

    await service.tick(friday);
    await service.tick(minutes(friday, 1));

    expect(runs.launched).toHaveLength(1);
    expect(schedule.nextRunAt).toEqual(new Date('2026-12-21T06:00:00Z'));
  });

  it('records why a project could not run, and still runs the others', async () => {
    const schedule = await service.create(
      input({ repos: ['acme/web', 'acme/api'] }),
      SUNDAY,
    );
    runs.failing.set('acme/web', 'A run is already going');

    await service.tick(MONDAY_3AM);

    expect(runs.launched).toEqual([{ target: 'auditor', repo: 'acme/api' }]);
    expect(schedule.lastResult).toBe(
      'acme/web: A run is already going\nacme/api: lanzada',
    );
    // Se marcó antes de lanzar: un fallo no la deja lista para repetirse.
    expect(schedule.nextRunAt).toEqual(new Date('2026-12-17T06:00:00Z'));
  });

  it('launches nothing while everything is paused, and catches up once when resumed', async () => {
    await service.create(input(), SUNDAY);
    await service.setPaused(true);

    expect(await service.tick(MONDAY_3AM)).toBe(0);
    expect(await service.isPaused()).toBe(true);

    await service.setPaused(false);
    expect(await service.tick(minutes(MONDAY_3AM, 5))).toBe(1);
  });

  it('runs now even when paused, without moving the next run', async () => {
    const schedule = await service.create(input({ target: 'ideas' }), SUNDAY);
    await service.setPaused(true);

    await service.runNow(schedule.id, SUNDAY);

    expect(runs.launched).toEqual([{ target: 'ideas', repo: 'acme/web' }]);
    expect(schedule.lastRunAt).toEqual(SUNDAY);
    expect(schedule.nextRunAt).toEqual(MONDAY_3AM);
  });

  it('recalculates the next run when edited or deactivated', async () => {
    const schedule = await service.create(input(), SUNDAY);

    await service.update(schedule.id, input({ days: [4] }), SUNDAY);
    expect(schedule.nextRunAt).toEqual(new Date('2026-12-17T06:00:00Z'));

    await service.update(schedule.id, input({ active: false }), SUNDAY);
    expect(schedule.nextRunAt).toBeNull();
    expect(await service.tick(new Date('2026-12-17T06:00:00Z'))).toBe(0);
  });

  it('rejects a schedule without projects, and an unknown one', async () => {
    await expect(
      service.create(input({ repos: [' '] }), SUNDAY),
    ).rejects.toThrow(/project/);
    await expect(service.runNow('nope')).rejects.toMatchObject({
      kind: 'not-found',
    });
    await expect(service.remove('nope')).rejects.toMatchObject({
      kind: 'not-found',
    });
  });
});
