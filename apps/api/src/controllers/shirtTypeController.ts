import { Request, Response } from 'express';
import {
	listShirtTypes,
	createShirtType,
	updateShirtType,
	deleteShirtType,
	findShirtTypeById,
} from '../services/shirtTypeService';
import { ensureRetreatAccess } from '../middleware/authorization';

export const list = async (req: Request, res: Response) => {
	// Retreat-scoped crossing (fix 2026-12-08, audit H4).
	if (!(await ensureRetreatAccess(req, res, req.params.retreatId))) return;
	const items = await listShirtTypes(req.params.retreatId);
	res.json(items);
};

export const create = async (req: Request, res: Response) => {
	// Retreat-scoped crossing (fix 2026-12-08, audit H4).
	if (!(await ensureRetreatAccess(req, res, req.params.retreatId))) return;
	const item = await createShirtType(req.params.retreatId, req.body);
	res.status(201).json(item);
};

export const update = async (req: Request, res: Response) => {
	// Retreat-scoped crossing (fix 2026-12-08, audit H4).
	const existing = await findShirtTypeById(req.params.id);
	if (!existing) return res.status(404).json({ message: 'Shirt type not found' });
	if (!(await ensureRetreatAccess(req, res, existing.retreatId))) return;
	const item = await updateShirtType(req.params.id, req.body);
	if (!item) return res.status(404).json({ message: 'Shirt type not found' });
	res.json(item);
};

export const remove = async (req: Request, res: Response) => {
	// Retreat-scoped crossing (fix 2026-12-08, audit H4).
	const existing = await findShirtTypeById(req.params.id);
	if (!existing) return res.status(404).json({ message: 'Shirt type not found' });
	if (!(await ensureRetreatAccess(req, res, existing.retreatId))) return;
	const ok = await deleteShirtType(req.params.id);
	if (!ok) return res.status(404).json({ message: 'Shirt type not found' });
	res.status(204).send();
};
