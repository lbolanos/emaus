import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `regular` is the role every self-registered account gets. It held
 * `house:create`, so anyone with an account could add houses to the catalogue
 * all retreats share. Creating a house stays with the roles that run retreats
 * (superadmin, region_admin, admin). Reading houses is untouched.
 *
 * Data only, idempotent: a DELETE that matches nothing the second time.
 */
export class RemoveHouseCreateFromRegularRole20261224120000 implements MigrationInterface {
	name = 'RemoveHouseCreateFromRegularRole20261224120000';
	timestamp = '20261224120000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`DELETE FROM "role_permissions"
			 WHERE "roleId" IN (SELECT id FROM "roles" WHERE "name" = 'regular')
			   AND "permissionId" IN (
			     SELECT id FROM "permissions" WHERE "resource" = 'house' AND "operation" = 'create'
			   )`,
		);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`INSERT INTO "role_permissions" ("roleId", "permissionId")
			 SELECT r.id, p.id FROM "roles" r, "permissions" p
			 WHERE r."name" = 'regular' AND p."resource" = 'house' AND p."operation" = 'create'
			   AND NOT EXISTS (
			     SELECT 1 FROM "role_permissions" rp WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
			   )`,
		);
	}
}
