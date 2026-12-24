import { AppDataSource } from '../data-source';
import { Participant } from '../entities/participant.entity';
import { RetreatParticipant } from '../entities/retreatParticipant.entity';

/**
 * Whether the person is in the retreat: by their inscription
 * (`retreat_participants`) or, for old fichas without one, by the primary
 * retreat of the ficha.
 *
 * For writes that tie a person to a resource of ONE retreat (a tag, a seat in
 * a service team): the id comes from the client, and a person of another
 * retreat must not be attached — nor read back through the relation.
 */
export const participantAttendsRetreat = async (
	participantId: string,
	retreatId: string,
): Promise<boolean> => {
	if (!participantId || !retreatId) return false;
	const inscription = await AppDataSource.getRepository(RetreatParticipant).findOne({
		where: { participantId, retreatId },
		select: { id: true },
	});
	if (inscription) return true;
	const ficha = await AppDataSource.getRepository(Participant).findOne({
		where: { id: participantId },
		select: { id: true, retreatId: true },
	});
	return !!ficha && ficha.retreatId === retreatId;
};
