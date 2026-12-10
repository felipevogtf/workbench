import type { RunnerConfig } from './config';
import type { JobOutcome, JobUsage, RunnerJob } from './types';

/**
 * Lo que se dicen el runner y el ejecutor del agente: una línea de JSON por mensaje, por la entrada y la salida del ejecutor.
 * Lo que el ejecutor escriba en su salida y no sea un mensaje va al registro del runner.
 */

/** Un archivo de la carpeta de secretos del runner que el entorno del trabajo necesita: `<proyecto>/<ruta>`. */
export interface SecretFile {
  path: string;
  base64: string;
}

export type ToAgent =
  | {
      t: 'init';
      /** La configuración del runner, sin token, con la carpeta de trabajo del agente. */
      config: RunnerConfig;
      /** Donde están los clones del runner, de los que clona el agente. */
      source: string;
    }
  | { t: 'job'; job: RunnerJob; secrets: SecretFile[] }
  | { t: 'cancel'; id: string }
  | { t: 'probe'; id: string };

export type FromAgent =
  | { t: 'ready' }
  | { t: 'log'; id: string; line: string }
  | {
      t: 'done';
      id: string;
      outcome: JobOutcome;
      /** Los commits nuevos de la rama, si hubo (ruta dentro de la carpeta del agente). */
      bundle?: string;
    }
  | {
      t: 'failed';
      id: string;
      error: string;
      costUsd: number | null;
      usage?: JobUsage;
    }
  | { t: 'probed'; id: string; usage: JobUsage | null };

export const MESSAGE_PREFIX = '@@wb ';

export function encode(message: ToAgent | FromAgent): string {
  return `${MESSAGE_PREFIX}${JSON.stringify(message)}\n`;
}

/** Un mensaje, o `null` si la línea es otra cosa (salida suelta del ejecutor). */
export function decode<T extends ToAgent | FromAgent>(line: string): T | null {
  if (!line.startsWith(MESSAGE_PREFIX)) return null;
  try {
    return JSON.parse(line.slice(MESSAGE_PREFIX.length)) as T;
  } catch {
    return null;
  }
}
