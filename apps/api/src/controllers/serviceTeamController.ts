import { Request, Response, NextFunction } from 'express';
import * as serviceTeamService from '../services/serviceTeamService';
import { ensureRetreatAccess } from '../middleware/authorization';
import { embeddedParticipantShaper } from '../utils/embeddedParticipant';
import { participantAttendsRetreat } from '../utils/retreatAttendance';

/**
 * Sends one team or a list of teams of ONE retreat with the embedded fichas
 * (leader, members) shaped for the caller: see utils/embeddedParticipant.
 */
async function sendTeams(req: Request, res: Response, retreatId: string, payload: any, status = 200) {
	const teams: any[] = Array.isArray(payload) ? payload : payload ? [payload] : [];
	const fichas = teams.flatMap((team) => [
		team.leader,
		...(team.members ?? []).map((member: any) => member.participant),
	]);
	const shape = await embeddedParticipantShaper(req, retreatId, fichas);
	const shaped = teams.map((team) => ({
		...team,
		leader: shape(team.leader),
		members: (team.members ?? []).map((member: any) => ({
			...member,
			participant: shape(member.participant),
		})),
	}));
	res.status(status).json(Array.isArray(payload) ? shaped : (shaped[0] ?? payload));
}

/**
 * Loads the team and demands the retreat-scoped permission of this router
 * (`retreat:update`) in the team's retreat (fix 2026-12-08, audit H1).
 * Responds 404/403 itself; returns null when the caller must stop.
 */
async function loadTeamWithAccess(req: Request, res: Response, teamId: string) {
	const team = await serviceTeamService.findTeamById(teamId);
	if (!team) {
		res.status(404).json({ message: 'Service team not found' });
		return null;
	}
	if (!(await ensureRetreatAccess(req, res, team.retreatId))) {
		return null;
	}
	return team;
}

export const getTeamsForRetreat = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { retreatId } = req.params;
		const teams = await serviceTeamService.findTeamsByRetreatId(retreatId);
		await sendTeams(req, res, retreatId, teams);
	} catch (error: any) {
		next(error);
	}
};

export const getTeam = async (req: Request, res: Response, next: NextFunction) => {
	try {
		// By id the retreat is the team's own: the caller must be able to open it.
		const team = await loadTeamWithAccess(req, res, req.params.id);
		if (!team) return;
		await sendTeams(req, res, team.retreatId, team);
	} catch (error: any) {
		next(error);
	}
};

export const createTeam = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const retreatId = req.body?.retreatId;
		if (!retreatId || typeof retreatId !== 'string') {
			return res.status(400).json({ message: 'retreatId is required' });
		}
		if (!(await ensureRetreatAccess(req, res, retreatId))) return;
		const team = await serviceTeamService.createTeam(req.body);
		await sendTeams(req, res, retreatId, team, 201);
	} catch (error: any) {
		next(error);
	}
};

export const updateTeam = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const team = await loadTeamWithAccess(req, res, req.params.id);
		if (!team) return;
		const updated = await serviceTeamService.updateTeam(req.params.id, req.body);
		await sendTeams(req, res, team.retreatId, updated);
	} catch (error: any) {
		next(error);
	}
};

export const deleteTeam = async (req: Request, res: Response, next: NextFunction) => {
	try {
		if (!(await loadTeamWithAccess(req, res, req.params.id))) return;
		await serviceTeamService.deleteTeam(req.params.id);
		res.status(204).send();
	} catch (error: any) {
		next(error);
	}
};

export const addMember = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { id } = req.params;
		const { participantId, role, sourceTeamId } = req.body;
		const existing = await loadTeamWithAccess(req, res, id);
		if (!existing) return;
		// A team of this retreat is made of people of this retreat.
		if (!(await participantAttendsRetreat(participantId, existing.retreatId))) {
			return res.status(403).json({ message: 'Forbidden' });
		}
		const team = await serviceTeamService.addMember(id, participantId, role, sourceTeamId);
		await sendTeams(req, res, existing.retreatId, team);
	} catch (error: any) {
		next(error);
	}
};

export const removeMember = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { id, participantId } = req.params;
		const existing = await loadTeamWithAccess(req, res, id);
		if (!existing) return;
		const team = await serviceTeamService.removeMember(id, participantId);
		await sendTeams(req, res, existing.retreatId, team);
	} catch (error: any) {
		next(error);
	}
};

export const assignLeaderCtrl = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { id } = req.params;
		const { participantId, sourceTeamId } = req.body;
		const existing = await loadTeamWithAccess(req, res, id);
		if (!existing) return;
		if (!(await participantAttendsRetreat(participantId, existing.retreatId))) {
			return res.status(403).json({ message: 'Forbidden' });
		}
		const team = await serviceTeamService.assignLeader(id, participantId, sourceTeamId);
		await sendTeams(req, res, existing.retreatId, team);
	} catch (error: any) {
		next(error);
	}
};

export const unassignLeaderCtrl = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { id } = req.params;
		const existing = await loadTeamWithAccess(req, res, id);
		if (!existing) return;
		const team = await serviceTeamService.unassignLeader(id);
		await sendTeams(req, res, existing.retreatId, team);
	} catch (error: any) {
		next(error);
	}
};

export const initializeDefaults = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { retreatId } = req.params;
		const existing = await serviceTeamService.findTeamsByRetreatId(retreatId);
		if (existing.length > 0) {
			return res.status(400).json({ message: 'Teams already exist for this retreat' });
		}
		await serviceTeamService.createDefaultServiceTeamsForRetreat({ id: retreatId } as any);
		const teams = await serviceTeamService.findTeamsByRetreatId(retreatId);
		await sendTeams(req, res, retreatId, teams, 201);
	} catch (error: any) {
		next(error);
	}
};

export const exportTeamsDocx = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { retreatId } = req.params;
		const buffer = await serviceTeamService.exportTeamsToDocx(retreatId);
		res.setHeader(
			'Content-Type',
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		);
		res.setHeader('Content-Disposition', `attachment; filename=equipos-servicio-${retreatId}.docx`);
		res.send(buffer);
	} catch (error: any) {
		next(error);
	}
};
