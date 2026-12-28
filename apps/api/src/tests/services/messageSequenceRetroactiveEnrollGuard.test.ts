// Mock del EmailService antes de importar el service (el constructor lo instancia).
jest.mock('@/services/emailService', () => ({
	EmailService: jest.fn(() => ({
		sendEmail: jest.fn(async () => true),
	})),
}));

import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { MessageSequenceService, messageSequenceService } from '@/services/messageSequenceService';
import { createParticipant, updateParticipant } from '@/services/participantService';
import { AppDataSource } from '@/data-source';
import { ScheduledMessage } from '@/entities/scheduledMessage.entity';
import { Retreat } from '@/entities/retreat.entity';
import { RetreatParticipant } from '@/entities/retreatParticipant.entity';
import { Participant } from '@/entities/participant.entity';
import { MessageTemplate } from '@/entities/messageTemplate.entity';
import type { MessageSequence } from '@/entities/messageSequence.entity';

/**
 * M2 — guard anti-retroactivo del enrolamiento (`isRetroactiveAtEnroll` y su
 * uso en el loop de `enrollSequence`).
 *
 * Semántica por trigger (spec R2):
 * - `days_before_retreat`/`days_after_retreat`: ancla = retiro → fecha pasada
 *   al materializar es backfill masivo (incidentes palancas 2026-09-13 y
 *   prendas 2026-10-01). Se suprime; "hoy" sí materializa.
 * - `participant_created`: ancla = alta del participante → catch-up legítimo
 *   de inscripción tardía hasta 2 días; más, suprimido.
 * - `birthday`: nunca retroactivo (computeScheduledFor elige la próxima
 *   ocurrencia).
 *
 * La supresión NO deja filas `skipped`: la UQ (stepId, participantId,
 * occurrenceYear) las volvería permanentes y bloquearía el re-enrol tras
 * corregir el offset.
 */
const TZ = 'America/Mexico_City';

/** Move a participant's join to the retreat `days` back (createdAt is set on insert). */
async function backdateJoin(retreatId: string, participantId: string, days: number) {
	await AppDataSource.query(
		`UPDATE retreat_participants SET createdAt = ? WHERE retreatId = ? AND participantId = ?`,
		[new Date(Date.now() - days * 86400000).toISOString().replace('T', ' ').slice(0, 23), retreatId, participantId],
	);
}

describe('MessageSequenceService — M2 retroactive enroll guard', () => {
	let svc: MessageSequenceService;

	beforeAll(async () => {
		await setupTestDatabase();
		svc = new MessageSequenceService();
	});

	afterAll(async () => {
		await teardownTestDatabase();
	});

	beforeEach(async () => {
		await clearTestData();
	});

	describe('isRetroactiveAtEnroll (unitario, TZ-aware)', () => {
		// Jueves 1-oct-2026 12:00 CDMX = 18:00 UTC. Inicio de hoy CDMX =
		// 06:00 UTC; cutoff de participant_created = 29-sep 00:00 CDMX =
		// 29-sep 06:00 UTC.
		const now = new Date('2026-10-01T18:00:00.000Z');

		it('days_before_retreat: ayer 09:00 CDMX → retroactivo', () => {
			expect(svc.isRetroactiveAtEnroll('days_before_retreat', new Date('2026-09-30T15:00:00.000Z'), now, TZ)).toBe(true);
		});

		it('days_before_retreat: HOY 09:00 CDMX (ya transcurrido) → NO retroactivo: hoy materializa', () => {
			expect(svc.isRetroactiveAtEnroll('days_before_retreat', new Date('2026-10-01T15:00:00.000Z'), now, TZ)).toBe(false);
		});

		it('days_before_retreat: mañana → NO retroactivo', () => {
			expect(svc.isRetroactiveAtEnroll('days_before_retreat', new Date('2026-10-02T15:00:00.000Z'), now, TZ)).toBe(false);
		});

		it('days_after_retreat: mismo corte que days_before (ancla = retiro)', () => {
			expect(svc.isRetroactiveAtEnroll('days_after_retreat', new Date('2026-09-30T15:00:00.000Z'), now, TZ)).toBe(true);
			expect(svc.isRetroactiveAtEnroll('days_after_retreat', new Date('2026-10-01T15:00:00.000Z'), now, TZ)).toBe(false);
		});

		it('participant_created: 1 día de rezago → catch-up legítimo (NO retroactivo)', () => {
			expect(svc.isRetroactiveAtEnroll('participant_created', new Date('2026-09-30T15:00:00.000Z'), now, TZ)).toBe(false);
		});

		it('participant_created: 4 días de rezago → retroactivo', () => {
			expect(svc.isRetroactiveAtEnroll('participant_created', new Date('2026-09-27T15:00:00.000Z'), now, TZ)).toBe(true);
		});

		it('participant_created: el corte exacto (hoy − 2 días a medianoche CDMX) materializa', () => {
			// 29-sep 00:00 CDMX = 06:00 UTC exacto: no es "< cutoff".
			expect(svc.isRetroactiveAtEnroll('participant_created', new Date('2026-09-29T06:00:00.000Z'), now, TZ)).toBe(false);
			// Un minuto antes, sí.
			expect(svc.isRetroactiveAtEnroll('participant_created', new Date('2026-09-29T05:59:00.000Z'), now, TZ)).toBe(true);
		});

		it('birthday: nunca retroactivo (computeScheduledFor elige la próxima ocurrencia)', () => {
			expect(svc.isRetroactiveAtEnroll('birthday', new Date('2026-09-30T15:00:00.000Z'), now, TZ)).toBe(false);
		});
	});

	describe('participant_created anchor', () => {
		const step = { offsetDays: 0, sendHour: 9 };
		const retreat = { timezone: TZ } as Retreat;
		const recorded = { registrationDate: new Date('2026-06-10T18:00:00Z') } as Participant;
		const dayFor = (joinedAt?: Date) =>
			svc.computeScheduledFor('participant_created', step, recorded, retreat, joinedAt)?.toISOString();

		it('is the join to the retreat when it came after the record', () => {
			expect(dayFor(new Date('2026-09-20T18:00:00Z'))).toBe('2026-09-20T15:00:00.000Z');
		});

		it('is the record when it came after the join', () => {
			expect(dayFor(new Date('2026-05-01T18:00:00Z'))).toBe('2026-06-10T15:00:00.000Z');
		});

		it('is the record for someone who is not in the retreat, like a community member', () => {
			expect(dayFor()).toBe('2026-06-10T15:00:00.000Z');
		});
	});

	describe('enrollSequence (integración)', () => {
		const countRows = async (sequenceId: string) =>
			AppDataSource.getRepository(ScheduledMessage).count({ where: { sequenceId } });

		it('days_before_retreat con paso vencido: 0 filas, sin skipped (la UQ queda limpia)', async () => {
			const retreat = await TestDataFactory.createTestRetreat({
				startDate: new Date(Date.now() + 3 * 86400000),
				endDate: new Date(Date.now() + 5 * 86400000),
				timezone: TZ,
			});
			await TestDataFactory.createTestParticipant(retreat.id, { type: 'walker' } as any);

			const seq = await svc.createSequence({
				name: 'Prendas vencidas',
				retreatId: retreat.id,
				trigger: 'days_before_retreat',
				audience: 'walker',
				steps: [{ stepOrder: 0, offsetDays: 20, sendHour: 9, templateType: 'GENERAL', channel: 'whatsapp' } as any],
			});

			expect(await svc.enrollSequence(seq)).toBe(0);
			expect(await countRows(seq.id)).toBe(0);
			// En particular, ninguna fila skipped que la UQ volvería permanente.
			expect(
				await AppDataSource.getRepository(ScheduledMessage).count({
					where: { sequenceId: seq.id, status: 'skipped' as any },
				}),
			).toBe(0);
		});

		it('days_before_retreat con paso HOY: materializa (hoy no es retroactivo)', async () => {
			// Retiro mañana, offset 1 → fecha del paso = hoy 09:00 CDMX.
			const retreat = await TestDataFactory.createTestRetreat({
				startDate: new Date(Date.now() + 1 * 86400000),
				endDate: new Date(Date.now() + 3 * 86400000),
				timezone: TZ,
			});
			await TestDataFactory.createTestParticipant(retreat.id, { type: 'walker' } as any);

			const seq = await svc.createSequence({
				name: 'Última hora',
				retreatId: retreat.id,
				trigger: 'days_before_retreat',
				audience: 'walker',
				steps: [{ stepOrder: 0, offsetDays: 1, sendHour: 9, templateType: 'GENERAL', channel: 'whatsapp' } as any],
			});

			expect(await svc.enrollSequence(seq)).toBe(1);
		});

		it('days_after_retreat vencido DENTRO de la ventana de gracia: isRetreatClosed no basta, el guard sí', async () => {
			// Retiro que terminó hace 10 días: la gracia de 30 días mantiene el
			// retiro "abierto", pero un paso a +5 días ya pasó → suprimido.
			const retreat = await TestDataFactory.createTestRetreat({
				startDate: new Date(Date.now() - 12 * 86400000),
				endDate: new Date(Date.now() - 10 * 86400000),
				timezone: TZ,
			});
			await TestDataFactory.createTestParticipant(retreat.id, { type: 'walker' } as any);

			const seq = await svc.createSequence({
				name: 'Post-retiro tardío',
				retreatId: retreat.id,
				trigger: 'days_after_retreat',
				audience: 'walker',
				steps: [{ stepOrder: 0, offsetDays: 5, sendHour: 9, templateType: 'GENERAL', channel: 'email' } as any],
			});

			expect(await svc.enrollSequence(seq)).toBe(0);
			expect(await countRows(seq.id)).toBe(0);
		});

		it('participant_created: alta de ayer materializa, alta de hace 5 días se suprime', async () => {
			const retreat = await TestDataFactory.createTestRetreat({
				startDate: new Date(Date.now() + 30 * 86400000),
				timezone: TZ,
			});
			await TestDataFactory.createTestParticipant(retreat.id, {
				type: 'walker',
				email: 'alta-ayer@example.com',
				registrationDate: new Date(Date.now() - 1 * 86400000),
			} as any);
			const old = await TestDataFactory.createTestParticipant(retreat.id, {
				type: 'walker',
				email: 'alta-vieja@example.com',
				registrationDate: new Date(Date.now() - 5 * 86400000),
			} as any);
			// The anchor is the join to THIS retreat: date it like the registration.
			await backdateJoin(retreat.id, old.id, 5);

			const seq = await svc.createSequence({
				name: 'Bienvenida al alta',
				retreatId: retreat.id,
				trigger: 'participant_created',
				audience: 'walker',
				steps: [{ stepOrder: 0, offsetDays: 0, sendHour: 9, templateType: 'WALKER_WELCOME', channel: 'email' } as any],
			});

			// Sólo el participante con 1 día de rezago: el de 5 se suprimió.
			expect(await svc.enrollSequence(seq)).toBe(1);
			const rows = await AppDataSource.getRepository(ScheduledMessage).find({
				where: { sequenceId: seq.id },
				relations: ['participant'],
			});
			expect(rows).toHaveLength(1);
			expect((rows[0].participant as Participant).email).toBe('alta-ayer@example.com');
		});

		it('participant_created: a returning person who joins today gets the welcome (Veracruz XXIV, 2026-12-19)', async () => {
			// Their global record is from a registration months ago; the retreat
			// join is today. Anchoring on the old record dropped the welcome.
			const retreat = await TestDataFactory.createTestRetreat({
				startDate: new Date(Date.now() + 60 * 86400000),
				timezone: TZ,
			});
			const returning = await TestDataFactory.createTestParticipant(retreat.id, {
				type: 'walker',
				email: 'vuelve@example.com',
				registrationDate: new Date(Date.now() - 120 * 86400000),
			} as any);

			const seq = await svc.createSequence({
				name: 'Bienvenida al alta',
				retreatId: retreat.id,
				trigger: 'participant_created',
				audience: 'walker',
				steps: [{ stepOrder: 0, offsetDays: 0, sendHour: 9, templateType: 'WALKER_WELCOME', channel: 'email' } as any],
			});

			expect(await svc.enrollSequence(seq)).toBe(1);
			const [row] = await AppDataSource.getRepository(ScheduledMessage).find({ where: { sequenceId: seq.id } });
			expect(row.participantId).toBe(returning.id);
		});

		it('participant_created: registering again with an old record queues every registration message', async () => {
			// The real registration, not hand-made rows: it reuses the record found
			// by email and keeps its old registrationDate.
			const past = await TestDataFactory.createTestRetreat({
				startDate: new Date(Date.now() - 100 * 86400000),
				endDate: new Date(Date.now() - 98 * 86400000),
				timezone: TZ,
			});
			const old = await TestDataFactory.createTestParticipant(past.id, {
				type: 'walker',
				email: 'returning@example.com',
				registrationDate: new Date(Date.now() - 120 * 86400000),
			} as any);
			await backdateJoin(past.id, old.id, 120);
			const next = await TestDataFactory.createTestRetreat({
				startDate: new Date(Date.now() + 60 * 86400000),
				endDate: new Date(Date.now() + 62 * 86400000),
				timezone: TZ,
				isPublic: true,
			});
			await svc.createDefaultMessageSequencesForRetreat(next);

			const run = jest.spyOn(messageSequenceService, 'runForRetreat');
			const { id, registrationDate, lastUpdatedDate, retreatId, ...sameData } = old as any;
			const registered = await createParticipant({
				...sameData,
				type: 'walker',
				retreatId: next.id,
				invitedBy: 'Inviter',
				inviterCellPhone: '5550001111',
			});
			await run.mock.results[0].value;
			run.mockRestore();

			expect(registered.id).toBe(old.id);
			const rows = await AppDataSource.getRepository(ScheduledMessage).find({
				where: { participantId: old.id },
				relations: ['sequence'],
			});
			expect(rows.map((r) => r.sequence.name).sort()).toEqual([
				'Aviso al invitador (nuevo caminante)',
				'Aviso de privacidad',
				'Bienvenida al caminante',
			]);
			expect(new Set(rows.map((r) => r.retreatId))).toEqual(new Set([next.id]));
			// The hourly run afterwards does not queue them twice
			expect(await svc.enrollAll()).toBe(0);
		});

		describe('leaving the waiting list', () => {
			/** A walker who has been on the waiting list for `days`, in a retreat with the default sequences. */
			const waitingFor = async (days: number) => {
				const retreat = await TestDataFactory.createTestRetreat({
					startDate: new Date(Date.now() + 60 * 86400000),
					endDate: new Date(Date.now() + 62 * 86400000),
					timezone: TZ,
				});
				await svc.createDefaultMessageSequencesForRetreat(retreat);
				const participant = await TestDataFactory.createTestParticipant(retreat.id, {
					type: 'waiting',
					registrationDate: new Date(Date.now() - days * 86400000),
				} as any);
				await backdateJoin(retreat.id, participant.id, days);
				return { retreat, participant };
			};
			const queuedFor = async (participantId: string) =>
				(
					await AppDataSource.getRepository(ScheduledMessage).find({
						where: { participantId },
						relations: ['sequence'],
					})
				)
					.map((r) => r.sequence.name)
					.sort();

			it('queues the welcome when the place comes weeks after signing up', async () => {
				const { retreat, participant } = await waitingFor(20);
				await svc.enrollAll();
				expect(await queuedFor(participant.id)).toEqual([]);

				await updateParticipant(participant.id, { type: 'walker', contextRetreatId: retreat.id } as any);
				await svc.enrollAll();
				expect(await queuedFor(participant.id)).toEqual([
					'Aviso al invitador (nuevo caminante)',
					'Aviso de privacidad',
					'Bienvenida al caminante',
				]);
				expect(await svc.enrollAll()).toBe(0);
			});

			it('queues it for both spouses when one of a couple gets the place', async () => {
				const { retreat, participant } = await waitingFor(20);
				const spouse = await TestDataFactory.createTestParticipant(retreat.id, {
					type: 'waiting',
					registrationDate: new Date(Date.now() - 20 * 86400000),
				} as any);
				await backdateJoin(retreat.id, spouse.id, 20);
				await AppDataSource.query(
					`UPDATE retreat_participants SET spouseParticipantId = CASE participantId WHEN ? THEN ? ELSE ? END WHERE retreatId = ?`,
					[participant.id, spouse.id, participant.id, retreat.id],
				);

				await updateParticipant(participant.id, { type: 'walker', contextRetreatId: retreat.id } as any);
				await svc.enrollAll();
				expect(await queuedFor(participant.id)).toContain('Bienvenida al caminante');
				expect(await queuedFor(spouse.id)).toContain('Bienvenida al caminante');
			});

			it('is a one-off date: later edits do not move it', async () => {
				const { retreat, participant } = await waitingFor(20);
				const leftAt = async () =>
					(
						await AppDataSource.getRepository(RetreatParticipant).findOneByOrFail({
							participantId: participant.id,
							retreatId: retreat.id,
						})
					).leftWaitingListAt?.getTime() ?? null;

				await updateParticipant(participant.id, { type: 'waiting', contextRetreatId: retreat.id } as any);
				expect(await leftAt()).toBeNull();

				await updateParticipant(participant.id, { type: 'walker', contextRetreatId: retreat.id } as any);
				const first = await leftAt();
				expect(Math.abs(Date.now() - first!)).toBeLessThan(60000);

				await AppDataSource.query(
					`UPDATE retreat_participants SET leftWaitingListAt = '2026-01-01 12:00:00.000' WHERE participantId = ?`,
					[participant.id],
				);
				await updateParticipant(participant.id, { type: 'walker', contextRetreatId: retreat.id } as any);
				await updateParticipant(participant.id, { type: 'server', contextRetreatId: retreat.id } as any);
				expect(await leftAt()).toBe(Date.UTC(2026, 0, 1, 12));
			});
		});

		it('participant_created: a returning person who joined weeks ago is still not backfilled', async () => {
			const retreat = await TestDataFactory.createTestRetreat({
				startDate: new Date(Date.now() + 60 * 86400000),
				timezone: TZ,
			});
			const p = await TestDataFactory.createTestParticipant(retreat.id, {
				type: 'walker',
				email: 'vuelve-viejo@example.com',
				registrationDate: new Date(Date.now() - 120 * 86400000),
			} as any);
			await backdateJoin(retreat.id, p.id, 20);

			const seq = await svc.createSequence({
				name: 'Bienvenida al alta',
				retreatId: retreat.id,
				trigger: 'participant_created',
				audience: 'walker',
				steps: [{ stepOrder: 0, offsetDays: 0, sendHour: 9, templateType: 'WALKER_WELCOME', channel: 'email' } as any],
			});

			expect(await svc.enrollSequence(seq)).toBe(0);
		});
	});

	/**
	 * M5 — the manual "Ejecutar" no longer drops past steps silently: it reports
	 * them (`pastSteps`) and schedules them for now only when the coordinator
	 * confirms them in `sendNowStepIds`. The cron path (`enrollSequence`) is
	 * covered above and keeps suppressing.
	 */
	describe('M5 — runForRetreat with past-dated steps', () => {
		const repo = () => AppDataSource.getRepository(ScheduledMessage);

		async function seedPastStepSequence(opts: { walkers?: number; startInDays?: number } = {}) {
			const startInDays = opts.startInDays ?? 3;
			const retreat = await TestDataFactory.createTestRetreat({
				startDate: new Date(Date.now() + startInDays * 86400000),
				endDate: new Date(Date.now() + (startInDays + 2) * 86400000),
				timezone: TZ,
			});
			const participants: Participant[] = [];
			for (let i = 0; i < (opts.walkers ?? 2); i++) {
				participants.push(
					await TestDataFactory.createTestParticipant(retreat.id, {
						type: 'walker',
						email: `m5-${retreat.id.slice(0, 8)}-${i}@example.com`,
					} as any),
				);
			}
			const templates = AppDataSource.getRepository(MessageTemplate);
			await templates.save(
				templates.create({
					name: 'Aviso',
					type: 'GENERAL' as any,
					message: 'Hola {participant.firstName}',
					retreatId: retreat.id,
					scope: 'retreat',
				}),
			);
			const seq = await svc.createSequence({
				name: 'Último aviso',
				retreatId: retreat.id,
				trigger: 'days_before_retreat',
				audience: 'walker',
				steps: [
					// 20 days before a retreat a few days away: already past.
					{ stepOrder: 0, offsetDays: 20, sendHour: 9, templateType: 'GENERAL', channel: 'whatsapp' } as any,
					// 1 day before: still ahead.
					{ stepOrder: 1, offsetDays: 1, sendHour: 9, templateType: 'GENERAL', channel: 'whatsapp' } as any,
				],
			});
			const pastStep = seq.steps!.find((s) => s.stepOrder === 0)!;
			return { retreat, participants, seq, pastStep };
		}

		it('without confirmation: reports the past step with its head-count and schedules nothing for it', async () => {
			const { retreat, seq, pastStep } = await seedPastStepSequence();

			const result = await svc.runForRetreat(retreat.id);

			expect(result.pastSteps).toEqual([
				expect.objectContaining({
					sequenceId: seq.id,
					sequenceName: 'Último aviso',
					stepId: pastStep.id,
					stepOrder: 0,
					channel: 'whatsapp',
					count: 2,
				}),
			]);
			expect(new Date(result.pastSteps[0].scheduledFor).getTime()).toBeLessThan(Date.now());
			const rows = await repo().find({ where: { sequenceId: seq.id } });
			// Only the future step materialized, one row per walker.
			expect(rows.filter((r) => r.stepId === pastStep.id)).toHaveLength(0);
			expect(rows).toHaveLength(2);
		});

		it('with confirmation: schedules the past step for now and queues it in the same run', async () => {
			const { retreat, seq, pastStep } = await seedPastStepSequence();

			const result = await svc.runForRetreat(retreat.id, { sendNowStepIds: [pastStep.id] });

			expect(result.pastSteps).toEqual([]);
			expect(result.processed).toBe(2);
			const rows = await repo().find({ where: { sequenceId: seq.id, stepId: pastStep.id } });
			expect(rows).toHaveLength(2);
			for (const row of rows) {
				expect(row.status).toBe('queued');
				// Due now, not on its original date (~17 days ago).
				expect(new Date(row.scheduledFor).getTime()).toBeGreaterThan(Date.now() - 86400000);
			}
		});

		it('people who already have the past step are neither counted nor duplicated', async () => {
			const { retreat, participants, seq, pastStep } = await seedPastStepSequence();
			await repo().save(
				repo().create({
					sequenceId: seq.id,
					stepId: pastStep.id,
					participantId: participants[0].id,
					retreatId: retreat.id,
					channel: 'whatsapp',
					templateType: 'GENERAL',
					scheduledFor: new Date(Date.now() - 5 * 86400000),
					status: 'sent',
				} as any),
			);

			const report = await svc.runForRetreat(retreat.id);
			expect(report.pastSteps[0].count).toBe(1);

			await svc.runForRetreat(retreat.id, { sendNowStepIds: [pastStep.id] });
			const rows = await repo().find({ where: { stepId: pastStep.id } });
			expect(rows).toHaveLength(2);
			expect(rows.filter((r) => r.participantId === participants[0].id)).toHaveLength(1);
		});

		it('a confirmed step id from another retreat is ignored', async () => {
			const a = await seedPastStepSequence({ walkers: 1 });
			const b = await seedPastStepSequence({ walkers: 1 });

			await svc.runForRetreat(a.retreat.id, { sendNowStepIds: [b.pastStep.id] });

			expect(await repo().count({ where: { stepId: b.pastStep.id } })).toBe(0);
			expect(await repo().count({ where: { stepId: a.pastStep.id } })).toBe(0);
		});

		it('a closed retreat is never caught up, even with confirmation', async () => {
			// Ended 8 days ago: isRetreatClosed wins over the confirmation.
			const { retreat, pastStep } = await seedPastStepSequence({ walkers: 1, startInDays: -10 });

			const result = await svc.runForRetreat(retreat.id, { sendNowStepIds: [pastStep.id] });

			expect(result.pastSteps).toEqual([]);
			expect(await repo().count({ where: { stepId: pastStep.id } })).toBe(0);
		});

		/**
		 * Aviso de alta tardía (mejora 1): `listPastDueSteps` alimenta el banner
		 * de la UI. Mismo reporte que "Ejecutar", pero SIN `processDue`:
		 * consultar no debe enviar ni encolar nada.
		 */
		it('listPastDueSteps reporta el paso suprimido y deja todo pending (no corre processDue)', async () => {
			const { retreat, seq, pastStep } = await seedPastStepSequence();

			const report = await svc.listPastDueSteps(retreat.id);

			expect(report).toHaveLength(1);
			expect(report[0]).toEqual(expect.objectContaining({ stepId: pastStep.id, count: 2 }));
			const rows = await repo().find({ where: { sequenceId: seq.id } });
			// El paso futuro se materializa (el mismo trabajo idempotente del
			// cron), pero queda pending: el check no encola ni envía nada.
			expect(rows).toHaveLength(2);
			for (const row of rows) {
				expect(row.stepId).not.toBe(pastStep.id);
				expect(row.status).toBe('pending');
			}
		});

		it('listPastDueSteps no reporta secuencias inactivas (sus pendientes están congelados, no en gap)', async () => {
			const { retreat } = await seedPastStepSequence();
			await svc.createSequence({
				name: 'Pausada vencida',
				retreatId: retreat.id,
				trigger: 'days_before_retreat',
				audience: 'walker',
				isActive: false,
				steps: [{ stepOrder: 0, offsetDays: 20, sendHour: 9, templateType: 'GENERAL', channel: 'whatsapp' } as any],
			});

			const report = await svc.listPastDueSteps(retreat.id);

			// Sólo la secuencia activa del seed; la inactiva no reporta.
			expect(report).toHaveLength(1);
			expect(report[0].sequenceName).toBe('Último aviso');
		});

		it('listPastDueSteps deja de reportar en cuanto el coordinador ejecuta el paso', async () => {
			const { retreat, pastStep } = await seedPastStepSequence();

			await svc.runForRetreat(retreat.id, { sendNowStepIds: [pastStep.id] });
			const report = await svc.listPastDueSteps(retreat.id);

			expect(report).toEqual([]);
		});
	});
});

// Tipos de apoyo para que tsc no reclame los fixtures sin uso en producción.
export type { Retreat, MessageSequence };
