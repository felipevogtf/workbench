import { execFile } from 'node:child_process';
import type { ServerApi } from './api';

/**
 * Consultas a AWS que pide un agente del servidor (Gloria): el runner las corre como el usuario del agente, que tiene las
 * llaves de solo lectura. Van aparte de los trabajos, así se contestan aunque haya una ejecución en curso.
 */

const OPERATIONS =
  /^(describe-[\w-]+|get-[\w-]+|list-[\w-]+|filter-log-events|start-query|stop-query|tail)$/;
/** Opciones que leen archivos de este PC, mandan la petición a otro lado o dejan el comando corriendo para siempre. */
const DENIED = [
  '--endpoint-url',
  '--ca-bundle',
  '--no-verify-ssl',
  '--cli-input-json',
  '--cli-input-yaml',
  '--debug',
  '--follow',
];
const TIMEOUT_MS = 60_000;
const MAX_OUTPUT_CHARS = 60_000;

/** Por qué no se corre `aws …` con estos argumentos, o `null` si se puede. */
export function awsProblem(args: readonly string[]): string | null {
  const [service, operation] = args;
  if (service === 'configure' && operation === 'list-profiles')
    return args.length === 2 ? null : 'list-profiles no lleva opciones';
  if (service !== 'logs' && service !== 'cloudwatch')
    return 'solo se puede `aws logs …`, `aws cloudwatch …` y `aws configure list-profiles`';
  if (!OPERATIONS.test(operation ?? ''))
    return `«${operation ?? ''}» no es una consulta`;
  for (const arg of args) {
    // `aws` acepta una opción abreviada (`--endpoint`): se compara por el comienzo.
    const flag = arg.split('=')[0];
    if (flag.length > 2 && flag.startsWith('--'))
      if (DENIED.some((option) => option.startsWith(flag)))
        return `la opción ${flag} no está permitida`;
    if (/fileb?:\/\//i.test(arg)) return 'no se pueden leer archivos';
  }
  return null;
}

export interface CommandResult {
  code: number;
  output: string;
}

/** Corre `aws` delante de `prefix` (el comando que cambia al usuario del agente). */
export function runAws(
  prefix: readonly string[],
  args: readonly string[],
): Promise<CommandResult> {
  const problem = awsProblem(args);
  if (problem)
    return Promise.resolve({ code: 1, output: `No permitido: ${problem}.\n` });
  const [program, ...rest] = [...prefix, 'aws', ...args];
  return new Promise((done) => {
    execFile(
      program,
      rest,
      { timeout: TIMEOUT_MS, maxBuffer: 5 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const text = error ? `${stdout}${stderr || error.message}` : stdout;
        done({
          code: error ? 1 : 0,
          output:
            text.length > MAX_OUTPUT_CHARS
              ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n[... recortado: acota la consulta]\n`
              : text,
        });
      },
    );
  });
}

/** Atiende los pedidos del servidor hasta que se detenga el runner. */
export async function serveCommands(
  api: ServerApi,
  prefix: readonly string[],
  signal: AbortSignal,
  log: (line: string) => void = console.log,
): Promise<void> {
  while (!signal.aborted) {
    try {
      const command = await api.claimCommand();
      if (!command) continue;
      log(`Consulta del servidor: aws ${command.args.join(' ').slice(0, 200)}`);
      void runAws(prefix, command.args)
        .then((result) => api.finishCommand(command.id, result))
        .catch((error: Error) =>
          log(`No se pudo contestar la consulta: ${error.message}`),
        );
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  }
}
