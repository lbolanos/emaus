import { DataSource } from 'typeorm';
import { AppDataSource } from '../data-source';
import { TestDataFactory } from './test-utils/testDataFactory';
import { UniquePhonePerCommunity20260521170000 } from '../migrations/sqlite/20260521170000_UniquePhonePerCommunity';
import { House } from '../entities/house.entity';
import { Bed } from '../entities/bed.entity';
import { Retreat } from '../entities/retreat.entity';
import { WhatsappBridgeLink } from '../entities/whatsappBridgeLink.entity';
import { WhatsappInboxMessage } from '../entities/whatsappInboxMessage.entity';
import { WhatsappInboxReadState } from '../entities/whatsappInboxReadState.entity';
import { RetreatBed } from '../entities/retreatBed.entity';
import { TableMesa } from '../entities/tableMesa.entity';
import { Participant } from '../entities/participant.entity';
import { User } from '../entities/user.entity';
import { Responsability } from '../entities/responsability.entity';
import { MessageTemplate } from '../entities/messageTemplate.entity';
import { FlyerTemplate } from '../entities/flyerTemplate.entity';
import { InventoryCategory } from '../entities/inventoryCategory.entity';
import { InventoryTeam } from '../entities/inventoryTeam.entity';
import { InventoryItem } from '../entities/inventoryItem.entity';
import { RetreatInventory } from '../entities/retreatInventory.entity';
import { RetreatInventoryHistory } from '../entities/retreatInventoryHistory.entity';
import { Role } from '../entities/role.entity';
import { UserRole } from '../entities/userRole.entity';
import { RolePermission } from '../entities/rolePermission.entity';
import { UserRetreat } from '../entities/userRetreat.entity';
import { Permission } from '../entities/permission.entity';
import { Migration } from '../entities/migration.entity';
import { Payment } from '../entities/payment.entity';
import { ParticipantDebt } from '../entities/participantDebt.entity';
import { GlobalMessageTemplate } from '../entities/globalMessageTemplate.entity';
import { ParticipantCommunication } from '../entities/participantCommunication.entity';
import { TelemetryMetric } from '../entities/telemetryMetric.entity';
import { TelemetryEvent } from '../entities/telemetryEvent.entity';
import { TelemetrySession } from '../entities/telemetrySession.entity';
import { TelemetryDashboard } from '../entities/telemetryDashboard.entity';
import { Tag } from '../entities/tag.entity';
import { ParticipantTag } from '../entities/participantTag.entity';
import { AuditLog } from '../entities/auditLog.entity';
import { CommunityAuditLog } from '../entities/communityAuditLog.entity';
import { CommunityDuplicateDismissal } from '../entities/communityDuplicateDismissal.entity';
import { DomainAuditLog } from '../entities/domainAuditLog.entity';
import { IdempotencyKey } from '../entities/idempotencyKey.entity';
// Note: RoleRequest and PermissionOverride excluded due to SQLite incompatibility
// They use 'timestamp' and 'json' types which PostgreSQL supports but SQLite doesn't
import { Session } from '../entities/session.entity';
import { Community } from '../entities/community.entity';
import { CommunityMember } from '../entities/communityMember.entity';
import { CommunityMeeting } from '../entities/communityMeeting.entity';
import { CommunityAttendance } from '../entities/communityAttendance.entity';
import { CommunityMeetingPhotoTag } from '../entities/communityMeetingPhotoTag.entity';
import { CommunityAdmin } from '../entities/communityAdmin.entity';
import { UserProfile } from '../entities/userProfile.entity';
import { Follow } from '../entities/follow.entity';
import { Friend } from '../entities/friend.entity';
import { UserActivity } from '../entities/userActivity.entity';
import { Testimonial } from '../entities/testimonial.entity';
import { RetreatParticipant } from '../entities/retreatParticipant.entity';
import { ServiceTeam } from '../entities/serviceTeam.entity';
import { ServiceTeamMember } from '../entities/serviceTeamMember.entity';
import { RetreatShirtType } from '../entities/retreatShirtType.entity';
import { ParticipantShirtSize } from '../entities/participantShirtSize.entity';
import { RetreatShirtTypeSizePrice } from '../entities/retreatShirtTypeSizePrice.entity';
import { SavedSegment } from '../entities/savedSegment.entity';
import { MessageSequence } from '../entities/messageSequence.entity';
import { SequenceStep } from '../entities/sequenceStep.entity';
import { ScheduledMessage } from '../entities/scheduledMessage.entity';
import { ParticipantFollowUp } from '../entities/participantFollowUp.entity';
import { CrmTask } from '../entities/crmTask.entity';
import { ParticipantNote } from '../entities/participantNote.entity';
import { GlobalMessageSequence } from '../entities/globalMessageSequence.entity';
import { GlobalSequenceStep } from '../entities/globalSequenceStep.entity';
import { Letter } from '../entities/letter.entity';
import { PaymentReceiptClaim } from '../entities/paymentReceiptClaim.entity';
import { ParticipantEmailProof } from '../entities/participantEmailProof.entity';
import { LetterAttachment } from '../entities/letterAttachment.entity';
import { ScheduleTemplate } from '../entities/scheduleTemplate.entity';
import { ScheduleTemplateSet } from '../entities/scheduleTemplateSet.entity';
import { ResponsabilityAttachment } from '../entities/responsabilityAttachment.entity';
import { ResponsabilityAttachmentHistory } from '../entities/responsabilityAttachmentHistory.entity';
import { RetreatScheduleItem } from '../entities/retreatScheduleItem.entity';
import { RetreatScheduleItemResponsable } from '../entities/retreatScheduleItemResponsable.entity';
import { PreRetreatTaskTemplateSet } from '../entities/preRetreatTaskTemplateSet.entity';
import { PreRetreatTaskTemplate } from '../entities/preRetreatTaskTemplate.entity';
import { RetreatPreRetreatTask } from '../entities/retreatPreRetreatTask.entity';
import { RetreatPreparation } from '../entities/retreatPreparation.entity';
import { RetreatPreparationDocument } from '../entities/retreatPreparationDocument.entity';
import { SantisimoSlot } from '../entities/santisimoSlot.entity';
import { SantisimoSignup } from '../entities/santisimoSignup.entity';
import { ParticipantAvailability } from '../entities/participantAvailability.entity';
import { RetreatMemoryPhoto } from '../entities/retreatMemoryPhoto.entity';
import { RetreatMemorySong } from '../entities/retreatMemorySong.entity';
import { ChatConversation } from '../entities/chatConversation.entity';
import { ApiToken } from '../entities/apiToken.entity';

const entities = [
	Session,
	House,
	Bed,
	Retreat,
	RetreatBed,
	TableMesa,
	Participant,
	User,
	UserProfile,
	Follow,
	Friend,
	UserActivity,
	Testimonial,
	RetreatParticipant,
	Responsability,
	MessageTemplate,
	FlyerTemplate,
	GlobalMessageTemplate,
	InventoryCategory,
	InventoryTeam,
	InventoryItem,
	RetreatInventory,
	RetreatInventoryHistory,
	Role,
	UserRole,
	RolePermission,
	UserRetreat,
	Permission,
	Migration,
	Payment,
	ParticipantDebt,
	ParticipantCommunication,
	TelemetryMetric,
	TelemetryEvent,
	TelemetrySession,
	TelemetryDashboard,
	Tag,
	ParticipantTag,
	AuditLog,
	CommunityAuditLog,
	CommunityDuplicateDismissal,
	DomainAuditLog,
	IdempotencyKey,
	Community,
	CommunityMember,
	CommunityMeeting,
	CommunityAttendance,
	CommunityAdmin,
	CommunityMeetingPhotoTag,
	ServiceTeam,
	ServiceTeamMember,
	RetreatShirtType,
	ParticipantShirtSize,
	RetreatShirtTypeSizePrice,
	ScheduleTemplate,
	ScheduleTemplateSet,
	ResponsabilityAttachment,
	ResponsabilityAttachmentHistory,
	RetreatScheduleItem,
	RetreatScheduleItemResponsable,
	PreRetreatTaskTemplateSet,
	PreRetreatTaskTemplate,
	RetreatPreRetreatTask,
	RetreatPreparation,
	RetreatPreparationDocument,
	SantisimoSlot,
	SantisimoSignup,
	ParticipantAvailability,
	RetreatMemoryPhoto,
	RetreatMemorySong,
	ChatConversation,
	ApiToken,
	SavedSegment,
	MessageSequence,
	SequenceStep,
	ScheduledMessage,
	ParticipantFollowUp,
	CrmTask,
	ParticipantNote,
	GlobalMessageSequence,
	GlobalSequenceStep,
	Letter,
	LetterAttachment,
	PaymentReceiptClaim,
	ParticipantEmailProof,
	// WhatsApp inbox bridge (specs/whatsapp-inbox)
	WhatsappBridgeLink,
	WhatsappInboxMessage,
	WhatsappInboxReadState,
];

// Test database configuration - will be created in setupTestDatabase
let testDataSource: DataSource | null = null;

// Helper to get or create test data source
function getTestDataSourceConfig() {
	return {
		// Mismo driver que producción (ver getDatabaseConfig). Esta config es
		// independiente de la de prod, así que si divergen los tests ejercitan un
		// driver que ya nadie usa — justo el hueco por el que se coló la carrera de
		// transacciones del incidente 2026-08-24. Mantenerlos en sincronía.
		type: 'better-sqlite3' as const,
		database: ':memory:',
		synchronize: true, // Auto-create schema for tests
		logging: false,
		entities,
		dropSchema: true, // Drop and recreate schema between test runs
		subscribers: [],
		// Disable foreign key constraints for easier test cleanup
		extra: {
			cache: 'shared',
		},
		// Disable foreign keys for tests
		connectTimeout: 60000,
	};
}

export async function setupTestDatabase() {
	// Check if already initialized to handle multiple describe blocks calling this
	if (testDataSource && testDataSource.isInitialized) {
		// Ensure TestDataFactory has the reference
		TestDataFactory.setDataSource(testDataSource);
		return testDataSource;
	}

	// Create test data source dynamically inside the function
	// This ensures TypeORM decorators have been processed
	testDataSource = new DataSource(getTestDataSourceConfig());

	await testDataSource.initialize();

	// Build metadata explicitly to ensure all entities are registered
	// This is critical for TypeORM to have complete metadata before any repository operations
	await testDataSource.buildMetadatas();

	// Schema objects that live only in migrations: synchronize never creates them.
	// This one is installed for the whole suite because any member insert can hit it;
	// missing it let a 500 reach prod on 2026-10-22. Other migration-only indexes are
	// still absent and get installed per test (skill sqlite-migrations).
	const migrationRunner = testDataSource.createQueryRunner();
	try {
		await new UniquePhonePerCommunity20260521170000().up(migrationRunner);
	} finally {
		await migrationRunner.release();
	}

	// Debug: Check what metadata was built
	console.log(
		'[TEST-SETUP] Built metadata for entities:',
		testDataSource.entityMetadatas.map((m: any) => m.name),
	);

	// CRITICAL FIX: Override getMetadata on testDataSource itself
	// This ensures repositories created from testDataSource can find entity metadata
	Object.defineProperty(testDataSource, 'getMetadata', {
		value: function (target: Function | string) {
			// First try to find by name if target is a string
			if (typeof target === 'string') {
				const metadata = testDataSource.entityMetadatas.find((m: any) => m.name === target);
				if (metadata) return metadata;
				// Fallback: match by table name so raw .from('table_name', alias) calls work.
				const byTableName = testDataSource.entityMetadatas.find(
					(m: any) => m.tableName === target || m.tablePath === target,
				);
				if (byTableName) return byTableName;
			}
			// Try to find by target function
			if (typeof target === 'function') {
				const metadata = testDataSource.entityMetadatas.find((m: any) => m.target === target);
				if (metadata) return metadata;
				// Also try by name if the function has a name property
				if (target.name) {
					const metadataByName = testDataSource.entityMetadatas.find(
						(m: any) => m.name === target.name,
					);
					if (metadataByName) return metadataByName;
				}
			}
			// If not found, throw descriptive error
			const targetName =
				typeof target === 'string' ? target : (target as any).name || String(target);
			throw new Error(
				`No metadata for "${targetName}" was found. Available entities: ${testDataSource.entityMetadatas.map((m: any) => m.name).join(', ')}`,
			);
		},
		writable: true,
		configurable: true,
	});

	// Swap AppDataSource to use the test database for services
	// This is a workaround for services that use AppDataSource directly
	Object.assign(AppDataSource, {
		isInitialized: true,
		driver: testDataSource.driver,
		options: testDataSource.options,
		manager: testDataSource.manager,
		queries: testDataSource.queries,
		subscribers: testDataSource.subscribers,
		relations: testDataSource.relations,
	});

	// Swap getRepository to use test data source repositories
	AppDataSource.getRepository = testDataSource.getRepository.bind(testDataSource);

	// Also swap the metadata getter to ensure repositories can find entity metadata
	Object.defineProperty(AppDataSource, 'entityMetadatas', {
		get() {
			return testDataSource.entityMetadatas;
		},
		configurable: true,
	});

	// CRITICAL: Also override getMetadata on AppDataSource to match testDataSource
	// This ensures repositories created via AppDataSource.getRepository can find metadata
	Object.defineProperty(AppDataSource, 'getMetadata', {
		value: function (target: Function | string) {
			// First try to find by name if target is a string
			if (typeof target === 'string') {
				const metadata = testDataSource.entityMetadatas.find((m: any) => m.name === target);
				if (metadata) return metadata;
				// Fallback: match by table name so raw .from('table_name', alias) calls work.
				const byTableName = testDataSource.entityMetadatas.find(
					(m: any) => m.tableName === target || m.tablePath === target,
				);
				if (byTableName) return byTableName;
			}
			// Try to find by target function
			if (typeof target === 'function') {
				const metadata = testDataSource.entityMetadatas.find((m: any) => m.target === target);
				if (metadata) return metadata;
				// Also try by name if the function has a name property
				if (target.name) {
					const metadataByName = testDataSource.entityMetadatas.find(
						(m: any) => m.name === target.name,
					);
					if (metadataByName) return metadataByName;
				}
			}
			// If not found, throw descriptive error
			const targetName =
				typeof target === 'string' ? target : (target as any).name || String(target);
			throw new Error(
				`No metadata for "${targetName}" was found. Available entities: ${testDataSource.entityMetadatas.map((m: any) => m.name).join(', ')}`,
			);
		},
		writable: true,
		configurable: true,
	});

	// Set the testDataSource in TestDataFactory so tests can access it
	TestDataFactory.setDataSource(testDataSource);

	return testDataSource;
}

export async function teardownTestDatabase() {
	if (testDataSource && testDataSource.isInitialized) {
		await testDataSource.destroy();
		testDataSource = null;
	}
}

export async function clearTestData() {
	if (!testDataSource || !testDataSource.isInitialized) {
		return;
	}

	// Clear tables in dependency order (children before parents)
	// This respects foreign key constraints
	const clearOrder = [
		// MCP tokens (specs/mcp-server): antes de users (FK CASCADE).
		'api_token',
		// WhatsApp inbox bridge: messages/read-state before their link.
		'whatsapp_inbox_message',
		'whatsapp_inbox_read_state',
		'whatsapp_bridge_link',
		// Cartas de familias (specs/letters-email): hijas primero — letters
		// referencia retreat_participants, que se limpia más abajo.
		'letter_attachments',
		'letters',
		// Receipt claims point at retreat, participant, payment and user.
		'payment_receipt_claims',
		'participant_email_proof',
		'community_attendance',
		'community_meeting_photo_tag',
		'community_meeting',
		'community_duplicate_dismissal',
		'community_member',
		'community_admin',
		'community',
		'user_activity',
		'testimonials',
		'follow',
		'friend',
		'user_profile',
		'payment',
		'participant_tag',
		'participant_communication',
		'retreat_participants',
		'participant',
		'user_retreat',
		'role_request',
		'permission_override',
		'retreat_inventory',
		'retreat_bed',
		'table_mesa',
		'message_template',
		'tag',
		'retreat',
		'inventory_item',
		'inventory_category',
		'inventory_team',
		'house',
		'user_role',
		'role_permission',
		'users',
		'role',
		'permission',
		'audit_log',
		'domain_audit_log',
		'session',
		'telemetry_event',
		'telemetry_metric',
		'telemetry_session',
		'telemetry_dashboard',
	];

	for (const tableName of clearOrder) {
		try {
			await testDataSource.query(`DELETE FROM ${tableName};`);
		} catch (error) {
			// Table might not exist or already empty, continue
		}
	}
}
