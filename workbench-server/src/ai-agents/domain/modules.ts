/**
 * Módulos de la app que usan agentes de IA. Cada agente pertenece a uno y cada módulo tiene su
 * propio agente por defecto. Sumar un módulo es agregar un valor aquí (y su lista de herramientas).
 */
export const AGENT_MODULES = [
  'pr-review',
  'planner',
  'chat',
  'task-chat',
  'task-tickets',
  'task-developer',
  'task-reviewer',
  'task-final',
  'auto-reply',
  'auditor',
  'ideas',
] as const;

export type AgentModule = (typeof AGENT_MODULES)[number];

export const DEFAULT_MODULE: AgentModule = 'pr-review';

/** Los módulos cuyos agentes corren en el PC, donde están instalados los plugins. */
const PLUGIN_MODULES: readonly AgentModule[] = [
  'task-tickets',
  'task-developer',
  'task-reviewer',
  'task-final',
];

/** Los módulos cuyos agentes pueden tomar solo tickets de un tamaño. */
/**
 * Los módulos cuyos agentes corren en el PC del usuario con el runner (los de la ejecución de tareas: editan y prueban). Los
 * demás corren en el servidor y solo leen. Lo decide el módulo, no cada agente.
 */
export const LOCAL_MODULES: readonly AgentModule[] = [
  'task-tickets',
  'task-developer',
  'task-reviewer',
  'task-final',
];

export const LEVEL_MODULES: readonly AgentModule[] = [
  'task-developer',
  'task-reviewer',
];

/** Un plugin elegido viaja en la lista de herramientas (`plugin:ponytail`); el runner decide si lo tiene. */
export function isPluginTool(module: AgentModule, tool: string): boolean {
  return (
    PLUGIN_MODULES.includes(module) && /^plugin:[a-z0-9][\w.-]*$/i.test(tool)
  );
}

export function isAgentModule(value: string): value is AgentModule {
  return (AGENT_MODULES as readonly string[]).includes(value);
}

/**
 * Herramientas que un agente de cada módulo puede usar. Son listas cerradas y de solo lectura, porque el
 * agente lee código y textos ajenos que pueden traer instrucciones maliciosas (prompt injection). La
 * excepción son el desarrollador y el revisor de las ejecuciones, que corren aislados en el PC.
 */
export const MODULE_TOOLS: Record<AgentModule, readonly string[]> = {
  'pr-review': [
    'Read',
    'Grep',
    'Glob',
    'Bash(git diff:*)',
    'Bash(git log:*)',
    'Bash(git show:*)',
  ],
  planner: ['Read', 'Grep', 'Glob', 'Bash(git log:*)', 'Bash(git show:*)'],
  // El chat de una tarea ayuda a afinar su plan: lee el código de sus repos para verificarlo.
  // Con `Bash(aws:*)` puede consultar CloudWatch a través del runner, si está conectado.
  'task-chat': [
    'Read',
    'Grep',
    'Glob',
    'Bash(git log:*)',
    'Bash(git show:*)',
    'Bash(aws:*)',
  ],
  // Los agentes de la ejecución de tareas corren en el PC del usuario (runner), no en el servidor. El
  // runner además recorta esta lista con la suya: nunca usa más de lo que esta le permite.
  'task-tickets': [
    'Read',
    'Grep',
    'Glob',
    'Bash(git log:*)',
    'Bash(git show:*)',
    'Bash(git diff:*)',
    'Bash(git branch -r:*)',
    'Bash(git ls-tree:*)',
    // Para mirar los errores reales antes de armar los tickets; las llaves que tiene el PC son de solo lectura.
    'Bash(aws:*)',
  ],
  // Escribe código y tiene terminal libre: corre en el PC como un usuario sin llaves ni token. No hace push: lo hace el runner.
  // `Bash(aws:*)` aparte de la terminal: sin ella el agente corre sin las llaves de AWS.
  'task-developer': [
    'Read',
    'Grep',
    'Glob',
    'Edit',
    'Write',
    'Bash',
    'Bash(aws:*)',
  ],
  // Revisa con la misma terminal, sin editar (el runner descarta lo que deje).
  'task-reviewer': ['Read', 'Grep', 'Glob', 'Bash', 'Bash(aws:*)'],
  // Lee la rama completa antes de publicarla, con lo mismo que un revisor.
  'task-final': ['Read', 'Grep', 'Glob', 'Bash', 'Bash(aws:*)'],
  // Redacta respuestas en Slack con el estilo del usuario: no necesita el código ni nada del disco.
  'auto-reply': ['Read'],
  // Audita un repositorio en el servidor, sin que haya una PR: lee y compara commits, nunca escribe ni ejecuta.
  auditor: [
    'Read',
    'Grep',
    'Glob',
    'Bash(git diff:*)',
    'Bash(git log:*)',
    'Bash(git show:*)',
  ],
  // Propone mejoras y funciones nuevas leyendo el código y los documentos; solo lee.
  ideas: ['Read', 'Grep', 'Glob', 'Bash(git log:*)', 'Bash(git show:*)'],
  // El chat conversa sobre el código de una PR: puede leerlo y comparar ramas, nada más.
  chat: [
    'Read',
    'Grep',
    'Glob',
    'Bash(git diff:*)',
    'Bash(git log:*)',
    'Bash(git show:*)',
  ],
};
