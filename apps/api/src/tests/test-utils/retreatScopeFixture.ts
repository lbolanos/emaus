/**
 * Fixture for retreat-scope security suites: two retreats, the roles an
 * account can really have, and one account per situation.
 *
 *   regular      — what every self-registered account is: the global role
 *                  `regular`, no place in any retreat.
 *   adminA/adminB — the retreat role that runs things, in ONE retreat each.
 *   serverB      — a plain server of B: inside the retreat, without the
 *                  permissions that write or that open health data.
 *   superadmin   — the global bypass.
 *
 * The permissions each role gets are the ones the real roles hold for the
 * resources these suites touch (measured on a migrated database, 2026-12-24).
 */
import { randomUUID } from 'node:crypto';
import { House } from '@/entities/house.entity';
import { Retreat } from '@/entities/retreat.entity';
import { Role } from '@/entities/role.entity';
import { Permission } from '@/entities/permission.entity';
import { RolePermission } from '@/entities/rolePermission.entity';
import { UserRole } from '@/entities/userRole.entity';
import { UserRetreat } from '@/entities/userRetreat.entity';
import { Participant } from '@/entities/participant.entity';
import { RetreatParticipant } from '@/entities/retreatParticipant.entity';
import { TestDataFactory } from './testDataFactory';

const REGULAR = ['globalMessageTemplate:read', 'globalMessageTemplate:list', 'retreat:read', 'house:read'];
const SERVER = ['retreat:read', 'participant:read', 'participant:list', 'table:read'];
const ADMIN = [
	...SERVER,
	'participant:update',
	'participant:health',
	'table:update',
	'retreat:update',
	'responsability:list',
	'responsability:read',
	'responsability:create',
	'responsability:update',
	'messageTemplate:read',
	'messageTemplate:create',
	'messageTemplate:update',
	'globalMessageTemplate:read',
];

export interface RetreatScopeFixture {
	stamp: number;
	retreats: { A: string; B: string };
	users: { regular: string; adminA: string; adminB: string; serverB: string; superadmin: string };
	ds: any;
	mkParticipant: (firstName: string, retreatId: string, extra?: Record<string, unknown>) => Promise<string>;
	enrol: (participantId: string, retreatId: string, type?: string) => Promise<RetreatParticipant>;
}

export const getTestDataSource = () => (TestDataFactory as any)['testDataSource'];

export async function buildRetreatScopeFixture(options: { publicB?: boolean } = {}): Promise<RetreatScopeFixture> {
	const ds = getTestDataSource();
	const stamp = Date.now();

	const house = await ds.getRepository(House).save(
		ds.getRepository(House).create({
			id: `house-${stamp}`,
			name: 'Round 6 House',
			address1: '1 Test Street',
			city: 'Test City',
			state: 'Test State',
			zipCode: '00000',
			country: 'Test Country',
			capacity: 10,
		}),
	);
	const retreats = { A: '', B: '' };
	for (const key of ['A', 'B'] as const) {
		const created = await ds.getRepository(Retreat).save(
			ds.getRepository(Retreat).create({
				id: randomUUID(),
				parish: `Parish ${key}`,
				startDate: new Date(),
				endDate: new Date(Date.now() + 3 * 86_400_000),
				houseId: house.id,
				isPublic: key === 'B' ? !!options.publicB : false,
			}),
		);
		retreats[key] = created.id;
	}

	const permissionIds = new Map<string, number>();
	const permissionId = async (name: string) => {
		if (!permissionIds.has(name)) {
			const cut = name.indexOf(':');
			const saved = await ds
				.getRepository(Permission)
				.save(ds.getRepository(Permission).create({ resource: name.slice(0, cut), operation: name.slice(cut + 1) }));
			permissionIds.set(name, saved.id);
		}
		return permissionIds.get(name)!;
	};
	const mkRole = async (name: string, permissions: string[]) => {
		const role = await ds.getRepository(Role).save(ds.getRepository(Role).create({ name, description: 'round 6' }));
		for (const permission of permissions) {
			await ds
				.getRepository(RolePermission)
				.save(ds.getRepository(RolePermission).create({ roleId: role.id, permissionId: await permissionId(permission) }));
		}
		return role.id as number;
	};
	const regularRole = await mkRole('regular', REGULAR);
	const serverRole = await mkRole('regular_server', SERVER);
	const adminRole = await mkRole('admin', ADMIN);
	const superadminRole = await mkRole('superadmin', ADMIN);

	const users = {
		regular: `user-${stamp}-regular`,
		adminA: `user-${stamp}-admin-a`,
		adminB: `user-${stamp}-admin-b`,
		serverB: `user-${stamp}-server-b`,
		superadmin: `user-${stamp}-super`,
	};
	for (const id of Object.values(users)) {
		await ds.query(
			`INSERT INTO users (id, email, displayName, password, createdAt, updatedAt)
			 VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))`,
			[id, `${id}@example.com`, 'Round 6 Fixture', 'not-a-real-hash'],
		);
		// Every account carries the default role, as after a real sign-up.
		await ds.getRepository(UserRole).save(ds.getRepository(UserRole).create({ userId: id, roleId: regularRole }));
	}
	const retreatRole = (userId: string, retreatId: string, roleId: number) =>
		ds.getRepository(UserRetreat).save(ds.getRepository(UserRetreat).create({ userId, retreatId, roleId, status: 'active' }));
	await retreatRole(users.adminA, retreats.A, adminRole);
	await retreatRole(users.adminB, retreats.B, adminRole);
	await retreatRole(users.serverB, retreats.B, serverRole);
	await ds
		.getRepository(UserRole)
		.save(ds.getRepository(UserRole).create({ userId: users.superadmin, roleId: superadminRole }));

	const enrol = (participantId: string, retreatId: string, type = 'walker') =>
		ds.getRepository(RetreatParticipant).save(
			ds.getRepository(RetreatParticipant).create({
				id: randomUUID(),
				participantId,
				retreatId,
				roleInRetreat: type === 'walker' ? 'walker' : 'server',
				type,
			}),
		);
	const mkParticipant = async (firstName: string, retreatId: string, extra: Record<string, unknown> = {}) => {
		const participant = await ds.getRepository(Participant).save(
			ds.getRepository(Participant).create({
				id: randomUUID(),
				firstName,
				lastName: 'Round6',
				birthDate: new Date('1990-05-10'),
				maritalStatus: 'single',
				street: 'Calle 1',
				houseNumber: '1',
				postalCode: '00000',
				neighborhood: 'Colonia',
				city: 'Ciudad',
				state: 'Estado',
				country: 'México',
				cellPhone: '5512345678',
				email: `${firstName.toLowerCase()}-${stamp}@example.com`,
				occupation: 'Oficio',
				snores: false,
				hasMedication: true,
				medicationDetails: 'round6-medication-marker',
				hasDietaryRestrictions: false,
				sacraments: [],
				emergencyContact1Name: 'round6-emergency-marker',
				emergencyContact1Relation: 'Familia',
				emergencyContact1CellPhone: '5587654321',
				type: 'walker',
				retreatId: retreatId as any,
				...extra,
			}),
		);
		await enrol(participant.id, retreatId, (extra.type as string) ?? 'walker');
		return participant.id as string;
	};

	return { stamp, retreats, users, ds, mkParticipant, enrol };
}
