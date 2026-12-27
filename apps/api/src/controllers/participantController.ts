import { RECAPTCHA_ACTIONS } from '@repo/types';
import { Request, Response, NextFunction } from "express";
import * as participantService from "../services/participantService";
import { RecaptchaService } from "../services/recaptchaService";
import {
  participantSchema,
  createCoupleParticipantSchema,
  validateParticipantPhones,
  normalizeParticipantPhones,
  resolveCountryToIso,
  SENSITIVE_HEALTH_FIELDS,
  SPECIAL_CASE_FIELDS,
} from "@repo/types";
import { z } from "zod";
import {
  authorizationService,
  checkRetreatPermission,
  ensureRetreatAccess,
  ensureRetreatAccessAny,
} from "../middleware/authorization";
import { Participant } from "../entities/participant.entity";
import { RetreatParticipant } from "../entities/retreatParticipant.entity";
// Static on purpose (see the note below): a dynamic import inside a handler
// hands back an AppDataSource the integration tests never swapped.
import { AppDataSource } from "../data-source";
import { participantAvailabilityService } from "../services/participantAvailabilityService";
import { getParticipantShirtOrderSummary } from "../services/shirtReportService";
import { domainAuditService, DomainAuditAction } from "../services/domainAuditService";
import { parseOccurredAt, InvalidOccurredAtError } from "../utils/occurredAt";
import { checkExpectedValues } from "../services/offlineEditService";
import { presignPaymentReceipts } from "./paymentController";
// Static on purpose: a dynamic `await import` inside the handler re-loads the
// module after jest's resetModules, which hands back a fresh AppDataSource the
// integration tests never swapped to the test database.
import { findById as findRetreatById } from "../services/retreatService";
import {
	assertEmailProof,
	EmailProofRequiredError,
	emailProofRequiredResponse,
	emailsNeedingProof,
} from "../services/participantEmailProofService";

const recaptchaService = new RecaptchaService();

/**
 * Returns true when the request user can read participant.scholarshipAmount.
 * Permission: participant:viewScholarshipAmount (granted to admin and treasurer).
 * If the request has no authenticated user, access is denied.
 */
async function canViewScholarshipAmount(req: Request): Promise<boolean> {
	const userId = (req as any).user?.id;
	if (!userId) return false;
	try {
		return await authorizationService.hasPermission(
			userId,
			"participant:viewScholarshipAmount",
		);
	} catch {
		return false;
	}
}

/**
 * Strip scholarshipAmount from a participant payload (or array) before sending
 * it to a client that lacks viewScholarshipAmount permission.
 * Mutates plain objects; for entity instances calls toJSON() first.
 */
function stripScholarshipAmount<T>(data: T): T {
	if (data == null) return data;
	if (Array.isArray(data)) {
		return data.map((item) => stripScholarshipAmount(item)) as any;
	}
	if (typeof data === "object") {
		const obj: any =
			typeof (data as any).toJSON === "function" ? (data as any).toJSON() : { ...data };
		if ("scholarshipAmount" in obj) {
			delete obj.scholarshipAmount;
		}
		return obj;
	}
	return data;
}

/**
 * Returns true when the request user can read the health/emergency-contact
 * fields of a participant. Permission: participant:health (admin, treasurer,
 * logistics, superadmin, communications). If the request has no authenticated
 * user, access is denied.
 */
export async function canViewHealthData(req: Request): Promise<boolean> {
	const userId = (req as any).user?.id;
	if (!userId) return false;
	try {
		return await authorizationService.hasPermission(userId, "participant:health");
	} catch {
		return false;
	}
}

/**
 * Strip the sensitive health/emergency-contact fields from a participant
 * payload (or array) before sending it to a client that lacks
 * participant:health. Same shape as stripScholarshipAmount.
 *
 * Exported (with `canViewHealthData`) for reuse by `retreatParticipantController`,
 * whose `RetreatParticipant.participant` relation embeds the same Participant
 * shape and needs the same gate.
 */
export function stripSensitiveHealthFields<T>(data: T): T {
	if (data == null) return data;
	if (Array.isArray(data)) {
		return data.map((item) => stripSensitiveHealthFields(item)) as any;
	}
	if (typeof data === "object") {
		const obj: any =
			typeof (data as any).toJSON === "function" ? (data as any).toJSON() : { ...data };
		for (const field of SENSITIVE_HEALTH_FIELDS) {
			if (field in obj) {
				delete obj[field];
			}
		}
		return obj;
	}
	return data;
}

/**
 * Fields the public registration forms may set. Everything else in the
 * participant schema is decided by staff or derived by the system: cancellation,
 * scholarship, table/retreat assignment, per-retreat marks, audit timestamps.
 * The endpoint has no session, so the body is the only thing between a stranger
 * and those columns — anything not listed here is dropped before it is stored.
 */
const PUBLIC_REGISTRATION_FIELDS: ReadonlySet<string> = new Set([
	"type",
	"retreatId",
	"firstName",
	"lastName",
	"nickname",
	"birthDate",
	"maritalStatus",
	"parish",
	"street",
	"houseNumber",
	"postalCode",
	"neighborhood",
	"city",
	"state",
	"country",
	"homePhone",
	"workPhone",
	"cellPhone",
	"email",
	"occupation",
	"snores",
	"hasMedication",
	"medicationDetails",
	"medicationSchedule",
	"hasDietaryRestrictions",
	"dietaryRestrictionsDetails",
	"disabilitySupport",
	"sacraments",
	"emergencyContact1Name",
	"emergencyContact1Relation",
	"emergencyContact1HomePhone",
	"emergencyContact1WorkPhone",
	"emergencyContact1CellPhone",
	"emergencyContact1Email",
	"emergencyContact2Name",
	"emergencyContact2Relation",
	"emergencyContact2HomePhone",
	"emergencyContact2WorkPhone",
	"emergencyContact2CellPhone",
	"emergencyContact2Email",
	"tshirtSize",
	"needsWhiteShirt",
	"needsBlueShirt",
	"needsJacket",
	"shirtSizes",
	"mealCount",
	"takesFridayMeal",
	"invitedBy",
	"isInvitedByEmausMember",
	"inviterHomePhone",
	"inviterWorkPhone",
	"inviterCellPhone",
	"inviterEmail",
	"pickupLocation",
	"arrivesOnOwn",
	"acceptedPrivacyNotice",
	"acceptedSensitiveDataConsent",
]);

const keepPublicRegistrationFields = <T extends object>(data: T): T =>
	Object.fromEntries(
		Object.entries(data as Record<string, unknown>).filter(([key]) =>
			PUBLIC_REGISTRATION_FIELDS.has(key),
		),
	) as T;

/**
 * DTO mínimo para la respuesta de un alta pública de participante.
 *
 * `createParticipant` identifica a la persona por correo y, si ya existía una
 * ficha con ese correo, reutiliza —y actualiza— esa fila (ver comentario junto
 * a `claimExisting` más abajo). Devolver la entidad completa ahí filtraba
 * medicación, dieta, discapacidad, notas y ambos contactos de emergencia a
 * cualquiera que conociera el correo de un participante ya registrado: el
 * cuerpo de la petición no necesita incluir esos campos para que vinieran de
 * vuelta en la respuesta. El registro público nunca necesitó leer esos datos
 * — solo confirma que el alta ocurrió.
 */
function toPublicRegistrationResult(
	participant: Pick<
		Participant,
		"id" | "firstName" | "lastName" | "type" | "retreatId" | "id_on_retreat"
	>,
) {
	return {
		id: participant.id,
		firstName: participant.firstName,
		lastName: participant.lastName,
		type: participant.type,
		retreatId: participant.retreatId,
		// Folio operativo: el mismo Nº secuencial por retiro que imprimen
		// gafetes y listados. La pantalla de éxito se lo muestra al caminante.
		registrationNumber: participant.id_on_retreat ?? null,
	};
}

export const getAllParticipants = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const {
      retreatId,
      type,
      isCancelled: isCancelled,
      includePayments,
      tagIds,
    } = req.query;

    // Parse tagIds from query if present
    let parsedTagIds: string[] | undefined;
    if (tagIds) {
      if (Array.isArray(tagIds)) {
        parsedTagIds = tagIds as string[];
      } else if (typeof tagIds === "string") {
        parsedTagIds = tagIds.split(",").filter(Boolean);
      }
    }

    const participants = await participantService.findAllParticipants(
      retreatId as string | undefined,
      type as "walker" | "server" | "waiting" | undefined,
      isCancelled === "true",
      ["tableMesa", "retreatBed"], // Include table and bed relations
      includePayments === "true", // Include payment details when requested
      parsedTagIds,
    );
    const canSeeScholarship = await canViewScholarshipAmount(req);
    const canSeeHealth = await canViewHealthData(req);
    let result: unknown = participants;
    if (!canSeeScholarship) result = stripScholarshipAmount(result);
    if (!canSeeHealth) result = stripSensitiveHealthFields(result);
    // Un evento por llamada (no uno por participante): la lista puede traer
    // decenas de fichas y el punto de auditoría es "quién pidió un listado
    // que incluye salud", no repetir el mismo hecho N veces.
    if (canSeeHealth && Array.isArray(participants) && participants.length > 0) {
      void domainAuditService.log({
        action: DomainAuditAction.PARTICIPANT_HEALTH_VIEW,
        resourceType: "participant",
        retreatId: typeof retreatId === "string" ? retreatId : null,
        metadata: { endpoint: "list", count: participants.length },
      });
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const getParticipantById = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { includePayments, retreatId } = req.query;
    const contextRetreatId = typeof retreatId === "string" ? retreatId : undefined;
    const participant = await participantService.findParticipantById(
      req.params.id,
      includePayments === "true",
      contextRetreatId,
    );
    if (participant) {
      // Retreat-scoped crossing (fix 2026-12-11, round 4): `participant:read`
      // only says the caller may read SOME ficha. The ficha is global, so
      // access to any retreat the person attends is enough; the context
      // retreat, when named, must be accessible on its own.
      const attended = await participantService.participantRetreatIds(participant.id);
      if (
        !(await ensureRetreatAccessAny(
          req,
          res,
          [participant.retreatId, ...attended],
          contextRetreatId,
        ))
      )
        return;
      if (Array.isArray(participant.payments) && participant.payments.length > 0) {
        // Los endpoints de pagos presignan receiptUrl y ocultan receiptS3Key
        // (specs/payment-receipt-photo/spec.md, R4/D3): el detalle de
        // participante no puede filtrar la key ni la URL cruda.
        participant.payments = await presignPaymentReceipts(participant.payments);
      }
      const canSeeScholarship = await canViewScholarshipAmount(req);
      const canSeeHealth = await canViewHealthData(req);
      let result: unknown = participant;
      if (!canSeeScholarship) result = stripScholarshipAmount(result);
      if (!canSeeHealth) result = stripSensitiveHealthFields(result);
      if (canSeeHealth) {
        void domainAuditService.log({
          action: DomainAuditAction.PARTICIPANT_HEALTH_VIEW,
          resourceType: "participant",
          resourceId: participant.id,
          retreatId: participant.retreatId ?? null,
          metadata: { endpoint: "detail" },
        });
      }
      res.json(result);
    } else {
      res.status(404).json({ message: "Participant not found" });
    }
  } catch (error) {
    next(error);
  }
};

/**
 * Returns the earliest upcoming community meeting for this participant.
 *
 * - Con `?communityId=X` → restringe a esa comunidad (caso real al enviar
 *   un mensaje desde el contexto de una comunidad específica).
 * - Sin query param → busca entre todas las comunidades del participante
 *   y devuelve la más temprana (fallback para retreat-context).
 *
 * SECURITY (IDOR fix): el `participant:read` permission base no implica
 * acceso cross-tenant a comunidades. Por eso:
 *   - Si viene `communityId`, validamos que el caller sea admin activo de
 *     esa comunidad (o superadmin). Si no → 403. Esto evita el oráculo de
 *     membership cross-tenant.
 *   - Si NO viene `communityId`, restringimos el lookup interno a las
 *     comunidades donde el caller es admin (superadmins pasan sin filtro).
 *     Evita leak de `communityName`/`title` de comunidades inaccesibles.
 *
 * Usado por MessageDialog/BaseMessageTemplateModal para resolver
 * `{retreat.next_meeting_date}` en plantillas post-retiro.
 */
export const getParticipantNextMeeting = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = (req as any).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const communityIdRaw = req.query.communityId;
    const communityId =
      typeof communityIdRaw === "string" && communityIdRaw.trim().length > 0
        ? communityIdRaw.trim()
        : undefined;

    const isSuperadmin = await authorizationService.hasRole(userId, "superadmin");

    if (communityId) {
      // Path A: caller explicitly scoped to a community. Verify access.
      if (!isSuperadmin) {
        const { CommunityAdmin } = await import(
          "../entities/communityAdmin.entity"
        );
        const { AppDataSource } = await import("../data-source");
        const adminRecord = await AppDataSource.getRepository(
          CommunityAdmin,
        ).findOne({
          where: { communityId, userId, status: "active" },
        });
        if (!adminRecord) {
          return res.status(403).json({ message: "Forbidden" });
        }
      }
      const result = await participantService.findNextMeetingForParticipant(
        req.params.id,
        communityId,
      );
      return res.json(result);
    }

    // Path B: no scope provided. Limit the service to communities where the
    // caller administers (superadmin bypasses). Returning the earliest meeting
    // across every community the participant belongs to would leak memberships.
    if (isSuperadmin) {
      const result = await participantService.findNextMeetingForParticipant(
        req.params.id,
      );
      return res.json(result);
    }

    const { CommunityAdmin } = await import(
      "../entities/communityAdmin.entity"
    );
    const { AppDataSource } = await import("../data-source");
    const adminRecords = await AppDataSource.getRepository(CommunityAdmin).find({
      where: { userId, status: "active" },
      select: ["communityId"],
    });
    const allowedCommunityIds = adminRecords.map((r) => r.communityId);

    const result = await participantService.findNextMeetingForParticipant(
      req.params.id,
      undefined,
      allowedCommunityIds,
    );
    res.json(result);
  } catch (error) {
    next(error);
  }
};

/**
 * Resumen del pedido de prendas de un participante en un retiro, para las
 * variables de plantilla `{participant.shirtOrderSummary}`/`{participant.shirtCharge}`.
 *
 * El motor de secuencias automáticas ya las resuelve solo (server-side, sin
 * pasar por HTTP). Este endpoint existe para el envío MANUAL desde el cliente
 * (MessageDialog/BaseMessageTemplateModal): esos componentes arman el
 * participante desde un objeto ya en memoria (una fila de lista, sin
 * `shirtSizes` cargado), así que sin este fetch las variables quedan vacías.
 * Mismo patrón que `getParticipantNextMeeting` (`{retreat.next_meeting_date}`).
 *
 * `retreatId` es obligatorio: `participant_shirt_size` no tiene retiro propio,
 * el pedido se scopea vía `retreatShirtType.retreatId`.
 *
 * Como el retiro llega por query param (no como `:retreatId` de la ruta),
 * `requireRetreatAccess` no lo cubre — se valida acá dentro con
 * `ensureRetreatAccess`, igual que otras lecturas por participante cuyo
 * recurso puede tocar un retiro que el caller no administra.
 */
export const getParticipantShirtOrder = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const retreatId = req.query.retreatId;
    if (typeof retreatId !== "string" || retreatId.trim().length === 0) {
      return res.status(400).json({ message: "retreatId es requerido" });
    }
    if (!(await ensureRetreatAccess(req, res, retreatId))) return;
    const result = await getParticipantShirtOrderSummary(req.params.id, retreatId);
    res.json(result);
  } catch (error) {
    next(error);
  }
};

/**
 * What the email-proof check (round 5, B1) needs to know about the caller: a
 * session whose own verified address is the one being registered over has
 * already proved it.
 */
function emailProofSelf(req: Request) {
  return {
    authenticated: typeof req.isAuthenticated === "function" && req.isAuthenticated(),
    email: (req.user as any)?.email,
    emailVerified: (req.user as any)?.emailVerified,
  };
}

export const createParticipant = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { recaptchaToken, dryRun, availability, claimExisting, ...participantData } =
      req.body;

    // Verify reCAPTCHA token for public registration
    const recaptchaResult = await recaptchaService.verifyToken(recaptchaToken, {
      action: RECAPTCHA_ACTIONS.PARTICIPANT_REGISTER,
      minScore: 0.5,
    });

    if (!recaptchaResult.valid) {
      return res
        .status(400)
        .json({
          message: recaptchaResult.error || "reCAPTCHA verification failed",
        });
    }

    // Validate request body with Zod schema
    // For non-walker types, emergency contact fields are optional
    const baseSchema = participantSchema.omit({
      id: true,
      lastUpdatedDate: true,
      registrationDate: true,
    });
    const bodySchema =
      participantData.type && participantData.type !== "walker"
        ? baseSchema.extend({
            emergencyContact1Name: z.string().optional(),
            emergencyContact1Relation: z.string().optional(),
            emergencyContact1CellPhone: z.string().optional(),
          })
        : baseSchema;
    const zodResult = bodySchema.safeParse(participantData);
    if (!zodResult.success) {
      const errors = zodResult.error.issues.map(
        (e) => `${e.path.join(".")}: ${e.message}`,
      );
      return res.status(400).json({ message: "Validation failed", errors });
    }
    let validatedData = keepPublicRegistrationFields(zodResult.data);

    // Validar teléfonos según el país del retiro (solo dígitos + longitud por país,
    // tolerando lada/prefijos). Tras validar, canonizar a número nacional para
    // persistir limpio (ej. "+52 55 1234 5678" → "5512345678").
    if (validatedData.retreatId) {
      const { findById } = await import("../services/retreatService");
      const retreat = await findById(validatedData.retreatId);
      const phoneErrors = validateParticipantPhones(
        validatedData as Record<string, string | null | undefined>,
        retreat?.house?.country,
      );
      if (phoneErrors.length > 0) {
        return res.status(400).json({
          message: "Validation failed",
          errors: phoneErrors.map((e) => `${e.field}: ${e.message}`),
        });
      }
      validatedData = normalizeParticipantPhones(
        validatedData as Record<string, string | null | undefined>,
        retreat?.house?.country,
      ) as typeof validatedData;
    }

    // El registro público identifica a la persona por su correo: createParticipant
    // reutiliza —y sobrescribe— la ficha que ya lo tenga. Cuando quien se registra
    // acaba de responder "no soy yo" en la pantalla de identidad, ese comportamiento
    // pisaría los datos de un tercero, historial de retiros incluido. Con
    // `claimExisting: false` el alta se rechaza en vez de sobrescribir.
    if (claimExisting === false && validatedData.email) {
      const emailOwner = await participantService.findParticipantByEmail(
        validatedData.email,
      );
      if (emailOwner) {
        return res.status(409).json({
          message:
            "Ese correo ya pertenece al registro de otra persona. Usa un correo propio; si el registro es tuyo, regresa y confirma tu identidad.",
          code: "EMAIL_BELONGS_TO_ANOTHER_PARTICIPANT",
        });
      }
    }

    // Round 5, B1: an email that already has a record is someone's data. The
    // person registering may only reuse —overwrite— it after proving the email
    // is theirs: a code mailed to it, exchanged for a ticket.
    const proofTicket = (participantData as { emailProofTicket?: unknown }).emailProofTicket;
    let dryRunNeedsProof = false;
    if (validatedData.email) {
      if (dryRun === true) {
        dryRunNeedsProof =
          (await emailsNeedingProof([validatedData.email], { p: proofTicket }, ["p"], emailProofSelf(req))).length > 0;
      } else {
        try {
          await assertEmailProof(validatedData.email, proofTicket, emailProofSelf(req));
        } catch (error) {
          if (error instanceof EmailProofRequiredError) {
            return res.status(403).json(emailProofRequiredResponse(error));
          }
          return next(error);
        }
      }
    }

    // Dry-run mode: validate only, no DB writes
    if (dryRun === true) {
      const result =
        await participantService.validateParticipant(validatedData);
      return res.status(200).json({ ...result, emailProofRequired: dryRunNeedsProof });
    }

    const newParticipant =
      await participantService.createParticipant(validatedData);

    // Si el participante es angelito (partial_server) y se enviaron bloques de
    // disponibilidad, persistirlos. Errores aquí no rompen el registro principal.
    if (
      newParticipant?.id &&
      validatedData.retreatId &&
      validatedData.type === "partial_server" &&
      Array.isArray(availability) &&
      availability.length > 0
    ) {
      try {
        await participantAvailabilityService.replaceAll(
          validatedData.retreatId,
          newParticipant.id,
          availability,
        );
      } catch (availErr) {
        console.error("Failed to persist angelito availability:", availErr);
      }
    }

    res.status(201).json(toPublicRegistrationResult(newParticipant));
  } catch (error) {
    if (error instanceof Error) {
      const code = (error as Error & { code?: string }).code;
      if (
        code === "ALREADY_REGISTERED_IN_RETREAT" ||
        error.message.includes("already exists")
      ) {
        return res.status(409).json({ message: error.message });
      }
      if (
        code === "RETREAT_CLOSED" ||
        code === "RETREAT_NOT_PUBLIC" ||
        code === "RETREAT_REGISTRATION_NOT_OPEN" ||
        code === "RETREAT_NOT_FOUND" ||
        code === "MEAL_COUNT_EXCEEDS_RETREAT_MEALS"
      ) {
        return res.status(400).json({ message: error.message, code });
      }
    }
    next(error);
  }
};

/**
 * Alta pública de una pareja (retiros retreat_type='couples'): un submit crea a
 * ambos cónyuges vinculados. Calcado de createParticipant: reCAPTCHA, Zod,
 * validación/normalización de teléfonos por país del retiro (para los dos) y dryRun.
 */
export const createCoupleParticipant = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { recaptchaToken, dryRun, ...coupleData } = req.body;

    const recaptchaResult = await recaptchaService.verifyToken(recaptchaToken, {
      action: RECAPTCHA_ACTIONS.PARTICIPANT_REGISTER,
      minScore: 0.5,
    });
    if (!recaptchaResult.valid) {
      return res.status(400).json({
        message: recaptchaResult.error || "reCAPTCHA verification failed",
      });
    }

    const zodResult =
      createCoupleParticipantSchema.shape.body.safeParse(coupleData);

    if (!zodResult.success) {
      const errors = zodResult.error.issues.map(
        (e) => `${e.path.join(".")}: ${e.message}`,
      );
      return res.status(400).json({ message: "Validation failed", errors });
    }
    const validatedData = {
      ...zodResult.data,
      husband: keepPublicRegistrationFields(zodResult.data.husband),
      wife: keepPublicRegistrationFields(zodResult.data.wife),
    };
    // Round 5, B1: a spouse whose email already has a record may only register
    // over it with proof that the email is theirs. The ticket travels under
    // their slot; the dry run only reports what a real submit would need.
    const slots = ["husband", "wife"] as const;
    const proofTickets = validatedData.emailProofTickets;
    let dryRunNeedsProof = false;
    const needsProof = await emailsNeedingProof(
      slots.map((slot) => validatedData[slot].email),
      proofTickets,
      slots,
      emailProofSelf(req),
    );
    if (needsProof.length > 0) {
      if (dryRun !== true) {
        return res.status(403).json(
          emailProofRequiredResponse(new EmailProofRequiredError(needsProof)),
        );
      }
      dryRunNeedsProof = true;
    }
    // The service takes the registration only; the tickets were checked above.
    delete (validatedData as { emailProofTickets?: unknown }).emailProofTickets;

    // Teléfonos de ambos cónyuges según el país de la casa del retiro.
    const { findById } = await import("../services/retreatService");
    const retreat = await findById(validatedData.retreatId);
    for (const slot of ["husband", "wife"] as const) {
      const phoneErrors = validateParticipantPhones(
        validatedData[slot] as Record<string, string | null | undefined>,
        retreat?.house?.country,
      );
      if (phoneErrors.length > 0) {
        return res.status(400).json({
          message: "Validation failed",
          errors: phoneErrors.map((e) => `${slot}.${e.field}: ${e.message}`),
        });
      }
      validatedData[slot] = normalizeParticipantPhones(
        validatedData[slot] as Record<string, string | null | undefined>,
        retreat?.house?.country,
      ) as (typeof validatedData)[typeof slot];
    }

    if (dryRun === true) {
      const result =
        await participantService.validateCoupleParticipants(validatedData);
      return res.status(200).json({ ...result, emailProofRequired: dryRunNeedsProof });
    }

    const couple =
      await participantService.createCoupleParticipants(validatedData);
    res.status(201).json({
      husband: toPublicRegistrationResult(couple.husband),
      wife: toPublicRegistrationResult(couple.wife),
    });
  } catch (error) {
    if (error instanceof Error) {
      const code = (error as Error & { code?: string }).code;
      if (
        code === "ALREADY_REGISTERED_IN_RETREAT" ||
        error.message.includes("already exists")
      ) {
        return res.status(409).json({ message: error.message });
      }
      if (
        code === "RETREAT_CLOSED" ||
        code === "RETREAT_NOT_PUBLIC" ||
        code === "RETREAT_REGISTRATION_NOT_OPEN" ||
        code === "RETREAT_NOT_FOUND" ||
        code === "RETREAT_NOT_COUPLES"
      ) {
        return res.status(400).json({ message: error.message, code });
      }
    }
    next(error);
  }
};

// Safe fields that a regular_server can update on their own participant record
const SELF_UPDATE_ALLOWED_FIELDS = [
  "phone",
  "emergencyContactName",
  "emergencyContactPhone",
  "medicalConditions",
  "allergies",
  "specialNeeds",
  "address",
  "city",
  "state",
  "zipCode",
  "country",
  "notes",
  "disability",
  "disabilityDetails",
  "snoring",
  "snoringIntensity",
];

export const updateSelfParticipant = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const user = req.user as any;
    if (!user?.id) {
      return res.status(401).json({ message: "User not authenticated" });
    }

    const { retreatId, ...updateData } = req.body;

    // Find participant linked to this user
    const participant = await participantService.findAllParticipants(retreatId);
    const selfParticipant = participant.find((p: any) => p.userId === user.id);

    if (!selfParticipant) {
      return res
        .status(404)
        .json({ message: "No participant record found for your user account" });
    }

    // Filter to only allowed fields
    const safeData: Record<string, any> = {};
    for (const key of SELF_UPDATE_ALLOWED_FIELDS) {
      if (key in updateData) {
        safeData[key] = updateData[key];
      }
    }

    if (Object.keys(safeData).length === 0) {
      return res.status(400).json({ message: "No valid fields to update" });
    }

    const updatedParticipant = await participantService.updateParticipant(
      selfParticipant.id,
      safeData as any,
    );
    if (updatedParticipant) {
      // The response carries the per-retreat virtuals, including the special
      // case the palanquero left for the coordinator, not for the participant.
      // Only those fields go: the rest of the echo is the caller's own data,
      // some of it written by this very request.
      let result: any = updatedParticipant;
      if (!(await canViewHealthData(req))) {
        result = typeof result.toJSON === "function" ? result.toJSON() : { ...result };
        for (const field of SPECIAL_CASE_FIELDS) delete result[field];
      }
      res.json(result);
    } else {
      res.status(404).json({ message: "Participant not found" });
    }
  } catch (error) {
    next(error);
  }
};

export const updateParticipant = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    // The ficha is global, but an edit mutates ONE retreat_participants row:
    // the caller's context retreat when valid, else the ficha's primary
    // retreat — the same row participantService.updateParticipant writes to.
    // The permission must hold in that retreat. Round 2 pinned the check to
    // the primary retreat alone, which locked out coordinators editing a
    // non-primary retreat of a multi-retreat participant (round 3, 2026-12-10).
    const targetParticipant = await participantService.findParticipantById(req.params.id);
    if (!targetParticipant) {
      return res.status(404).json({ message: "Participant not found" });
    }
    // The context may only steer the write to a retreat the participant
    // actually attends. Taken at face value it let any coordinator edit an
    // arbitrary ficha — and pull it into their own retreat — by naming that
    // retreat as context (round 3). A context naming anything else is
    // dropped, so the service falls back to the primary retreat.
    const requestedContext = req.body?.contextRetreatId;
    let contextRetreatId: string | null = null;
    if (typeof requestedContext === "string" && requestedContext.trim().length > 0) {
      const attendsContext =
        requestedContext === targetParticipant.retreatId ||
        !!(await AppDataSource.getRepository(RetreatParticipant).findOne({
          where: {
            participantId: targetParticipant.id,
            retreatId: requestedContext,
          },
        }));
      if (attendsContext) {
        contextRetreatId = requestedContext;
      }
    }
    const effectiveRetreatId = contextRetreatId ?? targetParticipant.retreatId ?? null;
    if (effectiveRetreatId && !(await ensureRetreatAccess(req, res, effectiveRetreatId))) {
      return;
    }

    const body = { ...req.body };
    if (!contextRetreatId) {
      delete body.contextRetreatId;
    }
    const canSee = await canViewScholarshipAmount(req);
    if (!canSee && "scholarshipAmount" in body) {
      // User cannot read or write the field. Drop silently to avoid leaking
      // existence; alternative is 403 — chose strip-and-continue to match
      // how other gated fields are handled in this controller.
      delete body.scholarshipAmount;
    }
    // Email is global identity (account auto-link, import ficha reuse), so it
    // never travels through the generic update: an edit here would skip the
    // collision checks, the user link, the community overlays and the queue
    // regeneration that a correction drags along. Stripped silently on purpose
    // — the client re-sends the full DTO by spread, so rejecting would break
    // every save from the edit form. The only door is PATCH /:id/email
    // (specs/participant-email-change, D1).
    delete body.email;
    // Same gate on write as on read: without participant:health the caller
    // cannot write the fields it cannot see. Reject with 403 instead of
    // stripping like scholarshipAmount: the edit form hides these fields, so
    // receiving one means a screen forgot the permission, and a silent drop
    // would answer 200 for an edit that was never saved.
    // Empty values count too: validateRequest does not replace the raw body on
    // this route, and the service writes null/'' as NULL, which would erase
    // data the caller cannot even see.
    const canSeeHealth = await canViewHealthData(req);
    if (!canSeeHealth) {
      const forbiddenFields = SENSITIVE_HEALTH_FIELDS.filter((field) => field in body);
      if (forbiddenFields.length > 0) {
        return res.status(403).json({
          message:
            "No tienes permiso para modificar datos de salud ni contactos de emergencia.",
          fields: forbiddenFields,
        });
      }
    }
    // An edit made without signal (specs/offline-mode, D13/FR-16b) carries the
    // value each changed field had on the phone; never stored.
    const expected = body.expectedValues;
    delete body.expectedValues;
    if (expected !== undefined) {
      const check = await checkExpectedValues(req.params.id, expected);
      if (check.kind === "invalid") {
        return res.status(400).json({
          message: "expectedValues solo admite los campos que se pueden corregir sin señal.",
          code: "INVALID_EXPECTED_VALUES",
          fields: check.fields,
        });
      }
      if (check.kind === "not-found") {
        return res.status(404).json({ message: "Participant not found" });
      }
      if (check.kind === "changed") {
        return res.status(409).json({
          message: check.message,
          code: "PARTICIPANT_CHANGED_MEANWHILE",
          fields: check.fields,
        });
      }
    }
    const updatedParticipant = await participantService.updateParticipant(
      req.params.id,
      body,
    );
    if (updatedParticipant) {
      let result: unknown = updatedParticipant;
      if (!canSee) result = stripScholarshipAmount(result);
      if (!canSeeHealth) result = stripSensitiveHealthFields(result);
      // Mismo criterio que getParticipantById: la respuesta del PATCH devuelve
      // la ficha completa a quien tiene participant:health, así que es una
      // lectura de salud igual que un GET — faltaba este log (code-review,
      // cierre 2026-09-14).
      if (canSeeHealth) {
        void domainAuditService.log({
          action: DomainAuditAction.PARTICIPANT_HEALTH_VIEW,
          resourceType: "participant",
          resourceId: updatedParticipant.id,
          retreatId: updatedParticipant.retreatId ?? null,
          metadata: { endpoint: "update" },
        });
      }
      res.json(result);
    } else {
      res.status(404).json({ message: "Participant not found" });
    }
  } catch (error) {
    const code = (error as Error & { code?: string })?.code;
    if (
      error instanceof Error &&
      (code === "SCHOLARSHIP_EXCEEDS_COST" ||
        code === "MEAL_COUNT_EXCEEDS_RETREAT_MEALS" ||
        code === "INVALID_PALANQUERO_COORDINATOR")
    ) {
      return res.status(400).json({ message: error.message, code });
    }
    next(error);
  }
};

export const deleteParticipant = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    // deleteParticipant is a soft cancel that touches ONLY the ficha's primary
    // retreat (its retreat_participants row and bed), so that is the one
    // retreat where participant:delete must hold. Round 2 demanded it in every
    // membership and locked out coordinators of participants with history in
    // other retreats (round 3, 2026-12-10). Superadmin passes.
    const target = await participantService.findParticipantById(req.params.id);
    if (!target) {
      return res.status(404).json({ message: "Participant not found" });
    }
    if (target.retreatId && !(await ensureRetreatAccess(req, res, target.retreatId))) {
      return;
    }
    await participantService.deleteParticipant(req.params.id);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
};

export const importParticipants = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { retreatId } = req.params;
    const { participants } = req.body;
    const user = req.user as any;

    const result = await participantService.importParticipants(
      retreatId,
      participants,
      user,
    );

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};

/**
 * Confirm an existing participant's registration for a retreat (no form needed).
 * The participant's personal data stays unchanged — only retreatId + RetreatParticipant are set.
 */
export const confirmExistingParticipantEmail = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const {
      email,
      retreatId,
      type,
      recaptchaToken,
      shirtSizes,
      availability,
      mealCount,
      takesFridayMeal,
    } = req.body;

    if (!email || !retreatId) {
      return res
        .status(400)
        .json({ message: "Email and retreatId are required" });
    }

    // Verify reCAPTCHA token for public access
    const recaptchaResult = await recaptchaService.verifyToken(recaptchaToken, {
      action: RECAPTCHA_ACTIONS.PARTICIPANT_REGISTER,
      minScore: 0.5,
    });

    if (!recaptchaResult.valid) {
      return res
        .status(400)
        .json({
          message: recaptchaResult.error || "reCAPTCHA verification failed",
        });
    }

    const normalizedEmail = email.toLowerCase().trim();
    // Round 5, B1: enrolling an existing record is registering over someone's
    // data. It takes proof that the email is the person's own.
    try {
      await assertEmailProof(normalizedEmail, req.body?.emailProofTicket, emailProofSelf(req));
    } catch (error) {
      if (error instanceof EmailProofRequiredError) {
        return res.status(403).json(emailProofRequiredResponse(error));
      }
      return next(error);
    }
    const result = await participantService.confirmExistingParticipant(
      normalizedEmail,
      retreatId,
      type || "server",
      Array.isArray(shirtSizes) ? shirtSizes : undefined,
      { mealCount: mealCount ?? null, takesFridayMeal: takesFridayMeal ?? null },
    );

    // Persistir disponibilidad si confirmó como angelito
    if (
      type === "partial_server" &&
      Array.isArray(availability) &&
      availability.length > 0 &&
      (result as any)?.success
    ) {
      try {
        // Resolver participantId por email
        const participant = await participantService.findParticipantByEmail(
          normalizedEmail,
        );
        if (participant?.id) {
          await participantAvailabilityService.replaceAll(
            retreatId,
            participant.id,
            availability,
          );
        }
      } catch (availErr) {
        console.error(
          "Failed to persist angelito availability on confirm:",
          availErr,
        );
      }
    }

    res.json(result);
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "Participant not found") {
        return res.status(404).json({ message: "Participant not found" });
      }
      const code = (error as Error & { code?: string }).code;
      if (code === "ALREADY_REGISTERED_IN_RETREAT") {
        return res.status(409).json({ message: error.message });
      }
      if (
        code === "RETREAT_CLOSED" ||
        code === "RETREAT_NOT_PUBLIC" ||
        code === "RETREAT_REGISTRATION_NOT_OPEN" ||
        code === "RETREAT_NOT_FOUND" ||
        code === "MEAL_COUNT_EXCEEDS_RETREAT_MEALS"
      ) {
        return res.status(400).json({ message: error.message, code });
      }
    }
    next(error);
  }
};

export const checkInParticipant = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id } = req.params;
    const { retreatId, checkedIn } = req.body;
    if (!retreatId) {
      return res.status(400).json({ message: "retreatId is required" });
    }
    let occurredAt: Date | undefined;
    try {
      occurredAt = parseOccurredAt(req.body.occurredAt);
    } catch (error) {
      if (error instanceof InvalidOccurredAtError) {
        return res.status(400).json({ message: error.message });
      }
      throw error;
    }
    const result = await participantService.setParticipantCheckIn(
      id,
      retreatId,
      checkedIn === true || checkedIn === "true",
      occurredAt,
    );
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const updateAttendanceConfirmation = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id } = req.params;
    const { retreatId, attendanceConfirmation } = req.body;
    if (!retreatId) {
      return res.status(400).json({ message: "retreatId is required" });
    }
    const result = await participantService.setAttendanceConfirmation(
      id,
      retreatId,
      attendanceConfirmation,
    );
    res.json(result);
  } catch (error) {
    next(error);
  }
};

// PATCH /participants/:id/phones — quick phone edit for the palancas view.
// Country-aware validation mirrors the public registration (createParticipant):
// validate against the retreat house's country, reject empty required phones
// ('' cannot clear cellPhone/emergencyContact1CellPhone — both NOT NULL), and
// let the service canonicalize to the national number before persisting.
export const updateParticipantPhones = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id } = req.params;
    const { retreatId, ...phones } = req.body;

    const errors: string[] = [];
    for (const required of ["cellPhone", "emergencyContact1CellPhone"] as const) {
      if (phones[required] !== undefined && String(phones[required]).trim() === "") {
        errors.push(
          `${required}: required — this phone cannot be emptied (it is used for the palancas flow)`,
        );
      }
    }
    const retreat = await findRetreatById(retreatId);
    // When the free-text house country resolves to no rule (e.g. "CDMX"),
    // validateParticipantPhones only checks digits-only. This endpoint exists
    // to FIX phones, so apply an E.164 floor (6–15 national digits) instead of
    // persisting an absurd number with a 200.
    if (!resolveCountryToIso(retreat?.house?.country)) {
      for (const field of ["cellPhone", "emergencyContact1CellPhone", "emergencyContact2CellPhone"] as const) {
        const value = phones[field];
        if (value === undefined || String(value).trim() === "") continue;
        const digits = String(value).replace(/\D/g, "");
        if (digits.length < 6 || digits.length > 15) {
          errors.push(
            `${field}: phone must have 6-15 digits (the house country has no phone rule)`,
          );
        }
      }
    }
    const phoneErrors = validateParticipantPhones(
      phones,
      retreat?.house?.country,
    );
    if (phoneErrors.length > 0) {
      errors.push(...phoneErrors.map((e) => `${e.field}: ${e.message}`));
    }
    if (errors.length > 0) {
      return res.status(400).json({ message: "Validation failed", errors });
    }

    const result = await participantService.updateParticipantPhones(
      id,
      retreatId,
      {
        cellPhone: phones.cellPhone,
        emergencyContact1CellPhone: phones.emergencyContact1CellPhone,
        emergencyContact2CellPhone: phones.emergencyContact2CellPhone,
      },
      retreat?.house?.country,
    );
    res.json(result);
  } catch (error) {
    next(error);
  }
};

// PATCH /participants/:id/email — dedicated email correction (global identity
// change). Everything consequential lives in the service; here we only map the
// domain error (collision → 409 with its pedagogical message + machine code
// for the dialog) and echo the effects so the UI can report what else moved.
export const changeParticipantEmail = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id } = req.params;
    const { email, contextRetreatId } = req.body;

    // Retreat-scoped crossing (round 5 D). The email is global identity, and
    // correcting it can link the ficha to the account that owns the new
    // address: `participant:identity:update` held in SOME retreat must not
    // reach a ficha of a retreat the caller cannot even read. The permission
    // has to hold in a retreat the person attends; a superadmin always passes.
    const target = await participantService.findParticipantById(id);
    if (!target) {
      return res.status(404).json({ message: "Participant not found" });
    }
    if (contextRetreatId && !(await checkRetreatPermission(req, contextRetreatId))) {
      return res.status(403).json({ message: "Forbidden" });
    }
    const attended = await participantService.participantRetreatIds(target.id);
    const candidates = [...new Set([target.retreatId, ...attended].filter(Boolean) as string[])];
    let allowed = false;
    for (const retreatId of candidates) {
      if (await checkRetreatPermission(req, retreatId)) {
        allowed = true;
        break;
      }
    }
    // A ficha that belongs to no retreat has no retreat admin: only a
    // superadmin corrects it.
    if (!allowed && candidates.length === 0) {
      allowed = await authorizationService.hasRole((req.user as any)?.id, "superadmin");
    }
    if (!allowed) {
      return res.status(403).json({ message: "Forbidden" });
    }

    const result = await participantService.changeParticipantEmail(
      id,
      email,
      contextRetreatId,
    );
    res.json(result);
  } catch (error) {
    if (error instanceof participantService.ParticipantEmailChangeError) {
      return res.status(error.status).json({
        message: error.message,
        code: error.code,
      });
    }
    next(error);
  }
};

export const getReceptionStats = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { retreatId } = req.params;
    const stats = await participantService.getReceptionStats(retreatId);
    res.json(stats);
  } catch (error) {
    next(error);
  }
};

/**
 * Check if a participant exists by email (for server registration flow)
 * This endpoint allows checking if a participant already exists before registering
 */
export const checkParticipantEmail = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { email } = req.params;
    const { recaptchaToken, retreatId } = req.query;

    if (!email) {
      return res.status(400).json({ message: "Email is required" });
    }

    // Verify reCAPTCHA token for public access
    const recaptchaResult = await recaptchaService.verifyToken(
      recaptchaToken as string,
      {
        action: RECAPTCHA_ACTIONS.PARTICIPANT_EMAIL_CHECK,
        minScore: 0.5,
      },
    );

    if (!recaptchaResult.valid) {
      return res
        .status(400)
        .json({
          message: recaptchaResult.error || "reCAPTCHA verification failed",
        });
    }

    const uuidRegex =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const retreatIdParam =
      typeof retreatId === "string" && uuidRegex.test(retreatId)
        ? retreatId
        : undefined;

    const normalizedEmail = email.toLowerCase().trim();
    const result = await participantService.checkParticipantExists(
      normalizedEmail,
      retreatIdParam,
    );
    res.json(result);
  } catch (error) {
    next(error);
  }
};

const isValidDeleteToken = (t: unknown): t is string =>
  typeof t === "string" && /^[a-f0-9]{48}$/i.test(t);

export const getParticipantByDeleteToken = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { token } = req.params;
    if (!isValidDeleteToken(token)) {
      return res.status(404).json({ message: "Token no válido" });
    }
    const info = await participantService.findParticipantByDeleteToken(token);
    if (!info) return res.status(404).json({ message: "Token no válido" });
    res.json(info);
  } catch (error) {
    next(error);
  }
};

export const deleteParticipantByDeleteToken = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { token } = req.params;
    if (!isValidDeleteToken(token)) {
      return res.status(404).json({ message: "Token no válido" });
    }
    const ok = await participantService.anonymizeParticipantByToken(token);
    if (!ok) return res.status(404).json({ message: "Token no válido" });
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
};

/**
 * Deja constancia en la auditoría de que el usuario exportó a archivo (CSV/XLSX)
 * columnas de salud/contacto de emergencia. La exportación en sí ocurre en el
 * cliente sobre datos que el servidor ya entregó (gateado por
 * `participant:health` en getAllParticipants); este endpoint no mueve datos,
 * solo registra el hecho. Protegido con el mismo permiso: solo quien pudo ver
 * la ficha completa pudo exportarla.
 */
export const logHealthDataExport = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { retreatId, count, format } = req.body as {
      retreatId?: string;
      count?: number;
      format?: string;
    };
    // SECURITY: `retreatId` es opcional (el cliente puede exportar sin un
    // retiro seleccionado) pero, si viene, debe ser uno al que el caller
    // tenga acceso — si no, cualquiera con participant:health en CUALQUIER
    // retiro podría escribir una entrada de auditoría falsa apuntando a un
    // retiro ajeno (ver requireRetreatAccess, mismo chequeo que usan otras
    // rutas de este archivo).
    const userId = (req as any).user?.id;
    if (typeof retreatId === "string" && userId) {
      // Retreat-scoped crossing (fix 2026-12-08): access to THIS retreat plus
      // the permissions the route's guards required.
      if (!(await checkRetreatPermission(req, retreatId))) {
        return res.status(403).json({ message: "Forbidden" });
      }
    }
    void domainAuditService.log({
      action: DomainAuditAction.PARTICIPANT_HEALTH_EXPORT,
      resourceType: "participant",
      retreatId: typeof retreatId === "string" ? retreatId : null,
      metadata: {
        count: typeof count === "number" ? count : null,
        format: typeof format === "string" ? format : null,
      },
    });
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
};
