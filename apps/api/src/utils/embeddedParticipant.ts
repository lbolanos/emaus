import { In } from 'typeorm';
import { SENSITIVE_HEALTH_FIELDS } from '@repo/types';
import { AppDataSource } from '../data-source';
import { RetreatParticipant } from '../entities/retreatParticipant.entity';
import { authorizationService } from '../middleware/authorization';

/**
 * A participant embedded in another resource of a retreat (the person assigned
 * to a responsibility, the leader or a member of a service team) used to travel
 * as the whole ficha: every column, health and emergency contacts included,
 * whoever asked and wherever the person came from (round 6, 2026-12-24).
 *
 * Two rules, decided per retreat:
 *
 *  - someone who does NOT attend that retreat (a speaker brought from another
 *    one — that reuse is by design) travels as what the speaker search already
 *    shows: name and how to reach them;
 *  - someone who attends it travels whole, minus the health regime unless the
 *    caller holds `participant:health` in that retreat.
 */
const OUTSIDER_FIELDS = ['id', 'firstName', 'lastName', 'nickname', 'cellPhone', 'email'] as const;

type Shaper = <T>(participant: T) => T;

const plain = (value: any): Record<string, any> =>
	typeof value?.toJSON === 'function' ? value.toJSON() : { ...value };

/**
 * Builds the shaper for one retreat and one caller. `participants` are the
 * embedded fichas about to be sent (null/undefined entries are ignored): their
 * attendance is resolved in a single query.
 */
export async function embeddedParticipantShaper(
	req: any,
	retreatId: string,
	participants: Array<{ id?: string; retreatId?: string | null } | null | undefined>,
): Promise<Shaper> {
	const userId = req?.user?.id;
	const ids = [...new Set(participants.map((p) => p?.id).filter(Boolean) as string[])];
	const attending = new Set<string>();
	if (ids.length > 0) {
		const rows = await AppDataSource.getRepository(RetreatParticipant).find({
			where: { retreatId, participantId: In(ids) },
			select: { participantId: true },
		});
		for (const row of rows) {
			if (row.participantId) attending.add(row.participantId);
		}
	}
	const canSeeHealth = userId
		? await authorizationService.hasPermissionInRetreat(userId, retreatId, 'participant:health')
		: false;

	return ((participant: any) => {
		if (!participant || typeof participant !== 'object') return participant;
		const ficha = plain(participant);
		// Old fichas may have no inscription row: the primary retreat counts too.
		const attends = attending.has(ficha.id) || ficha.retreatId === retreatId;
		if (!attends) {
			const outsider: Record<string, any> = {};
			for (const field of OUTSIDER_FIELDS) {
				if (field in ficha) outsider[field] = ficha[field];
			}
			return outsider;
		}
		if (!canSeeHealth) {
			for (const field of SENSITIVE_HEALTH_FIELDS) {
				delete ficha[field];
			}
		}
		return ficha;
	}) as Shaper;
}

/**
 * Shapes the `participant` embedded in one row or a list of rows that carry
 * their own `retreatId` (responsibilities). Rows of several retreats are
 * handled retreat by retreat. Returns plain objects ready for `res.json`.
 */
export async function shapeRowsWithParticipant<T>(req: any, payload: T): Promise<T> {
	const rows: any[] = Array.isArray(payload) ? payload : payload ? [payload] : [];
	const byRetreat = new Map<string, any[]>();
	for (const row of rows) {
		if (row?.participant && row.retreatId) {
			byRetreat.set(row.retreatId, [...(byRetreat.get(row.retreatId) ?? []), row.participant]);
		}
	}
	const shapers = new Map<string, Shaper>();
	for (const [retreatId, fichas] of byRetreat) {
		shapers.set(retreatId, await embeddedParticipantShaper(req, retreatId, fichas));
	}
	const shaped = rows.map((row) => {
		const shape = row?.participant ? shapers.get(row.retreatId) : undefined;
		return shape ? { ...plain(row), participant: shape(row.participant) } : row;
	});
	return (Array.isArray(payload) ? shaped : (shaped[0] ?? payload)) as T;
}
