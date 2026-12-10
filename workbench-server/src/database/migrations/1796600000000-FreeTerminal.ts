import { MigrationInterface, QueryRunner } from 'typeorm';

const BEFORE: Record<string, string[]> = {
  'task-developer': [
    'Read',
    'Grep',
    'Glob',
    'Edit',
    'Write',
    'Bash(git status:*)',
    'Bash(git diff:*)',
    'Bash(git log:*)',
    'Bash(git show:*)',
    'Bash(git branch -r:*)',
    'Bash(git ls-tree:*)',
    'Bash(git restore:*)',
    'Bash(git checkout --:*)',
    'Bash(git rm:*)',
    'Bash(cp:*)',
    'Bash(npm install:*)',
    'Bash(npm i:*)',
    'Bash(npm ci:*)',
    'Bash(npm test:*)',
    'Bash(npm run test:*)',
    'Bash(npm run lint:*)',
    'Bash(npm run build:*)',
  ],
  'task-reviewer': [
    'Read',
    'Grep',
    'Glob',
    'Bash(git diff:*)',
    'Bash(git log:*)',
    'Bash(git show:*)',
    'Bash(git branch -r:*)',
    'Bash(git ls-tree:*)',
    'Bash(npm test:*)',
    'Bash(npm run test:*)',
    'Bash(npm run lint:*)',
    'Bash(npm run build:*)',
  ],
};

const AFTER: Record<string, string[]> = {
  'task-developer': ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'],
  'task-reviewer': ['Read', 'Grep', 'Glob', 'Bash'],
};

/**
 * El desarrollador y el revisor de las ejecuciones pasan a tener terminal libre. Se cambian todos los agentes de esos dos
 * módulos: las reglas sueltas de antes ya no son herramientas válidas para ellos.
 */
export class FreeTerminal1796600000000 implements MigrationInterface {
  name = 'FreeTerminal1796600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await this.setTools(queryRunner, AFTER);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await this.setTools(queryRunner, BEFORE);
  }

  private async setTools(
    queryRunner: QueryRunner,
    tools: Record<string, string[]>,
  ): Promise<void> {
    for (const [module, allowed] of Object.entries(tools)) {
      await queryRunner.query(
        `UPDATE "agents" SET "allowed_tools" = $1 WHERE "module" = $2`,
        [allowed, module],
      );
    }
  }
}
