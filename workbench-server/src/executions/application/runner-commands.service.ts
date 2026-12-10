import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { RunnersService } from './runners.service';

export interface RunnerCommand {
  id: string;
  /** Los argumentos de `aws`. Qué se permite lo decide el runner. */
  args: string[];
}

export interface RunnerCommandResult {
  code: number;
  output: string;
}

const ANSWER_MS = 90_000;
const CLAIM_WAIT_MS = 25_000;
const CLAIM_POLL_MS = 300;

/**
 * Consultas que un agente del servidor le pide al PC del usuario. Viven en memoria: quien pregunta está esperando, así que
 * si el servidor se reinicia no queda nada que retomar.
 */
@Injectable()
export class RunnerCommandsService {
  private pending: RunnerCommand[] = [];
  private readonly waiting = new Map<
    string,
    (result: RunnerCommandResult) => void
  >();

  constructor(private readonly runners: RunnersService) {}

  async run(
    args: string[],
    answerMs = ANSWER_MS,
  ): Promise<RunnerCommandResult> {
    if (!(await this.runners.anyOnline()))
      return {
        code: 1,
        output:
          'El runner (el PC del usuario) no está conectado: ahora no se puede consultar AWS.\n',
      };
    const id = randomUUID();
    return new Promise((resolve) => {
      const done = (result: RunnerCommandResult) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        this.pending = this.pending.filter((command) => command.id !== id);
        resolve(result);
      };
      const timer = setTimeout(
        () => done({ code: 1, output: 'El runner no contestó a tiempo.\n' }),
        answerMs,
      );
      this.waiting.set(id, done);
      this.pending.push({ id, args });
    });
  }

  /** El runner espera la siguiente consulta; `null` si no llegó ninguna. */
  async claim(waitMs = CLAIM_WAIT_MS): Promise<RunnerCommand | null> {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const command = this.pending.shift();
      if (command) return command;
      if (Date.now() >= deadline) return null;
      await new Promise((resolve) => setTimeout(resolve, CLAIM_POLL_MS));
    }
  }

  complete(id: string, result: RunnerCommandResult): void {
    this.waiting.get(id)?.(result);
  }
}
