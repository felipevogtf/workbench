import { MigrationInterface, QueryRunner } from 'typeorm';

const TOOL = 'Bash(aws:*)';
const MODULES = ['task-tickets', 'task-developer', 'task-reviewer'];

/** AWS pasa a ser una casilla de cada agente: parte marcada en quien crea los tickets, desarrolla o revisa. */
export class AgentAwsTool1796800000000 implements MigrationInterface {
  name = 'AgentAwsTool1796800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "agents" SET "allowed_tools" = array_append("allowed_tools", $1)
        WHERE "module" = ANY($2) AND NOT ($1 = ANY("allowed_tools"))`,
      [TOOL, MODULES],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "agents" SET "allowed_tools" = array_remove("allowed_tools", $1) WHERE "module" = ANY($2)`,
      [TOOL, MODULES],
    );
  }
}
