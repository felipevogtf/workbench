// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/** Todos los módulos. Uno nuevo se agrega aquí: sin su línea no tiene límites. */
const MODULES = [
  'ai-agents',
  'auto-reply',
  'credentials',
  'executions',
  'issue-transfer',
  'kanban',
  'organizer',
  'planner',
  'pr-review',
  'projects',
  'proposals',
  'schedules',
  'tasks',
  'time-tracking',
];

/** Alias de cada módulo (tsconfig paths): @ai-agents/*, @pr-review/*, etc. */
const others = (name) => MODULES.filter((module) => module !== name);

/** Los clientes que hablan con el exterior: solo los usan los adaptadores, detrás de un puerto. */
const concreteClients = {
  group: ['@core/slack/*', '@core/git/*', '@nestjs/axios', 'axios'],
  message:
    'Un cliente concreto se usa desde un adaptador (infrastructure/adapters), detrás de un puerto.',
};

/** Una ruta relativa hacia otro módulo esquivaría las reglas de abajo, que miran los alias. */
const relativeEscape = {
  regex: `^(\\.\\./)+(core|${MODULES.join('|')})/`,
  message: 'Usa el alias del módulo (@core/…, @tasks/…), no una ruta relativa.',
};

/**
 * Fronteras entre módulos (arquitectura hexagonal):
 * - dominio y aplicación no conocen a los demás módulos ni a TypeORM;
 * - ninguno de los dos usa clientes concretos ni su propia infraestructura: hablan con puertos;
 * - controllers y relojes llaman a casos de uso, no a puertos;
 * - solo los adaptadores (gateways) y el *.module.ts hablan con otro módulo, y nunca con su infraestructura.
 */
const boundaryConfigs = MODULES.flatMap((name) => [
  {
    files: [
      `src/${name}/domain/**/*.ts`,
      `src/${name}/application/**/*.ts`,
      `src/${name}/dto/**/*.ts`,
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: others(name).map((other) => `@${other}/*`),
              message:
                'Un módulo solo habla con otro desde sus adaptadores (infrastructure/adapters).',
            },
            {
              group: ['typeorm', '@nestjs/typeorm'],
              message:
                'TypeORM pertenece a la infraestructura, no al dominio ni a la aplicación.',
            },
            {
              group: [`@${name}/infrastructure/*`],
              message:
                'El dominio y la aplicación no conocen la infraestructura: declara un puerto.',
            },
            concreteClients,
            relativeEscape,
          ],
        },
      ],
    },
  },
  {
    files: [`src/${name}/infrastructure/**/*.ts`],
    ignores: [`src/${name}/infrastructure/adapters/**`],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: others(name).map((other) => `@${other}/*`),
              message:
                'Un módulo solo habla con otro desde sus adaptadores (infrastructure/adapters).',
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      `src/${name}/infrastructure/http/**/*.ts`,
      `src/${name}/infrastructure/scheduling/**/*.ts`,
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: others(name).map((other) => `@${other}/*`),
              message:
                'Un módulo solo habla con otro desde sus adaptadores (infrastructure/adapters).',
            },
            {
              group: [`@${name}/domain/ports/*`],
              message:
                'Un controller o un reloj llama a un caso de uso, no a un puerto.',
            },
            concreteClients,
            relativeEscape,
          ],
        },
      ],
    },
  },
  {
    files: [`src/${name}/infrastructure/adapters/**/*.ts`],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: others(name).map((other) => `@${other}/infrastructure/*`),
              message:
                'Se consume la API pública del otro módulo (facade/servicios), no su infraestructura.',
            },
          ],
        },
      ],
    },
  },
]);

export default tseslint.config(
  {
    // Las migraciones las genera TypeORM sin formato de prettier.
    ignores: ['eslint.config.mjs', 'src/database/migrations/**'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  ...boundaryConfigs,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
      'prettier/prettier': ['error', { endOfLine: 'auto' }],
    },
  },
);
