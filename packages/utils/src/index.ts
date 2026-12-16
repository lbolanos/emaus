export * from './printableDocument';
export * from './priestLetter';
/**
 * Shared utility functions for message template variable replacement
 * Used by both API and web applications to avoid code duplication
 */

/**
 * Shape mínima requerida por `resolveMemberProfile`. Acepta tanto un
 * `CommunityMember` completo (con `participant` cargado) como un objeto
 * literal con los campos overlay y la relación participant opcional.
 */
export interface MemberOverlayLike {
	firstName?: string | null;
	lastName?: string | null;
	email?: string | null;
	cellPhone?: string | null;
	participant?: {
		firstName?: string | null;
		lastName?: string | null;
		email?: string | null;
		cellPhone?: string | null;
	} | null;
}

/**
 * Resuelve el perfil efectivo de un `CommunityMember` aplicando el overlay
 * por-comunidad si está set, sino haciendo fallback al `Participant` global.
 *
 * Regla de overlay:
 *  - `null` o `undefined` o `''` → usar el valor del participant.
 *  - Cualquier otro string → ese gana sobre el participant.
 *
 * Devuelve siempre strings (vacíos si ambos lados son null). Incluye
 * `fullName` precomputado para display.
 *
 * Convención del proyecto: empty-string en overlay equivale a "limpiar"
 * — el caller (service `updateMemberProfile`) debe convertir `''` a `null`
 * antes de persistir para no quedarse con strings vacíos en la DB.
 */
export function resolveMemberProfile(m: MemberOverlayLike): {
	firstName: string;
	lastName: string;
	email: string;
	cellPhone: string;
	fullName: string;
} {
	const p = m.participant ?? {};
	const pick = (a: string | null | undefined, b: string | null | undefined): string =>
		a != null && a !== '' ? a : b ?? '';
	const firstName = pick(m.firstName, p.firstName);
	const lastName = pick(m.lastName, p.lastName);
	return {
		firstName,
		lastName,
		email: pick(m.email, p.email),
		cellPhone: pick(m.cellPhone, p.cellPhone),
		fullName: `${firstName} ${lastName}`.trim(),
	};
}

/**
 * ---------------------------------------------------------------------------
 * Cumpleaños de un miembro de comunidad
 * ---------------------------------------------------------------------------
 *
 * El cumpleaños per-community se guarda en `community_member.birthDate` como
 * TEXTO, no como fecha, en uno de dos formatos:
 *
 *   - `'YYYY-MM-DD'` (10 chars) cuando se conoce el año.
 *   - `'MM-DD'`      (5 chars)  cuando no. Mucha gente da día y mes nada más.
 *
 * Texto y no `Date` por dos razones: el año opcional no cabe en un tipo fecha,
 * y pasar un cumpleaños por `new Date()` lo expone al off-by-one por zona
 * horaria que ya mordió a este proyecto. Un `'MM-DD'` plano no puede saltar de
 * día. **Nunca conviertas estos valores a `Date` para mostrarlos.**
 */

/** Días por mes; febrero se trata aparte porque depende del año. */
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const MONTH_NAMES_ES = [
	'enero',
	'febrero',
	'marzo',
	'abril',
	'mayo',
	'junio',
	'julio',
	'agosto',
	'septiembre',
	'octubre',
	'noviembre',
	'diciembre',
];

/** Edad mínima creíble. Por debajo, el `birthDate` es basura, no un dato. */
const MIN_CREDIBLE_AGE_YEARS = 5;

/**
 * Año centinela de "no sé la fecha". Lo escribe el alta de comunidad, donde la
 * columna `participants.birthDate` es NOT NULL y nadie pregunta el cumpleaños,
 * y aparece también en registros importados de hojas de cálculo.
 *
 * 1900 y no la fecha del alta: un cumpleaños igual al día del registro es
 * indistinguible de uno real a simple vista, y hacía que media comunidad
 * "cumpliera años" el día que la dieron de alta.
 */
export const BIRTH_DATE_SENTINEL = '1900-01-01';
const SENTINEL_YEAR = 1900;

export interface ResolvedBirthday {
	/** `'MM-DD'`, o null si no hay dato. */
	monthDay: string | null;
	/** Año de nacimiento, o null si se capturó sin año. */
	year: number | null;
}

/**
 * Shape mínima para `resolveMemberBirthday`. Igual que `MemberOverlayLike`,
 * acepta un `CommunityMember` con `participant` cargado o un literal.
 */
export interface MemberBirthdayLike {
	birthDate?: string | null;
	participant?: {
		birthDate?: string | Date | null;
		registrationDate?: string | Date | null;
	} | null;
}

export function isLeapYear(year: number): boolean {
	return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** ¿`month` (1-12) y `day` forman una fecha real? Sin año, febrero admite 29. */
function isRealMonthDay(month: number, day: number, year?: number): boolean {
	if (!Number.isInteger(month) || month < 1 || month > 12) return false;
	if (!Number.isInteger(day) || day < 1) return false;
	if (month === 2 && year !== undefined && !isLeapYear(year)) return day <= 28;
	return day <= DAYS_IN_MONTH[month - 1];
}

/**
 * Normaliza un cumpleaños escrito por un humano al formato canónico.
 * Devuelve `'YYYY-MM-DD'`, `'MM-DD'` o `null` si no es una fecha real.
 *
 * Rechaza calendario imposible (mes 13, 31 de febrero, 29 de febrero de un año
 * no bisiesto) y años absurdos. NO acepta string vacío — el caller decide qué
 * significa vacío (para el service, "limpiar el dato").
 */
export function normalizeBirthdayValue(raw: string | null | undefined): string | null {
	if (typeof raw !== 'string') return null;
	const value = raw.trim();

	const withYear = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (withYear) {
		const year = Number(withYear[1]);
		const month = Number(withYear[2]);
		const day = Number(withYear[3]);
		const currentYear = new Date().getUTCFullYear();
		// El límite inferior es 1901: 1900 es el centinela de "sin fecha" y
		// guardarlo como cumpleaños real lo haría desaparecer al leerlo.
		if (year <= SENTINEL_YEAR || year > currentYear) return null;
		if (!isRealMonthDay(month, day, year)) return null;
		return value;
	}

	const withoutYear = /^(\d{2})-(\d{2})$/.exec(value);
	if (withoutYear) {
		const month = Number(withoutYear[1]);
		const day = Number(withoutYear[2]);
		if (!isRealMonthDay(month, day)) return null;
		return value;
	}

	return null;
}

/** Predicado para validaciones (Zod). El string vacío NO es válido aquí. */
export function isValidBirthdayValue(raw: string | null | undefined): boolean {
	return normalizeBirthdayValue(raw) !== null;
}

/** Parte un valor canónico en sus componentes. */
export function splitBirthdayValue(value: string | null | undefined): ResolvedBirthday {
	const normalized = normalizeBirthdayValue(value);
	if (!normalized) return { monthDay: null, year: null };
	if (normalized.length === 5) return { monthDay: normalized, year: null };
	return { monthDay: normalized.slice(5), year: Number(normalized.slice(0, 4)) };
}

/** `Date` o string ISO → `'YYYY-MM-DD'` leído en UTC. Null si no es fecha. */
function toYmdUtc(value: string | Date | null | undefined): string | null {
	if (!value) return null;
	if (typeof value === 'string') {
		const match = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
		if (match) return match[1];
		const parsed = new Date(value);
		return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
	}
	return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
}

/**
 * ¿El `participant.birthDate` es el relleno automático del alta y no un dato real?
 *
 * Todo Participant creado desde el flujo de comunidad recibe
 * `birthDate: new Date()` (ver `communityService.createCommunityMember`), porque
 * la columna es NOT NULL y nadie pregunta la fecha en ese flujo. El resultado es
 * un "cumpleaños" igual al día del alta, indistinguible a simple vista de uno
 * real — y si se toma en serio, el sistema felicitaría a media comunidad en el
 * aniversario de su registro.
 *
 * Dos señales:
 *  1. Coincide con el día de `registrationDate`. Es exacta, no heurística: ambos
 *     valores salen del mismo `new Date()` en el mismo INSERT.
 *  2. Red de seguridad para cuando no hay `registrationDate` a mano (o el INSERT
 *     cruzó la medianoche UTC): una edad menor a 5 años. Ningún miembro de una
 *     comunidad de adultos nació hace tan poco.
 */
export function isPlaceholderBirthDate(
	birthDate: string | Date | null | undefined,
	registrationDate?: string | Date | null,
	now: Date = new Date(),
): boolean {
	const birthYmd = toYmdUtc(birthDate);
	if (!birthYmd) return true;

	const registrationYmd = toYmdUtc(registrationDate);
	if (registrationYmd && registrationYmd === birthYmd) return true;

	const birthYear = Number(birthYmd.slice(0, 4));

	// Centinela explícito: 1900 completo. Nadie con 126 años está en un roster,
	// y es el año con el que llegan los registros importados sin fecha.
	if (birthYear <= SENTINEL_YEAR) return true;

	const yearsElapsed = now.getUTCFullYear() - birthYear;
	return yearsElapsed < MIN_CREDIBLE_AGE_YEARS;
}

/**
 * Cumpleaños efectivo de un miembro en contexto comunidad.
 *
 * 1. `community_member.birthDate` si está set → gana (es el dato que capturó
 *    la comunidad).
 * 2. Si no, `participant.birthDate`, pero solo si es creíble — ver
 *    `isPlaceholderBirthDate`. Así se aprovecha la fecha real de quien ya se
 *    registró a un retiro, sin heredar el relleno del alta.
 * 3. Si no, `{ monthDay: null, year: null }` → la UI muestra "Sin fecha".
 */
export function resolveMemberBirthday(
	m: MemberBirthdayLike,
	now: Date = new Date(),
): ResolvedBirthday {
	const overlay = splitBirthdayValue(m.birthDate);
	if (overlay.monthDay) return overlay;

	const participant = m.participant;
	if (!participant) return { monthDay: null, year: null };
	if (isPlaceholderBirthDate(participant.birthDate, participant.registrationDate, now)) {
		return { monthDay: null, year: null };
	}
	const ymd = toYmdUtc(participant.birthDate);
	if (!ymd) return { monthDay: null, year: null };
	return { monthDay: ymd.slice(5), year: Number(ymd.slice(0, 4)) };
}

/**
 * Día del año en que cae el cumpleaños `monthDay` durante `year`.
 * El 29 de febrero se celebra el 28 en los años no bisiestos.
 */
function birthdayInYear(monthDay: string, year: number): { month: number; day: number } {
	const month = Number(monthDay.slice(0, 2));
	let day = Number(monthDay.slice(3));
	if (month === 2 && day === 29 && !isLeapYear(year)) day = 28;
	return { month, day };
}

/**
 * Días que faltan para el próximo cumpleaños. `0` = hoy cumple.
 *
 * `today` son los componentes del día de hoy YA resueltos en la zona horaria
 * que corresponda (la de la comunidad) — esta función no conoce zonas. Todo el
 * cálculo va en UTC sobre componentes explícitos, así que no puede desfasarse.
 */
export function daysUntilBirthday(
	monthDay: string | null | undefined,
	today: { year: number; month: number; day: number },
): number | null {
	if (!monthDay || !/^\d{2}-\d{2}$/.test(monthDay)) return null;
	const todayMs = Date.UTC(today.year, today.month - 1, today.day);

	for (const year of [today.year, today.year + 1]) {
		const { month, day } = birthdayInYear(monthDay, year);
		const diff = Math.round((Date.UTC(year, month - 1, day) - todayMs) / 86_400_000);
		if (diff >= 0) return diff;
	}
	return null;
}

/** Edad que cumple en su próximo cumpleaños, o null si no se conoce el año. */
export function turningAge(
	birthday: ResolvedBirthday,
	today: { year: number; month: number; day: number },
): number | null {
	if (!birthday.monthDay || birthday.year == null) return null;
	const { month, day } = birthdayInYear(birthday.monthDay, today.year);
	const alreadyPassed =
		today.month > month || (today.month === month && today.day > day);
	return (alreadyPassed ? today.year + 1 : today.year) - birthday.year;
}

/** `'03-14'` → `'14 de marzo'`. Con año: `'14 de marzo de 1985'`. */
export function formatBirthdayEs(birthday: ResolvedBirthday): string | null {
	if (!birthday.monthDay) return null;
	const month = Number(birthday.monthDay.slice(0, 2));
	const day = Number(birthday.monthDay.slice(3));
	const base = `${day} de ${MONTH_NAMES_ES[month - 1]}`;
	return birthday.year == null ? base : `${base} de ${birthday.year}`;
}

/** Componentes del día de hoy en una zona IANA. Sin dependencias. */
export function todayInTimezone(
	tz: string,
	now: Date = new Date(),
): { year: number; month: number; day: number } {
	const parts = new Intl.DateTimeFormat('en-CA', {
		timeZone: tz,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
	}).formatToParts(now);
	const get = (k: string): number => Number(parts.find((p) => p.type === k)?.value ?? '0');
	return { year: get('year'), month: get('month'), day: get('day') };
}

/**
 * Interface for participant data structure
 */
export interface ParticipantData {
	firstName?: string;
	lastName?: string;
	nickname?: string;
	type?: string;
	birthDate?: string;
	maritalStatus?: string;
	street?: string;
	houseNumber?: string;
	postalCode?: string;
	neighborhood?: string;
	city?: string;
	state?: string;
	country?: string;
	parish?: string;
	homePhone?: string;
	workPhone?: string;
	cellPhone?: string;
	email?: string;
	occupation?: string;
	snores?: boolean;
	hasMedication?: boolean;
	medicationDetails?: string;
	medicationSchedule?: string;
	hasDietaryRestrictions?: boolean;
	dietaryRestrictionsDetails?: string;
	sacraments?: string[];
	emergencyContact1Name?: string;
	emergencyContact1Relation?: string;
	emergencyContact1HomePhone?: string;
	emergencyContact1WorkPhone?: string;
	emergencyContact1CellPhone?: string;
	emergencyContact1Email?: string;
	emergencyContact2Name?: string;
	emergencyContact2Relation?: string;
	emergencyContact2HomePhone?: string;
	emergencyContact2WorkPhone?: string;
	emergencyContact2CellPhone?: string;
	emergencyContact2Email?: string;
	tshirtSize?: string;
	invitedBy?: string;
	isInvitedByEmausMember?: boolean;
	inviterHomePhone?: string;
	inviterWorkPhone?: string;
	inviterCellPhone?: string;
	inviterEmail?: string;
	family_friend_color?: string;
	pickupLocation?: string;
	arrivesOnOwn?: boolean;
	/**
	 * Buzón de cartas de familias del participante (specs/letters-email):
	 * dirección completa carta.{CODE}@dominio, hidratada desde
	 * retreat_participants. Vacío si aún no se activaron los buzones del retiro
	 * o el buzón está deshabilitado.
	 */
	letterMailbox?: string | null;
	paymentDate?: string;
	paymentAmount?: number;
	/** Saldo pendiente (computado por el backend): 0 = paz y salvo. */
	paymentRemaining?: number | string;
	/**
	 * Resumen legible de las prendas pedidas por un servidor (una línea por
	 * prenda, con talla y precio), o texto de "sin configurar" si no pidió nada.
	 * Lo hidrata el backend al resolver la secuencia de confirmación de prendas.
	 */
	shirtOrderSummary?: string;
	/** Valor total de las prendas pedidas (computado por el backend). */
	shirtCharge?: number | string;
	isScholarship?: boolean;
	palancasCoordinator?: string;
	palancasRequested?: boolean;
	palancasReceived?: string;
	palancasNotes?: string;
	requestsSingleRoom?: boolean;
	isCancelled?: boolean;
	notes?: string;
	registrationDate?: string;
	lastUpdatedDate?: string;
	tableMesa?: { name: string };
	retreatBed?: { roomNumber: string; bedNumber: string };
	palanquero?: { name?: string; email?: string; cellPhone?: string };
	dataDeleteToken?: string | null;
	/**
	 * Enlace personal cifrado para que el servidor elija su guardia del
	 * Santísimo (specs/santisimo-guardia-links). A diferencia de
	 * `dataDeleteToken`, el navegador NO puede construirlo (requiere cifrar
	 * AES-256-GCM): el caller lo hidrata con el mapa de
	 * `GET /santisimo/retreats/:retreatId/guardia-links` (cliente) o con
	 * `buildSantisimoInviteUrl` (motor de secuencias, base FRONTEND_URL).
	 */
	santisimoGuardiaLink?: string;
	/**
	 * Link de capacidad para que la familia envíe el comprobante de pago del
	 * participante (comprobantes por link). Lo hidrata el backend (AES server-side)
	 * — vacío hasta que el caller lo inyecta.
	 */
	paymentReceiptLink?: string;
}

/**
 * Variables specific to community-scoped templates (community emails,
 * meeting invitations, join-request notifications, etc.). These templates
 * are seeded as "Global" rows in message_templates and are rendered both
 * server-side (CommunityService) and in the UI editor preview.
 */
export interface CommunityData {
	name?: string;
	parish?: string;
	meetingTitle?: string;
	meetingDate?: string;
	attendanceLink?: string;
	requesterName?: string;
	requesterEmail?: string;
	requesterPhone?: string;
	userEmail?: string;
	acceptUrl?: string;
}

/**
 * Interface for retreat data structure
 */
export interface RetreatData {
	parish?: string;
	startDate?: string | Date;
	endDate?: string | Date;
	openingNotes?: string;
	closingNotes?: string;
	thingsToBringNotes?: string;
	cost?: string;
	paymentInfo?: string;
	paymentMethods?: string;
	max_walkers?: number;
	max_servers?: number;
	walkerArrivalTime?: string;
	serverArrivalTimeFriday?: string;
	retreat_type?: string;
	retreat_number_version?: string;
	closingChurchName?: string | null;
	closingChurchAddress?: string | null;
	closingChurchLatitude?: number | null;
	closingChurchLongitude?: number | null;
	/**
	 * Próxima reunión de comunidad pre-resuelta por el caller (típicamente
	 * MessageDialog vía `GET /api/participants/:id/next-meeting`). String
	 * humano-legible en español ("lunes, 1 de junio de 2026, 19:00") o vacío
	 * si el participante no tiene reuniones próximas en sus comunidades.
	 */
	nextMeetingDate?: string;
	/**
	 * Enlace al alta de SERVIDORES del retiro, pre-resuelto por el caller con
	 * `buildServerRegistrationLink` (el origen difiere: `window.location.origin`
	 * en el cliente, `FRONTEND_URL` en el servidor). Lo usa la convocatoria de
	 * servidores al padrón de la comunidad.
	 */
	serverRegistrationLink?: string;
}

/**
 * Enlace al registro de SERVIDORES de un retiro.
 *
 * Vive aquí y no en cada caller para que el cliente y el motor de secuencias
 * construyan exactamente el mismo enlace. Con slug es `/{slug}/server`; sin
 * slug, la ruta de respaldo por id.
 *
 * Deliberadamente NO usa `externalRegistrationUrl`: ese es el registro de
 * CAMINANTES que lleva la parroquia en su propio sitio, y mandar ahí a un
 * servidor lo registraría como caminante.
 */
/**
 * Normaliza un nombre de persona para compararlo: minúsculas, sin acentos y con
 * los espacios colapsados.
 *
 * Vive aquí porque comparar nombres "a ojo" con `toLowerCase()` falla en
 * castellano y ya mordió dos veces al contar duplicados: "Nicolás Méndez" y
 * "Nicolas Mendez" son la misma persona y `lower()` de SQLite no dobla acentos.
 * Cualquier detección de duplicados tiene que pasar por aquí.
 *
 * OJO: al descomponer, la `ñ` pierde su tilde, así que "Muñoz" y "Munoz" quedan
 * iguales —lo que se busca, porque suele ser la misma persona escrita sin ñ—
 * pero también "Peña" y "Pena", que son apellidos distintos. Es aceptable
 * porque esto sólo PROPONE candidatos: la fusión siempre la confirma una
 * persona. No usar esta función para decidir nada automáticamente.
 */
export function normalizePersonName(value: string | null | undefined): string {
	return (value ?? '')
		.normalize('NFD')
		// Rango de los diacríticos combinantes: es lo que separa NFD del carácter
		// base, así que quitarlos deja "méndez" → "mendez".
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.trim()
		.split(/\s+/)
		.join(' ');
}

/**
 * Últimos 10 dígitos de un teléfono, para comparar entre formatos ("+52 55…",
 * "044 55…", "55…"). Cadena vacía si no llega a 10 dígitos: comparar por menos
 * daría falsos positivos.
 */
export function phoneFingerprint(value: string | null | undefined): string {
	const digits = (value ?? '').replace(/\D/g, '');
	return digits.length >= 10 ? digits.slice(-10) : '';
}

export function buildServerRegistrationLink(
	origin: string,
	retreat: { id?: string; slug?: string | null } | null | undefined,
): string {
	if (!retreat) return '';
	const base = origin.replace(/\/+$/, '');
	if (retreat.slug) return `${base}/${retreat.slug}/server`;
	return retreat.id ? `${base}/register/server/${retreat.id}` : '';
}

/**
 * Datos de un caminante para el roster de mesa (scope `table.*`). Solo se
 * usan los campos necesarios para que un líder pueda contactarlo: teléfonos
 * propios y de ambos contactos de emergencia.
 */
export interface TableWalkerData {
	firstName?: string;
	lastName?: string;
	nickname?: string;
	cellPhone?: string;
	homePhone?: string;
	workPhone?: string;
	emergencyContact1Name?: string;
	emergencyContact1Relation?: string;
	emergencyContact1CellPhone?: string;
	emergencyContact1HomePhone?: string;
	emergencyContact1WorkPhone?: string;
	emergencyContact2Name?: string;
	emergencyContact2Relation?: string;
	emergencyContact2CellPhone?: string;
	emergencyContact2HomePhone?: string;
	emergencyContact2WorkPhone?: string;
}

/**
 * Variables del scope `table.*`: datos de una mesa de retiro armada, para
 * enviar al líder/colíder el roster de caminantes con sus teléfonos y los de
 * sus contactos de emergencia. Se arma client-side en `TableCard` (no hay un
 * "table" en el contexto retreat normal, por eso es opcional en
 * `replaceAllVariables`).
 */
export interface TableData {
	name?: string;
	liderName?: string;
	colider1Name?: string;
	colider2Name?: string;
	walkers?: TableWalkerData[];
}

/**
 * URL universal de Google Maps construida desde lat/lng. Funciona en
 * cualquier app de escaneo, cliente de email o WhatsApp; en mobile abre la
 * app de mapas instalada (Google Maps / Apple Maps), en desktop abre la web.
 * Devuelve cadena vacía si faltan coordenadas, para no romper plantillas.
 */
export const buildClosingChurchMapsUrl = (
	lat?: number | null,
	lng?: number | null,
): string =>
	lat != null && lng != null
		? `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`
		: '';

/**
 * URL universal de Waze construida desde lat/lng. Abre la app si está
 * instalada, sino la web.
 */
export const buildClosingChurchWazeUrl = (
	lat?: number | null,
	lng?: number | null,
): string =>
	lat != null && lng != null ? `https://waze.com/ul?ll=${lat},${lng}&navigate=yes` : '';

/**
 * Format date options interface
 */
export interface FormatDateOptions {
	locale?: string;
	format?: 'short' | 'long' | 'full' | 'datetime';
}

/** TZ por defecto cuando una comunidad/house no tiene el campo seteado. */
export const DEFAULT_TIMEZONE = 'America/Mexico_City';

/**
 * Resuelve el IANA timezone de una comunidad. Espejo del helper homónimo en el
 * backend (`apps/api/src/services/communityService.ts:28`).
 */
export const getCommunityTimezone = (
	community: { timezone?: string | null } | null | undefined,
): string => community?.timezone || DEFAULT_TIMEZONE;

export interface FormatInTimezoneOptions {
	/** Locale para `Intl.DateTimeFormat`. Default `'es-MX'`. */
	locale?: string;
	/**
	 * Preset rápido. Si se pasan `dateStyle`/`timeStyle` directamente, se ignora.
	 * - 'datetime-short': `dd/mm/yy hh:mm` (default)
	 * - 'datetime-long': `lunes, 15 de junio de 2026, 19:00`
	 * - 'date-long': `lunes, 15 de junio de 2026`
	 * - 'date-short': `15/06/26`
	 * - 'time': `19:00`
	 */
	preset?: 'datetime-short' | 'datetime-long' | 'date-long' | 'date-short' | 'time';
	dateStyle?: 'full' | 'long' | 'medium' | 'short';
	timeStyle?: 'full' | 'long' | 'medium' | 'short';
}

/**
 * Formatea una fecha (Date u ISO string) usando el timezone de una comunidad.
 *
 * Centraliza el patrón `new Date(x).toLocaleString('es-MX', { timeZone, ... })`
 * para que todas las vistas comunitarias rendericen la misma hora local
 * independientemente del TZ del navegador del coordinador. Sin esto, un
 * coordinador en EU veía una hora distinta a la que vieron los miembros en MX.
 */
export function formatDateInCommunityTimezone(
	date: Date | string | null | undefined,
	community: { timezone?: string | null } | null | undefined,
	options: FormatInTimezoneOptions = {},
): string {
	if (!date) return '';
	const d = typeof date === 'string' ? new Date(date) : date;
	if (isNaN(d.getTime())) return '';

	const tz = getCommunityTimezone(community);
	const locale = options.locale ?? 'es-MX';

	const presetMap: Record<NonNullable<FormatInTimezoneOptions['preset']>, Intl.DateTimeFormatOptions> = {
		'datetime-short': { dateStyle: 'short', timeStyle: 'short' },
		'datetime-long': { dateStyle: 'full', timeStyle: 'short' },
		'date-long': { dateStyle: 'full' },
		'date-short': { dateStyle: 'short' },
		time: { timeStyle: 'short' },
	};

	const presetOpts = options.preset ? presetMap[options.preset] : presetMap['datetime-short'];
	const dateStyle = options.dateStyle ?? presetOpts.dateStyle;
	const timeStyle = options.timeStyle ?? presetOpts.timeStyle;

	const opts: Intl.DateTimeFormatOptions = { timeZone: tz };
	if (dateStyle) opts.dateStyle = dateStyle;
	if (timeStyle) opts.timeStyle = timeStyle;

	return d.toLocaleString(locale, opts);
}

/**
 * Format date avoiding timezone shifts caused by UTC to local conversion
 * Handles ISO datetime strings (e.g., 2025-12-26T00:00:00.000Z) and YYYY-MM-DD formats
 *
 * @param date - Date to format (Date object or ISO string)
 * @param options - Formatting options
 * @returns Formatted date string
 */
export function formatDate(date: Date | string, options: FormatDateOptions = {}): string {
	const { locale = 'es-ES', format = 'short' } = options;

	// For datetime format we need the actual instant (with time) converted to the
	// user's local timezone — do NOT strip to UTC date parts, that would lose the hour.
	if (format === 'datetime') {
		const dateObj = typeof date === 'string' ? new Date(date) : date;
		return dateObj.toLocaleString(locale, {
			day: '2-digit',
			month: '2-digit',
			year: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
		});
	}

	// For date-only formats, extract date parts to avoid timezone shifts
	// (e.g. a birth date stored as 2025-12-26T00:00:00.000Z should not become Dec 25 in UTC-6)
	let dateObj: Date;
	if (typeof date === 'string') {
		const match = date.match(/^(\d{4}-\d{2}-\d{2})/);
		if (match) {
			const [year, month, day] = match[1].split('-').map(Number);
			dateObj = new Date(year, month - 1, day);
		} else {
			const d = new Date(date);
			dateObj = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
		}
	} else {
		dateObj = date;
	}

	switch (format) {
		case 'long':
			return dateObj.toLocaleDateString(locale, {
				year: 'numeric',
				month: 'long',
				day: 'numeric',
			});
		case 'full':
			return dateObj.toLocaleDateString(locale, {
				weekday: 'long',
				year: 'numeric',
				month: 'long',
				day: 'numeric',
			});
		case 'short':
		default:
			return dateObj.toLocaleDateString(locale);
	}
}

export interface FormatCurrencyOptions {
	locale?: string;
	currency?: string;
	/** Si es false, no incluye el símbolo de moneda (solo el número formateado). */
	symbol?: boolean;
}

/**
 * Formatea un monto de dinero de forma consistente en toda la app.
 * Por defecto: es-MX / MXN con símbolo (ej. "$1,500.00").
 * Redondea a 2 decimales para mitigar errores de punto flotante.
 * Acepta number | string | null (los valores no numéricos se tratan como 0).
 */
export function formatCurrency(
	amount: number | string | null | undefined,
	options: FormatCurrencyOptions = {},
): string {
	const { locale = 'es-MX', currency = 'MXN', symbol = true } = options;
	const n = Number(amount);
	const safe = Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
	if (symbol) {
		return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(safe);
	}
	return new Intl.NumberFormat(locale, {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	}).format(safe);
}

/**
 * Default mock participant data used as a fallback for preview/editor when
 * no real participant is available. Exported for reuse in tests.
 */
const getMockParticipant = (): ParticipantData => {
	return {
		firstName: 'Juan',
		lastName: 'Pérez',
		nickname: 'Juancho',
		type: 'WALKER',
		birthDate: '1990-05-15',
		maritalStatus: 'Soltero',
		street: 'Calle Principal',
		houseNumber: '123',
		postalCode: '12345',
		neighborhood: 'Centro',
		city: 'Ciudad de México',
		state: 'Ciudad de México',
		country: 'México',
		parish: 'San Judas Tadeo',
		homePhone: '555-123-4567',
		workPhone: '555-987-6543',
		cellPhone: '555-555-5555',
		email: 'juan.perez@email.com',
		occupation: 'Ingeniero',
		snores: false,
		hasMedication: false,
		medicationDetails: '',
		medicationSchedule: '',
		hasDietaryRestrictions: false,
		dietaryRestrictionsDetails: '',
		sacraments: ['Bautismo', 'Primera Comunión', 'Confirmación'],
		emergencyContact1Name: 'María García',
		emergencyContact1Relation: 'Esposa',
		emergencyContact1HomePhone: '555-111-2222',
		emergencyContact1WorkPhone: '555-222-3333',
		emergencyContact1CellPhone: '555-333-4444',
		emergencyContact1Email: 'maria.garcia@email.com',
		emergencyContact2Name: 'Carlos López',
		emergencyContact2Relation: 'Hermano',
		emergencyContact2HomePhone: '555-444-5555',
		emergencyContact2WorkPhone: '555-555-6666',
		emergencyContact2CellPhone: '555-666-7777',
		emergencyContact2Email: 'carlos.lopez@email.com',
		tshirtSize: 'M',
		invitedBy: 'Pedro Martínez',
		isInvitedByEmausMember: true,
		inviterHomePhone: '555-777-8888',
		inviterWorkPhone: '555-888-9999',
		inviterCellPhone: '555-999-0000',
		inviterEmail: 'pedro.martinez@email.com',
		family_friend_color: 'Azul',
		pickupLocation: 'Iglesia San Judas Tadeo',
		letterMailbox: 'carta.AB23CD45@emaus.cc',
		arrivesOnOwn: false,
		paymentDate: '2024-01-15',
		paymentAmount: 1500,
		paymentRemaining: 1300,
		shirtOrderSummary: 'Camiseta Blanca Emaús (talla M) — $250.00\nChamarra (talla G) — $500.00',
		shirtCharge: 750,
		isScholarship: false,
		palancasCoordinator: 'Palanquero 1',
		palanquero: {
			name: 'Ana Rodríguez',
			email: 'ana.rodriguez@email.com',
			cellPhone: '555-101-2020',
		},
		palancasRequested: true,
		palancasReceived: '3 de 5',
		palancasNotes: 'Necesita palancas de apoyo emocional',
		requestsSingleRoom: false,
		isCancelled: false,
		notes: 'Participante entusiasta y comprometido',
		registrationDate: '2024-01-01',
		lastUpdatedDate: '2024-01-10',
		tableMesa: { name: '01' },
		retreatBed: { roomNumber: '101', bedNumber: '1' },
		santisimoGuardiaLink: 'https://emaus.cc/santisimo/servidor/ejemplo-de-token',
		paymentReceiptLink: 'https://emaus.cc/comprobante/ejemplo-de-token',
	};
};

/**
 * Escapa los caracteres HTML peligrosos de un valor de variable.
 *
 * SECURITY: los VALORES de las variables ({participant.firstName}, notas, etc.)
 * son datos auto-reportados por el participante, no markup. Cuando el mensaje se
 * renderiza como HTML (email), interpolarlos sin escapar permite inyectar enlaces
 * / contenido en el correo que llega a un tercero (invitador/líder) → phishing.
 * El template en sí SÍ es HTML de confianza (lo escribe el coordinador), por eso
 * el escape se aplica al valor, no al mensaje completo, y solo en el path de email
 * (`replace*Variables(..., escapeHtmlValues=true)`). WhatsApp y el preview de UI
 * (que ya pasa por DOMPurify) no lo activan.
 */
const escapeHtmlValue = (value: string): string =>
	String(value ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');

/**
 * A name value that is safe to show or greet with. Registration spreadsheets
 * often carry "NA"/"N/A" (or "N/D", or just a ".") in cells with no data —
 * seen in prod: "{participant.nickname}" rendered "., qué gusto saber que
 * vienes", and 19 emergency-contact names hold a literal "NA". Returns ''
 * when the value is empty, one of those markers, or only punctuation, so
 * callers fall back to something real.
 */
export const usableName = (name?: string): string => {
	const raw = (name ?? '').trim();
	if (!raw) return '';
	const bare = raw.replace(/[\s.,/-]/g, '').toUpperCase();
	return bare === 'NA' || bare === 'ND' || bare === '' ? '' : raw;
};

/**
 * Builds the participant variable replacement map from real data (no mock
 * fallback). Used by replaceParticipantVariables and findEmptyVariables.
 */
const buildParticipantReplacements = (
	participantData: ParticipantData,
	selectedContactKey?: string,
): Record<string, string> => {
	// Determine which emergency contact to use for the generic
	// {participant.emergencyContact*} variables. The selection is based on
	// the contact key chosen in the message sending form. If the chosen key
	// references emergency contact 2, use EC2; otherwise default to EC1.
	const useEmergencyContact2 =
		!!selectedContactKey && selectedContactKey.startsWith('emergencyContact2');
	const ecName = useEmergencyContact2
		? participantData.emergencyContact2Name
		: participantData.emergencyContact1Name;
	const ecRelation = useEmergencyContact2
		? participantData.emergencyContact2Relation
		: participantData.emergencyContact1Relation;
	const ecHomePhone = useEmergencyContact2
		? participantData.emergencyContact2HomePhone
		: participantData.emergencyContact1HomePhone;
	const ecWorkPhone = useEmergencyContact2
		? participantData.emergencyContact2WorkPhone
		: participantData.emergencyContact1WorkPhone;
	const ecCellPhone = useEmergencyContact2
		? participantData.emergencyContact2CellPhone
		: participantData.emergencyContact1CellPhone;
	const ecEmail = useEmergencyContact2
		? participantData.emergencyContact2Email
		: participantData.emergencyContact1Email;

	// Nombre del DESTINATARIO real según el contacto elegido en el formulario de
	// envío: contacto de emergencia 1/2, invitador, o el propio participante.
	// Permite que UNA plantilla salude a quien sea el destinatario con
	// {participant.recipientName} / {participant.recipientFirstName}, sin tener
	// que escribir condicionales por tipo de contacto. Los nombres ajenos vienen
	// de Excel con "NA" en celdas sin dato: sin el guard, el saludo sale "Hola NA".
	const recipientName = selectedContactKey?.startsWith('emergencyContact1')
		? usableName(participantData.emergencyContact1Name)
		: selectedContactKey?.startsWith('emergencyContact2')
			? usableName(participantData.emergencyContact2Name)
			: selectedContactKey?.startsWith('inviter')
				? usableName(participantData.invitedBy)
				: `${participantData.firstName || ''} ${participantData.lastName || ''}`.trim();
	const recipientFirstName = recipientName.split(' ')[0] || '';

	return {
		'participant.firstName': participantData.firstName || '',
		'participant.lastName': participantData.lastName || '',
		// Si no hay apodo (o dice "NA"/"N/A", marca de "sin dato" de los Excel de
		// inscripción), usar un nombre corto (el primer nombre de pila) en vez de
		// dejar el saludo en blanco o saludar "Hola NA". Muchas plantillas saludan
		// con {participant.nickname}.
		'participant.nickname':
			usableName(participantData.nickname) ||
			(participantData.firstName || '').trim().split(/\s+/)[0] || '',
		'participant.type': participantData.type || '',
		'participant.birthDate': participantData.birthDate || '',
		'participant.maritalStatus': participantData.maritalStatus || '',
		'participant.street': participantData.street || '',
		'participant.houseNumber': participantData.houseNumber || '',
		'participant.postalCode': participantData.postalCode || '',
		'participant.neighborhood': participantData.neighborhood || '',
		'participant.city': participantData.city || '',
		'participant.state': participantData.state || '',
		'participant.country': participantData.country || '',
		'participant.parish': participantData.parish || '',
		'participant.homePhone': participantData.homePhone || '',
		'participant.workPhone': participantData.workPhone || '',
		'participant.cellPhone': participantData.cellPhone || '',
		'participant.email': participantData.email || '',
		'participant.occupation': participantData.occupation || '',
		'participant.snores': participantData.snores ? 'Sí' : 'No',
		'participant.hasMedication': participantData.hasMedication ? 'Sí' : 'No',
		'participant.medicationDetails': participantData.medicationDetails || '',
		'participant.medicationSchedule': participantData.medicationSchedule || '',
		'participant.hasDietaryRestrictions': participantData.hasDietaryRestrictions ? 'Sí' : 'No',
		'participant.dietaryRestrictionsDetails': participantData.dietaryRestrictionsDetails || '',
		'participant.sacraments': Array.isArray(participantData.sacraments)
			? participantData.sacraments.join(', ')
			: '',
		// Los nombres de contactos de emergencia llegan de Excel con "NA" en
		// celdas sin dato: mejor vacío (invita a capturarlo) que "Nombre: NA".
		'participant.emergencyContact1Name': usableName(participantData.emergencyContact1Name),
		'participant.emergencyContact1Relation': participantData.emergencyContact1Relation || '',
		'participant.emergencyContact1HomePhone': participantData.emergencyContact1HomePhone || '',
		'participant.emergencyContact1WorkPhone': participantData.emergencyContact1WorkPhone || '',
		'participant.emergencyContact1CellPhone': participantData.emergencyContact1CellPhone || '',
		'participant.emergencyContact1Email': participantData.emergencyContact1Email || '',
		'participant.emergencyContact2Name': usableName(participantData.emergencyContact2Name),
		'participant.emergencyContact2Relation': participantData.emergencyContact2Relation || '',
		'participant.emergencyContact2HomePhone': participantData.emergencyContact2HomePhone || '',
		'participant.emergencyContact2WorkPhone': participantData.emergencyContact2WorkPhone || '',
		'participant.emergencyContact2CellPhone': participantData.emergencyContact2CellPhone || '',
		'participant.emergencyContact2Email': participantData.emergencyContact2Email || '',
		// Generic emergency contact variables — resolve to EC1 or EC2
		// based on the contact selected in the message sending form.
		'participant.recipientName': recipientName,
		'participant.recipientFirstName': recipientFirstName,
		'participant.emergencyContactName': usableName(ecName),
		'participant.emergencyContactRelation': ecRelation || '',
		'participant.emergencyContactHomePhone': ecHomePhone || '',
		'participant.emergencyContactWorkPhone': ecWorkPhone || '',
		'participant.emergencyContactCellPhone': ecCellPhone || '',
		'participant.emergencyContactEmail': ecEmail || '',
		'participant.tshirtSize': participantData.tshirtSize || '',
		'participant.invitedBy': usableName(participantData.invitedBy),
		'participant.isInvitedByEmausMember': participantData.isInvitedByEmausMember ? 'Sí' : 'No',
		'participant.inviterHomePhone': participantData.inviterHomePhone || '',
		'participant.inviterWorkPhone': participantData.inviterWorkPhone || '',
		'participant.inviterCellPhone': participantData.inviterCellPhone || '',
		'participant.inviterEmail': participantData.inviterEmail || '',
		'participant.family_friend_color': participantData.family_friend_color || '',
		'participant.pickupLocation': participantData.pickupLocation || '',
		'participant.letterMailbox': participantData.letterMailbox || '',
		'participant.arrivesOnOwn': participantData.arrivesOnOwn ? 'Sí' : 'No',
		'participant.paymentDate': participantData.paymentDate || '',
		'participant.paymentAmount': participantData.paymentAmount?.toString() || '',
		'participant.paymentRemaining':
			participantData.paymentRemaining != null
				? formatCurrency(participantData.paymentRemaining)
				: '',
		'participant.shirtOrderSummary': participantData.shirtOrderSummary || '',
		'participant.shirtCharge':
			participantData.shirtCharge != null ? formatCurrency(participantData.shirtCharge) : '',
		'participant.isScholarship': participantData.isScholarship ? 'Sí' : 'No',
		'participant.palancasCoordinator': participantData.palancasCoordinator || '',
		'participant.palanqueroName': participantData.palanquero?.name || '',
		'participant.palanqueroEmail': participantData.palanquero?.email || '',
		'participant.palanqueroCellPhone': participantData.palanquero?.cellPhone || '',
		'participant.palancasRequested': participantData.palancasRequested ? 'Sí' : 'No',
		'participant.palancasReceived': participantData.palancasReceived || '',
		'participant.palancasNotes': participantData.palancasNotes || '',
		'participant.requestsSingleRoom': participantData.requestsSingleRoom ? 'Sí' : 'No',
		'participant.isCancelled': participantData.isCancelled ? 'Sí' : 'No',
		'participant.notes': participantData.notes || '',
		'participant.registrationDate': participantData.registrationDate || '',
		'participant.lastUpdatedDate': participantData.lastUpdatedDate || '',
		'participant.table': participantData.tableMesa?.name || '',
		'participant.roomNumber': participantData.retreatBed?.roomNumber || '',
		'participant.bedNumber': participantData.retreatBed?.bedNumber || '',
		'participant.dataDeleteUrl': participantData.dataDeleteToken
			? `${getPublicWebUrl()}/eliminar-datos/${participantData.dataDeleteToken}`
			: '',
		// The privacy notice itself. A constant: it never counts as an empty variable.
		'participant.privacyNoticeUrl': `${getPublicWebUrl()}/privacy`,
		// URL completa pre-construida por el caller (ver comentario en
		// ParticipantData): aquí solo se pasa.
		'participant.santisimoGuardiaLink': participantData.santisimoGuardiaLink || '',
		'participant.paymentReceiptLink': participantData.paymentReceiptLink || '',
	};
};

declare const process: { env: Record<string, string | undefined> } | undefined;

const getPublicWebUrl = (): string => {
	if (typeof process !== 'undefined' && process?.env) {
		return (
			process.env.PUBLIC_WEB_URL ||
			process.env.FRONTEND_URL ||
			'http://localhost:5173'
		);
	}
	return 'http://localhost:5173';
};

/**
 * Replaces all participant variables in a message template with actual participant data
 * Uses mock data if participant is undefined or null
 */
export const replaceParticipantVariables = (
	message: string,
	participant: ParticipantData | null | undefined,
	selectedContactKey?: string,
	escapeHtmlValues = false,
): string => {
	const participantData = participant || getMockParticipant();
	const participantReplacements = buildParticipantReplacements(participantData, selectedContactKey);

	let processedMessage = message;
	Object.entries(participantReplacements).forEach(([key, value]) => {
		const safe = escapeHtmlValues ? escapeHtmlValue(value) : value;
		processedMessage = processedMessage.replace(new RegExp(`\\{${key}\\}`, 'g'), () => safe);
	});

	return processedMessage;
};

// ==================== SPOUSE (retiros de parejas) ====================

/**
 * Datos del cónyuge del destinatario (subset de ParticipantData). Solo aplica en
 * retiros retreat_type='couples', donde cada participante tiene spouseParticipantId.
 */
export interface SpouseData {
	firstName?: string;
	lastName?: string;
	nickname?: string;
	email?: string;
	cellPhone?: string;
}

const getMockSpouse = (): SpouseData => ({
	firstName: 'María',
	lastName: 'García',
	nickname: 'Mary',
	email: 'maria.garcia@email.com',
	cellPhone: '+52 55 8765 4321',
});

const buildSpouseReplacements = (spouseData: SpouseData): Record<string, string> => ({
	'spouse.firstName': spouseData.firstName || '',
	'spouse.lastName': spouseData.lastName || '',
	'spouse.fullName': [spouseData.firstName, spouseData.lastName].filter(Boolean).join(' '),
	// Same "NA"/"N/A" guard as {participant.nickname}: fall back to the first
	// name instead of greeting the spouse with "NA".
	'spouse.nickname': usableName(spouseData.nickname) || spouseData.firstName || '',
	'spouse.email': spouseData.email || '',
	'spouse.cellPhone': spouseData.cellPhone || '',
});

/**
 * Reemplaza variables {spouse.*} (el cónyuge del destinatario en retiros de
 * parejas). Con `null` cae al mock (preview del editor de plantillas); los
 * callers sin contexto de pareja pasan `undefined` a replaceAllVariables y los
 * placeholders quedan sin resolver, igual que community/table.
 */
export const replaceSpouseVariables = (
	message: string,
	spouse: SpouseData | null | undefined,
	escapeHtmlValues = false,
): string => {
	const spouseData = spouse || getMockSpouse();
	const spouseReplacements = buildSpouseReplacements(spouseData);

	let processedMessage = message;
	Object.entries(spouseReplacements).forEach(([key, value]) => {
		const safe = escapeHtmlValues ? escapeHtmlValue(value) : value;
		processedMessage = processedMessage.replace(new RegExp(`\\{${key}\\}`, 'g'), () => safe);
	});

	return processedMessage;
};

const getMockRetreat = (): RetreatData => {
	return {
		parish: 'Parroquia San José',
		startDate: '2024-03-15',
		endDate: '2024-03-17',
		openingNotes: 'Bienvenidos al retiro de Emaús',
		closingNotes: 'Gracias por participar en este retiro',
		thingsToBringNotes: 'Ropa cómoda, Biblia, cuaderno, botella de agua',
		cost: '50',
		paymentInfo: 'Transferencia bancaria: ES00 2100 1234 5678 9012 3456',
		paymentMethods: 'Transferencia, efectivo',
		max_walkers: 30,
		max_servers: 15,
		walkerArrivalTime: '18:00',
		serverArrivalTimeFriday: '16:00',
		retreat_type: 'men',
		retreat_number_version: 'I',
		closingChurchName: 'Parroquia San Judas Tadeo',
		closingChurchAddress: 'Av. Insurgentes Sur 1234, Del Valle, CDMX',
		closingChurchLatitude: 19.3776,
		closingChurchLongitude: -99.1726,
		nextMeetingDate: 'lunes, 1 de junio de 2026, 19:00',
		serverRegistrationLink: 'https://emaus.cc/ejemplo/server',
	};
};

const buildRetreatReplacements = (retreatData: RetreatData): Record<string, string> => {
	return {
		'retreat.parish': retreatData.parish || '',
		'retreat.startDate': retreatData.startDate
			? formatDate(retreatData.startDate, { format: 'long' })
			: '',
		'retreat.endDate': retreatData.endDate
			? formatDate(retreatData.endDate, { format: 'long' })
			: '',
		'retreat.openingNotes': retreatData.openingNotes || '',
		'retreat.closingNotes': retreatData.closingNotes || '',
		'retreat.thingsToBringNotes': retreatData.thingsToBringNotes || '',
		'retreat.cost': retreatData.cost || '',
		'retreat.paymentInfo': retreatData.paymentInfo || '',
		'retreat.paymentMethods': retreatData.paymentMethods || '',
		'retreat.maxWalkers': retreatData.max_walkers?.toString() || '',
		'retreat.maxServers': retreatData.max_servers?.toString() || '',
		'retreat.walkerArrivalTime': retreatData.walkerArrivalTime || '',
		'retreat.serverArrivalTimeFriday': retreatData.serverArrivalTimeFriday || '',
		'retreat.type': retreatData.retreat_type || '',
		'retreat.number': retreatData.retreat_number_version || '',
		'retreat.closingChurchName': retreatData.closingChurchName || '',
		'retreat.closingChurchAddress': retreatData.closingChurchAddress || '',
		'retreat.closingChurchMapsUrl': buildClosingChurchMapsUrl(
			retreatData.closingChurchLatitude,
			retreatData.closingChurchLongitude,
		),
		'retreat.closingChurchWazeUrl': buildClosingChurchWazeUrl(
			retreatData.closingChurchLatitude,
			retreatData.closingChurchLongitude,
		),
		'retreat.next_meeting_date': retreatData.nextMeetingDate || '',
		'retreat.serverRegistrationLink': retreatData.serverRegistrationLink || '',
	};
};

/**
 * Replaces all retreat variables in a message template with actual retreat data
 * Uses mock data if retreat is undefined or null
 */
export const replaceRetreatVariables = (
	message: string,
	retreat: RetreatData | null | undefined,
	escapeHtmlValues = false,
): string => {
	const retreatData = retreat || getMockRetreat();
	const retreatReplacements = buildRetreatReplacements(retreatData);

	let processedMessage = message;
	Object.entries(retreatReplacements).forEach(([key, value]) => {
		const safe = escapeHtmlValues ? escapeHtmlValue(value) : value;
		processedMessage = processedMessage.replace(new RegExp(`\\{${key}\\}`, 'g'), () => safe);
	});

	return processedMessage;
};

/**
 * Default mock community data used as a fallback when previewing community
 * templates without real data.
 */
const getMockCommunity = (): CommunityData => ({
	name: 'Comunidad Emaús Demo',
	parish: 'Parroquia San José',
	meetingTitle: 'Reunión mensual',
	meetingDate: '15/06/2026 19:00',
	attendanceLink: 'https://emaus.example/asistencia/123',
	requesterName: 'María García',
	requesterEmail: 'maria.garcia@example.com',
	requesterPhone: '555-111-2222',
	userEmail: 'usuario@example.com',
	acceptUrl: 'https://emaus.example/aceptar/abc',
});

const buildCommunityReplacements = (data: CommunityData): Record<string, string> => ({
	'community.name': data.name || '',
	'community.parish': data.parish || '',
	'community.meetingTitle': data.meetingTitle || '',
	'community.meetingDate': data.meetingDate || '',
	'community.attendanceLink': data.attendanceLink || '',
	'community.requesterName': data.requesterName || '',
	'community.requesterEmail': data.requesterEmail || '',
	'community.requesterPhone': data.requesterPhone || '',
	'community.userEmail': data.userEmail || '',
	'community.acceptUrl': data.acceptUrl || '',
});

/**
 * Replaces community-scoped variables in a message template. Falls back to
 * mock data when `community` is null/undefined so the UI preview shows
 * placeholder values.
 */
export const replaceCommunityVariables = (
	message: string,
	community: CommunityData | null | undefined,
	escapeHtmlValues = false,
): string => {
	const data = community || getMockCommunity();
	const replacements = buildCommunityReplacements(data);
	let out = message;
	for (const [k, v] of Object.entries(replacements)) {
		const safe = escapeHtmlValues ? escapeHtmlValue(v) : v;
		out = out.replace(new RegExp(`\\{${k}\\}`, 'g'), () => safe);
	}
	return out;
};

/** True si el valor tiene al menos un dígito (evita imprimir "-" o vacíos). */
const hasDigits = (v?: string | null): v is string => !!v && /\d/.test(v);

/**
 * Arma una línea de teléfonos presente para un caminante/contacto.
 * Ej: "Cel: 555-1, Casa: 555-2". Devuelve '' si no hay ninguno.
 */
const formatPhones = (
	cell?: string,
	home?: string,
	work?: string,
): string => {
	const parts: string[] = [];
	if (hasDigits(cell)) parts.push(`Cel: ${cell}`);
	if (hasDigits(home)) parts.push(`Casa: ${home}`);
	if (hasDigits(work)) parts.push(`Trabajo: ${work}`);
	return parts.join(', ');
};

/**
 * Construye el bloque HTML del roster de caminantes (líneas separadas por
 * <br>). Cada caminante: nombre + teléfonos + ambos contactos de emergencia.
 */
const buildWalkersRoster = (walkers: TableWalkerData[]): string => {
	if (!walkers.length) return '';
	return walkers
		.map((w, i) => {
			const fullName = [w.firstName, w.lastName].filter(Boolean).join(' ').trim();
			const lines: string[] = [`${i + 1}. <strong>${fullName || 'Sin nombre'}</strong>`];
			const ownPhones = formatPhones(w.cellPhone, w.homePhone, w.workPhone);
			if (ownPhones) lines.push(`   Tel: ${ownPhones}`);
			const ec1Phones = formatPhones(
				w.emergencyContact1CellPhone,
				w.emergencyContact1HomePhone,
				w.emergencyContact1WorkPhone,
			);
			if (w.emergencyContact1Name || ec1Phones) {
				const rel = w.emergencyContact1Relation ? ` (${w.emergencyContact1Relation})` : '';
				lines.push(
					`   Emergencia 1: ${w.emergencyContact1Name || ''}${rel}${ec1Phones ? ` — ${ec1Phones}` : ''}`.trimEnd(),
				);
			}
			const ec2Phones = formatPhones(
				w.emergencyContact2CellPhone,
				w.emergencyContact2HomePhone,
				w.emergencyContact2WorkPhone,
			);
			if (w.emergencyContact2Name || ec2Phones) {
				const rel = w.emergencyContact2Relation ? ` (${w.emergencyContact2Relation})` : '';
				lines.push(
					`   Emergencia 2: ${w.emergencyContact2Name || ''}${rel}${ec2Phones ? ` — ${ec2Phones}` : ''}`.trimEnd(),
				);
			}
			return lines.join('<br>');
		})
		.join('<br><br>');
};

const buildTableReplacements = (tableData: TableData): Record<string, string> => {
	const walkers = tableData.walkers ?? [];
	return {
		'table.name': tableData.name || '',
		'table.liderName': tableData.liderName || '',
		'table.colider1Name': tableData.colider1Name || '',
		'table.colider2Name': tableData.colider2Name || '',
		'table.walkersCount': walkers.length.toString(),
		'table.walkersNames': walkers
			.map((w) => [w.firstName, w.lastName].filter(Boolean).join(' ').trim())
			.filter(Boolean)
			.join(', '),
		'table.walkersRoster': buildWalkersRoster(walkers),
	};
};

/**
 * Default mock table used for previews in the template editor.
 */
const getMockTable = (): TableData => ({
	name: 'Mesa 01',
	liderName: 'Juan Pérez',
	colider1Name: 'María López',
	colider2Name: '',
	walkers: [
		{
			firstName: 'Pedro',
			lastName: 'Ramírez',
			cellPhone: '555-100-2000',
			emergencyContact1Name: 'Ana Ramírez',
			emergencyContact1Relation: 'Esposa',
			emergencyContact1CellPhone: '555-100-2001',
			emergencyContact2Name: 'Luis Ramírez',
			emergencyContact2Relation: 'Hermano',
			emergencyContact2CellPhone: '555-100-2002',
		},
		{
			firstName: 'Carlos',
			lastName: 'Gómez',
			cellPhone: '555-300-4000',
			emergencyContact1Name: 'Rosa Gómez',
			emergencyContact1Relation: 'Madre',
			emergencyContact1CellPhone: '555-300-4001',
		},
	],
});

/**
 * Replaces table-scoped variables in a message template. Falls back to mock
 * data when `table` is null/undefined so the UI preview shows placeholders.
 */
export const replaceTableVariables = (
	message: string,
	table: TableData | null | undefined,
	escapeHtmlValues = false,
): string => {
	const data = table || getMockTable();
	const replacements = buildTableReplacements(data);
	let out = message;
	for (const [k, v] of Object.entries(replacements)) {
		const safe = escapeHtmlValues ? escapeHtmlValue(v) : v;
		out = out.replace(new RegExp(`\\{${k}\\}`, 'g'), () => safe);
	}
	return out;
};

/**
 * Una responsabilidad asignada al servidor destinatario (scope
 * `assignments.*`). `typeLabel` es la etiqueta en español de
 * `ResponsabilityType` (`RESPONSABILITY_TYPE_LABELS` de `@repo/types`).
 */
export interface AssignmentResponsibilityData {
	name: string;
	typeLabel?: string;
	isLeadership?: boolean;
}

/**
 * Un equipo de servicio del destinatario: su `role` en el equipo
 * ('Líder' / 'Miembro') y el roster mínimo del equipo.
 */
export interface AssignmentTeamData {
	name: string;
	role: string;
	leaderName?: string;
	memberNames: string[];
}

/**
 * Un documento con link que se puede abrir desde el celular (S3). `label` es
 * la descripción del adjunto o, si no tiene, su nombre de archivo sin extensión.
 */
export interface AssignmentDocumentData {
	label: string;
	url: string;
}

/**
 * Un momento del Minuto a Minuto que le toca al servidor, con día y hora ya
 * formateados en la zona del retiro. `forTable` = le llega por ser líder o
 * colíder de mesa (dinámicas de oración), no por ser responsable del momento.
 */
export interface AssignmentMomentData {
	dayLabel: string;
	time: string;
	name: string;
	documents: AssignmentDocumentData[];
	forTable?: boolean;
}

/** Documentos de una responsabilidad del servidor que no pasa por ningún momento. */
export interface AssignmentResponsibilityDocumentsData {
	name: string;
	documents: AssignmentDocumentData[];
}

/** La mesa del servidor, para encabezar el bloque de dinámicas de mesa. */
export interface AssignmentTableData {
	name: string;
	role: string;
}

/**
 * Momentos y documentos de un servidor (specs/assignment-documents). Lo calcula
 * el API (`assignmentDocumentsService`) para los tres caminos de resolución.
 */
export interface AssignmentDocumentsData {
	moments: AssignmentMomentData[];
	responsibilityDocuments: AssignmentResponsibilityDocumentsData[];
	table?: AssignmentTableData | null;
}

/**
 * Variables del scope `assignments.*`: las tareas de un servidor en el retiro
 * (responsabilidades + equipos de servicio), para el briefing que se le envía
 * por WhatsApp desde la vista de Responsabilidades. Igual que `table.*`, es
 * contextual: lo arma el caller (web o motor de secuencias) que ya consultó
 * las filas y este módulo solo formatea. Los momentos y documentos son
 * opcionales: sin ellos, las variables de documentos salen vacías.
 */
export interface AssignmentsData extends Partial<AssignmentDocumentsData> {
	responsibilities: AssignmentResponsibilityData[];
	teams: AssignmentTeamData[];
}

/**
 * Bloque del roster de responsabilidades en sintaxis WhatsApp (`\n` +
 * `*negrita*`), NO `<br>`: desde 20260914 el canal WhatsApp recibe el texto
 * resuelto crudo (motor de secuencias), donde el HTML se vería literal.
 */
const buildResponsibilitiesRoster = (responsibilities: AssignmentResponsibilityData[]): string => {
	if (!responsibilities.length) return '(sin responsabilidades asignadas)';
	return responsibilities
		.map((r, i) => {
			// El typeLabel es la categoría; si ya está en el nombre, no repetir.
			const sameAsName =
				!!r.typeLabel &&
				r.name.trim().toLowerCase() === r.typeLabel.trim().toLowerCase();
			const type = r.typeLabel && !sameAsName ? ` — ${r.typeLabel}` : '';
			const leadership = r.isLeadership ? ' (liderazgo)' : '';
			return `${i + 1}. *${r.name}*${type}${leadership}`;
		})
		.join('\n');
};

/**
 * Bloque del roster de equipos en sintaxis WhatsApp: una línea por equipo con
 * el rol del destinatario, y debajo líder + miembros.
 */
const buildTeamsRoster = (teams: AssignmentTeamData[]): string => {
	if (!teams.length) return '(sin equipos asignados)';
	return teams
		.map((t, i) => {
			const members = t.memberNames.filter(Boolean).join(', ');
			const detail: string[] = [`   Líder: ${t.leaderName || '—'}`];
			if (members) detail.push(`   Miembros: ${members}`);
			return [`${i + 1}. *${t.name}* — Tu rol: ${t.role}`, ...detail].join('\n');
		})
		.join('\n\n');
};

/**
 * Momentos del Minuto a Minuto del destinatario, uno por línea, en sintaxis
 * WhatsApp. Los que le llegan por ser de mesa llevan "(mesa)".
 */
const buildMomentsRoster = (moments: AssignmentMomentData[]): string => {
	if (!moments.length) return '(sin momentos asignados en el Minuto a Minuto)';
	return moments
		.map((m) => `• ${m.dayLabel} ${m.time} · ${m.name}${m.forTable ? ' (mesa)' : ''}`)
		.join('\n');
};

/**
 * Documentos distintos (por URL) que le llegan a un servidor: el número de
 * `{assignments.documentsCount}` y el "· N documentos" de "Enviar tareas".
 */
export const countAssignmentDocuments = (data: Partial<AssignmentDocumentsData>): number => {
	const urls = new Set<string>();
	for (const m of data.moments ?? []) for (const d of m.documents) urls.add(d.url);
	for (const r of data.responsibilityDocuments ?? []) for (const d of r.documents) urls.add(d.url);
	return urls.size;
};

/**
 * Documentos con link del destinatario, en sintaxis WhatsApp
 * (specs/assignment-documents, D5): un bloque por momento propio en orden
 * cronológico, luego las responsabilidades sin momento y al final el bloque de
 * la mesa (sus momentos como encabezado y los documentos debajo). Una URL sale
 * una sola vez por mensaje; un bloque cuyos documentos ya salieron se omite.
 */
const buildDocumentsRoster = (data: AssignmentsData): string => {
	const seen = new Set<string>();
	const bullets = (documents: AssignmentDocumentData[]) =>
		documents
			.filter((d) => !seen.has(d.url))
			.map((d) => {
				seen.add(d.url);
				return `• ${d.label}: ${d.url}`;
			});
	const blocks: string[] = [];
	const moments = data.moments ?? [];

	for (const m of moments.filter((x) => !x.forTable)) {
		const lines = bullets(m.documents);
		if (lines.length) blocks.push([`*${m.dayLabel} ${m.time} · ${m.name}*`, ...lines].join('\n'));
	}
	for (const r of data.responsibilityDocuments ?? []) {
		const lines = bullets(r.documents);
		if (lines.length) blocks.push([`*${r.name}*`, ...lines].join('\n'));
	}
	const tableMoments = moments.filter((x) => x.forTable);
	const tableLines = tableMoments.flatMap((m) => bullets(m.documents));
	if (tableLines.length) {
		const header = data.table
			? `*${data.table.name} (${data.table.role}) · Dinámicas de mesa*`
			: '*Dinámicas de mesa*';
		const when = tableMoments.map((m) => `${m.dayLabel} ${m.time} · ${m.name}`);
		blocks.push([header, ...when, ...tableLines].join('\n'));
	}

	return blocks.join('\n\n') || '(sin documentos)';
};

const buildAssignmentsReplacements = (data: AssignmentsData): Record<string, string> => {
	const responsibilities = data.responsibilities ?? [];
	const teams = data.teams ?? [];
	return {
		'assignments.responsibilitiesCount': responsibilities.length.toString(),
		'assignments.responsibilitiesList':
			responsibilities.map((r) => r.name).join(', ') || 'Ninguna',
		'assignments.responsibilitiesRoster': buildResponsibilitiesRoster(responsibilities),
		'assignments.teamsCount': teams.length.toString(),
		'assignments.teamsList': teams.map((t) => t.name).join(', ') || 'Ninguno',
		'assignments.teamsRoster': buildTeamsRoster(teams),
		'assignments.momentsRoster': buildMomentsRoster(data.moments ?? []),
		'assignments.documentsRoster': buildDocumentsRoster(data),
		'assignments.documentsCount': countAssignmentDocuments(data).toString(),
	};
};

/**
 * Default mock assignments used for previews in the template editor.
 */
const getMockAssignments = (): AssignmentsData => ({
	responsibilities: [
		{ name: 'Música', typeLabel: 'Música' },
		{ name: 'Charla: De la Rosa', typeLabel: 'Charla' },
	],
	teams: [
		{
			name: 'Música y Alabanza',
			role: 'Líder',
			leaderName: 'Juan Pérez',
			memberNames: ['María López', 'Carlos Gómez'],
		},
	],
	moments: [
		{
			dayLabel: 'Viernes',
			time: '20:57',
			name: 'Explicación de las Palancas',
			documents: [{ label: 'Palancas', url: 'https://ejemplo.com/palancas.pdf' }],
		},
		{
			dayLabel: 'Sábado',
			time: '14:40',
			name: 'Dinámica: Oración en Grupo',
			forTable: true,
			documents: [{ label: 'Dinámica 1 (sábado)', url: 'https://ejemplo.com/dinamica-1.pdf' }],
		},
	],
	responsibilityDocuments: [],
	table: { name: 'Mesa 3', role: 'colíder' },
});

/**
 * Replaces assignments-scoped variables in a message template. Falls back to
 * mock data when `assignments` is null/undefined so the UI preview shows
 * placeholders (same semantics as `replaceTableVariables`).
 */
export const replaceAssignmentsVariables = (
	message: string,
	assignments: AssignmentsData | null | undefined,
	escapeHtmlValues = false,
): string => {
	const data = assignments || getMockAssignments();
	const replacements = buildAssignmentsReplacements(data);
	let out = message;
	for (const [k, v] of Object.entries(replacements)) {
		const safe = escapeHtmlValues ? escapeHtmlValue(v) : v;
		out = out.replace(new RegExp(`\\{${k}\\}`, 'g'), () => safe);
	}
	return out;
};

/**
 * Una entrada del calendario de preparaciones (las reuniones semanales del
 * equipo servidor previas al retiro). Espejo mínimo de la fila
 * `retreat_preparation`: solo lo necesario para imprimir el calendario.
 */
export interface PreparationEntryData {
	type: 'session' | 'break';
	weekNumber?: number | null;
	title: string;
	/** Date-only YYYY-MM-DD, nunca Date (bug TZ conocido). */
	date?: string | null;
	/** HH:MM en hora local del retiro. */
	time?: string | null;
}

/**
 * Variables del scope `preparations.*`: el calendario de preparaciones de un
 * retiro, para embeberlo en los documentos que lee el equipo servidor.
 *
 * Igual que `table.*`, es contextual: lo arma el caller que ya consultó las
 * filas y este módulo solo formatea. `entries` debe venir YA ORDENADA — el
 * orden del calendario lo decide el servicio (`sortEntries`), no el formateo.
 *
 * Deliberadamente fuera del picker de plantillas de mensaje:
 * `{preparations.table}` es un bloque de tabla markdown, no un valor escalar,
 * y no tendría cómo resolverse en un WhatsApp o un correo.
 */
export interface PreparationsData {
	entries: PreparationEntryData[];
}

/** Un `|` o un salto de línea en el título partiría la fila de la tabla. */
const escapeMdTableCell = (value: string): string =>
	value
		.replace(/\|/g, '\\|')
		.replace(/\r?\n/g, ' ')
		.trim();

/**
 * Calendario de preparaciones como tabla markdown GFM. Los festivos
 * (`type: 'break'`) aparecen en su lugar cronológico sin número de semana,
 * para que se lea "esa fecha no hubo reunión" en vez de desaparecer.
 */
export const buildPreparationsTableMarkdown = (entries: PreparationEntryData[]): string => {
	if (entries.length === 0) return '_El calendario de preparaciones aún no se ha generado._';
	const rows = entries.map((entry) => {
		// 'full' incluye el día de la semana: en un calendario de reuniones es
		// lo primero que busca la gente.
		const date = entry.date ? formatDate(entry.date, { format: 'full' }) : 'Por confirmar';
		const when = entry.time ? `${date} · ${entry.time}` : date;
		const title = escapeMdTableCell(entry.title || '');
		// El motivo solo ("Semana Santa") no dice que esa fecha se salta; en un
		// documento impreso hay que decirlo explícito.
		return entry.type === 'break'
			? `| — | ${when} | _${title ? `${title} — sin reunión` : 'Sin reunión'}_ |`
			: `| ${entry.weekNumber ?? '•'} | ${when} | ${title} |`;
	});
	return ['| # | Fecha | Preparación |', '| --- | --- | --- |', ...rows].join('\n');
};

const buildPreparationsReplacements = (data: PreparationsData): Record<string, string> => {
	const entries = data.entries ?? [];
	const dated = entries.filter((e) => e.type === 'session' && !!e.date);
	return {
		'preparations.table': buildPreparationsTableMarkdown(entries),
		'preparations.count': entries.filter((e) => e.type === 'session').length.toString(),
		'preparations.firstDate': dated.length
			? formatDate(dated[0].date!, { format: 'full' })
			: '',
		'preparations.lastDate': dated.length
			? formatDate(dated[dated.length - 1].date!, { format: 'full' })
			: '',
	};
};

/**
 * Reemplaza las variables `{preparations.*}`. A diferencia de los otros
 * scopes NO cae a datos mock: un calendario inventado dentro de un documento
 * real que el equipo va a imprimir sería peor que un aviso de "aún no se ha
 * generado".
 */
export const replacePreparationsVariables = (
	message: string,
	preparations: PreparationsData | null | undefined,
	escapeHtmlValues = false,
): string => {
	const replacements = buildPreparationsReplacements(preparations ?? { entries: [] });
	let out = message;
	for (const [k, v] of Object.entries(replacements)) {
		const safe = escapeHtmlValues ? escapeHtmlValue(v) : v;
		out = out.replace(new RegExp(`\\{${k}\\}`, 'g'), () => safe);
	}
	return out;
};

/**
 * Resuelve el contenido de un documento de preparación: `{retreat.*}` y
 * `{preparations.*}` en una sola pasada.
 *
 * No pasa por `replaceAllVariables` a propósito: estos documentos son del
 * equipo servidor en conjunto, no de un participante — no hay `{participant.*}`
 * que resolver y `replaceAllVariables` inyectaría los datos de un caminante
 * mock. Pasar `retreat` null sí cae al retiro mock (útil para previews).
 */
export const resolvePreparationDocumentContent = (
	content: string,
	retreat: RetreatData | null | undefined,
	preparations: PreparationsData | null | undefined,
): string =>
	replacePreparationsVariables(
		replaceRetreatVariables(content, retreat, false),
		preparations,
		false,
	);

/**
 * Finds all known template variables in a message whose resolved value is
 * an empty string. Unlike replaceAllVariables, this function does NOT fall
 * back to mock data — if participant/retreat is null, all known variables
 * present in the message are reported as empty.
 *
 * Unknown placeholders (e.g. {custom_message}, {user.name}) are ignored.
 */
export const findEmptyVariables = (
	message: string,
	participant: ParticipantData | null | undefined,
	retreat: RetreatData | null | undefined,
	selectedContactKey?: string,
	community?: CommunityData | null,
	table?: TableData | null,
	assignments?: AssignmentsData | null,
): string[] => {
	const participantReplacements = buildParticipantReplacements(
		participant ?? ({} as ParticipantData),
		selectedContactKey,
	);
	const retreatReplacements = buildRetreatReplacements(retreat ?? ({} as RetreatData));
	const communityReplacements = buildCommunityReplacements(community ?? ({} as CommunityData));
	// Las variables {table.*} son contextuales: solo se llenan vía el flujo de
	// briefing de mesa (que siempre pasa un TableData completo). Cuando NO hay
	// contexto de mesa no las incluimos en el chequeo de "vacías", para no
	// advertir `{table.name}`/`{table.walkersRoster}` con un consejo ("revisa los
	// datos del caminante o del retiro") que no aplica a este scope.
	const tableReplacements = table ? buildTableReplacements(table) : {};
	// Mismo criterio para {assignments.*}: sin contexto de tareas no se reportan
	// (y con contexto sus vacíos son contenido explícito, nunca '').
	const assignmentsReplacements = assignments ? buildAssignmentsReplacements(assignments) : {};
	const combined: Record<string, string> = {
		...participantReplacements,
		...retreatReplacements,
		...communityReplacements,
		...tableReplacements,
		...assignmentsReplacements,
	};

	// Extract all unique placeholders from the message.
	const placeholderRegex = /\{([^{}\s]+)\}/g;
	const found = new Set<string>();
	let match: RegExpExecArray | null;
	while ((match = placeholderRegex.exec(message)) !== null) {
		found.add(match[1]);
	}

	const empty: string[] = [];
	for (const key of found) {
		if (key in combined && combined[key] === '') {
			empty.push(key);
		}
	}
	return empty.sort();
};

/**
 * Replaces all variables (participant and retreat) in a message template
 * Uses mock data if participant or retreat is undefined or null
 */
export const replaceAllVariables = (
	message: string,
	participant: ParticipantData | null | undefined,
	retreat: RetreatData | null | undefined,
	selectedContactKey?: string,
	community?: CommunityData | null,
	table?: TableData | null,
	// SECURITY: escapa los VALORES de las variables. Activar SOLO cuando el
	// resultado se renderiza como HTML (email). Para texto plano (WhatsApp) o
	// preview de UI con DOMPurify, dejar en false. Ver `escapeHtmlValue`.
	escapeHtmlValues = false,
	// Cónyuge del destinatario (retiros de parejas). Va al final para no romper
	// a los callers que pasan escapeHtmlValues posicional.
	spouse?: SpouseData | null,
	// Tareas del servidor (responsabilidades + equipos). Igual que spouse: se
	// agrega al final de la firma posicional para no romper callers existentes.
	assignments?: AssignmentsData | null,
): string => {
	let processedMessage = message;

	// Replace participant variables
	processedMessage = replaceParticipantVariables(
		processedMessage,
		participant,
		selectedContactKey,
		escapeHtmlValues,
	);

	// Replace retreat variables
	processedMessage = replaceRetreatVariables(processedMessage, retreat, escapeHtmlValues);

	// Replace community variables when provided. We do NOT fall back to mock
	// data here because most retreat-scoped callers don't deal with community
	// context — the {community.*} placeholders simply stay unresolved.
	if (community !== undefined) {
		processedMessage = replaceCommunityVariables(processedMessage, community, escapeHtmlValues);
	}

	// Replace table variables when provided. Same rationale as community: most
	// callers don't have a table context, so {table.*} stays unresolved unless
	// a TableData is explicitly passed (table briefing flow).
	if (table !== undefined) {
		processedMessage = replaceTableVariables(processedMessage, table, escapeHtmlValues);
	}

	// Replace spouse variables when provided (retiros de parejas). Mismo criterio:
	// sin contexto de pareja, {spouse.*} queda sin resolver.
	if (spouse !== undefined) {
		processedMessage = replaceSpouseVariables(processedMessage, spouse, escapeHtmlValues);
	}

	// Replace assignments variables when provided (briefing de tareas del
	// servidor). Sin contexto de tareas, {assignments.*} queda sin resolver.
	if (assignments !== undefined) {
		processedMessage = replaceAssignmentsVariables(processedMessage, assignments, escapeHtmlValues);
	}

	// A nullable variable wrapped in emphasis marks (`*{retreat.cost}*`)
	// resolves to literal markers when the value is missing — WhatsApp then
	// shows them raw to the recipient. Collapse only the EMPTY pairs
	// (markers with nothing but whitespace between them): a pair around real
	// content is legitimate formatting and must survive (`~~struck~~`).
	// Double backticks are never touched: they carry their own meaning there.
	// Only horizontal whitespace counts as "nothing between": with `\s` a bold
	// line followed by a line that starts in bold (`*Título:*\n*Viernes…*`)
	// lost both markers and the line break. URLs are matched first and kept
	// as-is: a `__` inside a document link is part of the file name.
	processedMessage = processedMessage.replace(
		/(https?:\/\/\S+)|\*[ \t]*\*|_[ \t]*_|~~[ \t]*~~/g,
		(_match, url: string | undefined) => url ?? '',
	);

	return processedMessage;
};

/**
 * Converts HTML content to email-compatible format with inline CSS and JavaScript support
 */
export const convertHtmlToEmail = (
	html: string,
	options: {
		format?: 'basic' | 'enhanced' | 'outlook';
		skipTemplate?: boolean;
	} = {},
): string => {
	const { format = 'enhanced', skipTemplate = false } = options;

	// Create email template based on format
	const emailTemplate = createEmailTemplate(html, {
		format,
		skipTemplate,
		//javascript: includeJavaScript ? javascript : undefined
	});

	return emailTemplate;
};

/**
 * Creates email template with proper structure and fallbacks
 */
const createEmailTemplate = (
	content: string,
	options: {
		format: 'basic' | 'enhanced' | 'outlook';
		javascript?: string;
		skipTemplate?: boolean;
	},
): string => {
	const { format, javascript, skipTemplate = false } = options;

	// Check if content already contains template wrapper
	const hasTemplateWrapper =
		content.includes('class="email-container"') ||
		content.includes('email-header') ||
		content.includes('Generated by Email System');

	// If content already has template or skipTemplate is true, return content as-is
	if (skipTemplate || hasTemplateWrapper) {
		return content;
	}

	// Fallback content for non-HTML email clients
	const textFallback = `
    <!-- Fallback content for text-only email clients -->
    <div style="display:none;font-size:0;color:#ffffff;line-height:0;mso-hide:all">
      ${content
				.replace(/<[^>]*>/g, ' ')
				.replace(/\s+/g, ' ')
				.trim()}
    </div>
  `;

	const baseStyles = `
    body {
      font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
      line-height: 1.6;
      margin: 0;
      padding: 0;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      min-height: 100vh;
      -webkit-text-size-adjust: 100%;
      -ms-text-size-adjust: 100%;
    }
    blockquote {
      border-left: 3px solid hsl(var(--border));
      padding-left: 12px;
      margin: 8px 0;
      color: hsl(var(--muted-foreground));
      background-color: hsl(var(--muted) / 0.5);
    }
    .email-container {
      max-width: 650px;
      margin: 40px auto;
      background: linear-gradient(145deg, #ffffff 0%, #f8f9fa 100%);
      border-radius: 20px;
      box-shadow:
        0 20px 40px rgba(0,0,0,0.1),
        0 0 0 1px rgba(255,255,255,0.1),
        inset 0 1px 0 rgba(255,255,255,0.6);
      overflow: hidden;
    }
    .email-header {
      background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%);
      color: white;
      text-align: center;
      padding: 35px 30px;
      position: relative;
      overflow: hidden;
    }
    .email-header::before {
      content: '';
      position: absolute;
      top: -50%;
      right: -50%;
      width: 200%;
      height: 200%;
      background: radial-gradient(circle, rgba(255,255,255,0.1) 0%, transparent 70%);
      animation: shimmer 3s infinite;
    }
    .email-body {
      padding: 40px 0px;
      background: white;
      position: relative;
    }
    .email-body::before {
      content: '';
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      height: 4px;
      background: linear-gradient(90deg, #4f46e5, #7c3aed, #4f46e5);
      background-size: 200% 100%;
      animation: gradient 3s ease infinite;
    }
    .message-box {
      background: linear-gradient(145deg, #f8fafc 0%, #f1f5f9 100%);
      border: 2px solid #e2e8f0;
      border-radius: 16px;
      padding: 30px;
      margin: 25px 0;
      position: relative;
      box-shadow:
        0 10px 25px rgba(0,0,0,0.05),
        inset 0 1px 0 rgba(255,255,255,0.8);
    }
    .message-box::before {
      content: '';
      position: absolute;
      top: -2px;
      left: -2px;
      right: -2px;
      bottom: -2px;
      background: linear-gradient(45deg, #4f46e5, #7c3aed, #06b6d4, #4f46e5);
      border-radius: 16px;
      z-index: -1;
      opacity: 0.7;
    }
    .email-footer {
      background: linear-gradient(145deg, #f8fafc 0%, #e2e8f0 100%);
      color: #64748b;
      font-size: 13px;
      text-align: center;
      padding: 25px 30px;
      border-top: 1px solid rgba(226, 232, 240, 0.5);
    }
    img {
      max-width: 100%;
      height: auto;
      border-radius: 8px;
      box-shadow: 0 4px 12px rgba(0,0,0,0.1);
    }
    table {
      border-collapse: collapse;
      width: 100%;
      margin: 20px 0;
      border-radius: 8px;
      overflow: hidden;
      box-shadow: 0 4px 12px rgba(0,0,0,0.05);
    }
    td, th {
      border: 1px solid #e2e8f0;
      padding: 12px 15px;
      text-align: left;
    }
    th {
      background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%);
      color: white;
      font-weight: 600;
    }
    td {
      background-color: #ffffff;
    }
    tr:nth-child(even) td {
      background-color: #f8fafc;
    }
    @keyframes shimmer {
      0% { transform: rotate(0deg); }
      100% { transform: rotate(360deg); }
    }
    @keyframes gradient {
      0% { background-position: 0% 50%; }
      50% { background-position: 100% 50%; }
      100% { background-position: 0% 50%; }
    }
    p {
        margin: 0 0 16px 0;
    }
  `;

	const outlookStyles = `
    <!--[if mso]>
    <style>
      table { border-collapse: collapse; mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
      .email-container { width: 600px; }
      .email-body { font-family: Arial, sans-serif; }
    </style>
    <![endif]-->
  `;

	const enhancedStyles = `
    <style>
      ${baseStyles}
      @media only screen and (max-width: 600px) {
        .email-container {
          width: 100% !important;
          padding: 20px !important;
          margin: 0 !important;
        }
        body {
          padding: 10px !important;
        }
        table {
          width: 100% !important;
        }
        img {
          max-width: 100% !important;
          height: auto !important;
        }
      }
      @media screen and (max-device-width: 480px) {
        .email-container {
          padding: 15px !important;
        }
      }
    </style>
  `;

	const javascriptContent = javascript
		? `
    <script>
      // Simple JavaScript for email clients that support it
      ${javascript}

      // Fallback for email clients that don't support JS
      document.addEventListener('DOMContentLoaded', function() {
        if (window.location.href.indexOf('no-js=true') > -1) {
          document.body.innerHTML = '<div style="padding: 20px; font-family: Arial, sans-serif;">' +
            '<h2>Email View</h2><p>This email contains interactive elements that require JavaScript support.</p>' +
            '<p>Please view this email in a modern email client or web browser.</p></div>';
        }
      });
    </script>
  `
		: '';

	// Client compatibility note
	const compatibilityNote = `
    <div style="font-size: 11px; color: #999; margin-top: 20px; padding: 10px; background: #f9f9f9; border-left: 3px solid #ddd;">
      <strong>Nota de compatibilidad:</strong> Este email está optimizado para ${format === 'outlook' ? 'Outlook' : format === 'basic' ? 'clientes básicos' : 'clientes modernos'}.
      Si no se ve correctamente, por favor abre este email en un navegador web.
    </div>
  `;

	switch (format) {
		case 'basic':
			return `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <meta http-equiv="X-UA-Compatible" content="IE=edge">
          <title>Email Message</title>
          <style>
            ${baseStyles}
          </style>
        </head>
        <body>
          ${textFallback}
          <div class="email-container">
            ${
							skipTemplate
								? ''
								: `
            <div class="email-header">
              <h1 style="margin: 0; font-size: 28px; font-weight: 700; text-shadow: 0 2px 4px rgba(0,0,0,0.1); position: relative; z-index: 1;">
                Mensaje de Emaús
              </h1>
              <p style="margin: 10px 0 0 0; font-size: 16px; opacity: 0.9; position: relative; z-index: 1;">
                Mensaje personalizado para ti
              </p>
            </div>
            `
						}
            <div class="email-body">
              <div class="message-box">
                ${content}
              </div>
            </div>
            <div class="email-footer">
              Generated by Email System
            </div>
            ${compatibilityNote}
          </div>
          ${javascriptContent}
        </body>
        </html>
      `;

		case 'enhanced':
			return `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <meta http-equiv="X-UA-Compatible" content="IE=edge">
          <title>Email Message</title>
          ${enhancedStyles}
        </head>
        <body>
          ${textFallback}
          <div class="email-container">
            ${
							skipTemplate
								? ''
								: `
            <div class="email-header">
              <h1 style="margin: 0; font-size: 28px; font-weight: 700; text-shadow: 0 2px 4px rgba(0,0,0,0.1); position: relative; z-index: 1;">
                Mensaje de Emaús
              </h1>
              <p style="margin: 10px 0 0 0; font-size: 16px; opacity: 0.9; position: relative; z-index: 1;">
                Mensaje personalizado para ti
              </p>
            </div>
            `
						}
            <div class="email-body">
              <div class="message-box">
                ${content}
              </div>
            </div>
            <div class="email-footer">
              Generated by Email System
            </div>
            ${compatibilityNote}
          </div>
          ${javascriptContent}
        </body>
        </html>
      `;

		case 'outlook':
			return `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <meta http-equiv="X-UA-Compatible" content="IE=edge">
          <title>Email Message</title>
          ${outlookStyles}
          <style>
            ${baseStyles}
          </style>
        </head>
        <body>
          ${textFallback}
          <table class="email-container" align="center" border="0" cellpadding="0" cellspacing="0" width="600">
            ${
							skipTemplate
								? ''
								: `
            <tr>
              <td class="email-header" style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%); color: white; text-align: center; padding: 35px 30px; position: relative;">
                <h1 style="margin: 0; font-size: 28px; font-weight: 700; text-shadow: 0 2px 4px rgba(0,0,0,0.1); position: relative; z-index: 1;">
                  Mensaje de Emaús
                </h1>
                <p style="margin: 10px 0 0 0; font-size: 16px; opacity: 0.9; position: relative; z-index: 1;">
                  Mensaje personalizado para ti
                </p>
              </td>
            </tr>
            `
						}
            <tr>
              <td class="email-body">
                <div class="message-box">
                  ${content}
                </div>
                ${compatibilityNote}
              </td>
            </tr>
            <tr>
              <td class="email-footer">
                Generated by Email System
              </td>
            </tr>
          </table>
          ${javascriptContent}
        </body>
        </html>
      `;

		default:
			return content;
	}
};

/**
 * Detects email client and suggests appropriate format (server-safe version)
 */
export const detectEmailClient = (): string => {
	// Server-safe version - always return enhanced as default
	// In a real implementation, this could be enhanced with email domain detection
	return 'enhanced';
};

// ---------------------------------------------------------------------------
// Palancas (cartas) — criterio único
// ---------------------------------------------------------------------------

/**
 * Cartas que un caminante necesita para considerarse cubierto, cuando el
 * retiro no fija su propio umbral (`retreat.minPalancasPerWalker`).
 */
export const DEFAULT_MIN_PALANCAS_PER_WALKER = 3;

/**
 * Conteo de cartas recibidas, o `null` si no se puede afirmar.
 *
 * `palancasReceived` es una columna TEXT y el formulario permite prosa
 * ("Cantidad o descripción…"), así que el repo llegó a tener tres criterios
 * distintos y contradictorios para el mismo dato. Este es el único.
 *
 * Deliberadamente estricto: sólo un entero limpio cuenta. `"3 de la mamá"`
 * devuelve `null`, no `3` — un `parseInt` laxo aquí es exactamente cómo nace
 * un cuarto criterio, y "sin capturar" es una respuesta más honesta que un
 * número adivinado.
 */
export function parsePalancasCount(
	raw: string | number | null | undefined,
): number | null {
	if (raw === null || raw === undefined) return null;
	if (typeof raw === 'number') {
		return Number.isInteger(raw) && raw >= 0 ? raw : null;
	}
	const trimmed = String(raw).trim();
	if (!/^\d+$/.test(trimmed)) return null;
	const n = Number.parseInt(trimmed, 10);
	return Number.isFinite(n) ? n : null;
}

/**
 * Estado del hito de cartas.
 *
 *  - `met`     : llegó al umbral
 *  - `below`   : recibió cartas pero no alcanza
 *  - `none`    : no ha recibido ninguna (cero explícito o ficha en blanco)
 *  - `unknown` : hay algo escrito pero no es un número — nadie sabe cuántas
 *
 * `unknown` y `none` NO son lo mismo: pintarlos igual es el bug que hace que
 * un caminante con "tres cartas de su mamá" se vea como "Pendiente".
 */
export type PalancaMilestone = 'none' | 'below' | 'met' | 'unknown';

export function palancaMilestone(
	count: number | null | undefined,
	threshold: number = DEFAULT_MIN_PALANCAS_PER_WALKER,
	rawText?: string | null,
): PalancaMilestone {
	if (count === null || count === undefined) {
		// Sin conteo: si además hay texto, alguien escribió algo que no pudimos leer.
		return rawText && String(rawText).trim() !== '' ? 'unknown' : 'none';
	}
	if (count <= 0) return 'none';
	return count >= Math.max(1, threshold) ? 'met' : 'below';
}

/** Umbral efectivo de un retiro. */
export function effectiveMinPalancas(
	retreatMin: number | null | undefined,
): number {
	return retreatMin != null && retreatMin > 0
		? retreatMin
		: DEFAULT_MIN_PALANCAS_PER_WALKER;
}

/**
 * Resuelve conteo + hito de una ficha per-retiro en un solo paso, tomando
 * `palancasReceivedCount` como fuente y cayendo al texto heredado cuando la
 * columna nueva aún no está capturada.
 */
export function resolvePalancas(
	source: {
		palancasReceivedCount?: number | null;
		palancasReceived?: string | null;
	},
	retreatMin?: number | null,
): { count: number | null; threshold: number; milestone: PalancaMilestone } {
	const threshold = effectiveMinPalancas(retreatMin);
	const count =
		source.palancasReceivedCount ?? parsePalancasCount(source.palancasReceived);
	return {
		count,
		threshold,
		milestone: palancaMilestone(count, threshold, source.palancasReceived),
	};
}

export * from './whatsappPhone';
