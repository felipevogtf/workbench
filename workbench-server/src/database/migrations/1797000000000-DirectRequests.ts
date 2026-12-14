import { MigrationInterface, QueryRunner } from 'typeorm';

/** «Directo a Lucy»: el encargo se guarda como un plan `direct` y la ejecución recuerda lo que Lucy preguntó antes de los tickets. */
export class DirectRequests1797000000000 implements MigrationInterface {
  name = 'DirectRequests1797000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "plans" ADD "kind" character varying NOT NULL DEFAULT 'planned'`,
    );
    await queryRunner.query(`ALTER TABLE "executions" ADD "intake" jsonb`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "executions" DROP COLUMN "intake"`);
    await queryRunner.query(`ALTER TABLE "plans" DROP COLUMN "kind"`);
  }
}
