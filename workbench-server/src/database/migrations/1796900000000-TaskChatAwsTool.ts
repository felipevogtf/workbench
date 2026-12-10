import { MigrationInterface, QueryRunner } from 'typeorm';

const TOOL = 'Bash(aws:*)';

/** El chat de una tarea (Gloria) puede consultar CloudWatch a través del runner. */
export class TaskChatAwsTool1796900000000 implements MigrationInterface {
  name = 'TaskChatAwsTool1796900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "agents" SET "allowed_tools" = array_append("allowed_tools", $1)
        WHERE "module" = 'task-chat' AND NOT ($1 = ANY("allowed_tools"))`,
      [TOOL],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "agents" SET "allowed_tools" = array_remove("allowed_tools", $1) WHERE "module" = 'task-chat'`,
      [TOOL],
    );
  }
}
