import { Request, Response, NextFunction } from 'express';
import * as tagService from '../services/tagService';
import { ensureRetreatAccess, filterByRetreatAccess } from '../middleware/authorization';
import { participantAttendsRetreat } from '../utils/retreatAttendance';

/**
 * Tags belong to ONE retreat (`tag.retreatId`). Every handler crosses the
 * caller against that retreat: `requirePermission` alone only says the
 * permission is held SOMEWHERE (round 6, 2026-12-24).
 */

/** Only what a tag form edits: never `id` or `retreatId` from the body. */
const pickTagFields = (body: any): { name?: string; color?: string; description?: string } => {
	const fields: { name?: string; color?: string; description?: string } = {};
	if (typeof body?.name === 'string') fields.name = body.name;
	if (typeof body?.color === 'string') fields.color = body.color;
	if (typeof body?.description === 'string') fields.description = body.description;
	return fields;
};

/** Loads the tag and checks the caller against ITS retreat. Answers 404/403 itself. */
const loadTagWithAccess = async (req: Request, res: Response, tagId: string) => {
	const tag = await tagService.getTagById(tagId);
	if (!tag) {
		res.status(404).json({ message: 'Tag not found' });
		return null;
	}
	if (!(await ensureRetreatAccess(req, res, tag.retreatId))) return null;
	return tag;
};

export const getAllTags = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const retreatId = req.query.retreatId as string | undefined;
		if (retreatId) {
			if (!(await ensureRetreatAccess(req, res, retreatId))) return;
			return res.json(await tagService.getAllTags(retreatId));
		}
		// No retreat named: the tags of the retreats the caller can open, never all of them.
		const tags = await tagService.getAllTags();
		res.json(await filterByRetreatAccess((req.user as any).id, tags));
	} catch (error: any) {
		next(error);
	}
};

export const getTag = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const tag = await loadTagWithAccess(req, res, req.params.id);
		if (!tag) return;
		res.json(tag);
	} catch (error: any) {
		next(error);
	}
};

export const createTag = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const retreatId = req.body?.retreatId;
		if (!retreatId || typeof retreatId !== 'string') {
			return res.status(400).json({ message: 'retreatId is required' });
		}
		const fields = pickTagFields(req.body);
		if (!fields.name) {
			return res.status(400).json({ message: 'name is required' });
		}
		if (!(await ensureRetreatAccess(req, res, retreatId))) return;
		const tag = await tagService.createTag(fields as { name: string }, retreatId);
		res.status(201).json(tag);
	} catch (error: any) {
		next(error);
	}
};

export const updateTag = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const tag = await loadTagWithAccess(req, res, req.params.id);
		if (!tag) return;
		// The tag's own retreat decides, not the one the body names.
		const updatedTag = await tagService.updateTag(tag.id, pickTagFields(req.body), tag.retreatId);
		res.json(updatedTag);
	} catch (error: any) {
		next(error);
	}
};

export const deleteTag = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const tag = await loadTagWithAccess(req, res, req.params.id);
		if (!tag) return;
		await tagService.deleteTag(tag.id, tag.retreatId);
		res.status(204).send();
	} catch (error: any) {
		next(error);
	}
};

export const getParticipantTags = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { participantId } = req.params;
		const retreatId = req.query.retreatId as string | undefined;
		if (retreatId && !(await ensureRetreatAccess(req, res, retreatId))) return;
		const tags = await tagService.getParticipantTags(participantId, undefined, retreatId);
		// A person can be tagged in several retreats: the caller sees the tags of
		// the retreats they can open.
		res.json(await filterByRetreatAccess((req.user as any).id, tags.filter(Boolean)));
	} catch (error: any) {
		next(error);
	}
};

export const assignTagToParticipant = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { participantId, tagId } = req.params;
		const tag = await loadTagWithAccess(req, res, tagId);
		if (!tag) return;
		// A tag of this retreat only goes on someone who attends this retreat.
		if (!(await participantAttendsRetreat(participantId, tag.retreatId))) {
			return res.status(403).json({ message: 'Forbidden' });
		}
		const result = await tagService.assignTagToParticipant(participantId, tagId);
		res.status(201).json(result);
	} catch (error: any) {
		next(error);
	}
};

export const removeTagFromParticipant = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { participantId, tagId } = req.params;
		const tag = await loadTagWithAccess(req, res, tagId);
		if (!tag) return;
		await tagService.removeTagFromParticipant(participantId, tagId);
		res.status(204).send();
	} catch (error: any) {
		next(error);
	}
};
