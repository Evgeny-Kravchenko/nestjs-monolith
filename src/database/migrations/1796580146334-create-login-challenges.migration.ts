import { MigrationInterface, QueryRunner } from 'typeorm';

// down() loses unfinished sign-in attempts and fails if any user holds blocked, deleting, or deleted: one-way once such users exist.
export class CreateLoginChallenges1796580146334 implements MigrationInterface {
  name = 'CreateLoginChallenges1796580146334';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."users_status_enum" ADD VALUE 'blocked'`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."users_status_enum" ADD VALUE 'deleting'`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."users_status_enum" ADD VALUE 'deleted'`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."login_challenges_method_enum" AS ENUM('otp', 'magic_link')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."login_challenges_consumed_reason_enum" AS ENUM('confirmed', 'replaced', 'attempts_exhausted', 'user_inactive')`,
    );
    await queryRunner.query(
      `CREATE TABLE "login_challenges" ("id" uuid NOT NULL, "user_id" uuid NOT NULL, "method" "public"."login_challenges_method_enum" NOT NULL, "secret_hash" character(64) NOT NULL, "last_sent_at" TIMESTAMP WITH TIME ZONE NOT NULL, "attempts" smallint NOT NULL DEFAULT '0', "consumed_at" TIMESTAMP WITH TIME ZONE, "consumed_reason" "public"."login_challenges_consumed_reason_enum", "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "CHK_login_challenges_consumed" CHECK ((consumed_at IS NULL) = (consumed_reason IS NULL)), CONSTRAINT "CHK_login_challenges_attempts" CHECK (attempts BETWEEN 0 AND 5), CONSTRAINT "PK_85b9467d340eb112cb0fa7a0cde" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_login_challenges_user_id_created_at" ON "login_challenges" ("user_id", "created_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_login_challenges_user_id_unconsumed" ON "login_challenges" ("user_id") WHERE consumed_at IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "login_challenges" ADD CONSTRAINT "FK_23bb9553efaa83910672d214f65" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "login_challenges" DROP CONSTRAINT "FK_23bb9553efaa83910672d214f65"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."UQ_login_challenges_user_id_unconsumed"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_login_challenges_user_id_created_at"`,
    );
    await queryRunner.query(`DROP TABLE "login_challenges"`);
    await queryRunner.query(
      `DROP TYPE "public"."login_challenges_consumed_reason_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE "public"."login_challenges_method_enum"`,
    );
    // Postgres cannot drop enum values, so the type is rebuilt without them
    await queryRunner.query(
      `ALTER TYPE "public"."users_status_enum" RENAME TO "users_status_enum_old"`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."users_status_enum" AS ENUM('pending', 'active')`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ALTER COLUMN "status" TYPE "public"."users_status_enum" USING "status"::text::"public"."users_status_enum"`,
    );
    await queryRunner.query(`DROP TYPE "public"."users_status_enum_old"`);
  }
}
