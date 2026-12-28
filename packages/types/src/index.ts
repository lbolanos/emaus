import { z } from 'zod';
import { partialForUpdate } from './partial';
import { httpUrlSchema, optionalHttpUrlSchema } from './url';
import { normalizeEmail } from './text';
import {
	FLYER_LAYOUT_VERSION,
	FLYER_TEXT_MAX,
	flyerBlockLayoutBaseSchema,
	flyerBlockStyleSchema,
	flyerImagesSchema,
	flyerThemeSchema,
} from './flyer';

// Base UUID schema for reuse
const idSchema = z.guid();

// Correos capturados en formularios: el autocompletado del celular pega espacios
// y caracteres invisibles que hacen fallar `.email()` con el correo viéndose
// correcto en pantalla. Se sanean antes de validar y se persisten ya limpios.
const requiredEmailSchema = z.preprocess(
	(val) => (typeof val === 'string' ? normalizeEmail(val) : val),
	z.string().min(1, 'Email is required').email(),
);
const optionalEmailSchema = z.preprocess((val) => {
	if (typeof val === 'string') {
		const normalized = normalizeEmail(val);
		return normalized === '' ? undefined : normalized;
	}
	return val === null ? undefined : val;
}, z.string().email({ message: 'Invalid email address' }).optional());

// Bed Schema
export const bedSchema = z.object({
	id: idSchema.optional(),
	roomNumber: z.string(),
	bedNumber: z.string(),
	floor: z.number().int().optional(),
	type: z.enum(['normal', 'litera_abajo', 'litera_arriba', 'colchon']),
	defaultUsage: z.enum(['caminante', 'servidor']),
	floorLabel: z.string().nullable().optional(),
	houseId: idSchema.optional(),
});
export type Bed = z.infer<typeof bedSchema>;

// House Schema
export const houseSchema = z.object({
	id: idSchema,
	name: z.string(),
	address1: z.string(),
	address2: z.string().optional(),
	city: z.string(),
	state: z.string(),
	zipCode: z.string(),
	country: z.string(),
	capacity: z.number().int().positive(),
	latitude: z.number().optional(),
	longitude: z.number().optional(),
	googleMapsUrl: optionalHttpUrlSchema,
	notes: z.string().optional(),
	timezone: z.string().min(1).default('America/Mexico_City'),
	floorLabels: z.record(z.string(), z.string()).optional(),
	beds: z.array(bedSchema).optional(),
});
export type House = z.infer<typeof houseSchema>;

// Room Schema
export const roomSchema = z.object({
	id: idSchema,
	roomNumber: z.string(),
	capacity: z.number().int().positive(),
	houseId: idSchema,
});
export type Room = z.infer<typeof roomSchema>;

// Flyer layout (v2): the body of the flyer is a set of blocks laid out in three
// managed cells. Header, banner and footer are fixed chrome, not blocks.
//
// The shared pieces (slots, layout base, images, block styles, theme) live in
// './flyer' so community.ts — which index.ts re-exports, closing the cycle — can
// build the meeting flyer schemas on top of them. This file keeps only what is
// retreat-specific: the block/text ids and the options object below.
export const flyerBlockIdSchema = z.enum([
	'intro',
	'startTime',
	'endTime',
	'location',
	'contact',
	'payment',
	'whatToBring',
	'registrationQr',
	// Free picture blocks; the URL lives in `images.image1` / `images.image2`
	'image1',
	'image2',
]);
export type FlyerBlockId = z.infer<typeof flyerBlockIdSchema>;

export const flyerBlockLayoutSchema = flyerBlockLayoutBaseSchema.extend({
	id: flyerBlockIdSchema,
});
export type FlyerBlockLayout = z.infer<typeof flyerBlockLayoutSchema>;

/**
 * The flyer's editable texts. Every one of them can be hidden outright, which is a
 * different thing from leaving its override empty: empty means "use the default
 * wording", hidden means "this line does not belong on my flyer".
 */
export const flyerTextKeySchema = z.enum([
	'catholicRetreatOverride',
	'emausForOverride',
	'weekendOfHopeOverride',
	'hopeOverride',
	'hopeQuoteOverride',
	'encounterDescriptionOverride',
	'dareToLiveItOverride',
	'arrivalTimeNoteOverride',
	'whatToBringOverride',
	'registerOverride',
	'scanToRegisterOverride',
	'comeOverride',
	'limitedCapacityOverride',
	'dontMissItOverride',
	'reservationNoteOverride',
]);
export type FlyerTextKey = z.infer<typeof flyerTextKeySchema>;

/** Which slot an uploaded flyer image is meant for; drives the resize bounds. */
export const flyerAssetKindSchema = z.enum([
	'bodyBackground',
	'headerBackground',
	'footerBackground',
	'logo',
	'image1',
	'image2',
]);
export type FlyerAssetKind = z.infer<typeof flyerAssetKindSchema>;

export const uploadFlyerAssetSchema = z.object({
	body: z.object({
		kind: flyerAssetKindSchema,
		// Same bound as the memory photos: ~4MB of string ≈ 3MB binary, leaving slack
		// over the imageService 2MB limit. Without it, an unvalidated string could be
		// stored and later served as if it were an image.
		dataUrl: z
			.string()
			.min(1)
			.max(4_000_000, { message: 'La imagen es demasiado grande' })
			.refine((d) => /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(d), {
				message: 'Debe ser una imagen (data URI base64)',
			}),
	}),
});
export type UploadFlyerAsset = z.infer<typeof uploadFlyerAssetSchema>['body'];

// Flyer Options Schema
// NOTE: z.object() silently drops undeclared keys, so any field that must survive
// PUT /retreats/:id has to be declared here.
export const flyerOptionsSchema = z.object({
	/** 1 = legacy (no `blocks`); 2 = block layout. Resolved on read, never migrated in place. */
	layoutVersion: z.number().int().min(1).max(FLYER_LAYOUT_VERSION).optional(),
	// Capped: there are only 10 block ids, and the canvas mounts a component per entry,
	// so an unbounded array would let one coordinator freeze the flyer for everyone else.
	blocks: z.array(flyerBlockLayoutSchema).max(32).optional(),
	images: flyerImagesSchema.optional(),
	/** Palette applied to every block, and the wash over the background image. */
	theme: flyerThemeSchema.optional(),
	/** Per-block overrides on top of the theme. Zod validates the keys against the enum. */
	blockStyles: z.partialRecord(flyerBlockIdSchema, flyerBlockStyleSchema).optional(),
	/** Texts left off the flyer entirely, as opposed to just not customised. */
	hiddenTexts: z.array(flyerTextKeySchema).max(30).optional(),

	titleOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	subtitleOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	cssStyles: z.record(z.string(), z.string().max(FLYER_TEXT_MAX)).optional(),
	// Legacy, read-only: superseded by showQrCodesLocation/Registration below, and by
	// blocks[].visible in v2. Kept so v1 rows keep parsing.
	showQrCodes: z.boolean().optional(),
	showQrCodesLocation: z.boolean().default(true),
	showQrCodesRegistration: z.boolean().default(true),
	/** Registration form, not the flyer design. Edited in the retreat modal. */
	showPickupInfo: z.boolean().default(true),

	// Declared but unused by the views; kept so existing rows keep parsing.
	catholicRetreat: z.string().max(FLYER_TEXT_MAX).optional(),
	emausFor: z.string().max(FLYER_TEXT_MAX).optional(),
	weekendOfHope: z.string().max(FLYER_TEXT_MAX).optional(),

	catholicRetreatOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	emausForOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	weekendOfHopeOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	// hopeOverride wins over titleOverride, and weekendOfHopeOverride over subtitleOverride.
	hopeOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	hopeQuoteOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	encounterDescriptionOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	dareToLiveItOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	arrivalTimeNoteOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	whatToBringOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	registerOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	scanToRegisterOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	goToRegistrationOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	limitedCapacityOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	dontMissItOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	reservationNoteOverride: z.string().max(FLYER_TEXT_MAX).optional(),
	comeOverride: z.string().max(FLYER_TEXT_MAX).optional(),
});
export type FlyerOptions = z.infer<typeof flyerOptionsSchema>;

/**
 * Reusable flyer designs. `personal` is visible only to its author; `community` to
 * every active admin of that community. A retreat has no link to a community, so the
 * scope is chosen when saving, never derived.
 */
export const flyerTemplateScopeSchema = z.enum(['personal', 'community']);
export type FlyerTemplateScope = z.infer<typeof flyerTemplateScopeSchema>;

export const flyerTemplateSchema = z.object({
	id: idSchema,
	name: z.string().trim().min(1, 'El nombre es obligatorio').max(255),
	scope: flyerTemplateScopeSchema,
	communityId: idSchema.nullable().optional(),
	createdBy: idSchema.nullable().optional(),
	layout: flyerOptionsSchema,
	createdAt: z.coerce.date(),
	updatedAt: z.coerce.date(),
});
export type FlyerTemplate = z.infer<typeof flyerTemplateSchema>;

export const createFlyerTemplateSchema = z.object({
	// createdAt/updatedAt/createdBy are set by the server; sending them back from a
	// read DTO is the usual source of surprise 400s.
	body: flyerTemplateSchema
		.omit({ id: true, createdBy: true, createdAt: true, updatedAt: true })
		.superRefine((data, ctx) => {
			if (data.scope === 'community' && !data.communityId) {
				ctx.addIssue({
					code: 'custom',
					path: ['communityId'],
					message: 'Elige la comunidad con la que se comparte',
				});
			}
		}),
});
export type CreateFlyerTemplate = z.infer<typeof createFlyerTemplateSchema>['body'];

/** Scope and community are immutable after creation: re-scoping would change who can see it. */
export const updateFlyerTemplateSchema = z.object({
	body: partialForUpdate(
		flyerTemplateSchema.omit({
			id: true,
			scope: true,
			communityId: true,
			createdBy: true,
			createdAt: true,
			updatedAt: true,
		}),
	),
	params: z.object({ id: idSchema }),
});
export type UpdateFlyerTemplate = z.infer<typeof updateFlyerTemplateSchema>['body'];

// Retreat Memory Photo (read) — `url` may be an S3 https URL or a base64 data URI
// (disk/base64 storage), so it is a plain string, not a strict URL.
export const retreatMemoryPhotoSchema = z.object({
	id: idSchema,
	retreatId: idSchema,
	url: z.string(),
	isPrimary: z.boolean(),
	sortOrder: z.number().int(),
	createdAt: z.coerce.date(),
	// 'gallery' = uploaded in the memories gallery; 'table' = a table group photo
	// synthesized from `tables.photoUrl` at read time (not a row of this table).
	source: z.enum(['gallery', 'table']).default('gallery'),
	// Display label — the table name ("Mesa 3") for source='table' items.
	label: z.string().nullable().optional(),
});
export type RetreatMemoryPhoto = z.infer<typeof retreatMemoryPhotoSchema>;

// Retreat Memory Song (read)
export const retreatMemorySongSchema = z.object({
	id: idSchema,
	retreatId: idSchema,
	url: z.string().url(),
	title: z.string().nullable().optional(),
	// 'manual' = agregada en el form de Recuerdos; 'mam' = importada del minuto a minuto.
	source: z.enum(['manual', 'mam']).default('manual'),
	isPrimary: z.boolean(),
	sortOrder: z.number().int(),
	createdAt: z.coerce.date(),
});
export type RetreatMemorySong = z.infer<typeof retreatMemorySongSchema>;

// Write schemas — only the fields the client actually sends. Derived/read-only
// fields (id, isPrimary, sortOrder, createdAt) are assigned server-side and must
// NOT be required in the request body (recurring 400 bug otherwise).
export const createRetreatMemoryPhotoSchema = z.object({
	// SECURITY: debe ser un data-URI de imagen y acotado en tamaño. Sin esto, en el
	// modo de almacenamiento por defecto (base64) se guardaba cualquier string sin
	// validar (DoS de almacenamiento / contenido no-imagen servido al render).
	// ~4MB de string ≈ 3MB binario, holgura sobre el límite de 2MB del imageService.
	photoData: z
		.string()
		.min(1)
		.max(4_000_000, { message: 'La imagen es demasiado grande' })
		.refine((d) => /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(d), {
			message: 'Debe ser una imagen (data URI base64)',
		}),
});
export type CreateRetreatMemoryPhoto = z.infer<typeof createRetreatMemoryPhotoSchema>;

// httpUrlSchema lives in './url' so the split schema files (community, user,
// house) can use it without a cycle through this barrel.
export { httpUrlSchema, optionalHttpUrlSchema, nullableHttpUrlSchema } from './url';

export const createRetreatMemorySongSchema = z.object({
	url: httpUrlSchema,
	title: z.string().trim().max(200).optional(),
});
export type CreateRetreatMemorySong = z.infer<typeof createRetreatMemorySongSchema>;

export const updateRetreatMemorySongSchema = partialForUpdate(createRetreatMemorySongSchema);
export type UpdateRetreatMemorySong = z.infer<typeof updateRetreatMemorySongSchema>;

// Hora de llegada en formato HH:MM (24h). Los campos son opcionales: el cliente
// suele enviar '' cuando no se captura, así que normalizamos ''/null a undefined
// antes de validar la regex (evita el falso "Validation error" al crear el retiro).
const arrivalTimeSchema = z.preprocess(
	(v) => (v === '' || v === null ? undefined : v),
	z
		.string()
		.regex(/^([01]?[0-9]|2[0-3]):[0-5][0-9]$/, 'Debe tener formato HH:MM (24h)')
		.optional(),
);

// Retreat Schema
export const retreatSchema = z.object({
	id: idSchema,
	// .trim() limpia espacios al borde en cada create/update (evita nombres como
	// "… | Mexico City " que rompen la confirmación por nombre y confunden al deduplicar).
	parish: z.string().trim(),
	startDate: z.coerce.date(),
	endDate: z.coerce.date(),
	houseId: idSchema,
	// Vínculo OPCIONAL con la comunidad que organiza el retiro. NULL = retiro sin
	// comunidad, que sigue siendo un caso válido y es el default. Estando puesto,
	// la pantalla de mesas puede leer la asistencia a reuniones del equipo
	// servidor para decidir a quién poner de líder.
	// El preprocess de '' es obligatorio: el formulario manda cadena vacía al
	// limpiar el selector y `idSchema.optional()` la rechazaría con un 400 —
	// mismo motivo que en `slug` y `externalRegistrationUrl` más abajo.
	communityId: z.preprocess(
		(v) => (v === '' ? null : v),
		idSchema.nullable().optional(),
	),
	openingNotes: z.string().optional(),
	closingNotes: z.string().optional(),
	thingsToBringNotes: z.string().optional(),
	contactPhones: z.string().optional(),
	cost: z.string().optional(),
	paymentInfo: z.string().optional(),
	paymentMethods: z.string().optional(),
	// Cobro del retiro para servidores + valor de una comida (paz y salvo v2).
	// El cobro del caminante es el campo `cost` existente.
	serverFeeAmount: z.number().nonnegative().nullable().optional(),
	mealCost: z.number().nonnegative().nullable().optional(),
	max_walkers: z.number().int().positive().optional(),
	max_servers: z.number().int().positive().optional(),
	retreat_type: z.enum(['men', 'women', 'couples', 'effeta']).optional(),
	// Configuración de retiros de parejas; solo se consulta cuando retreat_type='couples'.
	couplesShareRoom: z.boolean().optional(),
	couplesShareTable: z.boolean().optional(),
	retreat_number_version: z.string().optional(),
	// El slug va dentro de la URL pública del retiro y acaba interpolado en el
	// HTML del preview OG. Acotarlo aquí evita que un valor con comillas o
	// etiquetas llegue a ese HTML. Los 7 retiros existentes ya lo cumplen.
	// El preprocess de '' es obligatorio: el formulario manda cadena vacía
	// cuando el campo está en blanco, y `.regex().optional()` la rechazaría con
	// un 400 al crear el retiro (bug recurrente de este repo).
	slug: z.preprocess(
		(v) => (v === '' || v === null ? undefined : v),
		z
			.string()
			.regex(/^[a-z0-9-]+$/, 'El enlace solo admite minúsculas, números y guiones')
			.max(120)
			.optional(),
	),
	// Set when the parish runs walker registration on its own site. The value is
	// navigated to (window.location.replace) and encoded into the flyer QR, so it
	// goes through httpUrlSchema for the same reason retreat memory songs do.
	// '' maps to null so the field can be cleared; undefined leaves it untouched.
	externalRegistrationUrl: z.preprocess(
		(v) => (v === '' ? null : v),
		httpUrlSchema
			.refine((v) => v.length <= 500, 'El enlace es demasiado largo')
			.nullable()
			.optional(),
	),
	isPublic: z.boolean().default(false),
	// La inscripción pública va independiente de la visibilidad: isPublic pone
	// el retiro en la landing, registrationOpen habilita el POST de inscripción.
	// Así un retiro puede anunciarse con sus fechas sin abrir inscripciones.
	// OJO: el middleware NO asigna el body parseado, así que al CREAR el valor
	// efectivo lo decide el default del entity (retreat.entity.ts, false); este
	// default documenta la intención y cubre clientes que lean el parsed body.
	registrationOpen: z.boolean().default(false),
	roleInvitationEnabled: z.boolean().default(true),
	walkerArrivalTime: arrivalTimeSchema,
	serverArrivalTimeFriday: arrivalTimeSchema,
	flyer_options: flyerOptionsSchema.optional(),
	memoryPhotoUrl: z.string().url().optional().or(z.literal('')),
	musicPlaylistUrl: z.string().url().optional().or(z.literal('')),
	// Read-only galleries (loaded via relations). Derived primary fields above
	// (memoryPhotoUrl/musicPlaylistUrl) mirror the item marked isPrimary.
	memoryPhotos: z.array(retreatMemoryPhotoSchema).optional(),
	memorySongs: z.array(retreatMemorySongSchema).optional(),
	notifyParticipant: z.boolean().default(true),
	notifyInviter: z.boolean().default(true),
	notifyPalanqueros: z
		.array(z.number().int().min(1).max(3))
		.transform((arr) => [...new Set(arr)])
		.optional(),
	createdBy: z.guid().optional(),
	santisimoEnabled: z.boolean().optional(),
	timezone: z.string().nullable().optional(),
	closingChurchName: z.string().nullable().optional(),
	closingChurchAddress: z.string().nullable().optional(),
	closingChurchLatitude: z.number().nullable().optional(),
	closingChurchLongitude: z.number().nullable().optional(),
});
export type Retreat = z.infer<typeof retreatSchema>;

// Table Schema
export const tableSchema = z.object({
	id: idSchema,
	name: z.string(),
	retreatId: idSchema,
});
export type Table = z.infer<typeof tableSchema>;

// Responsability Schema
export enum ResponsabilityType {
	LIDER = 'lider',
	COLIDER = 'colider',
	SERVIDOR = 'servidor',
	MUSICA = 'musica',
	ORACION = 'oracion',
	LIMPIEZA = 'limpieza',
	COCINA = 'cocina',
	CHARLISTA = 'charlista',
	OTRO = 'otro',
}

/**
 * Spanish labels for ResponsabilityType, shown to servers inside WhatsApp
 * messages ({assignments.*} rosters). Single source of truth shared by the
 * web builder and the sequence engine's backend mirror.
 */
export const RESPONSABILITY_TYPE_LABELS: Record<ResponsabilityType, string> = {
	[ResponsabilityType.LIDER]: 'Liderazgo de mesa',
	[ResponsabilityType.COLIDER]: 'Co-liderazgo de mesa',
	[ResponsabilityType.SERVIDOR]: 'Servicio',
	[ResponsabilityType.MUSICA]: 'Música',
	[ResponsabilityType.ORACION]: 'Oración',
	[ResponsabilityType.LIMPIEZA]: 'Limpieza',
	[ResponsabilityType.COCINA]: 'Cocina',
	[ResponsabilityType.CHARLISTA]: 'Charla',
	[ResponsabilityType.OTRO]: 'Otro',
};

export const responsabilitySchema = z.object({
	id: idSchema,
	name: z.string(),
	description: z.string().optional(),
	responsabilityType: z.enum(ResponsabilityType).default(ResponsabilityType.OTRO),
	isLeadership: z.boolean().default(false),
	priority: z.number().int().min(0).default(0),
	isActive: z.boolean().default(true),
	retreatId: idSchema,
	participant: z.lazy(() => participantSchema).optional(),
	participantId: idSchema.optional(),
	createdAt: z.date(),
	updatedAt: z.date(),
});
export type Responsability = z.infer<typeof responsabilitySchema>;

// RetreatBed Schema
export const retreatBedSchema = z.object({
	id: idSchema,
	roomNumber: z.string(),
	bedNumber: z.string(),
	floor: z.number().int().optional(),
	type: z.enum(['normal', 'litera_abajo', 'litera_arriba', 'colchon']),
	defaultUsage: z.enum(['caminante', 'servidor']),
	floorLabel: z.string().nullable().optional(),
	isActive: z.boolean().default(true),
	retreatId: idSchema,
	participantId: idSchema.nullable().optional(),
	participant: z.any().nullable().optional(), // Use any to avoid circular reference
});
export type RetreatBed = z.infer<typeof retreatBedSchema>;

// TableMesa Schema
export const tableMesaSchema = z.object({
	id: idSchema,
	name: z.string(),
	retreatId: idSchema,
	lider: z.any().nullable().optional(),
	colider1: z.any().nullable().optional(),
	colider2: z.any().nullable().optional(),
	walkers: z.array(z.any()).optional(),
	// Group photo for the retreat keepsake. Nullable: most tables have none. NOT
	// `.url()` — in dev (base64 mode) it is a data: URI, and
	// `findTablesByRetreatId` validates its output with `.array().parse`.
	photoUrl: z.string().nullable().optional(),
});
export type TableMesa = z.infer<typeof tableMesaSchema>;

// Tag Schema
export const tagSchema = z.object({
	id: idSchema,
	name: z.string().min(1).max(100),
	color: z
		.string()
		.regex(/^#[0-9A-F]{6}$/i)
		.optional(),
	description: z.string().optional(),
	retreatId: idSchema,
	createdAt: z.coerce.date(),
	updatedAt: z.coerce.date(),
});
export type Tag = z.infer<typeof tagSchema>;

// ParticipantTag Schema
export const participantTagSchema = z.object({
	id: idSchema,
	participantId: idSchema,
	tagId: idSchema,
	assignedAt: z.coerce.date(),
	tag: tagSchema.optional(),
});
export type ParticipantTag = z.infer<typeof participantTagSchema>;

// Participant Schema
// Motivo del caso especial: habitación aparte / salud / otra.
export const SPECIAL_CASE_CATEGORIES = ['room', 'health', 'other'] as const;
export type SpecialCaseCategory = (typeof SPECIAL_CASE_CATEGORIES)[number];

export const participantSchema = z.object({
	id: idSchema,
	id_on_retreat: z.number().int().positive().optional(),
	type: z.enum(['walker', 'server', 'waiting', 'partial_server']),
	firstName: z.string().min(1, 'First name is required'),
	lastName: z.string().min(1, 'Last name is required'),
	nickname: z.string().min(1, 'Nickname is required'),
	birthDate: z.coerce.date(),
	registrationDate: z.coerce.date(),
	lastUpdatedDate: z.coerce.date(),
	isCancelled: z.boolean().optional(),
	// Confirmación de asistencia per-retiro (la marca el líder/coordinador).
	attendanceConfirmation: z.enum(['pending', 'confirmed', 'declined']).optional(),
	isScholarship: z.boolean().optional(),
	// Promised to pay on Friday arrival at the retreat house (per-retreat,
	// retreat_participants). Does not waive the charge: switches the derived
	// status to 'pays_at_house' while there is a pending balance.
	paysAtHouse: z.boolean().optional(),
	// Caso especial per-retiro (retreat_participants): el palanquero marca un
	// caminante que el coordinador debe revisar. Régimen de salud
	// (SENSITIVE_HEALTH_FIELDS). Categoría fuera del enum → 400 de validateRequest.
	specialCase: z.boolean().optional(),
	specialCaseCategory: z.enum(SPECIAL_CASE_CATEGORIES).nullable().optional(),
	specialCaseNotes: z.string().nullable().optional(),
	scholarshipAmount: z.preprocess(
		(val) => (val === '' || val === null || val === undefined ? null : Number(val)),
		z.number().nonnegative().nullable().optional(),
	),
	// Comidas per-retiro (paz y salvo v2): angelito → nº comidas; servidor → comida del viernes.
	mealCount: z.preprocess(
		(val) => (val === '' || val === null || val === undefined ? null : Number(val)),
		z.number().int().nonnegative().nullable().optional(),
	),
	takesFridayMeal: z.preprocess(
		(val) => (val === null ? undefined : val),
		z.boolean().nullable().optional(),
	),
	// Read-only: desglose de cargos y deuda total (computados en el backend).
	totalDebt: z.number().optional(),
	chargeBreakdown: z.any().optional(),
	palancasCoordinator: z.preprocess(
		(val) => (val === '' || val === null ? undefined : val),
		z.string().optional(),
	),
	palancasRequested: z.preprocess(
		(val) => (val === null ? undefined : val),
		z.boolean().optional(),
	),
	palancasReceived: z.preprocess(
		(val) => (val === '' || val === null ? undefined : val),
		z.string().optional(),
	),
	// Conteo numérico de cartas — fuente de verdad del hito. El input vacío del
	// formulario llega como '' y debe significar "sin capturar" (null), no 0:
	// "no ha recibido ninguna" y "nadie lo ha anotado" no son lo mismo.
	palancasReceivedCount: z.preprocess(
		(val) => (val === '' || val === undefined ? null : val),
		z.coerce.number().int().min(0).nullable().optional(),
	),
	palancasNotes: z.preprocess(
		(val) => (val === '' || val === null ? undefined : val),
		z.string().optional(),
	),
	requestsSingleRoom: z.preprocess(
		(val) => (val === null ? undefined : val),
		z.boolean().optional(),
	),
	notes: z.preprocess(
		(val) => (val === '' || val === null ? undefined : val),
		z.string().optional(),
	),
	maritalStatus: z.enum(['S', 'C', 'D', 'V', 'O']),
	// Solo lo llena el registro de retiros de parejas (esposo→'M', esposa→'F').
	// El preprocess de '' es obligatorio: el cliente reenvía el DTO completo por spread
	// y un '' rompería el enum con 400 (bug recurrente de este repo).
	gender: z.preprocess(
		(val) => (val === '' || val === null ? undefined : val),
		z.enum(['M', 'F']).optional(),
	),
	street: z.string().min(1, 'Street is required'),
	houseNumber: z.string().min(1, 'House number is required'),
	postalCode: z.string().min(1, 'Postal code is required'),
	neighborhood: z.string().min(1, 'Neighborhood is required'),
	city: z.string().min(1, 'City is required'),
	state: z.string().min(1, 'State is required'),
	country: z.string().min(1, 'Country is required'),
	parish: z.string().optional(),
	homePhone: z.string().optional(),
	workPhone: z.string().optional(),
	cellPhone: z.string(),
	email: requiredEmailSchema,
	occupation: z.string().min(1, 'Occupation is required'),
	snores: z.boolean(),
	hasMedication: z.boolean(),
	medicationDetails: z.string().optional(),
	medicationSchedule: z.string().optional(),
	hasDietaryRestrictions: z.boolean(),
	dietaryRestrictionsDetails: z.string().optional(),
	disabilitySupport: z.preprocess(
		(val) => (val === '' || val === null ? undefined : val),
		z.string().optional(),
	),
	sacraments: z.array(z.enum(['baptism', 'communion', 'confirmation', 'marriage', 'none'])),
	emergencyContact1Name: z.string().min(1, 'Emergency contact 1 name is required'),
	emergencyContact1Relation: z.string().min(1, 'Emergency contact 1 relation is required'),
	emergencyContact1HomePhone: z.string().optional(),
	emergencyContact1WorkPhone: z.string().optional(),
	emergencyContact1CellPhone: z.string().min(1, 'Emergency contact 1 cell phone is required'),
	emergencyContact1Email: optionalEmailSchema,
	emergencyContact2Name: z.string().optional(),
	emergencyContact2Relation: z.string().optional(),
	emergencyContact2HomePhone: z.string().optional(),
	emergencyContact2WorkPhone: z.string().optional(),
	emergencyContact2CellPhone: z.string().optional(),
	emergencyContact2Email: optionalEmailSchema,
	tshirtSize: z.preprocess(
		(val) => (val === '' || val === null ? undefined : val),
		z.string().optional(),
	),
	needsWhiteShirt: z.enum(['S', 'M', 'G', 'X', '2', 'null']).nullable().optional(),
	needsBlueShirt: z.enum(['S', 'M', 'G', 'X', '2', 'null']).nullable().optional(),
	needsJacket: z.enum(['S', 'M', 'G', 'X', '2', 'null']).nullable().optional(),
	shirtSizes: z
		.array(
			z.object({
				shirtTypeId: z.string(),
				size: z.string().min(1),
			}),
		)
		.optional(),
	invitedBy: z.string().optional(),
	isInvitedByEmausMember: z.boolean().nullable().optional(),
	inviterHomePhone: z.string().optional(),
	inviterWorkPhone: z.string().optional(),
	inviterCellPhone: z.string().optional(),
	inviterEmail: z.string().optional(),
	family_friend_color: z.string().nullable().optional(),
	// Read-only (retiros de parejas): vínculo y nombre del cónyuge, resueltos por
	// el backend desde retreat_participants.
	spouseParticipantId: idSchema.nullable().optional(),
	spouseName: z.string().nullable().optional(),
	pickupLocation: z.string().optional(),
	arrivesOnOwn: z.preprocess((val) => (val === null ? undefined : val), z.boolean().optional()),
	retreatId: idSchema.nullable().optional(),
	tableId: idSchema.nullable().optional(),
	tableMesa: tableMesaSchema.nullable().optional(),
	retreatBed: retreatBedSchema.nullable().optional(),
	tags: z.array(participantTagSchema).optional(),
	acceptedPrivacyNotice: z.boolean().optional(),
	acceptedPrivacyNoticeAt: z.coerce.date().nullable().optional(),
	// Consentimiento expreso para los datos de salud (LFPDPPP art. 9). El flag
	// viaja desde el formulario; el sello de tiempo es la constancia persistida.
	acceptedSensitiveDataConsent: z.boolean().optional(),
	sensitiveDataConsentAt: z.coerce.date().nullable().optional(),
	// Set from the participant form, never at registration: the public create
	// schemas omit it.
	aiAssistantOptOut: z.boolean().optional(),
});
export type Participant = z.infer<typeof participantSchema>;

// --- Shirt Report (servidores + angelitos) ---

export const shirtReportShirtSchema = z.object({
	shirtTypeId: z.string(),
	shirtTypeName: z.string(),
	color: z.string().nullable(),
	sortOrder: z.number(),
	size: z.string(),
	price: z.number().nullable(),
});
export type ShirtReportShirt = z.infer<typeof shirtReportShirtSchema>;

export const shirtReportParticipantSchema = z.object({
	participantId: z.string(),
	firstName: z.string(),
	lastName: z.string(),
	idOnRetreat: z.number().nullable(),
	type: z.enum(['server', 'partial_server']),
	shirts: z.array(shirtReportShirtSchema),
	shirtCharge: z.number(),
	// Confirmación del pedido (chulo del coordinador) y contacto para el botón de
	// WhatsApp del reporte. La query del reporte es cruda: SQLite devuelve datetime
	// como string — por eso string y no z.coerce.date().
	shirtOrderConfirmedAt: z.string().nullable(),
	cellPhone: z.string().nullable(),
	country: z.string().nullable(),
});
export type ShirtReportParticipant = z.infer<typeof shirtReportParticipantSchema>;

// PATCH /history/retreat/:retreatId/participant/:participantId/shirt-order-confirmation
// `true` estampa el timestamp del chulo; `false` lo limpia a null.
export const setShirtOrderConfirmationSchema = z.object({
	confirmed: z.boolean(),
});
export type SetShirtOrderConfirmation = z.infer<typeof setShirtOrderConfirmationSchema>;

// Per-size price override: a row exists only for sizes that differ from the
// shirt type's base price; the effective price is COALESCE(override, base, 0).
export const shirtTypeSizePriceSchema = z.object({
	id: z.string().optional(),
	size: z.string().min(1),
	price: z.number(),
});
export type ShirtTypeSizePrice = z.infer<typeof shirtTypeSizePriceSchema>;

export const shirtReportShirtTypeSchema = z.object({
	id: z.string(),
	name: z.string(),
	color: z.string().nullable(),
	sortOrder: z.number(),
	price: z.number().nullable(),
	sizePrices: z.array(shirtTypeSizePriceSchema).optional(),
	// Sizes the type offers (retreat_shirt_type.availableSizes); the walker
	// estimate dialog renders one input per size. Null = the type never set them.
	availableSizes: z.array(z.string()).nullable().optional(),
	// The garment walkers pick at registration (the first type when none is flagged).
	requiredForWalkers: z.boolean().optional(),
});
export type ShirtReportShirtType = z.infer<typeof shirtReportShirtTypeSchema>;

// Walkers' shirt sizes — counts only, no PII. A walker wears a single garment:
// the type flagged requiredForWalkers, or a "walker shirt" of its own.
export const shirtReportWalkerShirtSchema = z.object({
	size: z.string(),
	count: z.number(),
});
export type ShirtReportWalkerShirt = z.infer<typeof shirtReportWalkerShirtSchema>;

// Manual estimate of the walkers still expected to register, so the purchase
// covers them too ("10 registered, 40 expected"). Stored per retreat in
// retreat.shirtOrderEstimate. estimatedShirts = walker garment pieces by size.
export const shirtOrderEstimateSchema = z.object({
	expectedWalkers: z.number().int().min(0).max(10000).nullable().optional(),
	// Bounded: it is stored as-is in a JSON column and rendered on every report.
	estimatedShirts: z
		.record(z.string().min(1).max(20), z.number().int().min(0).max(9999))
		.refine((sizes) => Object.keys(sizes).length <= 30, { message: 'Demasiadas tallas' })
		.optional(),
});
export type ShirtOrderEstimate = z.infer<typeof shirtOrderEstimateSchema>;

// PUT /retreats/:retreatId/shirt-order-estimate
export const setShirtOrderEstimateSchema = z.object({
	body: shirtOrderEstimateSchema,
});

export const shirtReportResponseSchema = z.object({
	shirtTypes: z.array(shirtReportShirtTypeSchema),
	participants: z.array(shirtReportParticipantSchema),
	totalCharge: z.number(),
	// Purchase summary inputs beyond the server team.
	walkerCount: z.number().optional(),
	walkerShirts: z.array(shirtReportWalkerShirtSchema).optional(),
	estimate: shirtOrderEstimateSchema.nullable().optional(),
});
export type ShirtReportResponse = z.infer<typeof shirtReportResponseSchema>;

// Remove duplicate declaration - already defined above

// --- API Request Schemas ---

// Round 5, B1: registering over a record that already carries the email takes
// proof that the email is one's own — a code mailed to it, exchanged for this
// ticket (POST /participants/email-proof/*). The controller checks it whenever
// the email matches an existing record.
export const emailProofTicketSchema = z
	.string()
	.regex(/^[a-f0-9]{64}$/, 'El comprobante de correo no es válido');
export type EmailProofTicket = z.infer<typeof emailProofTicketSchema>;

export const emailProofRequestSchema = z.object({
	body: z.object({
		email: requiredEmailSchema,
		recaptchaToken: z.string().optional(),
	}),
});

export const emailProofVerifySchema = z.object({
	body: z.object({
		email: requiredEmailSchema,
		code: z.string().trim().regex(/^\d{6}$/, 'El código tiene 6 dígitos'),
		recaptchaToken: z.string().optional(),
	}),
});

// POST /participants/new
// Emergency contacts are required only for walkers; the controller enforces this per-type.
// Here we relax them so server/partial_server registrations pass route-level validation.
export const createParticipantSchema = z.object({
	body: participantSchema
		.omit({ id: true, lastUpdatedDate: true, registrationDate: true, aiAssistantOptOut: true })
		.extend({
			emergencyContact1Name: z.string().optional(),
			emergencyContact1Relation: z.string().optional(),
			emergencyContact1CellPhone: z.string().optional(),
			emailProofTicket: emailProofTicketSchema.optional(),
		})
		.refine((d) => d.acceptedPrivacyNotice === true, {
			message: 'Debes aceptar el aviso de privacidad',
			path: ['acceptedPrivacyNotice'],
		})
		// Los datos de salud son sensibles: sin consentimiento expreso no se
		// aceptan. El cliente los oculta, pero la regla se impone aquí también
		// porque el endpoint de registro es público.
		.refine(
			(d) =>
				!(
					d.hasMedication === true ||
					d.hasDietaryRestrictions === true ||
					(typeof d.disabilitySupport === 'string' && d.disabilitySupport.length > 0)
				) || d.acceptedSensitiveDataConsent === true,
			{
				message: 'Debes autorizar expresamente el uso de tus datos de salud',
				path: ['acceptedSensitiveDataConsent'],
			},
		)
		.refine(
			(d) =>
				d.type !== 'walker' ||
				(typeof d.emergencyContact1Name === 'string' && d.emergencyContact1Name.length > 0),
			{ message: 'Emergency contact 1 name is required', path: ['emergencyContact1Name'] },
		)
		.refine(
			(d) =>
				d.type !== 'walker' ||
				(typeof d.emergencyContact1Relation === 'string' && d.emergencyContact1Relation.length > 0),
			{ message: 'Emergency contact 1 relation is required', path: ['emergencyContact1Relation'] },
		)
		.refine(
			(d) =>
				d.type !== 'walker' ||
				(typeof d.emergencyContact1CellPhone === 'string' &&
					d.emergencyContact1CellPhone.length > 0),
			{
				message: 'Emergency contact 1 cell phone is required',
				path: ['emergencyContact1CellPhone'],
			},
		),
});
export type CreateParticipant = z.infer<typeof createParticipantSchema.shape.body>;

// POST /participants/health-export-audit — beacon the web client fires after
// exporting health columns to a file. Same fields logHealthDataExport reads;
// route-level validation rejects malformed beacons before the audit write.
export const logHealthDataExportSchema = z.object({
	body: z.object({
		format: z.enum(['csv', 'xlsx']),
		count: z.number().int().min(0),
		// '' ("no retreat selected") normalizes to undefined — the repo's
		// anti-empty-string pattern; a bare uuid().optional() would 400 it.
		retreatId: z.preprocess((v) => (v === '' ? undefined : v), z.guid().optional()),
	}),
});

// POST /participants/couple/new — registro de pareja (retiros retreat_type='couples').
// Un submit crea a ambos cónyuges vinculados. type/retreatId/gender viajan a nivel
// del body (gender lo deriva el server del slot husband/wife); los campos per-retiro
// read-only y de asignación se omiten del payload de cada cónyuge.
const coupleSpouseSchema = participantSchema
	.omit({
		id: true,
		lastUpdatedDate: true,
		registrationDate: true,
		type: true,
		retreatId: true,
		gender: true,
		id_on_retreat: true,
		isCancelled: true,
		family_friend_color: true,
		spouseParticipantId: true,
		spouseName: true,
		tableId: true,
		tableMesa: true,
		retreatBed: true,
		tags: true,
		acceptedPrivacyNotice: true,
		acceptedPrivacyNoticeAt: true,
		aiAssistantOptOut: true,
		attendanceConfirmation: true,
		totalDebt: true,
		chargeBreakdown: true,
	})
	// Igual que en createParticipantSchema: los contactos de emergencia solo son
	// obligatorios para caminantes; se re-exigen con el refine de abajo.
	.extend({
		emergencyContact1Name: z.string().optional(),
		emergencyContact1Relation: z.string().optional(),
		emergencyContact1CellPhone: z.string().optional(),
	});
export type CoupleSpouseInput = z.infer<typeof coupleSpouseSchema>;

export const createCoupleParticipantSchema = z.object({
	body: z
		.object({
			retreatId: idSchema,
			type: z.enum(['walker', 'server']),
			acceptedPrivacyNotice: z.literal(true, {
				error: 'Debes aceptar el aviso de privacidad',
			}),
			husband: coupleSpouseSchema,
			wife: coupleSpouseSchema,
			// Round 5, B1: a spouse whose email already has a record needs proof of
			// owning it; the ticket goes under their slot.
			emailProofTickets: z
				.object({
					husband: emailProofTicketSchema.optional(),
					wife: emailProofTicketSchema.optional(),
				})
				.optional(),
		})
		.superRefine((d, ctx) => {
			if (d.type !== 'walker') return;
			for (const slot of ['husband', 'wife'] as const) {
				const s = d[slot];
				if (!s.emergencyContact1Name) {
					ctx.addIssue({
						code: 'custom',
						message: 'Emergency contact 1 name is required',
						path: [slot, 'emergencyContact1Name'],
					});
				}
				if (!s.emergencyContact1Relation) {
					ctx.addIssue({
						code: 'custom',
						message: 'Emergency contact 1 relation is required',
						path: [slot, 'emergencyContact1Relation'],
					});
				}
				if (!s.emergencyContact1CellPhone) {
					ctx.addIssue({
						code: 'custom',
						message: 'Emergency contact 1 cell phone is required',
						path: [slot, 'emergencyContact1CellPhone'],
					});
				}
			}
		}),
});
export type CreateCoupleParticipant = z.infer<typeof createCoupleParticipantSchema.shape.body>;


export const TableSchema = z.object({
	id: z.guid(),
	name: z.string(),
	retreatId: z.guid(),
});
export const createTableSchema = TableSchema.omit({ id: true });

// PUT /participants/:id — lenient: accepts nulls from DB/form, coerces to undefined
// Omit fields that must not be changed via the general update endpoint (retreat scoping + internal IDs).
export const updateParticipantSchema = z.object({
	body: z.preprocess(
		(val) => {
			if (val && typeof val === 'object') {
				const cleaned: Record<string, unknown> = {};
				for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
					cleaned[k] = v === null || v === '' ? undefined : v;
				}
				return cleaned;
			}
			return val;
		},
		partialForUpdate(participantSchema.omit({ retreatId: true, id_on_retreat: true })),
	),
	params: z.object({ id: idSchema }),
});
export type UpdateParticipant = z.infer<typeof updateParticipantSchema.shape.body>;

// Quick phone edit fields for the palancas view: the walker's own cell phone
// plus the two emergency-contact cell phones (the recipients of the letter
// requests). Kept narrow on purpose — this is a surgical patch, not a profile
// update.
export const quickPhoneFieldsSchema = z.object({
	cellPhone: z.string().trim().optional(),
	emergencyContact1CellPhone: z.string().trim().optional(),
	emergencyContact2CellPhone: z.string().trim().optional(),
});
export type QuickPhoneFields = z.infer<typeof quickPhoneFieldsSchema>;

// Narrow response of PATCH /participants/:id/phones: id plus the canonical
// phones (EC2 is nullable server-side — '' persists as null).
export interface QuickPhoneResult {
	id: string;
	cellPhone: string;
	emergencyContact1CellPhone: string;
	emergencyContact2CellPhone: string | null;
}

// PATCH /participants/:id/phones — unlike updateParticipantSchema, empty
// strings are NOT coerced to undefined: '' must fail as 400 for the NOT NULL
// phones (cellPhone, emergencyContact1CellPhone) and means "clear" for the
// nullable emergencyContact2CellPhone. The controller owns that semantics;
// the schema only shapes and trims the payload.
export const updateParticipantPhonesSchema = z.object({
	body: quickPhoneFieldsSchema.extend({
		retreatId: z.guid(),
	}),
	params: z.object({ id: idSchema }),
});

// PATCH /participants/:id/email — corrección del correo (identidad global del
// participante; specs/participant-email-change). El correo JAMÁS viaja por el
// update general (el controller lo stripa): toda corrección pasa por acá, que
// valida colisiones y arrastra las consecuencias (link de cuenta, overlays de
// comunidad, cola de mensajes, auditoría).
export const changeParticipantEmailSchema = z.object({
	body: z.object({
		email: participantSchema.shape.email,
		// Retiro de contexto para los mensajes de colisión; opcional — el
		// service resuelve los retiros del participante por su cuenta.
		contextRetreatId: idSchema.optional(),
	}),
	params: z.object({ id: idSchema }),
});
export type ChangeParticipantEmailBody = z.infer<typeof changeParticipantEmailSchema.shape.body>;

// POST /retreats — createdBy is assigned server-side from the authenticated user, never from the body.
export const createRetreatSchema = z.object({
	body: retreatSchema.omit({ id: true, createdBy: true, memoryPhotos: true, memorySongs: true }),
});
export type CreateRetreat = z.infer<typeof createRetreatSchema.shape.body>;

// PUT /retreats/:id — createdBy must not be reassignable via an update request.
export const updateRetreatSchema = z.object({
	body: partialForUpdate(
		retreatSchema.omit({ id: true, createdBy: true, memoryPhotos: true, memorySongs: true }),
	),
	params: z.object({ id: idSchema }),
});
export type UpdateRetreat = z.infer<typeof updateRetreatSchema.shape.body>;

// POST /retreats/:id/clone-from — copia secciones configurables de un retiro
// anterior al recién creado. Cada sección seleccionada REEMPLAZA los defaults
// que siembra createRetreat (delete + copy); las no seleccionadas se quedan.
export const retreatCloneSectionsSchema = z.object({
	tables: z.boolean().default(false),
	responsibilities: z.boolean().default(false),
	schedule: z.boolean().default(false),
	preRetreatTasks: z.boolean().default(false),
	inventory: z.boolean().default(false),
	shirtTypes: z.boolean().default(false),
	messageTemplates: z.boolean().default(false),
	messageSequences: z.boolean().default(false),
	serviceTeams: z.boolean().default(false),
});
export type RetreatCloneSections = z.infer<typeof retreatCloneSectionsSchema>;

export const cloneRetreatFromSchema = z.object({
	body: z.object({
		sourceRetreatId: idSchema,
		sections: retreatCloneSectionsSchema.prefault({}),
	}),
	params: z.object({ id: idSchema }),
});
export type CloneRetreatFromBody = z.infer<typeof cloneRetreatFromSchema.shape.body>;

// Resultado de la copia: filas creadas por sección (más los sub-productos de
// secuencias y slots de Santísimo) y avisos no bloqueantes (p. ej. filas de
// inventario de playera saltadas porque la sección tallas venía apagada).
export type RetreatCloneResult = {
	sourceRetreatId: string;
	targetRetreatId: string;
	sections: {
		tables: number;
		responsibilities: number;
		schedule: number;
		preRetreatTasks: number;
		inventory: number;
		shirtTypes: number;
		messageTemplates: number;
		messageSequences: number;
		serviceTeams: number;
		sequenceSteps: number;
		santisimoSlots: number;
	};
	warnings: string[];
};

// POST /houses
export const createHouseSchema = z.object({
	body: houseSchema.omit({ id: true }),
});
export type CreateHouse = z.infer<typeof createHouseSchema.shape.body>;

// PUT /houses/:id
export const updateHouseSchema = z.object({
	body: partialForUpdate(houseSchema),
	params: z.object({ id: idSchema }),
});
export type UpdateHouse = z.infer<typeof updateHouseSchema.shape.body>;

// POST /responsibilities
export const createResponsabilitySchema = z.object({
	body: responsabilitySchema.omit({ id: true, participant: true, participantId: true }),
});
export type CreateResponsability = z.infer<typeof createResponsabilitySchema.shape.body>;

// PUT /responsibilities/:id
export const updateResponsabilitySchema = z.object({
	body: partialForUpdate(
		responsabilitySchema.omit({
			id: true,
			retreatId: true,
			participant: true,
			participantId: true,
		}),
	),
	params: z.object({ id: idSchema }),
});
export type UpdateResponsability = z.infer<typeof updateResponsabilitySchema.shape.body>;

// User types (avoid conflicts with permissions exports)
export type {
	User,
	UserRole,
	UserRetreat,
	Permission as UserPermission,
	Role as UserRoleType,
	RolePermission,
	UserPermission as UserPermissionType,
	UserRoleDetail,
	UserProfile,
	UpdateSocialProfile,
} from './user';

// PUT /social/profile — runtime validation (value export; the type block
// above only re-exports types).
export { UpdateSocialProfileSchema } from './user';

export * from './message-template';
export * from './partial';
// Shared flyer schemas: re-exported so @repo/types consumers keep seeing them
// from the package root, unchanged, after the extraction to './flyer'.
export * from './flyer';
export * from './segment';
export * from './sequence';
export * from './crm';
export * from './serviceTeam';
export * from './permissions';
export * from './offlineEdit';
export * from './recaptcha';
export * from './community';
export * from './testimonial';
export * from './santisimo';
export * from './schedule';
export * from './scheduleTime';
export * from './preRetreatTask';
export * from './preRetreatTaskTime';
export * from './retreatPreparation';
export * from './availability';
export * from './phone';
export * from './text';
export * from './menu';
export * from './waBridge';
export * from './letter';
export * from './paymentReceiptClaim';

// Payment Schema
export const paymentSchema = z.object({
	id: idSchema,
	participantId: idSchema,
	retreatId: idSchema,
	amount: z.number().positive(),
	paymentDate: z.coerce.date(),
	paymentMethod: z.enum(['cash', 'transfer', 'check', 'card', 'other']),
	referenceNumber: z.string().optional(),
	notes: z.string().optional(),
	// Receipt photo (response shape): presigned S3 URL or a data-URI in base64
	// storage mode. `receiptS3Key` is internal and must not reach clients — the
	// controller strips it — but it belongs here so the type matches the API.
	receiptUrl: z.string().nullable().optional(),
	receiptS3Key: z.string().nullable().optional(),
	recordedBy: idSchema,
	createdAt: z.coerce.date(),
	updatedAt: z.coerce.date(),
	participant: z.lazy(() => participantSchema).optional(),
	retreat: z.lazy(() => retreatSchema).optional(),
	recordedByUser: z.any().optional(), // Use any to avoid circular reference
});
export type Payment = z.infer<typeof paymentSchema>;

// Optional photo of the payment receipt, embedded in the request body as a
// data-URL (specs/payment-receipt-photo/spec.md, D1). The preprocess only folds
// `''` into undefined for VALIDATION — the routes read the raw req.body, so the
// controller gives `''` its own meaning (clear the receipt on PUT).
const receiptPhotoSchema = z.preprocess(
	(v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
	z.string().startsWith('data:image/').optional(),
);

// Payment Request Schemas
// `amount` se coacciona (el form lo envía como string); `retreatId` es opcional
// porque el controller lo infiere del participante si no viene.
export const createPaymentSchema = z.object({
	body: paymentSchema
		.omit({
			id: true,
			createdAt: true,
			updatedAt: true,
			participant: true,
			retreat: true,
			recordedByUser: true,
			recordedBy: true,
			receiptUrl: true,
			receiptS3Key: true,
		})
		.extend({
			amount: z.coerce.number().positive(),
			retreatId: idSchema.optional(),
			receiptPhoto: receiptPhotoSchema,
		}),
});
export type CreatePayment = z.infer<typeof createPaymentSchema.shape.body>;

export const updatePaymentSchema = z.object({
	body: partialForUpdate(
		paymentSchema.omit({
			id: true,
			participantId: true,
			retreatId: true,
			recordedBy: true,
			createdAt: true,
			updatedAt: true,
			participant: true,
			retreat: true,
			recordedByUser: true,
			receiptUrl: true,
			receiptS3Key: true,
		}),
	).extend({
		amount: z.coerce.number().positive().optional(),
		receiptPhoto: receiptPhotoSchema,
	}),
	params: z.object({ id: idSchema }),
});
export type UpdatePayment = z.infer<typeof updatePaymentSchema.shape.body>;

// Participant Debt Schema (deudas manuales para servidores/angelitos)
export const participantDebtSchema = z.object({
	id: idSchema,
	participantId: idSchema,
	retreatId: idSchema,
	amount: z.number().positive(),
	description: z.string().optional(),
	recordedBy: idSchema,
	createdAt: z.coerce.date(),
	updatedAt: z.coerce.date(),
	participant: z.lazy(() => participantSchema).optional(),
	retreat: z.lazy(() => retreatSchema).optional(),
	recordedByUser: z.any().optional(), // Use any to avoid circular reference
});
export type ParticipantDebt = z.infer<typeof participantDebtSchema>;

export const createParticipantDebtSchema = z.object({
	body: participantDebtSchema
		.omit({
			id: true,
			recordedBy: true,
			createdAt: true,
			updatedAt: true,
			participant: true,
			retreat: true,
			recordedByUser: true,
		})
		.extend({
			// El concepto es obligatorio al registrar una deuda.
			description: z.string().min(1, 'El concepto es obligatorio'),
			amount: z.coerce.number().positive(),
			// El controller infiere el retiro del participante si no viene.
			retreatId: idSchema.optional(),
		}),
});
export type CreateParticipantDebt = z.infer<typeof createParticipantDebtSchema.shape.body>;

export const updateParticipantDebtSchema = z.object({
	body: partialForUpdate(
		participantDebtSchema.omit({
			id: true,
			participantId: true,
			retreatId: true,
			recordedBy: true,
			createdAt: true,
			updatedAt: true,
			participant: true,
			retreat: true,
			recordedByUser: true,
		}),
	).extend({ amount: z.coerce.number().positive().optional() }),
	params: z.object({ id: idSchema }),
});
export type UpdateParticipantDebt = z.infer<typeof updateParticipantDebtSchema.shape.body>;

// Role management types
export type {
	RoleRequest,
	CreateRoleRequest,
	UpdateRoleRequest,
} from './user';

// Retreat Participant Schema
export const retreatParticipantSchema = z.object({
	id: idSchema,
	userId: idSchema,
	participantId: idSchema.nullable(),
	retreatId: idSchema,
	roleInRetreat: z.enum(['walker', 'server', 'leader', 'coordinator', 'charlista']),
	isPrimaryRetreat: z.boolean(),
	notes: z.string().optional(),
	metadata: z.record(z.string(), z.any()).optional(),
	createdAt: z.coerce.date(),
	// Relations
	retreat: z
		.object({
			id: idSchema,
			parish: z.string(),
			startDate: z.coerce.date(),
			endDate: z.coerce.date(),
			house: z
				.object({
					id: idSchema,
					name: z.string(),
				})
				.optional(),
		})
		.optional(),
	participant: z
		.object({
			id: idSchema,
			firstName: z.string(),
			lastName: z.string(),
			type: z.string(),
		})
		.optional(),
	user: z
		.object({
			id: idSchema,
			displayName: z.string(),
			email: z.string(),
			profile: z
				.object({
					bio: z.string().optional(),
					avatarUrl: z.string().optional(),
				})
				.optional(),
		})
		.optional(),
});

export type RetreatParticipant = z.infer<typeof retreatParticipantSchema>;

export type RoleInRetreat = 'walker' | 'server' | 'leader' | 'coordinator' | 'charlista';

export const retreatShirtTypeSchema = z.object({
	id: idSchema,
	retreatId: idSchema,
	name: z.string(),
	color: z.string().nullable().optional(),
	requiredForWalkers: z.boolean(),
	optionalForServers: z.boolean(),
	sortOrder: z.number(),
	availableSizes: z.array(z.string()).nullable().optional(),
	price: z.number().nullable().optional(),
});
export type RetreatShirtType = z.infer<typeof retreatShirtTypeSchema>;

export * from './audit';
