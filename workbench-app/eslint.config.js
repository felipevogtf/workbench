// @ts-check
const eslint = require('@eslint/js');
const tseslint = require('typescript-eslint');
const angular = require('angular-eslint');

const stateMessage =
  'Respeta los límites entre módulos (ver workbench-app/CLAUDE.md y la lista MODULES de eslint.config.js).';

/**
 * Los módulos de negocio y a cuáles puede importar cada uno, siempre por su API pública (`@modulo/index`). Un módulo nuevo se
 * agrega aquí: sin su línea no tiene límites. No se admiten ciclos (si A importa a B, B no importa a A).
 */
const MODULES = {
  'ai-agents': [],
  credentials: [],
  projects: [],
  // La tarea le llega por inputs.
  executions: ['ai-agents'],
  'pr-review': ['ai-agents'],
  tasks: ['executions', 'projects'],
  dashboard: ['tasks'],
  kanban: ['tasks'],
  organizer: ['ai-agents', 'executions', 'projects', 'tasks'],
  proposals: ['projects', 'tasks'],
  schedules: ['projects', 'proposals'],
};

/** Salir de la carpeta del módulo con `../` esquivaría los límites de abajo: entre módulos se usan los alias. */
const relativeEscape = {
  regex: `^(\\.\\./)+(core|shared|${Object.keys(MODULES).join('|')})/`,
  message: 'Usa el alias del módulo (@core/…, @shared/…, @tasks/index), no una ruta relativa.',
};

const moduleBoundaries = Object.entries(MODULES).map(([name, allowed]) => ({
  files: [`src/app/${name}/**/*.ts`],
  ignores: ['**/*.spec.ts'],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          ...Object.keys(MODULES)
            .filter((other) => other !== name)
            .map((other) => ({
              group: allowed.includes(other)
                ? [`@${other}/*`, `!@${other}/index`]
                : [`@${other}/*`],
              message: stateMessage,
            })),
          { group: ['@core/layout/*'], message: stateMessage },
          relativeEscape,
        ],
      },
    ],
  },
}));

module.exports = tseslint.config(
  {
    files: ['**/*.ts'],
    extends: [
      eslint.configs.recommended,
      ...tseslint.configs.recommended,
      ...tseslint.configs.stylistic,
      ...angular.configs.tsRecommended,
    ],
    processor: angular.processInlineTemplates,
    rules: {
      // Los componentes de UI usan selectores de atributo sobre elementos nativos (button[app-button]).
      '@angular-eslint/component-selector': 'off',
      '@angular-eslint/directive-selector': [
        'error',
        { type: 'attribute', prefix: 'app', style: 'camelCase' },
      ],
      '@angular-eslint/prefer-on-push-component-change-detection': 'error',
      '@angular-eslint/prefer-standalone': 'error',
      '@angular-eslint/no-input-rename': 'error',
      '@typescript-eslint/consistent-type-imports': 'off',
      '@typescript-eslint/no-inferrable-types': 'off',
    },
  },
  {
    files: ['**/*.html'],
    extends: [...angular.configs.templateRecommended, ...angular.configs.templateAccessibility],
    rules: {},
  },

  // --- Límites entre módulos ---
  // shared no conoce a core ni a los módulos.
  {
    files: ['src/app/shared/**/*.ts'],
    ignores: ['**/*.spec.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@core/*', ...Object.keys(MODULES).map((name) => `@${name}/*`)],
              message: stateMessage,
            },
            relativeEscape,
          ],
        },
      ],
    },
  },
  ...moduleBoundaries,
);
