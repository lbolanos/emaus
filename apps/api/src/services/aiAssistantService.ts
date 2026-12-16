import type { Request, Response } from 'express';
import { AppDataSource } from '../data-source';

/**
 * A person who asked that AI assistants not be used with their data
 * (specs/mcp-server, A8). The refusal lives on the ficha and reaches every
 * retreat the person is in: while anyone in a retreat has refused, the MCP
 * tools cannot operate that retreat at all.
 *
 * Whole-retreat on purpose. Leaving that one person out of every listing,
 * total and write is a per-tool discipline any new tool would forget, and a
 * slip would hand the model the very data the person refused to share.
 */
export const AI_ASSISTANT_OPT_OUT = 'AI_ASSISTANT_OPT_OUT';

/** Duck-typed: under jest the module can be loaded twice and instanceof fails across copies. */
export const isAiAssistantRefusal = (error: unknown): boolean =>
	(error as any)?.code === AI_ASSISTANT_OPT_OUT;

/**
 * Answers a refusal for controllers that turn every other error into a 500.
 * Returns false —and answers nothing— for any other error.
 */
export function answerAiAssistantRefusal(res: Response, error: unknown): boolean {
	if (!isAiAssistantRefusal(error)) return false;
	res.status(403).json({ message: (error as Error).message, error: AI_ASSISTANT_OPT_OUT });
	return true;
}

/** True for the REST calls the MCP tools make from this process. */
export const isAiAssistantRequest = (req: Request | undefined | null): boolean =>
	(req as any)?.mcpAuth?.fromTools === true;

// Deleted fichas are anonymized: there is nothing left to refuse for them.
const REFUSED = 'aiAssistantOptOut = 1 AND dataDeletedAt IS NULL';
const REFUSED_MEMBER = 'p.aiAssistantOptOut = 1 AND p.dataDeletedAt IS NULL';

export class AiAssistantRefusalError extends Error {
	readonly status = 403;
	readonly code = AI_ASSISTANT_OPT_OUT;

	constructor(
		public readonly retreatId: string,
		public readonly count: number,
	) {
		const who = count === 1 ? 'una persona pidió' : `${count} personas pidieron`;
		super(`Este retiro no se puede operar desde el asistente: ${who} que sus datos no se usen con él. Hazlo desde la web de Emaús.`);
		this.name = 'AiAssistantRefusalError';
	}
}

/** People who refused among the members of a retreat (primary or overlay). */
export async function countAiAssistantRefusals(retreatId: string): Promise<number> {
	const rows: Array<{ c: number }> = await AppDataSource.query(
		`SELECT COUNT(*) AS c FROM participants p
		 WHERE ${REFUSED}
		   AND (p.retreatId = ? OR EXISTS (
				SELECT 1 FROM retreat_participants rp WHERE rp.participantId = p.id AND rp.retreatId = ?))`,
		[retreatId, retreatId],
	);
	return Number(rows?.[0]?.c ?? 0);
}

/** Same count for many retreats, in one query. Retreats without refusals are absent. */
export async function countAiAssistantRefusalsByRetreat(retreatIds: string[]): Promise<Map<string, number>> {
	const counts = new Map<string, number>();
	const ids = [...new Set(retreatIds.filter(Boolean))];
	if (ids.length === 0) return counts;

	const placeholders = ids.map(() => '?').join(',');
	const rows: Array<{ retreatId: string; c: number }> = await AppDataSource.query(
		`SELECT x.retreatId AS retreatId, COUNT(*) AS c FROM (
			SELECT p.retreatId AS retreatId, p.id AS participantId FROM participants p
			WHERE ${REFUSED} AND p.retreatId IN (${placeholders})
			UNION
			SELECT rp.retreatId, rp.participantId FROM retreat_participants rp
			JOIN participants p ON p.id = rp.participantId
			WHERE ${REFUSED_MEMBER} AND rp.retreatId IN (${placeholders})
		 ) x GROUP BY x.retreatId`,
		[...ids, ...ids],
	);
	for (const row of rows) counts.set(row.retreatId, Number(row.c));
	return counts;
}

/**
 * Throws for an MCP-tool request on a retreat where someone refused. Every
 * other caller passes through: the web keeps operating the retreat.
 */
export async function assertRetreatAllowsAiAssistant(
	req: Request | undefined | null,
	retreatId: string | null | undefined,
): Promise<void> {
	if (!retreatId || !isAiAssistantRequest(req)) return;
	const count = await countAiAssistantRefusals(retreatId);
	if (count > 0) throw new AiAssistantRefusalError(retreatId, count);
}
