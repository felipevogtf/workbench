import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AgentRunInput,
  AgentRunnerPort,
} from '@ai-agents/domain/ports/agent-runner.port';
import {
  AntigravityDeniedError,
  extractAntigravityAnswer,
} from './antigravity-output';
import { redact, timeoutMs } from './cli-config';
import { runCli } from './cli-process';

// En modo headless, Antigravity deniega todo lo que no esté permitido en su settings.json. Sus
// herramientas de lectura y búsqueda corren como comandos de shell, así que cada herramienta del
// agente se traduce a los comandos de solo lectura equivalentes. Lo que escribe o sale del
// directorio de trabajo se deniega (la denegación gana a cualquier permiso).
const COMMAND_RULES: Record<string, string[]> = {
  Read: [
    'command(cat)',
    'command(head)',
    'command(tail)',
    'command(wc)',
    'command(pwd)',
    'command(echo)',
    'command(sort)',
    'command(uniq)',
    'command(cut)',
    'command(file)',
    'command(stat)',
    'command(cd)',
    'command(sed)',
    'command(tr)',
    'command(diff)',
    'command(basename)',
    'command(dirname)',
    'command(tree)',
    'command(nl)',
    'command(printf)',
    'command(jq)',
    'command(readlink)',
    'command(realpath)',
    'command(test)',
  ],
  Grep: ['command(grep)', 'command(rg)'],
  Glob: ['command(ls)', 'command(find)'],
  'Bash(git diff:*)': ['command(git diff)'],
  'Bash(git log:*)': ['command(git log)'],
  'Bash(git show:*)': ['command(git show)'],
};

// Comandos de git de solo lectura que el modelo usa junto a diff/log/show (ver el estado, listar
// archivos, ramas, quién cambió una línea). Se permiten si el agente tiene alguna herramienta de git.
const GIT_READ_ONLY = [
  'command(git status)',
  'command(git ls-files)',
  'command(git ls-tree)',
  'command(git rev-parse)',
  'command(git branch)',
  'command(git blame)',
  'command(git merge-base)',
  'command(git cat-file)',
  'command(git describe)',
  'command(git shortlog)',
  'command(git grep)',
  'command(git diff-tree)',
  'command(git name-rev)',
  'command(git show-ref)',
  'command(git for-each-ref)',
  'command(git rev-list)',
  'command(git reflog)',
  'command(git range-diff)',
  'command(git whatchanged)',
];

// En modo headless, una sola herramienta no permitida (ejecutar tests, buscar en la web…) termina la
// ejecución sin respuesta. Por eso el modelo sabe de antemano qué puede hacer.
const SANDBOX_NOTICE = [
  'RESTRICCIONES DEL ENTORNO: eres de solo lectura y no hay internet.',
  'Solo puedes leer archivos y usar comandos de lectura: git diff, git log, git show, git grep, git status, git ls-files,',
  'git blame; cat, head, tail, ls, find, grep, rg, wc, sed -n.',
  'NO puedes ejecutar tests, compiladores, instaladores ni scripts (por ejemplo phpunit, composer, npm), ni escribir archivos,',
  'ni buscar en la web, leer URLs o usar el navegador. Si lo intentas, la revisión falla sin respuesta:',
  'basa tu trabajo solo en lo que puedas leer en el repositorio.',
].join('\n');

const RETRY_NOTICE =
  'IMPORTANTE: en el intento anterior usaste una herramienta no permitida y no se pudo completar. No ejecutes tests ni nada que no sea leer código y git de solo lectura; no uses la web.';
// Las reglas regex se evalúan sobre el texto del comando. Se bloquean las rutas absolutas del
// servidor (precedidas de un espacio, para no tocar rutas del repo como `src/app/`) y las carpetas
// donde guardan sus credenciales los CLI. No se bloquea `.env` a secas: aparece en código normal
// (`process.env`). Las reglas evitan `\.` (con el CLI deniega todo): se usa `[.]`.
const DENY_RULES = [
  'write_file(*)',
  'read_file(/app)',
  'read_file(/home)',
  'read_file(/root)',
  'read_file(/etc)',
  'read_file(/proc)',
  'command(rm)',
  'command(regex:curl .*)',
  'command(regex:find .*-exec.*)',
  'command(regex:find .*-delete.*)',
  'command(regex:sed .*-i.*)',
  'command(regex:sed .*--in-place.*)',
  'command(regex:.* /app.*)',
  'command(regex:.* /home.*)',
  'command(regex:.* /root.*)',
  'command(regex:.* /etc.*)',
  'command(regex:.* /proc.*)',
  'command(regex:.*[.]gemini.*)',
  'command(regex:.*[.]copilot.*)',
  'command(regex:.*[.]claude.*)',
  'command(regex:.*[.]ssh.*)',
  'command(regex:.*[.]aws.*)',
  'command(regex:.*[.]npmrc.*)',
  'command(regex:.*[.]netrc.*)',
];

interface AntigravitySettings {
  modelProvider?: string;
  permissions?: { allow?: string[]; deny?: string[]; ask?: string[] };
  [key: string]: unknown;
}

/**
 * Ejecuta Antigravity CLI en modo no interactivo (`agy -p`). Sin flag de system prompt, las
 * instrucciones del agente van delante del contexto. Los permisos y el proveedor de modelos se
 * dejan en `~/.gemini/antigravity-cli/settings.json` antes de cada ejecución. Sin `GEMINI_API_KEY`
 * se usa la sesión iniciada con `agy` en el servidor.
 */
@Injectable()
export class AntigravityCliAgentRunnerAdapter implements AgentRunnerPort {
  // Ejecuciones en paralelo editan el mismo archivo: se serializan.
  private settingsLock: Promise<void> = Promise.resolve();

  constructor(private readonly config: ConfigService) {}

  async run(input: AgentRunInput): Promise<string> {
    await this.ensureSettings(input.agent.allowedTools);

    const prompt = `${input.agent.systemPrompt}\n\n${SANDBOX_NOTICE}\n\n---\n\n${input.prompt}`;

    try {
      return await this.attempt(input, prompt);
    } catch (error) {
      if (!(error instanceof AntigravityDeniedError)) throw error;
      // Una segunda oportunidad, recordándole lo que no puede hacer.
      return this.attempt(input, `${prompt}\n\n${RETRY_NOTICE}`);
    }
  }

  private async attempt(input: AgentRunInput, prompt: string): Promise<string> {
    const stdout = await runCli({
      label: 'Antigravity CLI',
      bin: this.config.get<string>('ANTIGRAVITY_BIN') || 'agy',
      args: [
        '-p',
        prompt,
        '--model',
        input.model || input.agent.model,
        '--output-format',
        'json',
      ],
      cwd: input.workdir,
      env: this.cliEnv(),
      timeoutMs: input.timeoutMs ?? timeoutMs(this.config),
      sanitize: (text) => redact(this.config, text),
      notFoundHint: 'Install agy or set ANTIGRAVITY_BIN',
    });

    return extractAntigravityAnswer(stdout);
  }

  private cliEnv(): NodeJS.ProcessEnv {
    const env = { ...process.env };
    delete env.GITHUB_TOKEN;
    delete env.BITBUCKET_TOKEN;
    return env;
  }

  private ensureSettings(allowedTools: readonly string[]): Promise<void> {
    const next = this.settingsLock.then(() => this.writeSettings(allowedTools));
    this.settingsLock = next.catch(() => undefined);
    return next;
  }

  private async writeSettings(allowedTools: readonly string[]): Promise<void> {
    const path = join(
      this.config.get<string>('ANTIGRAVITY_HOME') || homedir(),
      '.gemini',
      'antigravity-cli',
      'settings.json',
    );

    let settings: AntigravitySettings = {};
    try {
      settings = JSON.parse(
        await readFile(path, 'utf8'),
      ) as AntigravitySettings;
    } catch {
      // Primer uso (o archivo ilegible): se parte de cero.
    }

    if (this.config.get<string>('GEMINI_API_KEY')) {
      settings.modelProvider = 'gemini';
    }

    const allow = new Set([
      // Los checkouts viven en el directorio temporal del sistema.
      `read_file(${tmpdir()})`,
      ...allowedTools.flatMap((tool) => COMMAND_RULES[tool] ?? []),
      ...(allowedTools.some((tool) => tool.startsWith('Bash(git '))
        ? GIT_READ_ONLY
        : []),
    ]);
    const permissions = settings.permissions ?? {};
    permissions.allow = [...allow];
    permissions.deny = [...DENY_RULES];
    settings.permissions = permissions;

    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(settings, null, 2));
  }
}
