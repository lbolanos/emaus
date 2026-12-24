import { Request, Response } from 'express';
import { GlobalMessageTemplateService } from '../services/globalMessageTemplateService';
import { CommunityAdmin } from '../entities/communityAdmin.entity';
import { AppDataSource } from '../data-source';
import { MessageTemplate } from '../entities/messageTemplate.entity';
import { authorizationService, checkRetreatPermission } from '../middleware/authorization';

// Returns true when the user is a superadmin OR an active admin of the
// community. Mirrors the bypass in `requireCommunityAccess` so superadmins
// can copy templates into any community even if they don't have a
// `community_admin` row.
async function isCommunityAdminOrSuperadmin(userId: string, communityId: string): Promise<boolean> {
	if (await authorizationService.hasRole(userId, 'superadmin')) {
		return true;
	}
	const adminRecord = await AppDataSource.getRepository(CommunityAdmin).findOne({
		where: { communityId, userId, status: 'active' },
	});
	return !!adminRecord;
}

export class GlobalMessageTemplateController {
	private globalMessageTemplateService: GlobalMessageTemplateService;

	constructor() {
		this.globalMessageTemplateService = new GlobalMessageTemplateService();
	}

	async getAll(req: Request, res: Response) {
		try {
			const templates = await this.globalMessageTemplateService.getAll();
			return res.json(templates);
		} catch (error) {
			console.error('Error in getAll:', error);
			return res.status(500).json({
				error: 'Internal server error',
			});
		}
	}

	async getById(req: Request, res: Response) {
		try {
			const { id } = req.params;
			const template = await this.globalMessageTemplateService.getById(id);

			if (!template) {
				return res.status(404).json({
					error: 'Global message template not found',
				});
			}

			return res.json(template);
		} catch (error) {
			console.error('Error in getById:', error);
			return res.status(500).json({
				error: 'Internal server error',
			});
		}
	}

	async create(req: Request, res: Response) {
		try {
			const { name, type, message } = req.body;

			const template = await this.globalMessageTemplateService.create({
				name,
				type,
				message,
				isActive: true,
			});

			return res.status(201).json({
				message: 'Global message template created successfully',
				template,
			});
		} catch (error) {
			console.error('Error in create:', error);
			return res.status(500).json({
				error: 'Internal server error',
			});
		}
	}

	async update(req: Request, res: Response) {
		try {
			const { id } = req.params;
			const updateData = req.body;

			const template = await this.globalMessageTemplateService.update(id, updateData);

			if (!template) {
				return res.status(404).json({
					error: 'Global message template not found',
				});
			}

			return res.json({
				message: 'Global message template updated successfully',
				template,
			});
		} catch (error) {
			console.error('Error in update:', error);
			return res.status(500).json({
				error: 'Internal server error',
			});
		}
	}

	async delete(req: Request, res: Response) {
		try {
			const { id } = req.params;
			const deleted = await this.globalMessageTemplateService.delete(id);

			if (!deleted) {
				return res.status(404).json({
					error: 'Global message template not found',
				});
			}

			return res.json({
				message: 'Global message template deleted successfully',
			});
		} catch (error) {
			console.error('Error in delete:', error);
			return res.status(500).json({
				error: 'Internal server error',
			});
		}
	}

	async toggleActive(req: Request, res: Response) {
		try {
			const { id } = req.params;
			const template = await this.globalMessageTemplateService.toggleActive(id);

			if (!template) {
				return res.status(404).json({
					error: 'Global message template not found',
				});
			}

			return res.json({
				message: `Global message template ${template.isActive ? 'activated' : 'deactivated'} successfully`,
				template,
			});
		} catch (error) {
			console.error('Error in toggleActive:', error);
			return res.status(500).json({
				error: 'Internal server error',
			});
		}
	}

	async copyToRetreat(req: Request, res: Response) {
		try {
			const { id: globalTemplateId } = req.params;
			const retreatId = req.body?.retreatId;
			if (!retreatId || typeof retreatId !== 'string') {
				return res.status(400).json({ error: 'retreatId is required' });
			}

			// The copy WRITES in the retreat: it creates the template or replaces
			// the text of the one the retreat already has for that type. Reading
			// global templates (the route's permission, which the default role
			// holds) says nothing about that retreat — the caller needs access to
			// it and the permissions a template write needs there.
			const userId = (req.user as any)?.id;
			if (!(await checkRetreatPermission(req, retreatId))) {
				return res.status(403).json({ error: 'Forbidden' });
			}
			for (const permission of ['messageTemplate:create', 'messageTemplate:update']) {
				if (!(await authorizationService.hasPermissionInRetreat(userId, retreatId, permission))) {
					return res.status(403).json({ error: 'Forbidden' });
				}
			}

			const template = await this.globalMessageTemplateService.copyToRetreat(
				globalTemplateId,
				retreatId,
			);

			if (!template) {
				return res.status(404).json({
					error: 'Global message template not found',
				});
			}

			return res.json({
				message: 'Global message template copied to retreat successfully',
				template,
			});
		} catch (error) {
			console.error('Error in copyToRetreat:', error);
			return res.status(500).json({
				error: 'Internal server error',
			});
		}
	}

	async copyToCommunity(req: Request, res: Response) {
		try {
			const { id: globalTemplateId } = req.params;
			const { communityId } = req.body;

			// Check community admin access (or superadmin bypass)
			if (!req.user) {
				return res.status(401).json({ error: 'Unauthorized' });
			}

			if (!(await isCommunityAdminOrSuperadmin((req.user as any).id, communityId))) {
				return res.status(403).json({
					error: 'Forbidden - Not a community admin',
				});
			}

			const template = await this.globalMessageTemplateService.copyToCommunity(
				globalTemplateId,
				communityId,
			);

			if (!template) {
				return res.status(404).json({
					error: 'Global message template not found or cannot be copied',
				});
			}

			return res.json({
				message: 'Global message template copied to community successfully',
				template,
			});
		} catch (error) {
			console.error('Error in copyToCommunity:', error);
			return res.status(500).json({
				error: 'Internal server error',
			});
		}
	}

	async copyAllToCommunity(req: Request, res: Response) {
		try {
			const { communityId } = req.params;

			// Check community admin access (or superadmin bypass)
			if (!req.user) {
				return res.status(401).json({ error: 'Unauthorized' });
			}

			if (!(await isCommunityAdminOrSuperadmin((req.user as any).id, communityId))) {
				return res.status(403).json({
					error: 'Forbidden - Not a community admin',
				});
			}

			const templates =
				await this.globalMessageTemplateService.copyAllActiveTemplatesToCommunity(communityId);

			return res.json({
				message: `${templates.length} templates copied to community successfully`,
				templates,
			});
		} catch (error) {
			console.error('Error in copyAllToCommunity:', error);
			return res.status(500).json({
				error: 'Internal server error',
			});
		}
	}

	async copyRetreatTemplateToCommunity(req: Request, res: Response) {
		try {
			const { id: retreatTemplateId } = req.params;
			const { communityId } = req.body;

			// Check community admin access (or superadmin bypass)
			if (!req.user) {
				return res.status(401).json({ error: 'Unauthorized' });
			}

			if (!(await isCommunityAdminOrSuperadmin((req.user as any).id, communityId))) {
				return res.status(403).json({
					error: 'Forbidden - Not a community admin',
				});
			}

			// The source is a template of a retreat: the caller must be able to
			// read templates THERE, not only administer the target community.
			const source = await AppDataSource.getRepository(MessageTemplate).findOne({
				where: { id: retreatTemplateId, scope: 'retreat' },
				select: { id: true, retreatId: true },
			});
			if (!source?.retreatId) {
				return res.status(404).json({
					error: 'Retreat template not found or cannot be copied',
				});
			}
			if (
				!(await checkRetreatPermission(req, source.retreatId)) ||
				!(await authorizationService.hasPermissionInRetreat(
					(req.user as any).id,
					source.retreatId,
					'messageTemplate:read',
				))
			) {
				return res.status(403).json({ error: 'Forbidden' });
			}

			const template = await this.globalMessageTemplateService.copyRetreatTemplateToCommunity(
				retreatTemplateId,
				communityId,
			);

			if (!template) {
				return res.status(404).json({
					error: 'Retreat template not found or cannot be copied',
				});
			}

			return res.json({
				message: 'Retreat template copied to community successfully',
				template,
			});
		} catch (error) {
			console.error('Error in copyRetreatTemplateToCommunity:', error);
			return res.status(500).json({
				error: 'Internal server error',
			});
		}
	}
}
