import { DomainError } from '@core/domain/domain.error';
import { assertRule, nextOccurrence, ScheduleRule } from '../next-occurrence';

/** Lo que se puede programar: los agentes que proponen tickets. El modo auto se suma en la fase 6. */
export const SCHEDULE_TARGETS = ['auditor', 'ideas'] as const;
export type ScheduleTarget = (typeof SCHEDULE_TARGETS)[number];

const MAX_RESULT = 2_000;

export interface ScheduleProps extends ScheduleRule {
  id: string;
  target: ScheduleTarget;
  /** `organización/repo` de los proyectos sobre los que corre. */
  repos: string[];
  active: boolean;
  lastRunAt: Date | null;
  /** `null` si está pausado. */
  nextRunAt: Date | null;
  /** Qué pasó la última vez (lanzada, o por qué no). */
  lastResult: string | null;
  createdAt: Date;
}

export type ScheduleInput = ScheduleRule & {
  target: ScheduleTarget;
  repos: string[];
  active: boolean;
};

function clean(input: ScheduleInput): ScheduleInput {
  if (!SCHEDULE_TARGETS.includes(input.target)) {
    throw new DomainError(`Unknown schedule target: ${input.target}`);
  }
  const repos = [
    ...new Set(input.repos.map((repo) => repo.trim()).filter(Boolean)),
  ];
  if (repos.length === 0) throw new DomainError('Pick at least one project');
  const rule = {
    days: [...new Set(input.days)].sort((a, b) => a - b),
    time: input.time,
    timezone: input.timezone,
    firstWeekOnly: input.firstWeekOnly,
  };
  assertRule(rule);
  return { ...rule, target: input.target, repos, active: input.active };
}

/**
 * Un horario: qué agente corre, sobre qué proyectos, qué días y a qué hora. Guarda la próxima corrida para que un solo cron por
 * minuto sepa qué toca, y para que tras un apagón se haga una sola corrida atrasada, no todas.
 */
export class Schedule {
  private constructor(private props: ScheduleProps) {}

  static create(input: ScheduleInput, now: Date): Schedule {
    const data = clean(input);
    const schedule = new Schedule({
      ...data,
      id: crypto.randomUUID(),
      lastRunAt: null,
      nextRunAt: null,
      lastResult: null,
      createdAt: now,
    });
    schedule.plan(now);
    return schedule;
  }

  static reconstruct(props: ScheduleProps): Schedule {
    return new Schedule(props);
  }

  get id() {
    return this.props.id;
  }
  get target() {
    return this.props.target;
  }
  get repos() {
    return this.props.repos;
  }
  get days() {
    return this.props.days;
  }
  get time() {
    return this.props.time;
  }
  get timezone() {
    return this.props.timezone;
  }
  get firstWeekOnly() {
    return this.props.firstWeekOnly;
  }
  get active() {
    return this.props.active;
  }
  get lastRunAt() {
    return this.props.lastRunAt;
  }
  get nextRunAt() {
    return this.props.nextRunAt;
  }
  get lastResult() {
    return this.props.lastResult;
  }
  get createdAt() {
    return this.props.createdAt;
  }

  /** Cambia todo menos el historial; la próxima corrida se recalcula desde ahora. */
  update(input: ScheduleInput, now: Date): void {
    Object.assign(this.props, clean(input));
    this.plan(now);
  }

  isDue(now: Date): boolean {
    return (
      this.props.active &&
      this.props.nextRunAt !== null &&
      this.props.nextRunAt.getTime() <= now.getTime()
    );
  }

  /**
   * Le tocó y se lanza. La próxima se cuenta desde ahora: si el servidor estuvo apagado y se saltaron varias, se hace solo esta.
   */
  started(now: Date): void {
    this.props.lastRunAt = now;
    this.plan(now);
  }

  /** Se lanzó a mano: no cambia la próxima. */
  ranNow(now: Date): void {
    this.props.lastRunAt = now;
  }

  record(result: string): void {
    this.props.lastResult = result.slice(0, MAX_RESULT);
  }

  private plan(now: Date): void {
    this.props.nextRunAt = this.props.active
      ? nextOccurrence(this.props, now)
      : null;
  }
}
