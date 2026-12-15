import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { helpIndex, getHelpSectionByKey, getHelpTopicByKey, getHelpByRoute } from '../helpIndex';

describe('helpIndex', () => {
	describe('Structure', () => {
		it('should have all required sections', () => {
			const sectionKeys = helpIndex.map((s) => s.key);

			expect(sectionKeys).toContain('getting-started');
			expect(sectionKeys).toContain('walkers');
			expect(sectionKeys).toContain('servers');
			expect(sectionKeys).toContain('tables');
			expect(sectionKeys).toContain('bed-assignments');
			expect(sectionKeys).toContain('payments');
			expect(sectionKeys).toContain('reports');
			expect(sectionKeys).toContain('settings');
		});

		it('should have at least 8 sections', () => {
			expect(helpIndex.length).toBeGreaterThanOrEqual(8);
		});

		it('should include the CRM/communication help section with its topics', () => {
			const crm = getHelpSectionByKey('crm');
			expect(crm).toBeTruthy();
			expect(crm?.title).not.toBe(crm?.titleEs); // bilingüe
			const topicKeys = (crm?.topics || []).map((t) => t.key);
			expect(topicKeys).toEqual(
				expect.arrayContaining(['whatsapp-queue', 'segments', 'sequences', 'follow-up']),
			);
			// El contenido apunta al archivo crm.md (es/en).
			expect((crm?.topics || []).every((t) => t.content.startsWith('crm.md'))).toBe(true);
		});

		it('maps CRM routes to the crm help section', () => {
			expect(getHelpByRoute('message-sequences')?.key).toBe('crm');
			expect(getHelpByRoute('communication-dashboard')?.key).toBe('crm');
			expect(getHelpByRoute('follow-up')?.key).toBe('crm');
		});

		it('cubre las rutas del batch de ayuda agrupada (sin páginas huérfanas)', () => {
			const expected: Record<string, string> = {
				'retreat-dashboard': 'retreat-dashboard',
				houses: 'houses',
				'retreat-shirt-types': 'retreat-shirt-types',
				'notes-and-meeting-points': 'notes-and-meeting-points',
				food: 'food',
				responsibilities: 'responsibilities',
				'service-teams': 'responsibilities',
				'user-type-and-table': 'user-type-and-table',
				'waiting-list': 'participant-status',
				canceled: 'participant-status',
				'cancellation-and-notes': 'participant-status',
				reception: 'reception',
				angelitos: 'angelitos',
				palancas: 'palancas',
				testimonials: 'testimonials',
				santisimo: 'santisimo',
				inventory: 'inventory',
				'inventory-items': 'inventory',
				'my-schedule': 'my-schedule',
				'message-templates': 'message-templates',
				'global-message-templates': 'message-templates',
				'bags-report': 'reports',
				'shirts-report': 'reports',
				'medicines-report': 'reports',
				'walker-badges': 'reports',
			};
			for (const [route, key] of Object.entries(expected)) {
				expect(getHelpByRoute(route)?.key, `ruta ${route}`).toBe(key);
			}
		});

		// Ambas rutas del volante caen en la misma ayuda: el editor y la vista publicada
		// son la misma pantalla para quien pide ayuda.
		it('maps both flyer routes to the flyer help section', () => {
			expect(getHelpByRoute('retreat-flyer')?.key).toBe('flyer-editor');
			expect(getHelpByRoute('retreat-flyer-edit')?.key).toBe('flyer-editor');
		});

		// Igual para el volante de reunión: vista publicada y editor comparten ayuda,
		// y no caen en la del retiro por la substring "flyer".
		it('maps both meeting flyer routes to its own help section', () => {
			expect(getHelpByRoute('community-meeting-flyer')?.key).toBe('meeting-flyer-editor');
			expect(getHelpByRoute('community-meeting-flyer-edit')?.key).toBe('meeting-flyer-editor');
			expect(getHelpByRoute('community-meeting-flyer-edit')?.topics[0]?.content).toBe(
				'meeting-flyer-editor.md',
			);
		});

		it('maps the role-management route to its help section (no queda sin ayuda)', () => {
			const s = getHelpByRoute('role-management');
			expect(s?.key).toBe('role-management');
			expect(s?.topics[0]?.content).toBe('role-management.md');
		});

		it('maps the minuto-a-minuto route to its help section (no queda sin ayuda)', () => {
			const s = getHelpByRoute('minuto-a-minuto');
			expect(s?.key).toBe('minute-by-minute');
			// HelpPanel carga `${sectionKey}.md`; el content debe apuntar al mismo archivo.
			expect(s?.topics[0]?.content).toBe('minute-by-minute.md');
			expect(getHelpByRoute('schedule-template')?.key).toBe('minute-by-minute');
		});

		// La ayuda de «Acceso desde Claude» (specs/mcp-server M4.3). Estuvo
		// marcada como hecha sin que existiera la página: por eso la prueba
		// mira también los archivos en disco, en los dos idiomas.
		it('maps the claude-access route to its help section, and the page exists in both languages', () => {
			const s = getHelpByRoute('claude-access');
			expect(s?.key).toBe('claude-access');
			expect(s?.topics[0]?.content).toBe('claude-access.md');
			for (const locale of ['es', 'en']) {
				const page = fs.readFileSync(path.resolve(__dirname, `../../docs/${locale}/claude-access.md`), 'utf8');
				// Lo que un administrador necesita saber antes de conectar.
				for (const heading of ['## ', 'token', 'https://emaus.cc/api/mcp']) {
					expect(page.includes(heading), `${locale}: ${heading}`).toBe(true);
				}
				// Nunca por http: el token viajaría en claro.
				expect(page).not.toContain('http://emaus.cc');
			}
		});
	});

	describe('Section Validation', () => {
		it('should have valid section objects with all required fields', () => {
			helpIndex.forEach((section) => {
				expect(section.key).toBeTruthy();
				expect(section.title).toBeTruthy();
				expect(section.titleEs).toBeTruthy();
				expect(section.icon).toBeTruthy();
				expect(Array.isArray(section.topics)).toBe(true);
			});
		});

		it('should have unique keys for all sections', () => {
			const keys = helpIndex.map((s) => s.key);
			const uniqueKeys = new Set(keys);
			expect(uniqueKeys.size).toBe(keys.length);
		});

		it('should have routeContext as optional array', () => {
			helpIndex.forEach((section) => {
				if (section.routeContext) {
					expect(Array.isArray(section.routeContext)).toBe(true);
				}
			});
		});
	});

	describe('getHelpSectionByKey', () => {
		it('should return section by exact key match', () => {
			const section = getHelpSectionByKey('walkers');

			expect(section).toBeTruthy();
			expect(section?.key).toBe('walkers');
			expect(section?.title).toBe('Walkers');
			expect(section?.titleEs).toBe('Caminantes');
		});

		it('should return section for bed-assignments', () => {
			const section = getHelpSectionByKey('bed-assignments');

			expect(section).toBeTruthy();
			expect(section?.key).toBe('bed-assignments');
			expect(section?.title).toBe('Bed Assignments');
			expect(section?.titleEs).toBe('Asignaciones de Camas');
		});

		it('should return undefined for non-existent key', () => {
			const section = getHelpSectionByKey('non-existent-section');
			expect(section).toBeUndefined();
		});

		it('should return section for settings', () => {
			const section = getHelpSectionByKey('settings');

			expect(section).toBeTruthy();
			expect(section?.key).toBe('settings');
			expect(section?.title).toBe('Settings');
			expect(section?.titleEs).toBe('Configuración');
		});
	});

	describe('getHelpTopicByKey', () => {
		it('should return topic by section and topic key', () => {
			const topic = getHelpTopicByKey('getting-started', 'overview');

			expect(topic).toBeTruthy();
			expect(topic?.key).toBe('overview');
		});

		it('should return undefined for non-existent section', () => {
			const topic = getHelpTopicByKey('non-existent', 'overview');
			expect(topic).toBeUndefined();
		});

		it('should return undefined for non-existent topic', () => {
			const topic = getHelpTopicByKey('getting-started', 'non-existent');
			expect(topic).toBeUndefined();
		});
	});

	describe('getHelpByRoute', () => {
		it('should match walkers route to walkers section', () => {
			const section = getHelpByRoute('walkers');
			expect(section?.key).toBe('walkers');
		});

		it('should match walkers-view route to walkers section', () => {
			const section = getHelpByRoute('walkers-view');
			expect(section?.key).toBe('walkers');
		});

		it('should match servers route to servers section', () => {
			const section = getHelpByRoute('servers');
			expect(section?.key).toBe('servers');
		});

		it('should match tables route to tables section', () => {
			const section = getHelpByRoute('tables');
			expect(section?.key).toBe('tables');
		});

		it('should match bed-assignments route to bed-assignments section', () => {
			const section = getHelpByRoute('bed-assignments');
			expect(section?.key).toBe('bed-assignments');
		});

		it('should match rooms route to bed-assignments section', () => {
			const section = getHelpByRoute('rooms');
			expect(section?.key).toBe('bed-assignments');
		});

		it('should match payments route to payments section', () => {
			const section = getHelpByRoute('payments');
			expect(section?.key).toBe('payments');
		});

		it('should return undefined for unmatched routes', () => {
			const section = getHelpByRoute('non-existent-route');
			expect(section).toBeUndefined();
		});

		it('should return undefined for empty route name', () => {
			const section = getHelpByRoute('');
			expect(section).toBeUndefined();
		});
	});

	describe('Bilingual Support', () => {
		it('should have both English and Spanish titles for all sections', () => {
			helpIndex.forEach((section) => {
				expect(section.title).not.toBe('');
				expect(section.titleEs).not.toBe('');
				expect(section.title).not.toBe(section.titleEs);
			});
		});

		it('should have different English and Spanish titles', () => {
			helpIndex.forEach((section) => {
				expect(section.title).not.toEqual(section.titleEs);
			});
		});
	});

	describe('Icons', () => {
		it('should have valid icon names for all sections', () => {
			helpIndex.forEach((section) => {
				expect(section.icon).toMatch(/^mdi-/);
			});
		});
	});

	describe('Topics', () => {
		it('should have at least one topic per section', () => {
			helpIndex.forEach((section) => {
				expect(section.topics.length).toBeGreaterThan(0);
			});
		});

		it('should have valid topic objects', () => {
			helpIndex.forEach((section) => {
				section.topics.forEach((topic) => {
					expect(topic.key).toBeTruthy();
					expect(topic.title).toBeTruthy();
					expect(topic.titleEs).toBeTruthy();
					expect(topic.content).toBeTruthy();
				});
			});
		});
	});
});
