import { DomainError } from '@core/domain/domain.error';

/** Cuándo corre un horario: días de la semana a una hora, en una zona horaria. */
export interface ScheduleRule {
  /** 0 = domingo … 6 = sábado. */
  days: readonly number[];
  /** `HH:mm`, 24 horas. */
  time: string;
  /** IANA, como `America/Santiago`. */
  timezone: string;
  /** Solo los días 1 a 7 del mes: «el primer domingo del mes». */
  firstWeekOnly: boolean;
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** Lo más lejos que puede estar la próxima: un día de la primera semana de un mes cae como mucho a unas 5 semanas. */
const SEARCH_DAYS = 62;
const DAY_MS = 24 * 60 * 60 * 1000;

export function assertRule(rule: ScheduleRule): void {
  if (!TIME.test(rule.time)) {
    throw new DomainError(`The time must be HH:mm, not "${rule.time}"`);
  }
  if (
    rule.days.length === 0 ||
    rule.days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
  ) {
    throw new DomainError('Pick at least one day, from 0 (Sunday) to 6');
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: rule.timezone });
  } catch {
    throw new DomainError(`Unknown time zone: ${rule.timezone}`);
  }
}

/** Año, mes, día, hora y minuto que marca un reloj de esa zona en ese instante. */
function wallClock(instant: number, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(new Date(instant));
  const value = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour: value('hour'),
    minute: value('minute'),
  };
}

/** El instante en que un reloj de esa zona marca esa fecha y hora (en un cambio de hora, el más cercano). */
function zonedToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): number {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let guess = target;
  for (let i = 0; i < 2; i++) {
    const clock = wallClock(guess, timezone);
    const shown = Date.UTC(
      clock.year,
      clock.month - 1,
      clock.day,
      clock.hour,
      clock.minute,
    );
    guess += target - shown;
  }
  return guess;
}

/** La primera vez que toca correr estrictamente después de `after`; `null` si no hay ninguna en los próximos dos meses. */
export function nextOccurrence(rule: ScheduleRule, after: Date): Date | null {
  const [hour, minute] = rule.time.split(':').map(Number);
  const today = wallClock(after.getTime(), rule.timezone);
  for (let offset = 0; offset <= SEARCH_DAYS; offset++) {
    // Una fecha del calendario (sin hora) para saber su día de la semana y del mes.
    const date = new Date(
      Date.UTC(today.year, today.month - 1, today.day) + offset * DAY_MS,
    );
    if (!rule.days.includes(date.getUTCDay())) continue;
    if (rule.firstWeekOnly && date.getUTCDate() > 7) continue;
    const at = zonedToUtc(
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
      hour,
      minute,
      rule.timezone,
    );
    if (at > after.getTime()) return new Date(at);
  }
  return null;
}
