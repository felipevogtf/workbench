import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Si quien trabaja tiene perfiles de AWS configurados, el aviso que se lo cuenta al agente. Darle o quitarle una cuenta es
 * editar su `~/.aws`: aquí no hay nada que configurar. Qué puede hacer con ella lo decide AWS (sus llaves son de solo lectura).
 */
export async function awsNotice(
  file: string = process.env.AWS_CONFIG_FILE ??
    join(homedir(), '.aws', 'config'),
): Promise<string> {
  const config = await readFile(file, 'utf8').catch(() => '');
  const profiles = [...config.matchAll(/^\[(?:profile\s+)?([\w.-]+)\]/gm)].map(
    (match) => match[1],
  );
  if (profiles.length === 0) return '';
  return `

## AWS
Tienes \`aws\` con acceso de solo lectura a CloudWatch (logs, métricas y alarmas). Perfiles: ${profiles.map((name) => `\`${name}\``).join(', ')}; usa siempre \`--profile\`. Úsalo si el trabajo lo pide, por ejemplo para ver los errores reales de un servidor. Son datos de producción: no copies datos personales ni secretos de los logs al código, a los commits ni a tu respuesta.`;
}
