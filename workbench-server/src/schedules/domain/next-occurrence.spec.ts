import { assertRule, nextOccurrence, ScheduleRule } from './next-occurrence';

const rule = (extra: Partial<ScheduleRule> = {}): ScheduleRule => ({
  days: [1, 4],
  time: '03:00',
  timezone: 'America/Santiago',
  firstWeekOnly: false,
  ...extra,
});

describe('the next run of a schedule', () => {
  it('is the next chosen day at that hour of the time zone', () => {
    // Domingo 13 de diciembre de 2026, 12:00 en Santiago (UTC-3 en verano).
    const sunday = new Date('2026-12-13T15:00:00Z');

    // Lunes 14 a las 03:00 de Santiago = 06:00 UTC.
    expect(nextOccurrence(rule(), sunday)?.toISOString()).toBe(
      '2026-12-14T06:00:00.000Z',
    );
  });

  it('is never the same instant: right at the hour it jumps to the next day', () => {
    const monday3am = new Date('2026-12-14T06:00:00Z');

    // Jueves 17.
    expect(nextOccurrence(rule(), monday3am)?.toISOString()).toBe(
      '2026-12-17T06:00:00.000Z',
    );
  });

  it('counts the day of the time zone, not the one of UTC', () => {
    // Lunes 14 a las 22:00 en Santiago es martes 15 en UTC.
    const mondayNight = new Date('2026-12-15T01:00:00Z');

    expect(
      nextOccurrence(
        rule({ days: [1], time: '23:30' }),
        mondayNight,
      )?.toISOString(),
    ).toBe('2026-12-15T02:30:00.000Z');
  });

  it('follows the change of hour: in winter Santiago is UTC-4', () => {
    // Lunes 1 de junio de 2026.
    expect(
      nextOccurrence(
        rule({ days: [1] }),
        new Date('2026-05-31T12:00:00Z'),
      )?.toISOString(),
    ).toBe('2026-06-01T07:00:00.000Z');
  });

  it('can take only the first week of the month: «the first Sunday»', () => {
    const afterFirstSunday = new Date('2026-12-07T12:00:00Z');

    // El primer domingo de enero de 2027 es el 3.
    expect(
      nextOccurrence(
        rule({ days: [0], time: '09:00', firstWeekOnly: true }),
        afterFirstSunday,
      )?.toISOString(),
    ).toBe('2027-01-03T12:00:00.000Z');
  });
});

describe('a schedule rule', () => {
  it('needs a valid hour, at least one day and a known time zone', () => {
    expect(() => assertRule(rule({ time: '25:00' }))).toThrow(/HH:mm/);
    expect(() => assertRule(rule({ days: [] }))).toThrow(/day/);
    expect(() => assertRule(rule({ days: [7] }))).toThrow(/day/);
    expect(() => assertRule(rule({ timezone: 'Marte/Base' }))).toThrow(
      /time zone/,
    );
    expect(() => assertRule(rule())).not.toThrow();
  });
});
