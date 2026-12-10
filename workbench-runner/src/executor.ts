import type { RunnerConfig } from './config';
import { probeUsage } from './claude';
import type { Environments } from './environment';
import { runJob } from './jobs';
import type { JobOutcome, JobUsage, RunnerJob } from './types';
import type { Workspaces } from './workspace';

/** Quién hace los trabajos: el mismo runner, o un ejecutor que corre como el usuario del agente. */
export interface Executor {
  run(
    job: RunnerJob,
    options: { onLog: (line: string) => void; signal: AbortSignal },
  ): Promise<JobOutcome>;
  /** Una medida de cómo va el plan (con la sesión de Claude de quien trabaja). */
  probe(): Promise<JobUsage | null>;
  /** Baja los entornos que nadie usa hace rato. */
  sweepIdle(): Promise<void>;
  close(): Promise<void>;
}

/** Todo en el proceso del runner, como el mismo usuario. */
export class InProcessExecutor implements Executor {
  constructor(
    private readonly config: RunnerConfig,
    private readonly workspaces: Workspaces,
    private readonly environments?: Environments,
  ) {}

  run(
    job: RunnerJob,
    options: { onLog: (line: string) => void; signal: AbortSignal },
  ): Promise<JobOutcome> {
    return runJob(job, {
      config: this.config,
      workspaces: this.workspaces,
      environments: this.environments,
      onLog: options.onLog,
      signal: options.signal,
    });
  }

  probe(): Promise<JobUsage | null> {
    return probeUsage({
      bin: this.config.claudeBin,
      binArgs: this.config.claudeBinArgs,
    });
  }

  async sweepIdle(): Promise<void> {
    await this.environments?.sweepIdle().catch(() => undefined);
  }

  async close(): Promise<void> {}
}
