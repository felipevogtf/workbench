import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Así viaja un plugin elegido en la lista de herramientas del agente: `plugin:ponytail`. */
export const PLUGIN_PREFIX = 'plugin:';

/**
 * Los plugins de Claude Code instalados en este PC: cada subcarpeta con `.claude-plugin/plugin.json`. Instalar uno es clonarlo
 * ahí; no hay nada más que configurar. Los hooks de un plugin son código que corre sin pedir permiso: solo plugins revisados.
 */
export function installedPlugins(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) =>
        existsSync(join(dir, name, '.claude-plugin', 'plugin.json')),
      )
      .sort();
  } catch {
    return [];
  }
}

/** De los plugins que pide el agente, los que este PC tiene (con su carpeta) y los que no. */
export function selectPlugins(
  tools: readonly string[],
  dir: string,
): { names: string[]; dirs: string[]; missing: string[] } {
  const installed = installedPlugins(dir);
  const wanted = tools
    .filter((tool) => tool.startsWith(PLUGIN_PREFIX))
    .map((tool) => tool.slice(PLUGIN_PREFIX.length));
  const names = wanted.filter((name) => installed.includes(name));
  return {
    names,
    dirs: names.map((name) => join(dir, name)),
    missing: wanted.filter((name) => !installed.includes(name)),
  };
}

export function pluginsRule(names: readonly string[]): string {
  return `Tienes estos plugins instalados: ${names.join(', ')}. Aplícalos en tu trabajo; sus skills se usan con la herramienta Skill.`;
}
