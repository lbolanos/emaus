/**
 * Fictional data for the MCP harness: one retreat the `admin` user
 * administers, a second one administered by someone else, and the
 * people/records every tool needs to be exercised against the real API.
 * Written straight into the scratch database after it has been migrated; ids
 * are returned so tests can address the rows.
 *
 * The admin is what an admin looks like in production — a plain user whose
 * only role is admin OF ONE retreat — so the whole matrix runs on
 * retreat-scoped permissions, not on a global one.
 */
import { randomUUID } from 'crypto';
import Database from 'better-sqlite3';
import { hashToken, scopesFor } from '@/services/apiTokenService';
import { harnessToken } from './harness';

export interface HarnessSeed {
	users: Record<'superadmin' | 'admin' | 'otherAdmin' | 'nobody', string>;
	/** Raw bearer tokens: `…ReadOnly` ones carry emaus:read only. */
	tokens: Record<
		'superadmin' | 'superadminReadOnly' | 'admin' | 'adminReadOnly' | 'otherAdmin' | 'nobody',
		string
	>;
	/** Administered by `admin`; `otherAdmin` has no role in it. */
	retreatId: string;
	/** Administered by `otherAdmin` only. */
	otherRetreatId: string;
	/** First day of both retreats, "AAAA-MM-DD", 60 days from now. */
	retreatStartDate: string;
	/** Walker: phone, two payments, a debt, a table and a bed. */
	anaId: string;
	/** Walker without a phone. */
	betoId: string;
	/** Walker whose participation in the retreat is cancelled. */
	carlaId: string;
	/** Server: leads Mesa 1. */
	luciaId: string;
	/** Walker in the retreat, server in the other one. */
	doraId: string;
	/** Server of the OTHER retreat only. */
	erasmoId: string;
	/** "Mesa 1": Lucía leads it, Ana sits at it. */
	tableId: string;
	/** "Mesa 2": empty. */
	emptyTableId: string;
	/** Occupied by Ana. */
	bedId: string;
	freeBedId: string;
	inventoryId: string;
	/** Has Lucía assigned. */
	responsibilityId: string;
	unassignedResponsibilityId: string;
	/** Day 1, 21:00 UTC: comes from Charla 1 (Lucía). */
	scheduleItemId: string;
	/** Day 1, 22:30 UTC: has an explicit responsable. */
	laterScheduleItemId: string;
	/** Root pre-retreat task, pending, free-text assignee. */
	taskId: string;
	/** Child task, in progress, assigned to Lucía. */
	childTaskId: string;
	teamId: string;
	/** HTML template whose variables all resolve for Ana. */
	templateId: string;
	/** Template carrying a variable this tool cannot resolve. */
	brokenTemplateId: string;
	/** Template with table variables: names only, the way the web shapes them. */
	tableTemplateId: string;
	/** Template with the table briefing roster: third-party phones and contacts. */
	rosterTemplateId: string;
	/** Values stored in sensitive columns: none may ever appear in a tool result. */
	canaries: string[];
}

function insert(db: Database.Database, table: string, row: Record<string, unknown>): void {
	const columns = Object.keys(row);
	db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(
		...columns.map((column) => row[column]),
	);
}

/** The retreats start 60 days out: nothing in the API treats them as past. */
const START_DAY = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
const addDays = (day: string, amount: number) =>
	new Date(Date.parse(`${day}T00:00:00Z`) + amount * 86_400_000).toISOString().slice(0, 10);
/** TypeORM writes datetime columns as UTC "YYYY-MM-DD HH:MM:SS.SSS". */
const at = (hour: string) => `${START_DAY} ${hour}:00.000`;

export function seedHarness(dbFile: string): HarnessSeed {
	const db = new Database(dbFile);
	const canaries: string[] = [];
	/** A unique value per sensitive column, recognizable in any output. */
	const canary = (label: string) => {
		const value = `CANARY-${label}-${randomUUID()}`;
		canaries.push(value);
		return value;
	};
	try {
		const id = () => randomUUID();
		const roleId = (name: string) =>
			(db.prepare('SELECT id FROM roles WHERE name = ?').get(name) as any).id as number;

		// --- users, roles ---------------------------------------------------------
		const mkUser = (email: string, globalRole: string) => {
			const userId = id();
			insert(db, 'users', {
				id: userId, email, displayName: email.split('@')[0], password: canary('passwordHash'),
			});
			insert(db, 'user_roles', { userId, roleId: roleId(globalRole) });
			return userId;
		};
		const users = {
			superadmin: mkUser('superadmin@harness.test', 'superadmin'),
			admin: mkUser('admin@harness.test', 'regular'),
			otherAdmin: mkUser('other.admin@harness.test', 'regular'),
			nobody: mkUser('nobody@harness.test', 'regular'),
		};

		// --- house and retreats ---------------------------------------------------
		const houseId = id();
		insert(db, 'house', {
			id: houseId, name: 'Casa Harness', address1: 'Calle Falsa 1', city: 'CDMX', state: 'CDMX',
			zipCode: '00000', country: 'Mexico', capacity: 40,
		});
		const retreatId = id();
		const otherRetreatId = id();
		for (const [retreat, parish] of [
			[retreatId, 'Parroquia Harness'],
			[otherRetreatId, 'Parroquia Ajena'],
		] as const) {
			insert(db, 'retreat', {
				id: retreat, parish, startDate: START_DAY, endDate: addDays(START_DAY, 2), houseId, cost: '700',
				retreat_type: 'hombres',
			});
		}
		for (const [userId, retreat] of [
			[users.admin, retreatId],
			[users.otherAdmin, otherRetreatId],
		] as const) {
			insert(db, 'user_retreats', { userId, retreatId: retreat, roleId: roleId('admin'), status: 'active' });
		}

		// --- participants (global ficha) and their per-retreat rows ---------------
		const participant = (firstName: string, lastName: string, extra: Record<string, unknown> = {}) => {
			const participantId = id();
			insert(db, 'participants', {
				id: participantId, firstName, lastName, birthDate: '1990-05-01', maritalStatus: 'soltero',
				street: 'Calle Falsa', houseNumber: '1', postalCode: '00000', neighborhood: 'Centro',
				city: 'CDMX', state: 'CDMX', country: 'Mexico', cellPhone: '',
				email: `${firstName.toLowerCase()}.${lastName.toLowerCase()}@harness.test`,
				occupation: 'Ingeniera', sacraments: 'bautismo', emergencyContact1Relation: 'Madre',
				retreatId, dataDeleteToken: canary('dataDeleteToken'),
				hasMedication: 1, snores: 1, medicationDetails: canary('medicationDetails'),
				dietaryRestrictionsDetails: canary('dietaryRestrictionsDetails'),
				disabilitySupport: canary('disabilitySupport'),
				emergencyContact1Name: canary('emergencyContact1Name'),
				emergencyContact1CellPhone: canary('emergencyContact1CellPhone'),
				...extra,
			});
			return participantId;
		};
		const inRetreat = (
			participantId: string,
			retreat: string,
			type: string,
			extra: Record<string, unknown> = {},
		) =>
			insert(db, 'retreat_participants', {
				id: id(), participantId, retreatId: retreat,
				roleInRetreat: type === 'walker' ? 'walker' : 'server',
				type, isCancelled: 0, checkedIn: 0,
				specialCase: 1, specialCaseNotes: canary('specialCaseNotes'),
				...extra,
			});
		const anaId = participant('Ana', 'Ruiz', { cellPhone: '5512345678', nickname: 'Anita' });
		const betoId = participant('Beto', 'Lopez');
		const carlaId = participant('Carla', 'Mendez');
		const luciaId = participant('Lucia', 'Lider', { cellPhone: '5587654321' });
		const doraId = participant('Dora', 'Dual', { cellPhone: '5511112222' });
		const erasmoId = participant('Erasmo', 'Ajeno', { cellPhone: '5533334444', retreatId: otherRetreatId });

		const tableId = id();
		const emptyTableId = id();
		insert(db, 'tables', { id: tableId, name: 'Mesa 1', retreatId, liderId: luciaId });
		insert(db, 'tables', { id: emptyTableId, name: 'Mesa 2', retreatId });
		inRetreat(anaId, retreatId, 'walker', { idOnRetreat: 1, tableId });
		inRetreat(betoId, retreatId, 'walker', { idOnRetreat: 2 });
		inRetreat(carlaId, retreatId, 'walker', { idOnRetreat: 3, isCancelled: 1 });
		inRetreat(luciaId, retreatId, 'server');
		inRetreat(doraId, retreatId, 'walker', { idOnRetreat: 4 });
		inRetreat(doraId, otherRetreatId, 'server', { isPrimaryRetreat: 0 });
		inRetreat(erasmoId, otherRetreatId, 'server');

		const bedId = id();
		const freeBedId = id();
		insert(db, 'retreat_bed', {
			id: bedId, roomNumber: '101', bedNumber: '1', type: 'normal', defaultUsage: 'caminante', retreatId,
			participantId: anaId,
		});
		insert(db, 'retreat_bed', {
			id: freeBedId, roomNumber: '101', bedNumber: '2', type: 'normal', defaultUsage: 'caminante', retreatId,
		});

		// --- payments, debt, garments ---------------------------------------------
		const payment = (participantId: string, retreat: string, amount: number, date: string, method: string) =>
			insert(db, 'payments', { id: id(), participantId, retreatId: retreat, amount, paymentDate: date, paymentMethod: method, recordedBy: users.superadmin });
		payment(anaId, retreatId, 500, '2026-11-01', 'cash');
		payment(anaId, retreatId, 200, '2026-11-20', 'transfer');
		// Belongs to the OTHER retreat: must never show up in this one's totals.
		payment(erasmoId, otherRetreatId, 999, '2026-11-02', 'cash');
		insert(db, 'participant_debts', {
			id: id(), participantId: anaId, retreatId, amount: 150, description: 'Anticipo', recordedBy: users.superadmin,
		});
		const shirtTypeId = id();
		insert(db, 'retreat_shirt_type', { id: shirtTypeId, retreatId, name: 'Playera', price: 250 });
		insert(db, 'participant_shirt_size', { id: id(), participantId: anaId, shirtTypeId, size: 'M' });

		// --- inventory, responsibilities, schedule, tasks, teams -----------------
		const item = db.prepare('SELECT id FROM inventory_item ORDER BY name LIMIT 1').get() as any;
		const inventoryId = id();
		insert(db, 'retreat_inventory', {
			id: inventoryId, retreatId, inventoryItemId: item.id, requiredQuantity: 10, currentQuantity: 4,
			isSufficient: 0, notes: 'Faltan para la cocina',
		});
		const responsibilityId = id();
		const unassignedResponsibilityId = id();
		insert(db, 'retreat_responsibilities', { id: responsibilityId, name: 'Charla 1', retreatId, participantId: luciaId });
		insert(db, 'retreat_responsibilities', { id: unassignedResponsibilityId, name: 'Charla 2', retreatId });

		const scheduleItemId = id();
		const laterScheduleItemId = id();
		insert(db, 'retreat_schedule_item', {
			id: scheduleItemId, retreatId, name: 'Bienvenida', day: 1, startTime: at('21:00'),
			endTime: at('22:00'), location: 'Salon principal', responsabilityId: responsibilityId,
		});
		insert(db, 'retreat_schedule_item', {
			id: laterScheduleItemId, retreatId, name: 'Misa', day: 1, startTime: at('22:30'),
			endTime: at('23:30'),
		});
		insert(db, 'retreat_schedule_item_responsable', {
			id: id(), scheduleItemId: laterScheduleItemId, participantId: luciaId, role: 'maestra de ceremonias',
		});

		const taskId = id();
		const childTaskId = id();
		insert(db, 'retreat_pre_retreat_task', {
			id: taskId, retreatId, name: 'Confirmar la casa', status: 'pending', responsibleText: 'Leo',
			dueDate: addDays(START_DAY, -16), notes: 'Llamar a la casa',
		});
		insert(db, 'retreat_pre_retreat_task', {
			id: childTaskId, retreatId, parentId: taskId, name: 'Pagar el anticipo', status: 'in_progress',
			responsibleParticipantId: luciaId,
		});

		const teamId = id();
		insert(db, 'service_teams', { id: teamId, name: 'Cocina', teamType: 'cocina', retreatId, leaderId: luciaId });
		insert(db, 'service_team_members', { id: id(), serviceTeamId: teamId, participantId: luciaId, role: 'cocinera' });

		// --- message templates ----------------------------------------------------
		const templateId = id();
		const brokenTemplateId = id();
		insert(db, 'message_templates', {
			id: templateId, name: 'Bienvenida HTML', type: 'GENERAL', retreatId,
			message: '<p>Hola <strong>{participant.firstName}</strong>:</p><p>Nos vemos en {retreat.parish}.</p>',
		});
		const tableTemplateId = id();
		const rosterTemplateId = id();
		insert(db, 'message_templates', {
			id: tableTemplateId, name: 'Tu mesa', type: 'GENERAL', retreatId,
			message: 'Hola {participant.firstName}, tu mesa es {table.name} y tu líder {table.liderName}.',
		});
		insert(db, 'message_templates', {
			id: rosterTemplateId, name: 'Briefing de mesa', type: 'GENERAL', retreatId,
			message: 'Equipo de la mesa:{table.walkersRoster}',
		});
		// {community.*} has no context in a retreat-scoped message: the engine
		// leaves it in place and the tool must refuse to build the link.
		insert(db, 'message_templates', {
			id: brokenTemplateId, name: 'Con variable sin contexto', type: 'GENERAL', retreatId,
			message: 'Hola {participant.firstName}, te espera {community.name}',
		});

		// --- tokens (after the users they point to) ------------------------------
		const tokens = {} as HarnessSeed['tokens'];
		const mkToken = (label: keyof HarnessSeed['tokens'], userId: string, write: boolean) => {
			const raw = harnessToken();
			insert(db, 'api_token', {
				id: id(), userId, name: label, tokenHash: hashToken(raw), tokenPrefix: raw.slice(0, 14),
				scopes: scopesFor(write),
				expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
			});
			tokens[label] = raw;
		};
		mkToken('superadmin', users.superadmin, true);
		mkToken('superadminReadOnly', users.superadmin, false);
		mkToken('admin', users.admin, true);
		mkToken('adminReadOnly', users.admin, false);
		mkToken('otherAdmin', users.otherAdmin, true);
		mkToken('nobody', users.nobody, false);

		return {
			users, tokens, retreatId, otherRetreatId, retreatStartDate: START_DAY, anaId, betoId, carlaId, luciaId, doraId, erasmoId,
			tableId, emptyTableId, bedId, freeBedId, inventoryId, responsibilityId, unassignedResponsibilityId,
			scheduleItemId, laterScheduleItemId, taskId, childTaskId, teamId, templateId, brokenTemplateId, tableTemplateId, rosterTemplateId, canaries,
		};
	} finally {
		db.close();
	}
}

/** Read helpers for asserting what a tool actually changed. */
export function readRow(dbFile: string, sql: string, ...params: unknown[]): any {
	const db = new Database(dbFile, { readonly: true });
	try {
		return db.prepare(sql).get(...params);
	} finally {
		db.close();
	}
}

/** Writes straight into the scratch database (a revocation, a role change). */
export function execRow(dbFile: string, sql: string, ...params: unknown[]): void {
	const db = new Database(dbFile);
	try {
		db.prepare(sql).run(...params);
	} finally {
		db.close();
	}
}

/**
 * A harness token stored for `user`. `days` may be negative: the row is then
 * already expired, which no screen of the app ever hands out.
 */
export function storeHarnessToken(
	dbFile: string,
	userId: string,
	options: { write: boolean; name?: string; days?: number },
): string {
	const raw = harnessToken();
	execRow(
		dbFile,
		`INSERT INTO api_token (id, userId, name, tokenHash, tokenPrefix, scopes, expiresAt)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		randomUUID(),
		userId,
		options.name ?? 'extra',
		hashToken(raw),
		raw.slice(0, 14),
		scopesFor(options.write),
		new Date(Date.now() + (options.days ?? 30) * 24 * 60 * 60 * 1000).toISOString(),
	);
	return raw;
}
