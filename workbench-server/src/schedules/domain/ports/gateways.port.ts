import { ScheduleTarget } from '../entities/schedule.entity';

/** Lanza la corrida de un agente sobre un proyecto y responde enseguida. Falla si no se pudo (otra en marcha, sin proyecto…). */
export interface RunsGatewayPort {
  launch(target: ScheduleTarget, repo: string): Promise<void>;
}

export const RUNS_GATEWAY_PORT = Symbol('SCHEDULES_RUNS_GATEWAY_PORT');
