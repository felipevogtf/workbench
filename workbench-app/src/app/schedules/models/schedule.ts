/** Lo que se puede programar: los agentes nube que proponen tickets. Espejo de `SCHEDULE_TARGETS` en workbench-server. */
export type ScheduleTarget = 'auditor' | 'ideas';

export interface Schedule {
  id: string;
  target: ScheduleTarget;
  /** `organización/repo` de los proyectos. */
  repos: string[];
  /** 0 = domingo … 6 = sábado. */
  days: number[];
  /** `HH:mm`. */
  time: string;
  timezone: string;
  /** Solo los días 1 a 7 del mes («el primer domingo»). */
  firstWeekOnly: boolean;
  active: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastResult: string | null;
  createdAt: string;
}

export type ScheduleInput = Pick<
  Schedule,
  'target' | 'repos' | 'days' | 'time' | 'timezone' | 'firstWeekOnly' | 'active'
>;

export const TARGET_OPTIONS: readonly { value: ScheduleTarget; label: string }[] = [
  { value: 'auditor', label: 'Auditor' },
  { value: 'ideas', label: 'Ideas' },
];

export function targetLabel(target: ScheduleTarget): string {
  return TARGET_OPTIONS.find((option) => option.value === target)?.label ?? target;
}

/** De lunes a domingo, como se lee una semana. */
export const DAY_OPTIONS: readonly { value: number; label: string; short: string }[] = [
  { value: 1, label: 'Lunes', short: 'lun' },
  { value: 2, label: 'Martes', short: 'mar' },
  { value: 3, label: 'Miércoles', short: 'mié' },
  { value: 4, label: 'Jueves', short: 'jue' },
  { value: 5, label: 'Viernes', short: 'vie' },
  { value: 6, label: 'Sábado', short: 'sáb' },
  { value: 0, label: 'Domingo', short: 'dom' },
];

/** «lun y jue a las 03:00», «el primer dom del mes a las 09:00», «todos los días a las 03:00». */
export function describeSchedule(
  schedule: Pick<Schedule, 'days' | 'time' | 'firstWeekOnly'>,
): string {
  const names = DAY_OPTIONS.filter((day) => schedule.days.includes(day.value)).map(
    (day) => day.short,
  );
  const days =
    names.length === 7
      ? 'todos los días'
      : names.length === 1
        ? names[0]
        : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
  const when = schedule.firstWeekOnly
    ? `${names.length === 7 ? 'los días 1 a 7' : `el primer ${days}`} del mes`
    : days;
  return `${when} a las ${schedule.time}`;
}
