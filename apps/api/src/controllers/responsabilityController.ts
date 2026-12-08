import { Request, Response, NextFunction } from 'express';
import {
	findAllResponsibilities,
	findPalanqueroAssignments,
	findResponsabilityById,
	createResponsability as createResponsabilityService,
	updateResponsability as updateResponsabilityService,
	deleteResponsability as deleteResponsabilityService,
	assignResponsabilityToParticipant as assignResponsabilityToParticipantService,
	removeResponsabilityFromParticipant as removeResponsabilityFromParticipantService,
	exportResponsibilitiesToDocx,
	searchSpeakers as searchSpeakersService,
	createAndAssignSpeaker as createAndAssignSpeakerService,
} from '../services/responsabilityService';
import {
	authorizationService,
	checkRetreatPermission,
	ensureRetreatAccess,
	filterByRetreatAccess,
} from '../middleware/authorization';
import {
	charlaDocumentation,
	responsibilityDocumentation,
} from '../data/charlaDocumentation';
import { responsabilityAttachmentService } from '../services/responsabilityAttachmentService';

// Helper function to check retreat access
const checkRetreatAccess = async (req: Request, retreatId: string): Promise<boolean> => {
	if (!req.user) {
		return false;
	}
	// Retreat-scoped crossing (fix 2026-12-08): access to THIS retreat plus
	// every permission required by the route's guards.
	return await checkRetreatPermission(req, retreatId);
};

export const getAllResponsibilities = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { retreatId } = req.query;

		// If retreatId is provided, check retreat access
		if (retreatId) {
			const hasAccess = await checkRetreatAccess(req, retreatId as string);
			if (!hasAccess) {
				return res.status(403).json({ message: 'Forbidden - No access to this retreat' });
			}
		}

		const responsibilities = await findAllResponsibilities(retreatId as string | undefined);
		// Sin retreatId el listado cruza retiros: devolver solo los accesibles y
		// con el permiso del retiro (fix 2026-12-08, round 2, audit H8). El
		// permiso es el del guard de esta ruta: responsability:list.
		const rows = retreatId
			? responsibilities
			: await filterByRetreatAccess(
					(req.user as any)?.id,
					responsibilities,
					'responsability:list',
				);
		res.json(rows);
	} catch (error) {
		next(error);
	}
};

export const getResponsabilityById = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const responsability = await findResponsabilityById(req.params.id);
		if (responsability) {
			// Check retreat access
			const hasAccess = await checkRetreatAccess(req, responsability.retreatId);
			if (!hasAccess) {
				return res.status(403).json({ message: 'Forbidden - No access to this retreat' });
			}

			res.json(responsability);
		} else {
			res.status(404).json({ message: 'Retreat responsability not found' });
		}
	} catch (error) {
		next(error);
	}
};

export const createResponsability = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { retreatId } = req.body;

		// Check retreat access
		const hasAccess = await checkRetreatAccess(req, retreatId);
		if (!hasAccess) {
			return res.status(403).json({ message: 'Forbidden - No access to this retreat' });
		}

		const newResponsability = await createResponsabilityService(req.body);
		res.status(201).json(newResponsability);
	} catch (error) {
		next(error);
	}
};

export const updateResponsability = async (req: Request, res: Response, next: NextFunction) => {
	try {
		// Retreat-scoped crossing (fix 2026-12-08, audit H3).
		const existing = await findResponsabilityById(req.params.id);
		if (!existing) {
			return res.status(404).json({ message: 'Retreat responsability not found' });
		}
		if (!(await ensureRetreatAccess(req, res, existing.retreatId))) return;

		const updatedResponsability = await updateResponsabilityService(req.params.id, req.body);
		if (updatedResponsability) {
			res.json(updatedResponsability);
		} else {
			res.status(404).json({ message: 'Retreat responsability not found' });
		}
	} catch (error) {
		next(error);
	}
};

export const deleteResponsability = async (req: Request, res: Response, next: NextFunction) => {
	try {
		// Retreat-scoped crossing (fix 2026-12-08, audit H3).
		const existing = await findResponsabilityById(req.params.id);
		if (!existing) {
			return res.status(404).json({ message: 'Retreat responsability not found' });
		}
		if (!(await ensureRetreatAccess(req, res, existing.retreatId))) return;

		await deleteResponsabilityService(req.params.id);
		res.status(204).send();
	} catch (error) {
		next(error);
	}
};

export const assignResponsability = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { id } = req.params;
		const { participantId } = req.body;
		if (!participantId) {
			return res.status(400).json({ message: 'Participant ID is required' });
		}
		// Retreat-scoped crossing (fix 2026-12-08, audit H3).
		const existing = await findResponsabilityById(id);
		if (!existing) {
			return res.status(404).json({ message: 'Responsability or participant not found' });
		}
		if (!(await ensureRetreatAccess(req, res, existing.retreatId))) return;

		const responsability = await assignResponsabilityToParticipantService(id, participantId);
		if (!responsability) {
			return res.status(404).json({ message: 'Responsability or participant not found' });
		}
		res.status(200).json(responsability);
	} catch (error) {
		next(error);
	}
};

export const removeResponsability = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { id, participantId } = req.params;
		// Retreat-scoped crossing (fix 2026-12-08, audit H3).
		const existing = await findResponsabilityById(id);
		if (!existing) {
			return res.status(404).json({ message: 'Responsability or participant not found' });
		}
		if (!(await ensureRetreatAccess(req, res, existing.retreatId))) return;

		const responsability = await removeResponsabilityFromParticipantService(id, participantId);
		if (!responsability) {
			return res.status(404).json({
				message:
					'Responsability or participant not found, or participant not assigned to this responsability',
			});
		}
		res.status(200).json(responsability);
	} catch (error) {
		next(error);
	}
};

export const searchSpeakers = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { q, retreatId } = req.query;
		if (!q || typeof q !== 'string') {
			return res.status(400).json({ message: 'Search query "q" is required' });
		}
		// Retreat-scoped crossing (fix 2026-12-08, round 2, audit H8): with
		// retreatId demand the permission there; without it, return only rows
		// of retreats where the caller holds responsability:list (the guard of
		// this route).
		if (retreatId) {
			if (!(await ensureRetreatAccess(req, res, retreatId as string))) return;
			res.json(await searchSpeakersService(q, retreatId as string | undefined));
			return;
		}
		const results = await searchSpeakersService(q, retreatId);
		// Participant.retreatId es opcional: filas sin retiro (fichas huérfanas)
		// solo pasan para superadmin; el resto exige el permiso en su retiro.
		const userId = (req.user as any)?.id;
		const visible = [];
		for (const row of results) {
			if (
				!row.retreatId ||
				(await authorizationService.hasPermissionInRetreat(userId, row.retreatId, 'responsability:list'))
			) {
				visible.push(row);
			}
		}
		res.json(visible);
	} catch (error) {
		next(error);
	}
};

export const createAndAssignSpeaker = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { id } = req.params;
		const { firstName, lastName, cellPhone, email, retreatId } = req.body;
		if (!firstName || !lastName || !retreatId) {
			return res.status(400).json({ message: 'firstName, lastName, and retreatId are required' });
		}

		const hasAccess = await checkRetreatAccess(req, retreatId);
		if (!hasAccess) {
			return res.status(403).json({ message: 'Forbidden - No access to this retreat' });
		}

		const result = await createAndAssignSpeakerService(id, { firstName, lastName, cellPhone, email, retreatId });
		if (!result) {
			return res.status(404).json({ message: 'Responsibility not found' });
		}
		res.status(201).json(result);
	} catch (error) {
		next(error);
	}
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const getPalanqueroOptions = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { retreatId } = req.query;
		if (!retreatId || typeof retreatId !== 'string') {
			return res.status(400).json({ message: 'retreatId is required' });
		}
		if (!UUID_RE.test(retreatId)) {
			return res.status(400).json({ message: 'Invalid retreat ID' });
		}

		const hasAccess = await checkRetreatAccess(req, retreatId);
		if (!hasAccess) {
			return res.status(403).json({ message: 'Forbidden - No access to this retreat' });
		}

		const palanqueros = await findPalanqueroAssignments(retreatId);
		const palanqueroNames = ['Palanquero 1', 'Palanquero 2', 'Palanquero 3'];
		const options = palanqueroNames.map(name => {
			const resp = palanqueros.find(r => r.name === name);
			const serverName = resp?.participant
				? `${resp.participant.firstName} ${resp.participant.lastName}`
				: null;
			return { value: name, label: serverName ? `${name} (${serverName})` : name };
		});

		res.json(options);
	} catch (error) {
		next(error);
	}
};

/**
 * Legacy endpoint proxy: returns the markdown documentation for a given
 * responsability name. Source of truth has moved from the in-memory
 * `charlaDocumentation` / `responsibilityDocumentation` dictionaries to
 * the `responsability_attachment` table (markdown rows seeded from the
 * same dictionaries at boot, then editable by coordinators).
 *
 * Resolution order:
 *   1. First markdown attachment for that name (db, editable, current).
 *   2. Static dictionary (fallback for environments where the seeder
 *      hasn't run, or for names that exist only in the dict).
 *   3. 404.
 *
 * The fallback keeps the system working during migration windows and
 * preserves the contract for any frontend still wired to this endpoint.
 */
export const getDocumentation = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { name } = req.query;
		if (!name || typeof name !== 'string') {
			return res.status(400).json({ message: 'name is required' });
		}
		const att = await responsabilityAttachmentService.getFirstMarkdownByName(name);
		const markdown =
			att?.content ??
			charlaDocumentation[name] ??
			responsibilityDocumentation[name] ??
			null;
		if (!markdown) {
			return res.status(404).json({ message: 'Documentation not found', name });
		}
		res.json({ name, markdown });
	} catch (error) {
		next(error);
	}
};

/**
 * Legacy endpoint proxy: returns the list of names that have markdown
 * documentation, split into `charlas` (those listed in
 * `charlaDocumentation`) and `responsibilities` (the rest). Coordinator-
 * created markdowns that don't match either dictionary land in
 * `responsibilities` (e.g. "Diario", "Moderador").
 */
export const listDocumentationKeys = async (
	_req: Request,
	res: Response,
	next: NextFunction,
) => {
	try {
		const attachmentNames = await responsabilityAttachmentService.listMarkdownNames();
		// Union of attachment names ∪ legacy dict keys, then categorize.
		const all = new Set<string>([
			...attachmentNames,
			...Object.keys(charlaDocumentation),
			...Object.keys(responsibilityDocumentation),
		]);
		const charlas: string[] = [];
		const responsibilities: string[] = [];
		for (const name of all) {
			if (charlaDocumentation[name] !== undefined) {
				charlas.push(name);
			} else {
				responsibilities.push(name);
			}
		}
		charlas.sort();
		responsibilities.sort();
		res.json({ charlas, responsibilities });
	} catch (error) {
		next(error);
	}
};

export const exportResponsibilitiesDocx = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { retreatId } = req.params;
		const hasAccess = await checkRetreatAccess(req, retreatId);
		if (!hasAccess) {
			return res.status(403).json({ message: 'Forbidden - No access to this retreat' });
		}
		const buffer = await exportResponsibilitiesToDocx(retreatId);
		res.setHeader(
			'Content-Type',
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		);
		res.setHeader('Content-Disposition', `attachment; filename=responsabilidades-${retreatId}.docx`);
		res.send(buffer);
	} catch (error: any) {
		next(error);
	}
};
