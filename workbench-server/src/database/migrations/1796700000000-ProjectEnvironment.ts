import { MigrationInterface, QueryRunner } from 'typeorm';

/** El entorno de pruebas de cada proyecto, que antes solo vivía en la configuración del runner. */
export class ProjectEnvironment1796700000000 implements MigrationInterface {
  name = 'ProjectEnvironment1796700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "projects" ADD "environment" text`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "projects" DROP COLUMN "environment"`);
  }
}
