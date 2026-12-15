import crypto from "crypto";
import { usableName } from "@repo/utils";
import { AppDataSource } from "../data-source";
import { config } from "../config/env";
import { Participant } from "../entities/participant.entity";
import { ParticipantShirtSize } from "../entities/participantShirtSize.entity";
import { RetreatShirtType } from "../entities/retreatShirtType.entity";
import { Retreat } from "../entities/retreat.entity";
import { TableMesa } from "../entities/tableMesa.entity";
import { RetreatBed, BedUsage, BedType } from "../entities/retreatBed.entity";
import { MessageTemplate } from "../entities/messageTemplate.entity";
import { s3Service } from "./s3Service";
import { avatarStorageService } from "./avatarStorageService";
import { Payment } from "../entities/payment.entity";
import {
  CreateParticipant,
  CreateCoupleParticipant,
  CoupleSpouseInput,
  UpdateParticipant,
  normalizeParticipantPhones,
  toNationalPhone,
  normalizeEmail,
} from "@repo/types";
import {
  rebalanceTablesForRetreat,
  assignLeaderToTable,
  MAX_WALKERS_PER_TABLE,
} from "./tableMesaService";
import { domainAuditService, DomainAuditAction } from "./domainAuditService";
import { parsePalancasCount } from "@repo/utils";
import { crmService } from "./crmService";
import { EmailService } from "./emailService";
import { messageSequenceService } from "./messageSequenceService";
import { hydrateParticipantRetreatContext } from "./participantRetreatHydration";
import {
  isImportRoleConflict,
  importRoleConflictReason,
} from "./importRoleConflict";
import {
  isImportNameConflict,
  importNameConflictReason,
  fullName,
} from "./importEmailReuse";

// Campos de participante que vale la pena auditar (allowlist). Excluye datos médicos
// y otros campos sensibles que no aportan al "quién hizo qué".
//
// Excepción deliberada: el caso especial (régimen de salud) SÍ se audita, porque la
// traza de quién marcó, con qué motivo y quién quitó la marca es justo lo que el
// coordinador necesita (al desmarcar, la fila pierde el motivo). La auditoría solo la
// leen audit:read, el creador y los admin del retiro, todos con participant:health.
const PARTICIPANT_AUDIT_FIELDS = [
  "firstName",
  "lastName",
  "nickname",
  "email",
  "cellPhone",
  "type",
  "retreatId",
  "isCancelled",
  "tableId",
  "isScholarship",
  "paysAtHouse",
  "scholarshipAmount",
  "paymentAmount",
  "specialCase",
  "specialCaseCategory",
  "specialCaseNotes",
];

/**
 * ¿El participante declaró algún dato de salud? Son datos sensibles bajo la
 * LFPDPPP art. 9 y exigen consentimiento expreso, a diferencia del resto del
 * registro. Si no declaró ninguno no hay nada que consentir, y sellar la
 * constancia sería registrar una autorización sin objeto.
 */
const hasSensitiveHealthData = (p: {
  hasMedication?: boolean;
  hasDietaryRestrictions?: boolean;
  disabilitySupport?: string | null;
}): boolean =>
  p.hasMedication === true ||
  p.hasDietaryRestrictions === true ||
  (typeof p.disabilitySupport === "string" && p.disabilitySupport.length > 0);
import { BedQueryUtils } from "../utils/bedQueryUtils";
import { In, Not, IsNull, ILike, Brackets, EntityManager } from "typeorm";
import {
  createHistoryEntry,
  autoSetPrimaryRetreat,
  syncRetreatFields,
  CreateHistoryData,
} from "./retreatParticipantService";
import { RetreatParticipant } from "../entities/retreatParticipant.entity";
import { ScheduledMessage } from "../entities/scheduledMessage.entity";
import { User } from "../entities/user.entity";
import { Responsability } from "../entities/responsability.entity";
import { ParticipantCommunication } from "../entities/participantCommunication.entity";
import { CommunityMember } from "../entities/communityMember.entity";
import { CommunityMeeting } from "../entities/communityMeeting.entity";
import { CommunityMeetingPhotoTag } from "../entities/communityMeetingPhotoTag.entity";
import { calculateNextOccurrence } from "../utils/recurrenceUtils";
import { getCommunityTimezone } from "./communityService";
import { retreatFeeForType } from "../utils/retreatCharges";
import { RetreatScheduleItem } from "../entities/retreatScheduleItem.entity";
import { emitReceptionCheckin } from "../realtime";

const participantRepository = AppDataSource.getRepository(Participant);
const tableMesaRepository = AppDataSource.getRepository(TableMesa);
const paymentRepository = AppDataSource.getRepository(Payment);

// ==================== HELPERS ====================

const escapeHtml = (str: string | null | undefined): string => {
  if (!str) return "";
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
};

const getNextIdOnRetreat = async (
  retreatId: string,
  entityManager?: EntityManager,
): Promise<number> => {
  const repo = (entityManager ?? AppDataSource).getRepository(
    RetreatParticipant,
  );
  const result = await repo
    .createQueryBuilder("rp")
    .select('MAX(rp."idOnRetreat")', "maxId")
    .where('rp."retreatId" = :retreatId', { retreatId })
    .getRawOne();
  return (result?.maxId || 0) + 1;
};

type RegisteredGroup = "walker" | "server";

const typeToGroup = (type?: string | null): RegisteredGroup | undefined => {
  if (type === "walker" || type === "waiting") return "walker";
  if (type === "server" || type === "partial_server") return "server";
  return undefined;
};

const alreadyRegisteredMessageFor = (group?: RegisteredGroup): string => {
  if (group === "walker")
    return "Este correo ya está registrado en este retiro como caminante.";
  if (group === "server")
    return "Este correo ya está registrado en este retiro como servidor.";
  return "Este correo ya está registrado en este retiro.";
};

/**
 * Throw a 409-mapped error if the participant already has an active
 * RetreatParticipant row for the target retreat.
 */
const assertNotDoubleRegisteredInRetreat = async (
  manager: EntityManager,
  participantId: string,
  retreatId: string,
): Promise<void> => {
  const rp = await manager.getRepository(RetreatParticipant).findOne({
    where: { participantId, retreatId, isCancelled: false },
    select: ["id", "type"],
  });
  if (!rp) return;
  const group = typeToGroup(rp.type);
  const message = alreadyRegisteredMessageFor(group);
  const err = new Error(message) as Error & { code?: string };
  err.code = "ALREADY_REGISTERED_IN_RETREAT";
  throw err;
};

/**
 * Extract the YYYY-MM-DD part from a DB `date` column value.
 * DB DATE columns come back either as a plain "YYYY-MM-DD" string (SQLite)
 * or a Date set to that UTC midnight (Postgres). In both cases the date
 * component is intended to be calendar-absolute (no timezone), so we read
 * it without applying any local offset.
 */
const retreatDateYmd = (date: Date | string): string => {
  if (typeof date === "string") return date.slice(0, 10);
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

/**
 * "Today" as YYYY-MM-DD in the retreat's business timezone. Defaults to
 * America/Mexico_City; overridable via APP_TIMEZONE env var for deploys in
 * other regions. Critical: using UTC here would close a retreat six hours
 * too early for an evening user in CDMX, and conversely keep a retreat open
 * an extra day for a user in Spain.
 */
const todayYmdInAppTz = (now: Date = new Date()): string => {
  const tz = process.env.APP_TIMEZONE || "America/Mexico_City";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
};

/**
 * Returns true when the retreat's endDate is strictly before "today" in
 * the app's business timezone.
 */
export const isRetreatPast = (
  endDate: Date | string | null | undefined,
): boolean => {
  if (!endDate) return false;
  return retreatDateYmd(endDate) < todayYmdInAppTz();
};

/**
 * Throws a mapped error if the retreat does not accept new public registrations
 * (either not public or already past).
 */
const assertRetreatAcceptsRegistrations = async (
  manager: EntityManager,
  retreatId: string,
): Promise<void> => {
  const retreat = await manager.getRepository(Retreat).findOne({
    where: { id: retreatId },
    select: ["id", "isPublic", "registrationOpen", "endDate"],
  });
  if (!retreat) {
    const err = new Error("Retiro no encontrado.") as Error & { code?: string };
    err.code = "RETREAT_NOT_FOUND";
    throw err;
  }
  if (!retreat.isPublic) {
    const err = new Error(
      "El retiro no está abierto para registro público.",
    ) as Error & {
      code?: string;
    };
    err.code = "RETREAT_NOT_PUBLIC";
    throw err;
  }
  // Retiro "Anunciado": visible en la landing con sus fechas pero con la
  // inscripción cerrada hasta que un admin lo publique.
  if (retreat.registrationOpen === false) {
    const err = new Error(
      "Las inscripciones de este retiro aún no están abiertas.",
    ) as Error & {
      code?: string;
    };
    err.code = "RETREAT_REGISTRATION_NOT_OPEN";
    throw err;
  }
  if (isRetreatPast(retreat.endDate)) {
    const err = new Error(
      "Este retiro ya terminó y no acepta nuevos registros.",
    ) as Error & {
      code?: string;
    };
    err.code = "RETREAT_CLOSED";
    throw err;
  }
};

/**
 * Validación suave del nº de comidas de un angelito: no puede superar las comidas
 * (items type='comida') materializadas del retiro. Si el schedule no está armado
 * (0 comidas) o mealCount es nulo/0, no valida nada.
 */
const assertMealCountWithinRetreatMeals = async (
  retreatId: string,
  mealCount: unknown,
): Promise<void> => {
  if (mealCount === null || mealCount === undefined || mealCount === "") return;
  const count = Number(mealCount);
  if (!Number.isFinite(count) || count <= 0) return;

  const totalMeals = await AppDataSource.getRepository(RetreatScheduleItem).count({
    where: { retreatId, type: "comida" as any },
  });
  if (totalMeals > 0 && count > totalMeals) {
    const err = new Error(
      `El número de comidas (${count}) no puede superar las comidas del retiro (${totalMeals}).`,
    ) as Error & { code?: string };
    err.code = "MEAL_COUNT_EXCEEDS_RETREAT_MEALS";
    throw err;
  }
};

// ==================== PARTICIPANT LOOKUP FUNCTIONS ====================

/**
 * Find participant by email (searches all retreats)
 * Returns the most recent participant record for this email
 */
export const findParticipantByEmail = async (
  email: string,
): Promise<Participant | null> => {
  const normalizedEmail = email.toLowerCase().trim();
  return await participantRepository
    .createQueryBuilder("participant")
    .where("LOWER(participant.email) = :email", { email: normalizedEmail })
    .orderBy("participant.registrationDate", "DESC")
    .getOne();
};

/**
 * Check if a participant exists by email (for server registration flow).
 * When `retreatId` is provided, also reports whether the participant is
 * currently (non-cancelled) registered in that specific retreat.
 */
export const checkParticipantExists = async (
  email: string,
  retreatId?: string,
): Promise<{
  exists: boolean;
  firstName?: string;
  lastName?: string;
  message?: string;
  registeredInRetreat?: boolean;
  registeredType?: "walker" | "server" | "waiting" | "partial_server";
  registeredGroup?: RegisteredGroup;
  alreadyRegisteredMessage?: string;
}> => {
  const existing = await findParticipantByEmail(email);

  if (!existing) {
    return { exists: false };
  }

  const base = {
    exists: true,
    firstName: existing.firstName,
    lastName: existing.lastName,
    message: `Se encontró un registro existente para ${email} (${existing.firstName} ${existing.lastName})`,
  };

  if (!retreatId) return base;

  const rpRepo = AppDataSource.getRepository(RetreatParticipant);
  const rp = await rpRepo.findOne({
    where: { participantId: existing.id, retreatId, isCancelled: false },
    select: ["id", "type"],
  });

  if (!rp) {
    return { ...base, registeredInRetreat: false };
  }

  const registeredType = (rp.type ?? undefined) as
    | "walker"
    | "server"
    | "waiting"
    | "partial_server"
    | undefined;
  const registeredGroup = typeToGroup(rp.type);
  return {
    ...base,
    registeredInRetreat: true,
    registeredType,
    registeredGroup,
    alreadyRegisteredMessage: alreadyRegisteredMessageFor(registeredGroup),
  };
};

/**
 * Dry-run validation for participant registration.
 * Runs all checks (email uniqueness, retreat exists/public, capacity) without any DB writes.
 */
export const validateParticipant = async (
  participantData: CreateParticipant,
): Promise<{ valid: boolean; error?: string; warnings: string[] }> => {
  const warnings: string[] = [];
  const retreatRepository = AppDataSource.getRepository(Retreat);
  const historyRepo = AppDataSource.getRepository(RetreatParticipant);

  // 1. Check retreat exists and is public
  if (!participantData.retreatId) {
    return { valid: false, error: "retreatId es requerido", warnings };
  }
  const retreat = await retreatRepository.findOne({
    where: { id: participantData.retreatId },
  });
  if (!retreat) {
    return { valid: false, error: "Retiro no encontrado", warnings };
  }
  if (!retreat.isPublic) {
    return {
      valid: false,
      error: "El retiro no está abierto para registro público",
      warnings,
    };
  }
  if (isRetreatPast(retreat.endDate)) {
    return {
      valid: false,
      error: "Este retiro ya terminó y no acepta nuevos registros.",
      warnings,
    };
  }

  // 2. Check email uniqueness
  const normalizedEmail = participantData.email?.toLowerCase().trim();
  if (normalizedEmail) {
    const existing = await findParticipantByEmail(normalizedEmail);
    if (existing) {
      warnings.push(
        `Ya existe un participante con este correo: ${existing.firstName} ${existing.lastName}. Se actualizará su registro.`,
      );
    }
  }

  // 3. Check retreat capacity
  const type = participantData.type;
  if (type === "walker" && retreat.max_walkers != null) {
    const walkerCount = await historyRepo.count({
      where: { retreatId: retreat.id, type: "walker", isCancelled: false },
    });
    if (walkerCount >= retreat.max_walkers) {
      warnings.push(
        `El retiro ha alcanzado su capacidad máxima de caminantes (${retreat.max_walkers}). El participante quedará en lista de espera.`,
      );
    }
  }
  if (
    (type === "server" || type === "partial_server") &&
    retreat.max_servers != null
  ) {
    const serverCount = await historyRepo.count({
      where: [
        { retreatId: retreat.id, type: "server", isCancelled: false },
        { retreatId: retreat.id, type: "partial_server", isCancelled: false },
      ],
    });
    if (serverCount >= retreat.max_servers) {
      warnings.push(
        `El retiro ha alcanzado su capacidad máxima de servidores (${retreat.max_servers}).`,
      );
    }
  }

  return { valid: true, warnings };
};

/**
 * Confirm an existing participant for a retreat without changing their personal data.
 * Creates a RetreatParticipant row and updates their retreatId.
 */
export const confirmExistingParticipant = async (
  email: string,
  retreatId: string,
  type: "server" | "partial_server",
  shirtSizes?: { shirtTypeId: string; size: string }[],
  meals?: { mealCount?: number | null; takesFridayMeal?: boolean | null },
): Promise<{
  success: true;
  firstName: string;
  lastName: string;
  registrationNumber: number | null;
}> => {
  const existing = await findParticipantByEmail(email);
  if (!existing) {
    throw new Error("Participant not found");
  }

  // Validación suave del nº de comidas del angelito contra las comidas del retiro.
  if (type === "partial_server" && meals?.mealCount != null) {
    await assertMealCountWithinRetreatMeals(retreatId, meals.mealCount);
  }

  return AppDataSource.transaction(async (transactionalEntityManager) => {
    const participantRepo =
      transactionalEntityManager.getRepository(Participant);
    const historyRepo =
      transactionalEntityManager.getRepository(RetreatParticipant);

    await assertRetreatAcceptsRegistrations(
      transactionalEntityManager,
      retreatId,
    );

    await assertNotDoubleRegisteredInRetreat(
      transactionalEntityManager,
      existing.id,
      retreatId,
    );

    const oldRetreatId = existing.retreatId;
    const sameRetreat = oldRetreatId === retreatId;

    // If different retreat, save history for the old retreat first
    if (!sameRetreat && oldRetreatId) {
      const oldRp = await historyRepo.findOne({
        where: { participantId: existing.id, retreatId: oldRetreatId },
      });

      if (!oldRp) {
        try {
          const oldHistoryData: CreateHistoryData = {
            userId: existing.userId || null,
            participantId: existing.id,
            retreatId: oldRetreatId,
            roleInRetreat: "server",
            isPrimaryRetreat: false,
          };
          const newOldHistory = historyRepo.create(oldHistoryData);
          await historyRepo.save(newOldHistory);
        } catch (historyError) {
          console.error(
            "Error creating history for old retreat:",
            historyError,
          );
        }
      }
    }

    // Update retreatId only — do NOT overwrite personal data
    existing.retreatId = retreatId;
    existing.lastUpdatedDate = new Date();
    await participantRepo.save(existing);

    // Ensure RetreatParticipant record exists for the new retreat
    const existingRp = await historyRepo.findOne({
      where: { participantId: existing.id, retreatId },
    });

    // Comidas (paz y salvo v2): angelito → nº comidas; servidor → comida del viernes.
    const mealCount =
      meals?.mealCount === null || meals?.mealCount === undefined
        ? null
        : Number(meals.mealCount);
    const takesFridayMeal = meals?.takesFridayMeal ?? null;

    let confirmedRegistrationNumber: number | null = null;

    if (!existingRp) {
      const nextId = await getNextIdOnRetreat(
        retreatId,
        transactionalEntityManager,
      );
      const rpData: CreateHistoryData = {
        userId: existing.userId || null,
        participantId: existing.id,
        retreatId,
        roleInRetreat: "server",
        isPrimaryRetreat: false,
        type,
        isCancelled: false,
        idOnRetreat: nextId,
        mealCount,
        takesFridayMeal,
      };
      const rp = historyRepo.create(rpData);
      await historyRepo.save(rp);
      confirmedRegistrationNumber = nextId;
    } else {
      existingRp.type = type;
      existingRp.isCancelled = false;
      existingRp.roleInRetreat = "server";
      if (meals?.mealCount !== undefined) existingRp.mealCount = mealCount;
      if (meals?.takesFridayMeal !== undefined)
        existingRp.takesFridayMeal = takesFridayMeal;
      if (existingRp.idOnRetreat == null) {
        existingRp.idOnRetreat = await getNextIdOnRetreat(
          retreatId,
          transactionalEntityManager,
        );
      }
      await historyRepo.save(existingRp);
      confirmedRegistrationNumber = existingRp.idOnRetreat ?? null;
    }

    if (existing.userId) {
      await autoSetPrimaryRetreat(existing.userId);
    }

    // Replace shirt sizes for this retreat (scope: only the shirtTypes belonging to this retreat)
    if (Array.isArray(shirtSizes)) {
      const shirtRepo =
        transactionalEntityManager.getRepository(ParticipantShirtSize);
      const typeRepo =
        transactionalEntityManager.getRepository(RetreatShirtType);

      const validSizes = shirtSizes.filter(
        (s) => s && s.shirtTypeId && s.size && s.size !== "null",
      );

      // Validate each requested size against the type's availableSizes
      for (const s of validSizes) {
        const type = await typeRepo.findOne({ where: { id: s.shirtTypeId } });
        if (!type || type.retreatId !== retreatId) {
          throw new Error(`Invalid shirt type ${s.shirtTypeId} for retreat ${retreatId}`);
        }
        if (
          type.availableSizes &&
          type.availableSizes.length > 0 &&
          !type.availableSizes.includes(s.size)
        ) {
          throw new Error(
            `Size "${s.size}" is not available for shirt type "${type.name}"`,
          );
        }
      }

      // Delete existing rows for this participant whose shirtType belongs to this retreat
      await transactionalEntityManager.query(
        `DELETE FROM participant_shirt_size
         WHERE participantId = ?
         AND shirtTypeId IN (SELECT id FROM retreat_shirt_type WHERE retreatId = ?)`,
        [existing.id, retreatId],
      );

      if (validSizes.length > 0) {
        const rows = validSizes.map((s) =>
          shirtRepo.create({
            participantId: existing.id,
            shirtTypeId: s.shirtTypeId,
            size: s.size,
          }),
        );
        await shirtRepo.save(rows);
      }

      // Recalcular requiredQuantity en inventario para los shirts de este retiro
      await transactionalEntityManager.query(
        `UPDATE retreat_inventory
         SET requiredQuantity = (
           SELECT COUNT(*) FROM participant_shirt_size pss
           INNER JOIN retreat_participants rp ON rp.participantId = pss.participantId
             AND rp.retreatId = retreat_inventory.retreatId AND rp.isCancelled = 0
           WHERE pss.shirtTypeId = retreat_inventory.retreatShirtTypeId
             AND pss.size = retreat_inventory.shirtSize
         ), updatedAt = datetime('now')
         WHERE retreatId = ? AND retreatShirtTypeId IS NOT NULL`,
        [retreatId],
      );
    }

    console.warn(
      `✅ Confirmed existing participant ${existing.email} for retreat ${retreatId}`,
    );

    void domainAuditService.log({
      action: DomainAuditAction.PARTICIPANT_CONFIRM,
      resourceType: "participant",
      resourceId: existing.id,
      retreatId,
      metadata: { type },
    });

    return {
      success: true as const,
      firstName: existing.firstName,
      lastName: existing.lastName,
      registrationNumber: confirmedRegistrationNumber,
    };
  });
};

// Create BedQueryUtils instance
const bedQueryUtils = new BedQueryUtils();

export const findAllParticipants = async (
  retreatId?: string,
  type?: "walker" | "server" | "waiting" | "partial_server",
  isCancelled?: boolean,
  relations: string[] = [],
  includePayments: boolean = false,
  tagIds?: string[],
): Promise<Participant[]> => {
  if (!retreatId) {
    throw new Error("retreatId is required");
  }

  // Always include payments, debts, retreat, and tags relations for paz y salvo
  // calculations and tag display. shirtSizes (+ its shirtType) feeds the computed
  // garment charge in computeCharges().
  const allRelations = [
    ...new Set([
      ...relations,
      "payments",
      "debts",
      "retreat",
      "tags",
      "tags.tag",
      "shirtSizes",
      "shirtSizes.shirtType",
      "shirtSizes.shirtType.sizePrices",
    ]),
  ];
  if (includePayments) {
    allRelations.push("payments.recordedByUser");
  }

  // Resolve the repository per call, not the module-level one: it binds at
  // import time, before the test harness swaps AppDataSource, and its query
  // builder then misses the entity metadata ("Class constructor Participant
  // cannot be invoked without 'new'"). Same pattern as updateParticipant and
  // anonymizeParticipantByToken below.
  const queryBuilder = AppDataSource.getRepository(
    Participant,
  ).createQueryBuilder("participant");

  // Join through retreat_participants to find all participants for this retreat,
  // even if their current participant.retreatId has moved to a different retreat
  queryBuilder.innerJoin(
    "retreat_participants",
    "ph",
    'ph."participantId" = participant.id AND ph."retreatId" = :phRetreatId',
    { phRetreatId: retreatId },
  );

  // Apply base relations (skip tableMesa — no longer a DB relation on Participant)
  allRelations
    .filter((r) => r !== "tableMesa")
    .forEach((relation) => {
      const parts = relation.split(".");
      if (parts.length === 1) {
        if (parts[0] === "retreatBed") {
          // Scope retreatBed JOIN to the requested retreat (not participant.retreatId)
          queryBuilder.leftJoinAndSelect(
            "participant.retreatBed",
            "retreatBed",
            "retreatBed.retreatId = :retreatId",
            { retreatId },
          );
        } else if (parts[0] === "payments") {
          // Scope payments JOIN to the requested retreat
          queryBuilder.leftJoinAndSelect(
            "participant.payments",
            "payments",
            "payments.retreatId = :paymentsRetreatId",
            { paymentsRetreatId: retreatId },
          );
        } else if (parts[0] === "debts") {
          // Scope debts JOIN to the requested retreat (mismo bug que payments:
          // sin esto, las deudas de otros retiros se suman al balance).
          queryBuilder.leftJoinAndSelect(
            "participant.debts",
            "debts",
            "debts.retreatId = :debtsRetreatId",
            { debtsRetreatId: retreatId },
          );
        } else if (parts[0] === "shirtSizes") {
          // Scope the garment order to the requested retreat. participant_shirt_size
          // has no retreatId of its own — the retreat lives on the shirt type.
          queryBuilder.leftJoinAndSelect(
            "participant.shirtSizes",
            "shirtSizes",
            "shirtSizes.shirtTypeId IN (SELECT id FROM retreat_shirt_type WHERE retreatId = :shirtRetreatId)",
            { shirtRetreatId: retreatId },
          );
        } else {
          queryBuilder.leftJoinAndSelect(`participant.${parts[0]}`, parts[0]);
        }
      } else if (parts[0] === "tags" && parts[1] === "tag") {
        // Scope tag join to the current retreat so tags from other retreats are excluded
        queryBuilder.leftJoinAndSelect(
          "tags.tag",
          "tag",
          "tag.retreatId = :tagRetreatId",
          {
            tagRetreatId: retreatId,
          },
        );
      } else if (
        parts.length === 3 &&
        parts[0] === "shirtSizes" &&
        parts[1] === "shirtType" &&
        parts[2] === "sizePrices"
      ) {
        // Three-part relation: the generic else below only handles two parts
        // (it would re-join "shirtSizes.shirtType" under a duplicate alias).
        // The "shirtType" alias exists by the time this runs — Set insertion
        // order guarantees "shirtSizes.shirtType" is processed first.
        queryBuilder.leftJoinAndSelect("shirtType.sizePrices", "shirtSizeTypeSizePrices");
      } else {
        // Handle nested relations like 'retreat.house'
        queryBuilder.leftJoinAndSelect(`${parts[0]}.${parts[1]}`, parts[1]);
      }
    });

  // Filter by retreat via the history join (already applied in innerJoin)
  // Add a WHERE clause to satisfy TypeORM's query structure
  queryBuilder.where("1 = 1");

  if (type) {
    queryBuilder.andWhere('ph."type" = :type', { type });
  }

  if (typeof isCancelled === "boolean") {
    queryBuilder.andWhere('ph."isCancelled" = :isCancelled', { isCancelled });
  }

  // Apply tag filter if provided
  if (tagIds && tagIds.length > 0) {
    const subQuery = queryBuilder
      .subQuery()
      .select("pt.participantId")
      .from("participant_tags", "pt")
      .where("pt.tagId IN (:...tagIds)")
      .getQuery();
    queryBuilder.andWhere(`participant.id IN ${subQuery}`);
    queryBuilder.setParameter("tagIds", tagIds);
  }

  const participants = await queryBuilder
    .orderBy("participant.lastName", "ASC")
    .addOrderBy("participant.firstName", "ASC")
    .getMany();

  // El cálculo de paz y salvo (computeCharges) usa `participant.retreat`, pero la
  // relación carga el retiro PRIMARIO (participants.retreatId). Cuando el participante
  // está en varios retiros, los montos (cost/serverFeeAmount/mealCost) saldrían del
  // retiro equivocado: sobreescribir con el retiro consultado.
  if (participants.length > 0) {
    const needsContextRetreat = participants.some(
      (p) => p.retreat && p.retreat.id !== retreatId,
    );
    if (needsContextRetreat) {
      const wantsHouse = allRelations.includes("retreat.house");
      const contextRetreat = await AppDataSource.getRepository(Retreat).findOne({
        where: { id: retreatId },
        ...(wantsHouse ? { relations: ["house"] } : {}),
      });
      if (contextRetreat) {
        participants.forEach((p) => {
          if (p.retreat && p.retreat.id !== retreatId) {
            p.retreat = contextRetreat;
            p.retreatId = retreatId;
          }
        });
      }
    }
  }

  // Overlay retreat-specific fields from retreat_participants
  if (participants.length > 0) {
    const historyRepo = AppDataSource.getRepository(RetreatParticipant);
    const historyRows = await historyRepo.find({
      where: {
        retreatId,
        participantId: In(participants.map((p) => p.id)),
      },
      select: [
        "participantId",
        "type",
        "isCancelled",
        "tableId",
        "idOnRetreat",
        "familyFriendColor",
        "bagMade",
        "isScholarship",
        "paysAtHouse",
        "specialCase",
        "specialCaseCategory",
        "specialCaseNotes",
        "scholarshipAmount",
        "mealCount",
        "takesFridayMeal",
        "palancasCoordinator",
        "palancasRequested",
        "palancasReceived",
        "palancasReceivedCount",
        "palancasNotes",
        "invitedBy",
        "isInvitedByEmausMember",
        "inviterHomePhone",
        "inviterWorkPhone",
        "inviterCellPhone",
        "inviterEmail",
        "pickupLocation",
        "arrivesOnOwn",
        "requestsSingleRoom",
        "attendanceConfirmation",
        "spouseParticipantId",
        "notes",
        "mailboxCode",
        "mailboxEnabled",
        "createdAt",
      ],
    });
    const historyMap = new Map(historyRows.map((h) => [h.participantId, h]));
    for (const p of participants) {
      const h = historyMap.get(p.id);
      if (h) {
        // Buzón de cartas (specs/letters-email): solo con código y activo — si
        // está deshabilitado el email rebota y el mensaje mentiría a la familia.
        p.letterMailbox =
          h.mailboxCode && h.mailboxEnabled
            ? `carta.${h.mailboxCode}@${config.letters.mailboxDomain}`
            : null;
        if (h.type != null) p.type = h.type as any;
        if (h.isCancelled != null) p.isCancelled = h.isCancelled;
        if (h.tableId !== undefined) p.tableId = h.tableId;
        if (h.idOnRetreat != null) p.id_on_retreat = h.idOnRetreat;
        if (h.familyFriendColor !== undefined)
          p.family_friend_color = h.familyFriendColor ?? undefined;
        p.bagMade = h.bagMade ?? false;
        p.isScholarship = h.isScholarship ?? false;
        p.paysAtHouse = h.paysAtHouse ?? false;
        p.specialCase = h.specialCase ?? false;
        if (h.specialCaseCategory != null)
          p.specialCaseCategory = h.specialCaseCategory;
        if (h.specialCaseNotes != null) p.specialCaseNotes = h.specialCaseNotes;
        if (h.scholarshipAmount !== undefined)
          p.scholarshipAmount = h.scholarshipAmount;
        if (h.mealCount !== undefined) p.mealCount = h.mealCount;
        if (h.takesFridayMeal !== undefined)
          p.takesFridayMeal = h.takesFridayMeal;
        if (h.palancasCoordinator !== undefined)
          p.palancasCoordinator = h.palancasCoordinator;
        if (h.palancasRequested !== undefined)
          p.palancasRequested = h.palancasRequested;
        if (h.palancasReceived !== undefined)
          p.palancasReceived = h.palancasReceived;
        if (h.palancasReceivedCount !== undefined)
          p.palancasReceivedCount = h.palancasReceivedCount;
        if (h.palancasNotes !== undefined) p.palancasNotes = h.palancasNotes;
        if (h.invitedBy !== undefined) p.invitedBy = h.invitedBy;
        if (h.isInvitedByEmausMember !== undefined)
          p.isInvitedByEmausMember = h.isInvitedByEmausMember;
        if (h.inviterHomePhone !== undefined)
          p.inviterHomePhone = h.inviterHomePhone;
        if (h.inviterWorkPhone !== undefined)
          p.inviterWorkPhone = h.inviterWorkPhone;
        if (h.inviterCellPhone !== undefined)
          p.inviterCellPhone = h.inviterCellPhone;
        if (h.inviterEmail !== undefined) p.inviterEmail = h.inviterEmail;
        if (h.pickupLocation !== undefined)
          p.pickupLocation = h.pickupLocation;
        if (h.arrivesOnOwn !== undefined) p.arrivesOnOwn = h.arrivesOnOwn;
        if (h.requestsSingleRoom !== undefined)
          p.requestsSingleRoom = h.requestsSingleRoom;
        if (h.attendanceConfirmation != null)
          p.attendanceConfirmation = h.attendanceConfirmation;
        if (h.spouseParticipantId !== undefined)
          p.spouseParticipantId = h.spouseParticipantId;
        // notes: per-retreat note (the rp row owns this; participants.notes
        // is legacy and can be empty for newly registered participants).
        if (h.notes !== undefined && h.notes !== null) p.notes = h.notes;
        // registrationDate per-retreat = rp.createdAt (the inscription
        // date for THIS retreat). The participants.registrationDate is
        // the participant's first-ever registration in the system.
        if (h.createdAt) p.registrationDate = h.createdAt;
      }
    }

    // Retiros de parejas: nombre del cónyuge vinculado (columna/export del
    // admin). El cónyuge vive en el mismo retiro, así que ya está en el set.
    const nameById = new Map(
      participants.map((p) => [p.id, `${p.firstName} ${p.lastName}`.trim()]),
    );
    for (const p of participants) {
      if (p.spouseParticipantId) {
        p.spouseName = nameById.get(p.spouseParticipantId) ?? null;
      }
    }

    // Attach message count per participant for this retreat
    const communicationRepo = AppDataSource.getRepository(
      ParticipantCommunication,
    );
    const messageCounts = await communicationRepo
      .createQueryBuilder("pc")
      .select("pc.participantId", "participantId")
      .addSelect("COUNT(pc.id)", "count")
      .where("pc.retreatId = :retreatId", { retreatId })
      .andWhere("pc.participantId IN (:...ids)", {
        ids: participants.map((p) => p.id),
      })
      .groupBy("pc.participantId")
      .getRawMany<{ participantId: string; count: string | number }>();
    const messageCountMap = new Map<string, number>(
      messageCounts.map((row) => [row.participantId, Number(row.count) || 0]),
    );
    for (const p of participants) {
      p.messageCount = messageCountMap.get(p.id) ?? 0;
    }
  }

  // Enrich participants with their TableMesa object based on tableId from retreat_participants.
  if (allRelations.includes("tableMesa")) {
    // 1. Fetch TableMesa for all participants that have a tableId (walkers and others)
    const participantsWithTableId = participants.filter(
      (p) => p.tableId && !p.tableMesa,
    );
    if (participantsWithTableId.length > 0) {
      const tableIds = [
        ...new Set(participantsWithTableId.map((p) => p.tableId!)),
      ];
      const tables =
        await AppDataSource.getRepository(TableMesa).findByIds(tableIds);
      const tableMap = new Map(tables.map((t) => [t.id, t]));
      for (const participant of participantsWithTableId) {
        const table = tableMap.get(participant.tableId!);
        if (table) {
          participant.tableMesa = table;
        }
      }
    }

    // 2. Enrich servers who are table leaders (lider/colider1/colider2) but have no tableId.
    //    Their table assignment lives on the tables entity, not on participant.tableId.
    const serversWithoutTable = participants.filter(
      (p) =>
        !p.tableMesa && (p.type === "server" || p.type === "partial_server"),
    );
    if (serversWithoutTable.length > 0) {
      const serverIds = serversWithoutTable.map((p) => p.id);
      const leaderTables = await AppDataSource.getRepository(TableMesa)
        .createQueryBuilder("t")
        .where("t.retreatId = :retreatId", { retreatId })
        .andWhere(
          "(t.liderId IN (:...serverIds) OR t.colider1Id IN (:...serverIds) OR t.colider2Id IN (:...serverIds))",
          { serverIds },
        )
        .getMany();

      // Build a map: participantId → TableMesa
      const leaderTableMap = new Map<string, TableMesa>();
      for (const table of leaderTables) {
        if (table.liderId && serverIds.includes(table.liderId)) {
          leaderTableMap.set(table.liderId, table);
        }
        if (table.colider1Id && serverIds.includes(table.colider1Id)) {
          leaderTableMap.set(table.colider1Id, table);
        }
        if (table.colider2Id && serverIds.includes(table.colider2Id)) {
          leaderTableMap.set(table.colider2Id, table);
        }
      }

      // Attach table info to participants
      for (const participant of serversWithoutTable) {
        const table = leaderTableMap.get(participant.id);
        if (table) {
          participant.tableMesa = table;
        }
      }
    }
  }

  return participants;
};

/**
 * Returns the earliest upcoming `CommunityMeeting` for a participant.
 *
 * - Cuando `communityId` viene **definido**: restringe la búsqueda a esa
 *   comunidad y exige que el participante sea miembro ahí (estados
 *   `active_member` o `pending_verification`). Este es el caso de uso
 *   real cuando se envía un mensaje desde el contexto de una comunidad
 *   específica: queremos la próxima reunión **de esa** comunidad, no la
 *   más temprana entre todas las comunidades del participante.
 *
 * - Cuando `communityId` es `undefined`: busca entre **todas** las
 *   comunidades donde el participante es miembro activo o pendiente y
 *   devuelve la reunión más temprana. Fallback para contextos de retreat
 *   donde no hay un community específico (mejor algo que nada).
 *
 * - `allowedCommunityIds` (opcional): cuando viene, intersecta con el
 *   set de comunidades consideradas. Lo usa el controller para asegurar
 *   que un user sin acceso global solo reciba datos de comunidades
 *   donde él/ella es admin. Si se pasa vacío, no se devuelve nada.
 *
 * Skips recurrence templates (solo cuentan instancias reales). Devuelve
 * nulls cuando no hay memberships válidos o no hay reuniones próximas —
 * el placeholder resuelve a string vacío en ese caso.
 */
export const findNextMeetingForParticipant = async (
  participantId: string,
  communityId?: string,
  allowedCommunityIds?: string[],
): Promise<{
  meetingId: string | null;
  nextMeetingDate: string | null;
  formattedDate: string | null;
  title: string | null;
  communityId: string | null;
  communityName: string | null;
}> => {
  const memberRepo = AppDataSource.getRepository(CommunityMember);
  const meetingRepo = AppDataSource.getRepository(CommunityMeeting);

  const emptyResult = {
    meetingId: null,
    nextMeetingDate: null,
    formattedDate: null,
    title: null,
    communityId: null,
    communityName: null,
  };

  // Caller-scoped allowlist (non-superadmin / non-community-admin paths).
  // Empty array means the caller administers no community → return empty
  // result without hitting the DB.
  if (allowedCommunityIds && allowedCommunityIds.length === 0) {
    return emptyResult;
  }

  const memberWhere: any = {
    participantId,
    state: In(["active_member", "pending_verification"]),
  };
  if (communityId) {
    memberWhere.communityId = communityId;
  } else if (allowedCommunityIds) {
    memberWhere.communityId = In(allowedCommunityIds);
  }

  const memberships = await memberRepo.find({
    where: memberWhere,
    select: ["communityId"],
  });

  if (memberships.length === 0) {
    return emptyResult;
  }

  const communityIds = memberships.map((m) => m.communityId);

  // 1) Buscar primero una INSTANCIA real (no template) próxima.
  let nextMeeting = await meetingRepo
    .createQueryBuilder("m")
    .leftJoinAndSelect("m.community", "c")
    .where("m.communityId IN (:...cids)", { cids: communityIds })
    .andWhere("m.startDate >= datetime('now')")
    .andWhere("(m.isRecurrenceTemplate = 0 OR m.isRecurrenceTemplate IS NULL)")
    .orderBy("m.startDate", "ASC")
    .getOne();

  let computedStartDate: Date | null = null;

  // 2) Fallback: si no hay instancia, buscar template recurrente y calcular
  //    la próxima ocurrencia en vuelo. Muchas comunidades solo guardan el
  //    template y no materializan instancias hasta que el usuario las edita.
  if (!nextMeeting) {
    const recurringTemplate = await meetingRepo
      .createQueryBuilder("m")
      .leftJoinAndSelect("m.community", "c")
      .where("m.communityId IN (:...cids)", { cids: communityIds })
      .andWhere("m.isRecurrenceTemplate = 1")
      .andWhere("m.recurrenceFrequency IS NOT NULL")
      .orderBy("m.startDate", "ASC")
      .getOne();

    if (recurringTemplate) {
      // Iterar calculateNextOccurrence hasta llegar al futuro. La función
      // devuelve la siguiente ocurrencia desde su parámetro currentStartDate
      // — si el template arrancó hace meses, la primera devolución sigue
      // siendo pasada y hay que volver a llamar con esa fecha. Cap a 520
      // iteraciones (10 años de weekly) para evitar loops infinitos por
      // configuraciones degeneradas.
      let cursor: Date = new Date(recurringTemplate.startDate);
      const now = new Date();
      let safety = 520;
      while (cursor.getTime() < now.getTime() && safety-- > 0) {
        const next = calculateNextOccurrence(
          cursor,
          recurringTemplate.recurrenceFrequency,
          recurringTemplate.recurrenceInterval,
          recurringTemplate.recurrenceDayOfWeek ?? null,
          recurringTemplate.recurrenceDayOfMonth ?? null,
          // La query hace leftJoinAndSelect de la community justamente para esto.
          getCommunityTimezone(recurringTemplate.community),
        );
        if (!next) {
          cursor = null as any;
          break;
        }
        cursor = next;
      }
      if (cursor && cursor.getTime() >= now.getTime()) {
        nextMeeting = recurringTemplate;
        computedStartDate = cursor;
      }
    }
  }

  if (!nextMeeting) {
    return emptyResult;
  }

  const startDate = computedStartDate ?? new Date(nextMeeting.startDate);
  // Usar el timezone IANA de la community (inferido desde lat/lon al crear/
  // editar la community via `inferTimezoneFromCoords`). Fallback a CDMX si la
  // community no lo tiene seteado todavía. Sin esto, en el server Lightsail
  // (UTC) un meeting a las 19:00 hora local rendereaba como "1:45 a.m." UTC.
  const communityTz =
    (nextMeeting as any).community?.timezone || "America/Mexico_City";
  const formatted = startDate.toLocaleString("es-MX", {
    dateStyle: "full",
    timeStyle: "short",
    timeZone: communityTz,
  });

  return {
    meetingId: nextMeeting.id,
    nextMeetingDate: startDate.toISOString(),
    formattedDate: formatted,
    title: nextMeeting.title ?? null,
    communityId: nextMeeting.communityId,
    communityName: (nextMeeting as any).community?.name ?? null,
  };
};

/**
 * Every retreat the ficha takes part in (its per-retreat rows). For access
 * checks on a record that does not belong to one single retreat.
 */
export const participantRetreatIds = async (participantId: string): Promise<string[]> => {
  const rows = await AppDataSource.getRepository(RetreatParticipant).find({
    where: { participantId },
    select: { retreatId: true },
  });
  return rows.map((row) => row.retreatId);
};

export const findParticipantById = async (
  id: string,
  includePayments: boolean = false,
  contextRetreatId?: string,
): Promise<Participant | null> => {
  const relations = ["retreat", "retreatBed", "tags", "tags.tag"];
  if (includePayments) {
    relations.push("payments", "payments.recordedByUser", "debts");
  }

  // Repo lazy (no el module-level) para que el harness de tests pueda
  // redirigir AppDataSource al testDataSource.
  const participant = await AppDataSource.getRepository(Participant).findOne({
    where: { id },
    relations,
  });

  if (!participant) return null;

  // The retreat we hydrate FROM. When the caller (sidebar) provides a
  // retreatId, prefer it — otherwise fall back to the participant's primary
  // retreat. This matters when one Participant attends multiple retreats
  // with different per-retreat values.
  const overlayRetreatId = contextRetreatId || participant.retreatId;

  // Filter tags to only include those belonging to the active retreat
  if (participant.tags && overlayRetreatId) {
    participant.tags = participant.tags.filter(
      (pt: any) => pt.tag?.retreatId === overlayRetreatId,
    );
  }

  // Paz y salvo per-retiro + overlay de campos por retiro: extraído a
  // participantRetreatHydration para que el motor de secuencias lo reúse
  // (aquí no puede importarlo: import circular con messageSequenceService).
  if (overlayRetreatId) {
    await hydrateParticipantRetreatContext(participant, overlayRetreatId);
  }

  // Enrich server leaders who have no tableId but are lider/colider on a table
  if (
    !participant.tableMesa &&
    (participant.type === "server" || participant.type === "partial_server")
  ) {
    const leaderTable = await AppDataSource.getRepository(TableMesa)
      .createQueryBuilder("t")
      .where(
        "(t.liderId = :pid OR t.colider1Id = :pid OR t.colider2Id = :pid)",
        { pid: participant.id },
      )
      .andWhere("t.retreatId = :retreatId", {
        retreatId: overlayRetreatId,
      })
      .getOne();
    if (leaderTable) {
      participant.tableMesa = leaderTable;
    }
  }

  // Incluir tallas de playera del retiro actual, con el tipo embebido (id, nombre,
  // precio): computeCharges() → totalShirtCharge lee shirtType.price de aquí. Sin el
  // tipo embebido el cargo de prendas saldría 0 en la ficha del participante.
  if (overlayRetreatId) {
    const shirtSizesRows: {
      shirtTypeId: string;
      size: string;
      name: string;
      price: string | number | null;
    }[] = await AppDataSource.query(
      `SELECT pss.shirtTypeId, pss.size, rst.name, COALESCE(ssp.price, rst.price) AS price
       FROM participant_shirt_size pss
       INNER JOIN retreat_shirt_type rst ON rst.id = pss.shirtTypeId
       LEFT JOIN retreat_shirt_type_size_price ssp
         ON ssp.shirtTypeId = rst.id AND ssp.size = pss.size
       WHERE pss.participantId = ? AND rst.retreatId = ?
       ORDER BY rst.sortOrder IS NULL, rst.sortOrder, rst.name`,
      [participant.id, overlayRetreatId],
    );
    (participant as any).shirtSizes = shirtSizesRows.map((r) => ({
      shirtTypeId: r.shirtTypeId,
      size: r.size,
      shirtType: {
        id: r.shirtTypeId,
        name: r.name,
        retreatId: overlayRetreatId,
        // CONTRACT: `price` comes out of the SQL already EFFECTIVE (per-size
        // override coalesced over the base). The embedded shirtType carries NO
        // `sizePrices`, so totalShirtCharge's override lookup finds nothing and
        // does NOT apply the override a second time.
        price: r.price != null && r.price !== "" ? Number(r.price) : null,
      },
    }));
  }

  return participant;
};

// ==================== BED SCORING SYSTEM ====================

const BED_SCORING_CONFIG = {
  ageSigmoidMidpoint: 55,
  ageSigmoidSteepness: 0.15,
  snoringMatchBonus: 25,
  snoringMismatchPenalty: -30,
  floorPenaltyPerLevel: 5,
  walkerYoungPrefs: {
    litera_arriba: 100,
    litera_abajo: 80,
    normal: 60,
    colchon: 20,
  } as Record<string, number>,
  walkerOldPrefs: {
    normal: 100,
    litera_abajo: 85,
    colchon: 40,
    litera_arriba: 5,
  } as Record<string, number>,
  serverYoungPrefs: {
    colchon: 100,
    litera_abajo: 80,
    litera_arriba: 60,
    normal: 40,
  } as Record<string, number>,
  serverOldPrefs: {
    litera_abajo: 100,
    normal: 90,
    colchon: 50,
    litera_arriba: 30,
  } as Record<string, number>,
};

/**
 * Sigmoid function returning 0 (young) to 1 (old).
 * Age 20→0.004, 40→0.09, 50→0.33, 55→0.50, 65→0.88, 80→0.99
 */
const computeAgePenaltyFactor = (age: number): number => {
  return (
    1 /
    (1 +
      Math.exp(
        -BED_SCORING_CONFIG.ageSigmoidSteepness *
          (age - BED_SCORING_CONFIG.ageSigmoidMidpoint),
      ))
  );
};

/** Map from roomNumber → 'snorer' | 'non-snorer' | 'empty' */
type RoomSnoreStatusMap = Map<string, "snorer" | "non-snorer" | "empty">;

/**
 * Build a map of room snoring status for the entire retreat in a single query.
 */
const buildRoomSnoreStatusMap = async (
  retreatBedRepository: any,
  retreatId: string,
): Promise<RoomSnoreStatusMap> => {
  const rows = await retreatBedRepository
    .createQueryBuilder("bed")
    .select("bed.roomNumber", "roomNumber")
    .addSelect("p.snores", "snores")
    .innerJoin("bed.participant", "p")
    .where("bed.retreatId = :retreatId", { retreatId })
    .getRawMany();

  const map: RoomSnoreStatusMap = new Map();
  for (const row of rows) {
    const room = row.roomNumber as string;
    const snores = row.snores;
    if (!map.has(room)) {
      map.set(room, snores ? "snorer" : "non-snorer");
    } else {
      // If room already has a status and a new occupant disagrees, keep existing
      // (first occupant determines room status)
    }
  }
  return map;
};

/**
 * Incrementally update the snore map after assigning a participant to a bed.
 */
const updateRoomSnoreStatus = (
  map: RoomSnoreStatusMap,
  participant: Participant,
  bed: RetreatBed,
): void => {
  const room = bed.roomNumber;
  if (!map.has(room)) {
    map.set(room, participant.snores ? "snorer" : "non-snorer");
  }
};

/**
 * Map from floor|roomNumber → 'M' | 'F'. El primer ocupante CON gender fija el
 * género de la habitación. Solo se usa en retiros de parejas con
 * couplesShareRoom=false: ahí el retiro es mixto y un dormitorio compartido no
 * puede mezclar géneros — filtro DURO (como defaultUsage), no un score suave.
 * La llave incluye el piso porque dos pisos pueden repetir número de cuarto.
 */
type RoomGenderStatusMap = Map<string, "M" | "F">;

const roomGenderKey = (bed: {
  floor?: number | null;
  roomNumber: string;
}): string => `${bed.floor ?? ""}|${bed.roomNumber}`;

const buildRoomGenderStatusMap = async (
  retreatBedRepository: any,
  retreatId: string,
): Promise<RoomGenderStatusMap> => {
  const rows = await retreatBedRepository
    .createQueryBuilder("bed")
    .select("bed.roomNumber", "roomNumber")
    .addSelect("bed.floor", "floor")
    .addSelect("p.gender", "gender")
    .innerJoin("bed.participant", "p")
    .where("bed.retreatId = :retreatId", { retreatId })
    .getRawMany();

  const map: RoomGenderStatusMap = new Map();
  for (const row of rows) {
    if (row.gender !== "M" && row.gender !== "F") continue;
    const key = `${row.floor ?? ""}|${row.roomNumber}`;
    if (!map.has(key)) {
      map.set(key, row.gender);
    }
  }
  return map;
};

const updateRoomGenderStatus = (
  map: RoomGenderStatusMap,
  participant: Participant,
  bed: RetreatBed,
): void => {
  if (participant.gender !== "M" && participant.gender !== "F") return;
  const key = roomGenderKey(bed);
  if (!map.has(key)) {
    map.set(key, participant.gender);
  }
};

/**
 * Score a single bed for a participant. Higher is better.
 */
const scoreBedForParticipant = (
  participant: Participant,
  bed: RetreatBed,
  roomSnoreStatus: RoomSnoreStatusMap,
): number => {
  const age = participant.birthDate
    ? new Date().getFullYear() - new Date(participant.birthDate).getFullYear()
    : 30;
  const ageFactor = computeAgePenaltyFactor(age);

  // Bed type score: interpolate between young and old preference tables
  const isWalker = participant.type === "walker";
  const youngPrefs = isWalker
    ? BED_SCORING_CONFIG.walkerYoungPrefs
    : BED_SCORING_CONFIG.serverYoungPrefs;
  const oldPrefs = isWalker
    ? BED_SCORING_CONFIG.walkerOldPrefs
    : BED_SCORING_CONFIG.serverOldPrefs;
  const youngScore = youngPrefs[bed.type] ?? 50;
  const oldScore = oldPrefs[bed.type] ?? 50;
  const bedTypeScore = youngScore * (1 - ageFactor) + oldScore * ageFactor;

  // Floor score: penalize higher floors more for older participants
  const floorsAboveGround = Math.max(0, (bed.floor ?? 1) - 1);
  const floorScore =
    -floorsAboveGround * BED_SCORING_CONFIG.floorPenaltyPerLevel * ageFactor;

  // Snoring score
  let snoringScore = 0;
  const roomStatus = roomSnoreStatus.get(bed.roomNumber);
  if (
    roomStatus &&
    participant.snores !== undefined &&
    participant.snores !== null
  ) {
    const participantIsSnorer = !!participant.snores;
    const roomIsSnorer = roomStatus === "snorer";
    if (participantIsSnorer === roomIsSnorer) {
      snoringScore = BED_SCORING_CONFIG.snoringMatchBonus;
    } else {
      snoringScore = BED_SCORING_CONFIG.snoringMismatchPenalty;
    }
  }

  return bedTypeScore + floorScore + snoringScore;
};

const assignBedToParticipant = async (
  participant: Participant,
  excludedBedIds: string[] = [],
  entityManager?: any,
  roomSnoreStatusMap?: RoomSnoreStatusMap,
  roomGenderStatusMap?: RoomGenderStatusMap,
): Promise<string | undefined> => {
  if (participant.isCancelled) return undefined;
  if (!participant.birthDate) return undefined;

  const retreatBedRepository = entityManager
    ? entityManager.getRepository(RetreatBed)
    : AppDataSource.getRepository(RetreatBed);

  const bedUsage = participant.type === "walker" ? "caminante" : "servidor";

  // Fetch all available beds in one query
  let availableBeds: RetreatBed[] = await retreatBedRepository
    .createQueryBuilder("bed")
    .where("bed.retreatId = :retreatId", { retreatId: participant.retreatId })
    .andWhere("bed.participantId IS NULL")
    .andWhere("bed.isActive = :isActive", { isActive: true })
    .andWhere("bed.defaultUsage = :bedUsage", { bedUsage })
    .andWhere("bed.id NOT IN (:...excludedBedIds)", {
      excludedBedIds: excludedBedIds.length > 0 ? excludedBedIds : [""],
    })
    .getMany();

  // Filtro DURO por género (retiros de parejas con habitaciones separadas):
  // nunca proponer una cama en un cuarto ya ocupado por el otro género.
  if (
    roomGenderStatusMap &&
    (participant.gender === "M" || participant.gender === "F")
  ) {
    availableBeds = availableBeds.filter((bed) => {
      const roomGender = roomGenderStatusMap.get(roomGenderKey(bed));
      return !roomGender || roomGender === participant.gender;
    });
  }

  if (availableBeds.length === 0) return undefined;

  // Build snore map if not provided (single-assignment mode)
  const snoreMap =
    roomSnoreStatusMap ??
    (await buildRoomSnoreStatusMap(
      retreatBedRepository,
      participant.retreatId,
    ));

  // Score each bed and pick the highest
  let bestBed: RetreatBed | null = null;
  let bestScore = -Infinity;

  for (const bed of availableBeds) {
    const score = scoreBedForParticipant(participant, bed, snoreMap);
    if (score > bestScore) {
      bestScore = score;
      bestBed = bed;
    }
  }

  return bestBed?.id;
};

/**
 * Asigna a los dos cónyuges como UNIDAD a la misma habitación (retiros de
 * parejas con couplesShareRoom=true): elige la habitación con ≥2 camas libres
 * que maximice la suma de scoreBedForParticipant de ambos. Devuelve undefined
 * si ninguna habitación tiene 2 camas libres (el caller decide el fallback).
 */
const assignBedsToCouple = async (
  spouseA: Participant,
  spouseB: Participant,
  excludedBedIds: string[],
  retreatBedRepository: any,
  roomSnoreStatusMap: RoomSnoreStatusMap,
): Promise<{ bedA: RetreatBed; bedB: RetreatBed } | undefined> => {
  if (spouseA.isCancelled || spouseB.isCancelled) return undefined;
  if (!spouseA.birthDate || !spouseB.birthDate) return undefined;

  const bedUsage = spouseA.type === "walker" ? "caminante" : "servidor";

  const availableBeds: RetreatBed[] = await retreatBedRepository
    .createQueryBuilder("bed")
    .where("bed.retreatId = :retreatId", { retreatId: spouseA.retreatId })
    .andWhere("bed.participantId IS NULL")
    .andWhere("bed.isActive = :isActive", { isActive: true })
    .andWhere("bed.defaultUsage = :bedUsage", { bedUsage })
    .andWhere("bed.id NOT IN (:...excludedBedIds)", {
      excludedBedIds: excludedBedIds.length > 0 ? excludedBedIds : [""],
    })
    .getMany();

  // Agrupar camas libres por habitación (piso + número).
  const rooms = new Map<string, RetreatBed[]>();
  for (const bed of availableBeds) {
    const key = roomGenderKey(bed);
    if (!rooms.has(key)) rooms.set(key, []);
    rooms.get(key)!.push(bed);
  }

  let best: { bedA: RetreatBed; bedB: RetreatBed; score: number } | undefined;
  for (const beds of rooms.values()) {
    if (beds.length < 2) continue;
    for (const bedA of beds) {
      for (const bedB of beds) {
        if (bedA.id === bedB.id) continue;
        const score =
          scoreBedForParticipant(spouseA, bedA, roomSnoreStatusMap) +
          scoreBedForParticipant(spouseB, bedB, roomSnoreStatusMap);
        if (!best || score > best.score) {
          best = { bedA, bedB, score };
        }
      }
    }
  }

  return best ? { bedA: best.bedA, bedB: best.bedB } : undefined;
};

const assignBedAndTableToParticipant = async (
  participant: Participant,
  assignedBedIds: Set<string>,
  entityManager: any,
  roomSnoreStatusMap?: RoomSnoreStatusMap,
): Promise<{ bedId?: string; tableId?: string }> => {
  const result: { bedId?: string; tableId?: string } = {};

  // Don't assign anything to cancelled participants
  if (participant.isCancelled) {
    console.warn(
      `🚫 Skipping bed and table assignment for cancelled participant ${participant.email}`,
    );
    return result;
  }

  // Assign bed if applicable
  if (participant.type !== "waiting" && participant.type !== "partial_server") {
    const bedId = await assignBedToParticipant(
      participant,
      Array.from(assignedBedIds),
      entityManager,
      roomSnoreStatusMap,
    );
    if (bedId) {
      result.bedId = bedId;
      assignedBedIds.add(bedId);
    }
  }

  // Assign table if walker
  if (participant.type === "walker") {
    result.tableId = await assignTableToWalker(participant);
  }

  return result;
};

const assignTableToWalker = async (
  participant: Participant,
): Promise<string | undefined> => {
  if (participant.type !== "walker") return undefined;

  const tableRepo = AppDataSource.getRepository(TableMesa);
  const participantRepo = AppDataSource.getRepository(Participant);

  const tables = await tableRepo.find({
    where: { retreatId: participant.retreatId },
    relations: ["walkers"],
  });

  if (tables.length === 0) return undefined;
  tables.sort(() => Math.random() - 0.5);

  let suitableTables = tables;

  if (participant.invitedBy) {
    // Find other walkers invited by same person who have a table, via retreat_participants join
    const rpRepo = AppDataSource.getRepository(RetreatParticipant);
    const rpWithTable = await rpRepo
      .createQueryBuilder("rp")
      .innerJoin("rp.participant", "p")
      .where('rp."retreatId" = :retreatId', {
        retreatId: participant.retreatId,
      })
      .andWhere('LOWER(p."invitedBy") = LOWER(:invitedBy)', {
        invitedBy: participant.invitedBy,
      })
      .andWhere('rp."participantId" != :pid', { pid: participant.id })
      .andWhere('rp."tableId" IS NOT NULL')
      .select(["rp.tableId"])
      .getMany();
    const tablesToExclude = rpWithTable.map((rp) => rp.tableId).filter(Boolean);
    if (tablesToExclude.length > 0) {
      suitableTables = tables.filter((t) => !tablesToExclude.includes(t.id));
    }
  }

  const tablesToChooseFrom =
    suitableTables.length > 0 ? suitableTables : tables;
  const minWalkers = Math.min(
    ...tablesToChooseFrom.map((t) => t.walkers?.length || 0),
  );
  const leastPopulatedTables = tablesToChooseFrom.filter(
    (t) => (t.walkers?.length || 0) === minWalkers,
  );
  const randomIndex = Math.floor(Math.random() * leastPopulatedTables.length);

  return leastPopulatedTables[randomIndex]?.id;
};

/**
 * Persiste las tallas de playera de un participante (validando cada talla contra
 * las disponibles del tipo) y recalcula requiredQuantity del inventario del retiro.
 * Compartido por el alta individual y el alta de pareja.
 */
const persistShirtSizes = async (
  manager: EntityManager,
  participantId: string,
  retreatId: string | null | undefined,
  shirtSizesInput: { shirtTypeId: string; size: string }[] | undefined,
): Promise<void> => {
  if (!Array.isArray(shirtSizesInput) || shirtSizesInput.length === 0) return;

  const shirtRepo = manager.getRepository(ParticipantShirtSize);
  const typeRepo = manager.getRepository(RetreatShirtType);

  const validSizes = shirtSizesInput.filter(
    (s) => s && s.shirtTypeId && s.size && s.size !== "null",
  );

  // Validate each requested size against the type's availableSizes
  for (const s of validSizes) {
    const type = await typeRepo.findOne({ where: { id: s.shirtTypeId } });
    if (!type) {
      throw new Error(`Invalid shirt type ${s.shirtTypeId}`);
    }
    if (
      type.availableSizes &&
      type.availableSizes.length > 0 &&
      !type.availableSizes.includes(s.size)
    ) {
      throw new Error(
        `Size "${s.size}" is not available for shirt type "${type.name}"`,
      );
    }
  }

  const rows = validSizes.map((s) =>
    shirtRepo.create({
      participantId,
      shirtTypeId: s.shirtTypeId,
      size: s.size,
    }),
  );
  if (rows.length > 0) {
    await shirtRepo.save(rows);

    // Recalcular requiredQuantity en inventario para los shirts de este retiro
    if (retreatId) {
      await manager.query(
        `UPDATE retreat_inventory
         SET requiredQuantity = (
           SELECT COUNT(*) FROM participant_shirt_size pss
           INNER JOIN retreat_participants rp ON rp.participantId = pss.participantId
             AND rp.retreatId = retreat_inventory.retreatId AND rp.isCancelled = 0
           WHERE pss.shirtTypeId = retreat_inventory.retreatShirtTypeId
             AND pss.size = retreat_inventory.shirtSize
         ), updatedAt = datetime('now')
         WHERE retreatId = ? AND retreatShirtTypeId IS NOT NULL`,
        [retreatId],
      );
    }
  }
};

// Paleta para family_friend_color (agrupación visual de familias/amigos y parejas).
const COLOR_POOL = [
  "#FFADAD",
    "#FFD6A5",
    "#FDFFB6",
    "#CAFFBF",
    "#9BF6FF",
    "#A0C4FF",
    "#BDB2FF",
    "#FFC6FF",
    "#FF6B6B",
    "#4ECDC4",
    "#45B7D1",
    "#96CEB4",
    "#FECA57",
    "#FF9FF3",
    "#54A0FF",
    "#5F27CD",
    "#00D2D3",
    "#FF9F43",
    "#10AC84",
    "#EE5A24",
    "#0984E3",
    "#6C5CE7",
    "#A29BFE",
    "#FD79A8",
    "#E17055",
    "#00B894",
    "#00CEC9",
    "#6C5CE7",
    "#FDCB6E",
    "#E84393",
    "#74B9FF",
    "#A29BFE",
    "#81ECEC",
    "#55A3FF",
    "#FD79A8",
    "#FDCB6E",
    "#6C5CE7",
    "#00CEC9",
    "#FF7675",
    "#74B9FF",
    "#A29BFE",
    "#81ECEC",
  "#55A3FF",
  "#FD79A8",
];

export const createParticipant = async (
  participantData: CreateParticipant,
  assignRelationships = true,
  isImporting = false,
  skipCapacityCheck = false,
): Promise<Participant> => {
  // Nota (paz y salvo v2): los angelitos (partial_server) ya NO se fuerzan a beca.
  // No se les cobra el retiro, pero sí las comidas que indiquen (mealCount × mealCost),
  // calculado en Participant.getExpectedAmount. La beca queda como flag manual.

  // Validación suave: el nº de comidas de un angelito no puede superar las comidas
  // del retiro (si el schedule ya está armado).
  if (participantData.type === "partial_server" && participantData.retreatId) {
    await assertMealCountWithinRetreatMeals(
      participantData.retreatId,
      (participantData as any).mealCount,
    );
  }

  // Persistir los teléfonos normalizados (solo dígitos, sin espacios/guiones/+).
  // Aplica a todos los orígenes de alta: registro público, import Excel, admin.
  participantData = normalizeParticipantPhones(participantData);

  const createdParticipant = await AppDataSource.transaction(async (transactionalEntityManager) => {
    const participantRepository =
      transactionalEntityManager.getRepository(Participant);
    const retreatRepository = transactionalEntityManager.getRepository(Retreat);

    if (participantData.retreatId) {
      await assertRetreatAcceptsRegistrations(
        transactionalEntityManager,
        participantData.retreatId,
      );
    }

    // PRIMERO: Buscar si existe Participant con este email (sin filtrar por retreatId)
    // This implements the new server registration flow where we reuse existing participants
    const normalizedEmail = participantData.email?.toLowerCase().trim();
    const existingParticipantByEmail = normalizedEmail
      ? await participantRepository
          .createQueryBuilder("participant")
          .where("LOWER(participant.email) = :email", {
            email: normalizedEmail,
          })
          .orderBy("participant.registrationDate", "DESC")
          .getOne()
      : null;

    // SI EXISTE: Actualizar el Participant existente con nueva información del retiro
    if (existingParticipantByEmail) {
      const sameRetreat =
        existingParticipantByEmail.retreatId === participantData.retreatId;

      const historyRepo =
        transactionalEntityManager.getRepository(RetreatParticipant);

      if (participantData.retreatId) {
        await assertNotDoubleRegisteredInRetreat(
          transactionalEntityManager,
          existingParticipantByEmail.id,
          participantData.retreatId,
        );
      }

      // If different retreat, save history for the old retreat first
      if (!sameRetreat) {
        const oldRetreatId = existingParticipantByEmail.retreatId;

        // Load old retreat-specific fields from retreat_participants
        let oldRp: RetreatParticipant | null = null;
        if (oldRetreatId) {
          oldRp = await historyRepo.findOne({
            where: {
              participantId: existingParticipantByEmail.id,
              retreatId: oldRetreatId,
            },
          });
        }
        const oldType = oldRp?.type;

        // Ensure old retreat has a history entry (create if missing)
        if (oldRetreatId && !oldRp) {
          try {
            const oldHistoryData: CreateHistoryData = {
              userId: existingParticipantByEmail.userId || null,
              participantId: existingParticipantByEmail.id,
              retreatId: oldRetreatId,
              roleInRetreat:
                oldType === "walker" || oldType === "waiting"
                  ? "walker"
                  : oldType === "server" || oldType === "partial_server"
                    ? "server"
                    : "walker",
              isPrimaryRetreat: false,
            };
            const newOldHistory = historyRepo.create(oldHistoryData);
            await historyRepo.save(newOldHistory);
          } catch (historyError) {
            console.error(
              "Error creating history for old retreat:",
              historyError,
            );
          }
        }
      }

      // Update the existing participant with new data (personal data + retreat assignment)
      const {
        type: newType,
        isCancelled: newCancelled,
        tableId: newTableId,
        id_on_retreat: newIdOnRetreat,
        family_friend_color: newColor,
        tableMesa: _tm,
        retreatBed: _rb,
        // Rows of their own, like on a first registration. Left in, they were
        // copied onto the record's relation and the save below tried to insert
        // them without a participant (NOT NULL participantId — a 500 for every
        // returning walker who picked a size).
        shirtSizes: shirtSizesInput,
        ...personalUpdates
      } = participantData;
      const {
        acceptedPrivacyNotice: existingConsent,
        acceptedSensitiveDataConsent: existingSensitiveConsent,
        ...personalUpdatesNoConsent
      } = personalUpdates as any;
      Object.assign(existingParticipantByEmail, {
        ...personalUpdatesNoConsent,
        retreatId: participantData.retreatId,
        lastUpdatedDate: new Date(),
        registrationDate: existingParticipantByEmail.registrationDate,
      });
      if (existingConsent === true && !existingParticipantByEmail.acceptedPrivacyNoticeAt) {
        existingParticipantByEmail.acceptedPrivacyNoticeAt = new Date();
      }
      // Se resella en cada reinscripción: el consentimiento aplica a los datos
      // de salud declarados ahora, que pueden haber cambiado desde la anterior.
      if (
        existingSensitiveConsent === true &&
        hasSensitiveHealthData(existingParticipantByEmail)
      ) {
        existingParticipantByEmail.sensitiveDataConsentAt = new Date();
      }
      if (!existingParticipantByEmail.dataDeleteToken) {
        existingParticipantByEmail.dataDeleteToken = crypto
          .randomBytes(24)
          .toString("hex");
      }

      const updatedParticipant = await participantRepository.save(
        existingParticipantByEmail,
      );

      // The sizes picked now are added for the shirt types the person did not
      // have yet; an answer given before for a type is left as it is.
      if (Array.isArray(shirtSizesInput) && shirtSizesInput.length > 0) {
        const shirtRepo =
          transactionalEntityManager.getRepository(ParticipantShirtSize);
        const alreadyHas = await shirtRepo.find({
          where: { participantId: updatedParticipant.id },
        });
        const pickedNow = shirtSizesInput.filter(
          (size) =>
            size &&
            size.shirtTypeId &&
            !alreadyHas.some((row) => row.shirtTypeId === size.shirtTypeId),
        );
        await persistShirtSizes(
          transactionalEntityManager,
          updatedParticipant.id,
          participantData.retreatId,
          pickedNow,
        );
      }

      // Ensure RetreatParticipant record exists for this retreat
      if (updatedParticipant.retreatId) {
        try {
          const rpHistoryData: CreateHistoryData = {
            userId: updatedParticipant.userId || null,
            participantId: updatedParticipant.id,
            retreatId: updatedParticipant.retreatId,
            roleInRetreat:
              newType === "walker" || newType === "waiting"
                ? "walker"
                : newType === "server" || newType === "partial_server"
                  ? "server"
                  : "walker",
            isPrimaryRetreat: false,
            type: newType,
            isCancelled: newCancelled ?? false,
            tableId: newTableId ?? null,
            idOnRetreat:
              newIdOnRetreat != null
                ? typeof newIdOnRetreat === "string"
                  ? parseInt(newIdOnRetreat, 10) || null
                  : newIdOnRetreat
                : await getNextIdOnRetreat(
                    updatedParticipant.retreatId,
                    transactionalEntityManager,
                  ),
            familyFriendColor: newColor || null,
            mealCount:
              (participantData as any).mealCount === null ||
              (participantData as any).mealCount === undefined
                ? null
                : Number((participantData as any).mealCount),
            takesFridayMeal: (participantData as any).takesFridayMeal ?? null,
          };

          const rpRepo =
            transactionalEntityManager.getRepository(RetreatParticipant);
          const existingRp = await rpRepo.findOne({
            where: {
              participantId: updatedParticipant.id,
              retreatId: updatedParticipant.retreatId,
            },
          });

          if (!existingRp) {
            const rp = rpRepo.create(rpHistoryData);
            await rpRepo.save(rp);
            // For the answer only: the folio is the one of the retreat just joined.
            updatedParticipant.id_on_retreat =
              rp.idOnRetreat ?? updatedParticipant.id_on_retreat;
          } else {
            // Update existing retreat_participant record with latest data
            existingRp.type = newType;
            existingRp.isCancelled = newCancelled ?? false;
            existingRp.roleInRetreat =
              newType === "walker" || newType === "waiting"
                ? "walker"
                : newType === "server" || newType === "partial_server"
                  ? "server"
                  : "walker";
            if (newIdOnRetreat != null) {
              existingRp.idOnRetreat =
                typeof newIdOnRetreat === "string"
                  ? parseInt(newIdOnRetreat, 10) || existingRp.idOnRetreat
                  : newIdOnRetreat;
            } else if (existingRp.idOnRetreat == null) {
              existingRp.idOnRetreat = await getNextIdOnRetreat(
                updatedParticipant.retreatId,
                transactionalEntityManager,
              );
            }
            if (newColor !== undefined) {
              existingRp.familyFriendColor = newColor || null;
            }
            await rpRepo.save(existingRp);
            updatedParticipant.id_on_retreat =
              existingRp.idOnRetreat ?? updatedParticipant.id_on_retreat;
          }

          if (updatedParticipant.userId) {
            await autoSetPrimaryRetreat(updatedParticipant.userId);
          }
        } catch (historyError) {
          console.error(
            "Error creating retreat participant for new retreat:",
            historyError,
          );
        }
      }

      // Set virtual fields for API response
      updatedParticipant.type = newType as any;
      updatedParticipant.isCancelled = newCancelled ?? false;

      console.warn(
        `✅ Successfully updated and reused participant ${updatedParticipant.email} for retreat ${updatedParticipant.retreatId}`,
      );

      return updatedParticipant;
    }

    // SI NO EXISTE: Verificar que no exista en el mismo retiro (validación original)
    const existingInRetreat = normalizedEmail
      ? await participantRepository
          .createQueryBuilder("participant")
          .where(
            "LOWER(participant.email) = :email AND participant.retreatId = :retreatId",
            {
              email: normalizedEmail,
              retreatId: participantData.retreatId,
            },
          )
          .getOne()
      : null;
    if (existingInRetreat) {
      throw new Error(
        "A participant with this email already exists in this retreat.",
      );
    }

    if (participantData.arrivesOnOwn === true) {
      participantData.pickupLocation = "Llego por mi cuenta";
    }

    let colorToAssign: string | null = null;

    // Only apply family/friend color assignment to walkers
    if (participantData.type === "walker") {
      // Build search conditions to find participants in the same group
      const searchConditions: string[] = [];
      const parameters: any = { retreatId: participantData.retreatId };

      // Case 1: Walker invited by another person (invitedBy field)
      if (participantData.invitedBy) {
        const inviterName = participantData.invitedBy.toLowerCase().trim();
        if (inviterName) {
          searchConditions.push("LOWER(participant.invitedBy) = :inviterName");
          parameters.inviterName = inviterName;
        }
      }

      // Case 2: Walker invited by Emaus member (check inviter contact info)
      if (participantData.isInvitedByEmausMember) {
        const inviterEmail = participantData.inviterEmail?.toLowerCase();
        if (inviterEmail) {
          searchConditions.push(
            "LOWER(participant.inviterEmail) = :inviterEmail",
          );
          parameters.inviterEmail = inviterEmail;
        }

        const inviterPhones = [
          participantData.inviterCellPhone,
          participantData.inviterWorkPhone,
          participantData.inviterHomePhone,
        ]
          .filter(Boolean)
          .map((phone) => String(phone).replace(/\D/g, "").slice(-8))
          .filter((p) => p.length > 0);

        if (inviterPhones.length > 0) {
          parameters.inviterPhones = inviterPhones;
          searchConditions.push(
            "SUBSTR(participant.inviterCellPhone, -8) IN (:...inviterPhones)",
          );
          searchConditions.push(
            "SUBSTR(participant.inviterWorkPhone, -8) IN (:...inviterPhones)",
          );
          searchConditions.push(
            "SUBSTR(participant.inviterHomePhone, -8) IN (:...inviterPhones)",
          );
        }
      }

      // Case 3: Same lastname (family relationship)
      if (participantData.lastName) {
        const lastName = participantData.lastName.toLowerCase().trim();
        if (lastName) {
          searchConditions.push("LOWER(participant.lastName) = :lastName");
          parameters.lastName = lastName;
        }
      }

      if (searchConditions.length > 0) {
        // Find all existing walkers that match any of the group conditions
        // Join participants with retreat_participants to get type and color
        const rpRepo =
          transactionalEntityManager.getRepository(RetreatParticipant);
        const findAnyWalkerQb = participantRepository
          .createQueryBuilder("participant")
          .innerJoin(
            "retreat_participants",
            "rp",
            'rp."participantId" = participant.id AND rp."retreatId" = :retreatId',
          )
          .addSelect('rp."familyFriendColor"', "rpColor")
          .where('rp."retreatId" = :retreatId')
          .andWhere('rp."type" = :type', { type: "walker" })
          .andWhere(
            new Brackets((qb) => qb.where(searchConditions.join(" OR "))),
          );

        const existingWalkersRaw = await findAnyWalkerQb
          .setParameters(parameters)
          .getRawAndEntities();
        const existingWalkers = existingWalkersRaw.entities;
        // Overlay familyFriendColor from raw results
        for (let i = 0; i < existingWalkers.length; i++) {
          existingWalkers[i].family_friend_color =
            existingWalkersRaw.raw[i]?.rpColor ?? undefined;
        }

        // Only assign color if there are 2 or more walkers in the group (including the new one)
        if (existingWalkers.length >= 1) {
          const existingWalkerWithColor = existingWalkers.find(
            (w) => w.family_friend_color,
          );

          if (existingWalkerWithColor?.family_friend_color) {
            colorToAssign = existingWalkerWithColor.family_friend_color;
          } else {
            // Find all used colors in this retreat from retreat_participants
            const usedColorsResult = await rpRepo
              .createQueryBuilder("rp")
              .select('DISTINCT rp."familyFriendColor"', "color")
              .where('rp."retreatId" = :retreatId', {
                retreatId: participantData.retreatId,
              })
              .andWhere('rp."familyFriendColor" IS NOT NULL')
              .getRawMany();
            const usedColors = usedColorsResult.map((r: any) => r.color);

            const availableColor = COLOR_POOL.find(
              (c) => !usedColors.includes(c),
            );
            colorToAssign =
              availableColor ||
              COLOR_POOL[Math.floor(Math.random() * COLOR_POOL.length)];

            if (colorToAssign) {
              // Update all walkers in the group to use the new color in retreat_participants
              const walkerIds = existingWalkers.map((w) => w.id);
              if (walkerIds.length > 0) {
                await rpRepo
                  .createQueryBuilder()
                  .update(RetreatParticipant)
                  .set({ familyFriendColor: colorToAssign })
                  .where('"retreatId" = :retreatId', {
                    retreatId: participantData.retreatId,
                  })
                  .andWhere('"participantId" IN (:...walkerIds)', { walkerIds })
                  .execute();
              }
            }
          }
        }
      }
    }

    if (
      participantData.type === "walker" ||
      participantData.type === "server"
    ) {
      if (skipCapacityCheck) {
        console.warn(
          `⚠️ SKIPPING CAPACITY CHECK during import for participant ${participantData.email}`,
        );
      } else {
        const retreat = await retreatRepository.findOne({
          where: { id: participantData.retreatId },
        });
        if (retreat) {
          const rpRepo =
            transactionalEntityManager.getRepository(RetreatParticipant);
          const participantCount = await rpRepo.count({
            where: {
              retreatId: participantData.retreatId,
              type: participantData.type,
              isCancelled: false,
            },
          });
          const limit =
            participantData.type === "walker"
              ? retreat.max_walkers
              : retreat.max_servers;

          console.warn(
            `   - Capacity check: ${participantCount} >= ${limit} = ${participantCount >= limit}`,
          );

          if (limit != null && participantCount >= limit) {
            console.warn(
              `⚠️ CAPACITY REACHED: Changing participant ${participantData.email} from '${participantData.type}' to 'waiting'`,
            );
            console.warn(
              `   - Reason: ${participantCount} ${participantData.type}s already registered (limit: ${limit})`,
            );
            participantData.type = "waiting";
          } else {
            console.warn(
              `✅ Capacity available: Keeping participant ${participantData.email} as '${participantData.type}'`,
            );
          }
        } else {
          console.warn(
            `❌ WARNING: Could not find retreat ${participantData.retreatId} for capacity check`,
          );
        }
      }
    }

    const id_on_retreat = await getNextIdOnRetreat(
      participantData.retreatId!,
      transactionalEntityManager,
    );

    const {
      retreatBed,
      tableMesa,
      type,
      isCancelled,
      tableId,
      id_on_retreat: _idOnRetreat,
      family_friend_color,
      ...restOfParticipantData
    } = participantData;

    const {
      acceptedPrivacyNotice,
      acceptedSensitiveDataConsent,
      ...restWithoutConsent
    } = restOfParticipantData as any;
    const newParticipantData: any = {
      ...restWithoutConsent,
      registrationDate: new Date(),
      lastUpdatedDate: new Date(),
      dataDeleteToken: crypto.randomBytes(24).toString("hex"),
    };

    // The participants table marks emergency-contact and a few other fields as
    // NOT NULL, but Zod relaxes them to optional for non-walker registrations
    // (see participantController.ts). Default to empty string so the INSERT
    // doesn't blow up on legacy NOT NULL columns.
    if (type !== "walker") {
      const NOT_NULL_TEXT_FIELDS = [
        "emergencyContact1Name",
        "emergencyContact1Relation",
        "emergencyContact1CellPhone",
      ];
      for (const field of NOT_NULL_TEXT_FIELDS) {
        if (
          newParticipantData[field] === undefined ||
          newParticipantData[field] === null
        ) {
          newParticipantData[field] = "";
        }
      }
    }
    if (acceptedPrivacyNotice === true) {
      newParticipantData.acceptedPrivacyNoticeAt = new Date();
    }
    // Constancia del consentimiento expreso para datos de salud. Solo se sella
    // si además se declaró alguno: sin dato sensible no hay nada que consentir.
    if (acceptedSensitiveDataConsent === true && hasSensitiveHealthData(newParticipantData)) {
      newParticipantData.sensitiveDataConsentAt = new Date();
    }

    if (!newParticipantData.nickname) {
      newParticipantData.nickname = newParticipantData.firstName;
    }

    // Auto-link to a user account if the participant's email matches one.
    // This ensures `/retreats/attended` and `/history/my-retreats` immediately
    // surface the retreat for the owning user.
    if (!(newParticipantData).userId && normalizedEmail) {
      const userRepo = transactionalEntityManager.getRepository(User);
      const matchingUser = await userRepo
        .createQueryBuilder("user")
        .where("LOWER(user.email) = :email", { email: normalizedEmail })
        .getOne();
      if (matchingUser) {
        (newParticipantData).userId = matchingUser.id;
      }
    }

    // Extract shirt sizes (not part of Participant entity)
    const shirtSizesInput: { shirtTypeId: string; size: string }[] | undefined =
      (participantData as any).shirtSizes;

    const newParticipant = participantRepository.create(newParticipantData);
    let savedParticipant: Participant =
      await participantRepository.save(newParticipant);

    // Persist shirt sizes if provided
    await persistShirtSizes(
      transactionalEntityManager,
      savedParticipant.id,
      participantData.retreatId,
      shirtSizesInput,
    );

    // Reciprocal link: if the matched user has no participantId yet, set it.
    if (savedParticipant.userId) {
      const userRepo = transactionalEntityManager.getRepository(User);
      await userRepo
        .createQueryBuilder()
        .update(User)
        .set({ participantId: savedParticipant.id })
        .where("id = :id AND participantId IS NULL", {
          id: savedParticipant.userId,
        })
        .execute();
    }

    // Set virtual fields for use later in this function
    savedParticipant.type = participantData.type;
    savedParticipant.isCancelled = participantData.isCancelled ?? false;
    savedParticipant.id_on_retreat = id_on_retreat;
    savedParticipant.family_friend_color = colorToAssign || undefined;

    // Create participant history entry for every participant with a retreat
    if (savedParticipant.retreatId) {
      try {
        const historyData: CreateHistoryData = {
          userId: savedParticipant.userId || null,
          participantId: savedParticipant.id,
          retreatId: savedParticipant.retreatId,
          roleInRetreat:
            savedParticipant.type === "walker" ||
            savedParticipant.type === "waiting"
              ? "walker"
              : savedParticipant.type === "server" ||
                  savedParticipant.type === "partial_server"
                ? "server"
                : "walker",
          isPrimaryRetreat: false, // Will be auto-set later
          type: savedParticipant.type,
          isCancelled: savedParticipant.isCancelled,
          tableId: savedParticipant.tableId,
          idOnRetreat: savedParticipant.id_on_retreat,
          familyFriendColor: savedParticipant.family_friend_color || null,
          // Per-retreat fields copied from registration payload — these used
          // to live on `participants` only; now they're per-inscription.
          isScholarship: !!participantData.isScholarship,
          scholarshipAmount:
            participantData.scholarshipAmount === null ||
            participantData.scholarshipAmount === undefined
              ? null
              : Number(participantData.scholarshipAmount),
          mealCount:
            (participantData as any).mealCount === null ||
            (participantData as any).mealCount === undefined
              ? null
              : Number((participantData as any).mealCount),
          takesFridayMeal: (participantData as any).takesFridayMeal ?? null,
          palancasCoordinator: participantData.palancasCoordinator || null,
          palancasRequested: participantData.palancasRequested ?? null,
          palancasReceived: participantData.palancasReceived || null,
          palancasNotes: participantData.palancasNotes || null,
          invitedBy: participantData.invitedBy || null,
          isInvitedByEmausMember:
            participantData.isInvitedByEmausMember ?? null,
          inviterHomePhone: participantData.inviterHomePhone || null,
          inviterWorkPhone: participantData.inviterWorkPhone || null,
          inviterCellPhone: participantData.inviterCellPhone || null,
          inviterEmail: participantData.inviterEmail || null,
          pickupLocation: participantData.pickupLocation || null,
          arrivesOnOwn: participantData.arrivesOnOwn ?? null,
          requestsSingleRoom: participantData.requestsSingleRoom ?? null,
          notes: (participantData as any).notes || null,
        };

        const historyRepository =
          transactionalEntityManager.getRepository(RetreatParticipant);
        const history = historyRepository.create(historyData);
        await historyRepository.save(history);

        // Auto-set primary retreat for this user (only if userId exists)
        if (savedParticipant.userId) {
          await autoSetPrimaryRetreat(savedParticipant.userId);
        }

        console.warn(
          `✅ Created participant history for participant ${savedParticipant.id} in retreat ${savedParticipant.retreatId}`,
        );
      } catch (historyError) {
        // Log error but don't fail participant creation
        console.error("Error creating participant history:", historyError);
      }
    }

    if (
      assignRelationships &&
      savedParticipant.type !== "waiting" &&
      savedParticipant.type !== "partial_server"
    ) {
      // Use the new unified assignment function
      const assignedBedIds = new Set<string>();
      const { bedId, tableId } = await assignBedAndTableToParticipant(
        savedParticipant,
        assignedBedIds,
        transactionalEntityManager,
      );

      if (bedId) {
        // Update the RetreatBed to point to the participant using query builder
        const retreatBedRepository =
          transactionalEntityManager.getRepository(RetreatBed);
        await retreatBedRepository
          .createQueryBuilder()
          .update(RetreatBed)
          .set({ participantId: savedParticipant.id })
          .where("id = :id", { id: bedId })
          .execute();
      }

      if (bedId || tableId) {
        // Write tableId to retreat_participants (not participants)
        if (tableId && savedParticipant.retreatId) {
          await transactionalEntityManager
            .getRepository(RetreatParticipant)
            .update(
              {
                participantId: savedParticipant.id,
                retreatId: savedParticipant.retreatId,
              },
              { tableId },
            );
          savedParticipant.tableId = tableId;
        }

        // Refresh the participant to get the updated data
        // Preserve virtual fields (type, isCancelled, etc.) that aren't DB columns
        const virtualType = savedParticipant.type;
        const virtualIsCancelled = savedParticipant.isCancelled;
        const virtualIdOnRetreat = savedParticipant.id_on_retreat;
        const virtualFamilyColor = savedParticipant.family_friend_color;
        savedParticipant =
          (await transactionalEntityManager.getRepository(Participant).findOne({
            where: { id: savedParticipant.id },
          })) || savedParticipant;
        savedParticipant.type = virtualType;
        savedParticipant.isCancelled = virtualIsCancelled;
        savedParticipant.id_on_retreat = virtualIdOnRetreat;
        savedParticipant.family_friend_color = virtualFamilyColor;
      }
    }

    // Los correos del alta (bienvenida caminante/servidor, aviso de privacidad,
    // aviso al invitador y a los palanqueros) se MOVIERON al motor de secuencias
    // (trigger `participant_created`). Se disparan tras el alta vía
    // `messageSequenceService.runForRetreat` (ver después del commit) y se
    // gobiernan activando/desactivando esas secuencias por retiro.
    return savedParticipant;
  });

  // Auditar altas individuales. Las importaciones masivas auditan un resumen aparte
  // (ver importParticipants), por eso saltamos cuando isImporting=true.
  if (!isImporting && createdParticipant) {
    void domainAuditService.logCreate(
      "participant",
      createdParticipant.id,
      createdParticipant,
      {
        retreatId: createdParticipant.retreatId,
        fields: PARTICIPANT_AUDIT_FIELDS,
        metadata: { type: participantData.type },
      },
    );

    // Disparo inmediato de las secuencias del retiro: los pasos
    // `participant_created` offset-0 (bienvenida, privacidad, aviso al palanquero)
    // salen al momento, sin esperar al cron horario. Best-effort: no bloquea ni
    // falla el alta si el motor de secuencias tiene un problema. En importación
    // masiva se omite (el cron horario los procesará).
    if (createdParticipant.retreatId) {
      void messageSequenceService
        .runForRetreat(createdParticipant.retreatId)
        .catch((err) =>
          console.error("Error running sequences after participant create:", err),
        );
    }
  }

  return createdParticipant;
};

// ==================== COUPLES (retreat_type = 'couples') ====================

/**
 * Elige el primer color libre del pool para un grupo nuevo en el retiro
 * (familia/amigos o pareja); si el pool se agota, reusa uno al azar.
 */
const pickUnusedFamilyFriendColor = async (
  manager: EntityManager,
  retreatId: string,
): Promise<string> => {
  const usedColorsResult = await manager
    .getRepository(RetreatParticipant)
    .createQueryBuilder("rp")
    .select('DISTINCT rp."familyFriendColor"', "color")
    .where('rp."retreatId" = :retreatId', { retreatId })
    .andWhere('rp."familyFriendColor" IS NOT NULL')
    .getRawMany();
  const usedColors = usedColorsResult.map((r: any) => r.color);
  return (
    COLOR_POOL.find((c) => !usedColors.includes(c)) ??
    COLOR_POOL[Math.floor(Math.random() * COLOR_POOL.length)]
  );
};

/**
 * Crea o reutiliza la fila Participant de un cónyuge.
 *
 * El reuso es por email+gender — NO por email a secas como en createParticipant:
 * con email compartido, ese lookup fusionaría al segundo cónyuge sobre el primero.
 * Fallback: fila histórica sin gender (retiros de un solo género) solo si además
 * coincide el nombre, para no secuestrar la fila del otro cónyuge.
 */
const upsertCoupleSpouse = async (
  manager: EntityManager,
  retreat: Retreat,
  gender: "M" | "F",
  data: CoupleSpouseInput,
  requestedType: "walker" | "server",
  acceptedPrivacyNotice: boolean,
): Promise<Participant> => {
  const participantRepo = manager.getRepository(Participant);
  const normalizedEmail = data.email?.toLowerCase().trim();

  // Campos que no son columnas de participants o que no deben viajar al INSERT.
  const {
    tableMesa: _tm,
    retreatBed: _rb,
    tags: _tags,
    shirtSizes: _ss,
    ...personal
  } = data as any;

  if (personal.arrivesOnOwn === true) {
    personal.pickupLocation = "Llego por mi cuenta";
  }

  let existing = normalizedEmail
    ? await participantRepo
        .createQueryBuilder("participant")
        .where("LOWER(participant.email) = :email", { email: normalizedEmail })
        .andWhere("participant.gender = :gender", { gender })
        .orderBy("participant.registrationDate", "DESC")
        .getOne()
    : null;

  if (!existing && normalizedEmail) {
    existing = await participantRepo
      .createQueryBuilder("participant")
      .where("LOWER(participant.email) = :email", { email: normalizedEmail })
      .andWhere("participant.gender IS NULL")
      .andWhere("LOWER(TRIM(participant.firstName)) = :firstName", {
        firstName: (data.firstName || "").toLowerCase().trim(),
      })
      .orderBy("participant.registrationDate", "DESC")
      .getOne();
  }

  if (existing) {
    await assertNotDoubleRegisteredInRetreat(manager, existing.id, retreat.id);
    Object.assign(existing, {
      ...personal,
      gender,
      retreatId: retreat.id,
      lastUpdatedDate: new Date(),
      registrationDate: existing.registrationDate,
    });
    if (acceptedPrivacyNotice && !existing.acceptedPrivacyNoticeAt) {
      existing.acceptedPrivacyNoticeAt = new Date();
    }
    if (!existing.dataDeleteToken) {
      existing.dataDeleteToken = crypto.randomBytes(24).toString("hex");
    }
    return participantRepo.save(existing);
  }

  // Pre-check amable del duplicado exacto en este retiro (el índice único
  // email+retiro+gender es el backstop a nivel DB).
  if (normalizedEmail) {
    const dupInRetreat = await participantRepo
      .createQueryBuilder("participant")
      .where("LOWER(participant.email) = :email", { email: normalizedEmail })
      .andWhere("participant.retreatId = :retreatId", { retreatId: retreat.id })
      .andWhere("participant.gender = :gender", { gender })
      .getOne();
    if (dupInRetreat) {
      const err = new Error(
        alreadyRegisteredMessageFor(typeToGroup(requestedType)),
      ) as Error & { code?: string };
      err.code = "ALREADY_REGISTERED_IN_RETREAT";
      throw err;
    }
  }

  const newParticipantData: any = {
    ...personal,
    gender,
    retreatId: retreat.id,
    registrationDate: new Date(),
    lastUpdatedDate: new Date(),
    dataDeleteToken: crypto.randomBytes(24).toString("hex"),
  };

  // Mismos defaults que el alta individual: columnas NOT NULL legacy que Zod
  // relaja para no-caminantes.
  if (requestedType !== "walker") {
    for (const field of [
      "emergencyContact1Name",
      "emergencyContact1Relation",
      "emergencyContact1CellPhone",
    ]) {
      if (newParticipantData[field] === undefined || newParticipantData[field] === null) {
        newParticipantData[field] = "";
      }
    }
  }
  if (acceptedPrivacyNotice) {
    newParticipantData.acceptedPrivacyNoticeAt = new Date();
  }
  if (!newParticipantData.nickname) {
    newParticipantData.nickname = newParticipantData.firstName;
  }

  // Auto-link a la cuenta de usuario por email. Con email compartido ambos
  // cónyuges quedan ligados al mismo user; user.participantId apunta al primero.
  if (!newParticipantData.userId && normalizedEmail) {
    const matchingUser = await manager
      .getRepository(User)
      .createQueryBuilder("user")
      .where("LOWER(user.email) = :email", { email: normalizedEmail })
      .getOne();
    if (matchingUser) {
      newParticipantData.userId = matchingUser.id;
    }
  }

  const saved: Participant = await participantRepo.save(
    participantRepo.create(newParticipantData as Partial<Participant>),
  );

  if (saved.userId) {
    await manager
      .getRepository(User)
      .createQueryBuilder()
      .update(User)
      .set({ participantId: saved.id })
      .where("id = :id AND participantId IS NULL", { id: saved.userId })
      .execute();
  }

  return saved;
};

/**
 * Elige mesa(s) para una pareja recién registrada según la configuración del
 * retiro: juntos → la mesa con menos caminantes que tenga 2 lugares libres;
 * separados → las dos mesas menos pobladas distintas (si solo hay una mesa,
 * caen juntos — garantizar asignación pesa más, mismo fallback que invitedBy).
 * Devuelve ids iguales cuando comparten mesa; vacío si el retiro aún no tiene mesas.
 */
const pickTablesForCouple = async (
  manager: EntityManager,
  retreat: Retreat,
): Promise<{ tableIdA?: string; tableIdB?: string }> => {
  const tables = await manager
    .getRepository(TableMesa)
    .find({ where: { retreatId: retreat.id } });
  if (tables.length === 0) return {};

  const counts = await manager
    .getRepository(RetreatParticipant)
    .createQueryBuilder("rp")
    .select('rp."tableId"', "tableId")
    .addSelect("COUNT(*)", "c")
    .where('rp."retreatId" = :retreatId', { retreatId: retreat.id })
    .andWhere('rp."tableId" IS NOT NULL')
    .andWhere('rp."isCancelled" = :cancelled', { cancelled: false })
    .groupBy('rp."tableId"')
    .getRawMany();
  const countByTable: Record<string, number> = {};
  for (const t of tables) countByTable[t.id] = 0;
  for (const row of counts) {
    if (row.tableId in countByTable) countByTable[row.tableId] = Number(row.c);
  }
  const sorted = [...tables].sort(
    (a, b) => countByTable[a.id] - countByTable[b.id],
  );

  if (retreat.couplesShareTable !== false) {
    const withTwoSeats = sorted.filter(
      (t) => countByTable[t.id] + 2 <= MAX_WALKERS_PER_TABLE,
    );
    const target = withTwoSeats[0] ?? sorted[0];
    return { tableIdA: target?.id, tableIdB: target?.id };
  }

  const first = sorted[0];
  const second = sorted.find((t) => t.id !== first?.id) ?? first;
  return { tableIdA: first?.id, tableIdB: second?.id };
};

/**
 * Alta transaccional de una pareja (retiros de matrimonios).
 *
 * No llama a createParticipant() dos veces: su lookup global por email fusionaría
 * a los dos cónyuges cuando comparten correo. Garantías:
 * - Capacidad atómica: la pareja necesita 2 lugares libres; si no caben, AMBOS
 *   quedan en 'waiting' (nunca uno adentro y otro esperando).
 * - Vínculo spouseParticipantId simétrico, escrito en la misma transacción.
 * - Mismo family_friend_color para ambos (agrupación visual en camas/mesas).
 *
 * En M1 no se auto-asignan camas ni mesas para parejas (la lógica couple-aware
 * llega en M2); el coordinador asigna manualmente.
 */
export const createCoupleParticipants = async (
  input: CreateCoupleParticipant,
): Promise<{ husband: Participant; wife: Participant }> => {
  const { retreatId, type } = input;

  const slots = [
    {
      key: "husband" as const,
      gender: "M" as const,
      data: normalizeParticipantPhones(input.husband as any) as CoupleSpouseInput,
    },
    {
      key: "wife" as const,
      gender: "F" as const,
      data: normalizeParticipantPhones(input.wife as any) as CoupleSpouseInput,
    },
  ];

  const created = await AppDataSource.transaction(async (manager) => {
    await assertRetreatAcceptsRegistrations(manager, retreatId);

    const retreat = await manager
      .getRepository(Retreat)
      .findOne({ where: { id: retreatId } });
    if (!retreat) {
      const err = new Error("Retiro no encontrado.") as Error & { code?: string };
      err.code = "RETREAT_NOT_FOUND";
      throw err;
    }
    if (retreat.retreat_type !== "couples") {
      const err = new Error(
        "Este retiro no acepta registro de parejas.",
      ) as Error & { code?: string };
      err.code = "RETREAT_NOT_COUPLES";
      throw err;
    }

    // Capacidad atómica por pareja.
    let effectiveType: "walker" | "server" | "waiting" = type;
    const limit = type === "walker" ? retreat.max_walkers : retreat.max_servers;
    if (limit != null) {
      const count = await manager.getRepository(RetreatParticipant).count({
        where: { retreatId, type, isCancelled: false },
      });
      if (count + 2 > limit) {
        console.warn(
          `⚠️ CAPACITY REACHED for couple: ${count} + 2 > ${limit} — both spouses go to 'waiting'`,
        );
        effectiveType = "waiting";
      }
    }

    const familyFriendColor = await pickUnusedFamilyFriendColor(
      manager,
      retreatId,
    );

    const savedByKey = {} as Record<"husband" | "wife", Participant>;
    for (const slot of slots) {
      savedByKey[slot.key] = await upsertCoupleSpouse(
        manager,
        retreat,
        slot.gender,
        slot.data,
        type,
        input.acceptedPrivacyNotice === true,
      );
    }

    const spouseOf = { husband: "wife", wife: "husband" } as const;
    const rpRepo = manager.getRepository(RetreatParticipant);

    for (const slot of slots) {
      const me = savedByKey[slot.key];
      const partner = savedByKey[spouseOf[slot.key]];
      const idOnRetreat = await getNextIdOnRetreat(retreatId, manager);

      const rpData: CreateHistoryData & Partial<RetreatParticipant> = {
        userId: me.userId || null,
        participantId: me.id,
        retreatId,
        roleInRetreat: type === "walker" ? "walker" : "server",
        isPrimaryRetreat: false,
        type: effectiveType,
        isCancelled: false,
        idOnRetreat,
        familyFriendColor,
        spouseParticipantId: partner.id,
        mealCount: null,
        takesFridayMeal: (slot.data as any).takesFridayMeal ?? null,
        invitedBy: slot.data.invitedBy || null,
        isInvitedByEmausMember: slot.data.isInvitedByEmausMember ?? null,
        inviterHomePhone: slot.data.inviterHomePhone || null,
        inviterWorkPhone: slot.data.inviterWorkPhone || null,
        inviterCellPhone: slot.data.inviterCellPhone || null,
        inviterEmail: slot.data.inviterEmail || null,
        pickupLocation:
          slot.data.arrivesOnOwn === true
            ? "Llego por mi cuenta"
            : slot.data.pickupLocation || null,
        arrivesOnOwn: slot.data.arrivesOnOwn ?? null,
        requestsSingleRoom: slot.data.requestsSingleRoom ?? null,
        notes: (slot.data as any).notes || null,
      };
      const rp = rpRepo.create(rpData);
      await rpRepo.save(rp);

      await persistShirtSizes(
        manager,
        me.id,
        retreatId,
        (slot.data as any).shirtSizes,
      );

      // Campos virtuales para la respuesta del API.
      me.type = effectiveType;
      me.isCancelled = false;
      me.id_on_retreat = idOnRetreat;
      me.family_friend_color = familyFriendColor;
      me.spouseParticipantId = partner.id;

      if (me.userId) {
        await autoSetPrimaryRetreat(me.userId);
      }
    }

    // Mesa según la configuración del retiro (solo caminantes admitidos; los que
    // quedan en waiting no llevan mesa, igual que en el flujo individual).
    if (effectiveType === "walker") {
      const { tableIdA, tableIdB } = await pickTablesForCouple(manager, retreat);
      const tableBySlot = { husband: tableIdA, wife: tableIdB } as const;
      for (const slot of slots) {
        const tableId = tableBySlot[slot.key];
        if (!tableId) continue;
        await rpRepo.update(
          { participantId: savedByKey[slot.key].id, retreatId },
          { tableId },
        );
        savedByKey[slot.key].tableId = tableId;
      }
    }

    return savedByKey;
  });

  for (const key of ["husband", "wife"] as const) {
    const p = created[key];
    void domainAuditService.logCreate("participant", p.id, p, {
      retreatId,
      fields: PARTICIPANT_AUDIT_FIELDS,
      metadata: { type: p.type, couple: true },
    });
  }

  // Secuencias offset-0 (bienvenida, privacidad) al momento; best-effort.
  void messageSequenceService
    .runForRetreat(retreatId)
    .catch((err) =>
      console.error("Error running sequences after couple create:", err),
    );

  return created;
};

/**
 * Dry-run del registro de pareja: valida sin escribir. Espejo couple-aware de
 * validateParticipant — reporta si el retiro acepta registros, si la pareja cabe
 * (2 lugares) y si alguno de los cónyuges ya está registrado en el retiro.
 */
export const validateCoupleParticipants = async (
  input: CreateCoupleParticipant,
): Promise<{ valid: boolean; error?: string; warnings: string[] }> => {
  const warnings: string[] = [];
  const { retreatId, type } = input;

  try {
    await assertRetreatAcceptsRegistrations(AppDataSource.manager, retreatId);
  } catch (err) {
    return { valid: false, error: (err as Error).message, warnings };
  }

  const retreat = await AppDataSource.getRepository(Retreat).findOne({
    where: { id: retreatId },
  });
  if (!retreat) {
    return { valid: false, error: "Retiro no encontrado.", warnings };
  }
  if (retreat.retreat_type !== "couples") {
    return {
      valid: false,
      error: "Este retiro no acepta registro de parejas.",
      warnings,
    };
  }

  const rpRepo = AppDataSource.getRepository(RetreatParticipant);

  // ¿Alguno de los dos ya está registrado (email+gender) en este retiro?
  const slots = [
    { gender: "M" as const, data: input.husband },
    { gender: "F" as const, data: input.wife },
  ];
  for (const slot of slots) {
    const email = slot.data.email?.toLowerCase().trim();
    if (!email) continue;
    const existing = await AppDataSource.getRepository(Participant)
      .createQueryBuilder("participant")
      .where("LOWER(participant.email) = :email", { email })
      .andWhere("participant.retreatId = :retreatId", { retreatId })
      .andWhere("participant.gender = :gender", { gender: slot.gender })
      .getOne();
    if (existing) {
      const active = await rpRepo.findOne({
        where: { participantId: existing.id, retreatId, isCancelled: false },
        select: ["id", "type"],
      });
      if (active) {
        return {
          valid: false,
          error: alreadyRegisteredMessageFor(typeToGroup(active.type)),
          warnings,
        };
      }
    }
  }

  const limit = type === "walker" ? retreat.max_walkers : retreat.max_servers;
  if (limit != null) {
    const count = await rpRepo.count({
      where: { retreatId, type, isCancelled: false },
    });
    if (count + 2 > limit) {
      warnings.push(
        type === "walker"
          ? `El retiro ha alcanzado su capacidad máxima de caminantes (${limit}). La pareja quedará completa en lista de espera.`
          : `El retiro ha alcanzado su capacidad máxima de servidores (${limit}). La pareja quedará completa en lista de espera.`,
      );
    }
  }

  return { valid: true, warnings };
};

// The palancas coordinator is matched verbatim ('Palanquero 1|2|3') by
// messageSequenceService (PALANQUERO_NEW_WALKER), so free text written by a
// hand-rolled client silently breaks those notifications. The guard in
// updateParticipant rejects NEW invalid values but keeps re-submitting the
// stored legacy value working: the web client re-sends the whole DTO by
// spread, and legacy rows already carry prose in this column. Excel imports
// (free-text 'palancasencargado' column) are exempt via isImporting.
const PALANQUERO_COORDINATOR_PATTERN = /^Palanquero [1-3]$/;

export const updateParticipant = async (
  id: string,
  participantData: UpdateParticipant,
  skipRebalance: boolean = false,
  isImporting: boolean = false,
): Promise<Participant | null> => {
  // Resolver el repo perezosamente (shadow del módulo-level): permite que los
  // tests de integración swapeen AppDataSource a la DB de test.
  const participantRepository = AppDataSource.getRepository(Participant);
  const participant = await participantRepository.findOneBy({ id });
  if (!participant) {
    return null;
  }

  // Normalizar teléfonos (solo dígitos) antes de persistir cualquier edición.
  participantData = normalizeParticipantPhones(participantData);

  // Separate retreat-specific fields (written to retreat_participants)
  // Also strip relation objects and read-only fields that TypeORM would try to cascade
  const {
    type,
    isCancelled,
    tableId,
    id_on_retreat,
    family_friend_color,
    isScholarship,
    paysAtHouse,
    specialCase,
    specialCaseCategory,
    specialCaseNotes,
    scholarshipAmount,
    mealCount,
    takesFridayMeal,
    palancasCoordinator,
    palancasRequested,
    palancasReceived,
    palancasReceivedCount,
    palancasNotes,
    invitedBy,
    isInvitedByEmausMember,
    inviterHomePhone,
    inviterWorkPhone,
    inviterCellPhone,
    inviterEmail,
    pickupLocation,
    arrivesOnOwn,
    requestsSingleRoom,
    notes,
    tableMesa,
    retreatBed,
    tags,
    payments,
    debts,
    totalDebt,
    chargeBreakdown,
    responsibilities,
    retreat,
    user,
    participantTags,
    id: _id,
    // contextRetreatId: optional. When the caller provides this it identifies
    // the retreat-participation row to update (e.g. the sidebar's selected
    // retreat). Without it, we fall back to participants.retreatId, which is
    // the participant's "primary" retreat — wrong when the participant
    // attends multiple retreats and the user is editing a non-primary one.
    contextRetreatId,
    shirtSizes,
    ...personalData
  } = participantData as any;

  // Resolve which retreat_participants row to update.
  const effectiveRetreatId: string | null =
    (typeof contextRetreatId === 'string' && contextRetreatId) ||
    participant.retreatId ||
    null;

  // First, overlay current retreat-specific values from retreat_participants
  let currentRp: RetreatParticipant | null = null;
  if (effectiveRetreatId) {
    const rpRepo = AppDataSource.getRepository(RetreatParticipant);
    currentRp = await rpRepo.findOne({
      where: { participantId: id, retreatId: effectiveRetreatId },
    });
  }
  const wasCancelled = currentRp?.isCancelled ?? false;

  // Reject NEW garbage in palancasCoordinator (breaks the verbatim
  // 'Palanquero N' match of the palanquero notifications). Re-sending the
  // value already stored still passes — legacy rows carry prose and the
  // client re-sends the whole DTO. Imports are exempt (see pattern above).
  if (
    !isImporting &&
    palancasCoordinator !== undefined &&
    palancasCoordinator !== null &&
    palancasCoordinator !== "" &&
    !PALANQUERO_COORDINATOR_PATTERN.test(palancasCoordinator) &&
    palancasCoordinator !== (currentRp?.palancasCoordinator ?? null)
  ) {
    const err = new Error(
      `El coordinador de palancas debe ser "Palanquero 1", "Palanquero 2" o "Palanquero 3" (se recibió: "${palancasCoordinator}").`,
    );
    (err as any).code = "INVALID_PALANQUERO_COORDINATOR";
    throw err;
  }

  // Validate scholarshipAmount does not exceed the retreat cost. Refuses
  // accidental over-allocations from the UI/API. retreat.cost is a free-form
  // string; parse with the same helper paymentStatus uses.
  if (
    effectiveRetreatId &&
    scholarshipAmount !== undefined &&
    scholarshipAmount !== null &&
    scholarshipAmount !== ""
  ) {
    const retreatRepo = AppDataSource.getRepository(Retreat);
    const retreatRow = await retreatRepo.findOne({
      where: { id: effectiveRetreatId },
      // retreat_type entra al cálculo: en retiros de parejas el fee individual
      // es la mitad del costo (por pareja).
      select: ["id", "cost", "serverFeeAmount", "retreat_type"],
    });
    if (retreatRow) {
      // Cobro del retiro aplicable según el tipo (helper consolidado). El angelito
      // no tiene cobro de retiro → expected 0 → no se valida tope.
      const effType = type ?? currentRp?.type;
      const expected = retreatFeeForType(effType, retreatRow);
      const proposed = Number(scholarshipAmount);
      if (Number.isFinite(proposed) && expected > 0 && proposed > expected) {
        const err = new Error(
          `El monto de beca (${proposed}) no puede superar el costo del retiro (${expected}).`,
        );
        (err as any).code = "SCHOLARSHIP_EXCEEDS_COST";
        throw err;
      }
    }
  }

  // Snapshot del estado previo (personal + retreat-specific) para la auditoría,
  // ANTES de mutar `participant` con merge.
  const oldAuditSnapshot = {
    ...participant,
    type: currentRp?.type,
    isCancelled: currentRp?.isCancelled,
    tableId: currentRp?.tableId,
    isScholarship: currentRp?.isScholarship,
    paysAtHouse: currentRp?.paysAtHouse,
    scholarshipAmount: currentRp?.scholarshipAmount,
    specialCase: currentRp?.specialCase,
    specialCaseCategory: currentRp?.specialCaseCategory,
    specialCaseNotes: currentRp?.specialCaseNotes,
  };

  // Update personal data on participants table
  personalData.lastUpdatedDate = new Date();
  participantRepository.merge(participant, personalData);
  const updatedParticipant = await participantRepository.save(participant);

  // Update retreat-specific fields on retreat_participants
  if (effectiveRetreatId) {
    const rpUpdates: any = {};
    if (type !== undefined) rpUpdates.type = type;
    if (isCancelled !== undefined) rpUpdates.isCancelled = isCancelled;
    if (tableId !== undefined) rpUpdates.tableId = tableId;
    if (id_on_retreat !== undefined) rpUpdates.idOnRetreat = id_on_retreat;
    if (family_friend_color !== undefined)
      rpUpdates.familyFriendColor = family_friend_color || null;
    if (isScholarship !== undefined)
      rpUpdates.isScholarship = !!isScholarship;
    if (paysAtHouse !== undefined) rpUpdates.paysAtHouse = !!paysAtHouse;
    // Data hygiene: a scholarship participant is exempt from everything, so
    // the pays-at-house commitment is meaningless — enabling the scholarship
    // always clears it. Unconditional on purpose: the client re-sends the
    // whole hydrated DTO, so a stale `paysAtHouse: true` rides along when the
    // user marks the scholarship and the `!== undefined` guard above would
    // keep it (caught by paysAtHouseWritePath.test.ts, D4).
    if (isScholarship === true) {
      rpUpdates.paysAtHouse = false;
    }
    // Caso especial (régimen de salud: el 403 del controller ya filtró a quien
    // no tiene participant:health).
    if (specialCase !== undefined) rpUpdates.specialCase = !!specialCase;
    if (specialCaseCategory !== undefined)
      rpUpdates.specialCaseCategory = specialCaseCategory || null;
    if (specialCaseNotes !== undefined)
      rpUpdates.specialCaseNotes = specialCaseNotes || null;
    // Data hygiene: attending the case (unmarking) clears its reason; the
    // audit diff of this update keeps the trace. Unconditional for the same
    // reason as the scholarship rule above: the re-sent hydrated DTO carries
    // the stale category/notes. Never touches `notes` (the walker's general
    // notes are not part of the case).
    if (specialCase === false) {
      rpUpdates.specialCaseCategory = null;
      rpUpdates.specialCaseNotes = null;
    }
    if (scholarshipAmount !== undefined)
      rpUpdates.scholarshipAmount =
        scholarshipAmount === null || scholarshipAmount === ""
          ? null
          : Number(scholarshipAmount);
    // Data hygiene: turning scholarship off clears the amount so a later
    // re-enable doesn't accidentally inherit a stale value.
    if (isScholarship === false && scholarshipAmount === undefined) {
      rpUpdates.scholarshipAmount = null;
    }
    // Comidas (paz y salvo v2)
    if (mealCount !== undefined) {
      // Validación suave: no superar las comidas del retiro.
      if (effectiveRetreatId) {
        await assertMealCountWithinRetreatMeals(effectiveRetreatId, mealCount);
      }
      rpUpdates.mealCount =
        mealCount === null || mealCount === "" ? null : Number(mealCount);
    }
    if (takesFridayMeal !== undefined)
      rpUpdates.takesFridayMeal =
        takesFridayMeal === null ? null : !!takesFridayMeal;
    // Palancas
    if (palancasCoordinator !== undefined)
      rpUpdates.palancasCoordinator = palancasCoordinator || null;
    if (palancasRequested !== undefined)
      rpUpdates.palancasRequested = palancasRequested;
    // El conteo numérico es la fuente de verdad; el texto heredado se mantiene
    // en espejo para lo que aún lo lee (columna de la lista, exportaciones).
    // Si sólo llega el texto (importaciones, clientes viejos), se deriva el
    // conteo con el criterio único.
    //
    // OJO con el `null`: el formulario reenvía el participante COMPLETO, y el
    // listado hidrata `palancasReceivedCount = null` explícito en toda ficha
    // cuyo conteo no se pudo derivar (las que el backfill dejó en prosa a
    // propósito). Tratar ese `null` como "poner a null" borraba el texto en
    // cualquier guardado que no tuviera nada que ver con palancas — justo la
    // información que el backfill se cuidó de conservar.
    //
    // Regla: sólo un NÚMERO manda. "Sin capturar" no es una orden de borrado.
    const parsedCount =
      palancasReceivedCount !== undefined
        ? parsePalancasCount(palancasReceivedCount)
        : undefined;
    if (parsedCount !== undefined && parsedCount !== null) {
      rpUpdates.palancasReceivedCount = parsedCount;
      rpUpdates.palancasReceived = String(parsedCount);
    } else if (palancasReceived !== undefined) {
      // Sólo llegó el texto (importación, cliente viejo, o edición del campo
      // heredado): se conserva y se deriva el conteo con el criterio único.
      rpUpdates.palancasReceived = palancasReceived || null;
      rpUpdates.palancasReceivedCount = parsePalancasCount(palancasReceived);
    }
    if (palancasNotes !== undefined)
      rpUpdates.palancasNotes = palancasNotes || null;
    // Inviter
    if (invitedBy !== undefined) rpUpdates.invitedBy = invitedBy || null;
    if (isInvitedByEmausMember !== undefined)
      rpUpdates.isInvitedByEmausMember = isInvitedByEmausMember;
    if (inviterHomePhone !== undefined)
      rpUpdates.inviterHomePhone = inviterHomePhone || null;
    if (inviterWorkPhone !== undefined)
      rpUpdates.inviterWorkPhone = inviterWorkPhone || null;
    if (inviterCellPhone !== undefined)
      rpUpdates.inviterCellPhone = inviterCellPhone || null;
    if (inviterEmail !== undefined)
      rpUpdates.inviterEmail = inviterEmail || null;
    // Logistics
    if (pickupLocation !== undefined)
      rpUpdates.pickupLocation = pickupLocation || null;
    if (arrivesOnOwn !== undefined) rpUpdates.arrivesOnOwn = arrivesOnOwn;
    if (requestsSingleRoom !== undefined)
      rpUpdates.requestsSingleRoom = requestsSingleRoom;
    if (notes !== undefined) rpUpdates.notes = notes || null;

    // If being cancelled, clear table assignment
    if (isCancelled === true && !wasCancelled) {
      rpUpdates.tableId = null;

      // Also clear the participant assignment in the RetreatBed table (scoped to this retreat)
      const retreatBedRepository = AppDataSource.getRepository(RetreatBed);
      await retreatBedRepository
        .createQueryBuilder()
        .update(RetreatBed)
        .set({ participantId: null })
        .where("participantId = :id", { id: updatedParticipant.id })
        .andWhere("retreatId = :retreatId", {
          retreatId: effectiveRetreatId,
        })
        .execute();
    }

    // Si pasa a ser angelito (partial_server) se libera de mesa y de cama:
    // su rol es cubrir el Santísimo durante las comidas, así que no debe
    // ocupar plaza de comida ni cama (no duerme en la casa de retiro).
    // Idempotente: aunque ya fuera partial_server, vuelve a limpiar.
    if (type === "partial_server") {
      rpUpdates.tableId = null;

      const retreatBedRepository = AppDataSource.getRepository(RetreatBed);
      await retreatBedRepository
        .createQueryBuilder()
        .update(RetreatBed)
        .set({ participantId: null })
        .where("participantId = :id", { id: updatedParticipant.id })
        .andWhere("retreatId = :retreatId", {
          retreatId: effectiveRetreatId,
        })
        .execute();
    }

    if (Object.keys(rpUpdates).length > 0) {
      try {
        await syncRetreatFields(
          updatedParticipant.id,
          effectiveRetreatId,
          rpUpdates,
        );
      } catch (err) {
        console.error("Error syncing retreat fields:", err);
      }

      // Hito de cartas: si este guardado hizo que el conteo alcance el mínimo
      // del retiro, queda en el hilo de la persona. Best-effort — que falle no
      // debe tumbar el guardado del participante.
      // Va sin autor a propósito: es el sistema notando que se cruzó un umbral,
      // no algo que alguien dijo. En importación masiva se omite (ruido).
      if (rpUpdates.palancasReceivedCount !== undefined && !isImporting) {
        try {
          await crmService.recordPalancaMilestoneIfCrossed({
            participantId: updatedParticipant.id,
            retreatId: effectiveRetreatId,
            previousCount: currentRp?.palancasReceivedCount ?? null,
            newCount: rpUpdates.palancasReceivedCount,
          });
        } catch (err) {
          console.error("Error recording palanca milestone:", err);
        }
      }
    }

    // Retiros de parejas: la promoción desde (o el regreso a) la lista de espera
    // se espeja al cónyuge en el mismo update — la pareja entra o espera JUNTA.
    // Los cambios de rol que no tocan 'waiting' (p. ej. walker→server) son un
    // override deliberado del admin y NO se espejan.
    if (
      type !== undefined &&
      type !== currentRp?.type &&
      (type === "waiting" || currentRp?.type === "waiting") &&
      currentRp?.spouseParticipantId
    ) {
      try {
        const spouseRp = await AppDataSource.getRepository(
          RetreatParticipant,
        ).findOne({
          where: {
            participantId: currentRp.spouseParticipantId,
            retreatId: effectiveRetreatId,
            isCancelled: false,
          },
        });
        const shouldMirror =
          spouseRp &&
          (type === "waiting"
            ? spouseRp.type !== "waiting"
            : spouseRp.type === "waiting");
        if (shouldMirror) {
          await syncRetreatFields(
            currentRp.spouseParticipantId,
            effectiveRetreatId,
            { type },
          );
          console.warn(
            `↔️ Mirrored type '${type}' to spouse ${currentRp.spouseParticipantId} (couple atomic waiting)`,
          );
        }
      } catch (err) {
        console.error("Error mirroring type change to spouse:", err);
      }
    }

    // Set virtual fields on returned object
    updatedParticipant.type = type !== undefined ? type : currentRp?.type;
    updatedParticipant.isCancelled =
      isCancelled !== undefined ? isCancelled : currentRp?.isCancelled;
    updatedParticipant.tableId =
      rpUpdates.tableId !== undefined
        ? rpUpdates.tableId
        : tableId !== undefined
          ? tableId
          : currentRp?.tableId;
    updatedParticipant.id_on_retreat =
      id_on_retreat !== undefined
        ? id_on_retreat
        : (currentRp?.idOnRetreat ?? undefined);
    updatedParticipant.family_friend_color =
      family_friend_color !== undefined
        ? (family_friend_color ?? undefined)
        : (currentRp?.familyFriendColor ?? undefined);
    updatedParticipant.isScholarship =
      isScholarship !== undefined
        ? !!isScholarship
        : (currentRp?.isScholarship ?? false);
    updatedParticipant.paysAtHouse =
      rpUpdates.paysAtHouse !== undefined
        ? rpUpdates.paysAtHouse
        : paysAtHouse !== undefined
          ? !!paysAtHouse
          : (currentRp?.paysAtHouse ?? false);
    updatedParticipant.specialCase =
      rpUpdates.specialCase !== undefined
        ? rpUpdates.specialCase
        : (currentRp?.specialCase ?? false);
    updatedParticipant.specialCaseCategory =
      rpUpdates.specialCaseCategory !== undefined
        ? rpUpdates.specialCaseCategory
        : (currentRp?.specialCaseCategory ?? null);
    updatedParticipant.specialCaseNotes =
      rpUpdates.specialCaseNotes !== undefined
        ? rpUpdates.specialCaseNotes
        : (currentRp?.specialCaseNotes ?? null);
    updatedParticipant.scholarshipAmount =
      scholarshipAmount !== undefined
        ? scholarshipAmount === null || scholarshipAmount === ""
          ? null
          : Number(scholarshipAmount)
        : (currentRp?.scholarshipAmount ?? null);
    // Set virtual fields for palancas/inviter/logistics
    updatedParticipant.palancasCoordinator =
      palancasCoordinator !== undefined
        ? palancasCoordinator || null
        : (currentRp?.palancasCoordinator ?? null);
    updatedParticipant.palancasRequested =
      palancasRequested !== undefined
        ? palancasRequested
        : (currentRp?.palancasRequested ?? null);
    updatedParticipant.palancasReceived =
      palancasReceived !== undefined
        ? palancasReceived || null
        : (currentRp?.palancasReceived ?? null);
    updatedParticipant.palancasNotes =
      palancasNotes !== undefined
        ? palancasNotes || null
        : (currentRp?.palancasNotes ?? null);
    updatedParticipant.invitedBy =
      invitedBy !== undefined
        ? invitedBy || null
        : (currentRp?.invitedBy ?? null);
    updatedParticipant.isInvitedByEmausMember =
      isInvitedByEmausMember !== undefined
        ? isInvitedByEmausMember
        : (currentRp?.isInvitedByEmausMember ?? null);
    updatedParticipant.inviterHomePhone =
      inviterHomePhone !== undefined
        ? inviterHomePhone || null
        : (currentRp?.inviterHomePhone ?? null);
    updatedParticipant.inviterWorkPhone =
      inviterWorkPhone !== undefined
        ? inviterWorkPhone || null
        : (currentRp?.inviterWorkPhone ?? null);
    updatedParticipant.inviterCellPhone =
      inviterCellPhone !== undefined
        ? inviterCellPhone || null
        : (currentRp?.inviterCellPhone ?? null);
    updatedParticipant.inviterEmail =
      inviterEmail !== undefined
        ? inviterEmail || null
        : (currentRp?.inviterEmail ?? null);
    updatedParticipant.pickupLocation =
      pickupLocation !== undefined
        ? pickupLocation || null
        : (currentRp?.pickupLocation ?? null);
    updatedParticipant.arrivesOnOwn =
      arrivesOnOwn !== undefined
        ? arrivesOnOwn
        : (currentRp?.arrivesOnOwn ?? null);
    updatedParticipant.requestsSingleRoom =
      requestsSingleRoom !== undefined
        ? requestsSingleRoom
        : (currentRp?.requestsSingleRoom ?? null);
    updatedParticipant.notes =
      notes !== undefined
        ? notes || null
        : (currentRp?.notes ?? null);
  }

  // Actualizar tallas de playera (participant_shirt_size) si se envían
  if (Array.isArray(shirtSizes) && effectiveRetreatId) {
    const shirtRepo = AppDataSource.getRepository(ParticipantShirtSize);
    const typeRepo = AppDataSource.getRepository(RetreatShirtType);
    const validSizes = (shirtSizes as { shirtTypeId: string; size: string }[]).filter(
      (s) => s && s.shirtTypeId && s.size && s.size !== 'null',
    );
    // Validar que los tipos pertenezcan al retiro
    for (const s of validSizes) {
      const type = await typeRepo.findOne({ where: { id: s.shirtTypeId } });
      if (!type || type.retreatId !== effectiveRetreatId) continue;
    }
    // Eliminar entradas anteriores del retiro
    await AppDataSource.query(
      `DELETE FROM participant_shirt_size WHERE participantId = ?
       AND shirtTypeId IN (SELECT id FROM retreat_shirt_type WHERE retreatId = ?)`,
      [updatedParticipant.id, effectiveRetreatId],
    );
    if (validSizes.length > 0) {
      const rows = validSizes.map((s) =>
        shirtRepo.create({ participantId: updatedParticipant.id, shirtTypeId: s.shirtTypeId, size: s.size }),
      );
      await shirtRepo.save(rows);
    }
    // Recalcular requiredQuantity en inventario
    await AppDataSource.query(
      `UPDATE retreat_inventory
       SET requiredQuantity = (
         SELECT COUNT(*) FROM participant_shirt_size pss
         INNER JOIN retreat_participants rp ON rp.participantId = pss.participantId
           AND rp.retreatId = retreat_inventory.retreatId AND rp.isCancelled = 0
         WHERE pss.shirtTypeId = retreat_inventory.retreatShirtTypeId
           AND pss.size = retreat_inventory.shirtSize
       ), updatedAt = datetime('now')
       WHERE retreatId = ? AND retreatShirtTypeId IS NOT NULL`,
      [effectiveRetreatId],
    );
  }

  // Durante una importación masiva NO se audita fila a fila: se audita un
  // resumen aparte (ver importParticipants), igual que hace createParticipant
  // con `if (!isImporting …)`.
  //
  // Aquí no es sólo ruido, es pérdida de datos: este `void` deja un save en
  // vuelo sobre la conexión compartida, y la fila siguiente abre su
  // AppDataSource.transaction dentro de createParticipant y choca con
  // "cannot start a transaction within a transaction". Esa fila se pierde y
  // sólo queda como skippedCount. Es una carrera, así que no siempre ocurre.
  // Detalle en el skill troubleshooting §25.3.
  if (!isImporting) {
    void domainAuditService.logUpdate(
      "participant",
      id,
      oldAuditSnapshot,
      updatedParticipant,
      {
        retreatId: effectiveRetreatId,
        fields: PARTICIPANT_AUDIT_FIELDS,
      },
    );
  }

  return updatedParticipant;
};

export const deleteParticipant = async (
  id: string,
  skipRebalance: boolean = false,
): Promise<void> => {
  const participant = await participantRepository.findOneBy({ id });
  if (participant && participant.retreatId) {
    void domainAuditService.logDelete("participant", id, participant, {
      retreatId: participant.retreatId,
      fields: PARTICIPANT_AUDIT_FIELDS,
      metadata: { softDelete: true },
    });

    // Mark as cancelled in retreat_participants (ground truth)
    try {
      await syncRetreatFields(participant.id, participant.retreatId, {
        isCancelled: true,
        tableId: null,
      });
    } catch (err) {
      console.error("Error syncing delete to retreat_participants:", err);
    }

    // Clear bed assignment
    try {
      const retreatBedRepository = AppDataSource.getRepository(RetreatBed);
      await retreatBedRepository
        .createQueryBuilder()
        .update(RetreatBed)
        .set({ participantId: null })
        .where("participantId = :id", { id: participant.id })
        .andWhere("retreatId = :retreatId", {
          retreatId: participant.retreatId,
        })
        .execute();
    } catch (err) {
      console.error("Error clearing bed assignment on delete:", err);
    }
  }
};

const mapToEnglishKeys = (participant: any): Partial<CreateParticipant> => {
  // Excel cells may be numbers, dates, or strings - safely coerce to trimmed string
  const str = (val: any): string | undefined =>
    val != null ? String(val).trim() : undefined;
  // Free-text columns whose cell can carry the spreadsheet's "no data" marker
  // ("NA"/"N/A"/".") instead of a value — seen in prod: nicknames like "." and
  // 19 emergency-contact names holding a literal "NA" that later rendered in
  // messages as "Hola NA". Treating the marker as `undefined` keeps the update
  // branch from clobbering a real value someone captured manually on re-import.
  const strData = (val: any): string | undefined => {
    const s = str(val);
    return usableName(s) || undefined;
  };
  // For fields captured in emaus.cc that external exports don't carry (the
  // parish one has no palancas, scholarship, single-room or meals column): a
  // missing or blank cell is "no data", not "No"/"none". As explicit `false`
  // or `null`, every re-import reset them on walkers already enrolled — the
  // update branch only skips undefined.
  const optionalYesNo = (val: any): boolean | undefined => {
    const s = str(val);
    return s ? s === "S" : undefined;
  };
  // Same contract for numeric cells: present but unparsable is still `null`
  // (the cell is there, it just carries garbage), only missing/blank is "no
  // data".
  const optionalNumber = (val: any): number | null | undefined => {
    const s = str(val);
    return s ? Number(s) || null : undefined;
  };

  const userType = str(participant.tipousuario);
  let mappedType: string;

  if (userType === "3") {
    mappedType = "walker";
  } else if (userType === "4") {
    mappedType = "waiting";
  } else if (userType === "5") {
    mappedType = "partial_server";
  } else {
    mappedType = "server"; // Default for '0', '1', '2', or any other value
  }

  return {
    id_on_retreat:
      participant.id != null
        ? parseInt(String(participant.id).trim(), 10) || undefined
        : undefined,
    type: mappedType,
    firstName: str(participant.nombre) || "",
    lastName: str(participant.apellidos),
    nickname: strData(participant.apodo),
    birthDate: new Date(
      Number(participant.anio) || 0,
      (Number(participant.mes) || 1) - 1,
      Number(participant.dia) || 1,
    ),
    maritalStatus: str(participant.estadocivil),
    street: str(participant.dircalle),
    houseNumber: str(participant.dirnumero),
    postalCode: str(participant.dircp),
    neighborhood: str(participant.dircolonia),
    city: str(participant.dirmunicipio),
    state: str(participant.direstado),
    country: str(participant.dirpais),
    parish: str(participant.parroquia),
    homePhone: str(participant.telcasa),
    workPhone: str(participant.teltrabajo),
    cellPhone: str(participant.telcelular),
    email: str(participant.email) || "",
    occupation: strData(participant.ocupacion),
    snores: str(participant.ronca) === "S",
    hasMedication: str(participant.medicinaespecial) === "S",
    medicationDetails: str(participant.medicinacual),
    medicationSchedule: str(participant.medicinahora),
    hasDietaryRestrictions: str(participant.alimentosrestringidos) === "S",
    dietaryRestrictionsDetails: str(participant.alimentoscual),
    sacraments: ["baptism", "communion", "confirmation", "marriage"].filter(
      (s) => str(participant[`sacramento${s}`]) === "S",
    ) as any,
    emergencyContact1Name: strData(participant.emerg1nombre),
    emergencyContact1Relation: strData(participant.emerg1relacion),
    emergencyContact1HomePhone: str(participant.emerg1telcasa),
    emergencyContact1WorkPhone: str(participant.emerg1teltrabajo),
    emergencyContact1CellPhone: str(participant.emerg1telcelular),
    emergencyContact1Email: str(participant.emerg1email),
    emergencyContact2Name: strData(participant.emerg2nombre),
    emergencyContact2Relation: strData(participant.emerg2relacion),
    emergencyContact2HomePhone: str(participant.emerg2telcasa),
    emergencyContact2WorkPhone: str(participant.emerg2teltrabajo),
    emergencyContact2CellPhone: str(participant.emerg2telcelular),
    emergencyContact2Email: str(participant.emerg2email),
    tshirtSize: (() => {
      // Sizes are configured per retreat (S/M/G/X/2 in MX, S/M/L/XL/XXL in CO, etc).
      // Trust whatever the legacy import provides; trim and uppercase for normalization.
      const size = str(participant.camiseta)?.toUpperCase();
      return size && size.length > 0 ? size : null;
    })(),
    invitedBy: str(participant.invitadopor),
    isInvitedByEmausMember:
      str(participant.invitadaporemaus) === "S" ? true : undefined,
    inviterHomePhone: str(participant.invtelcasa),
    inviterWorkPhone: str(participant.invteltrabajo),
    inviterCellPhone: str(participant.invtelcelular),
    inviterEmail: str(participant.invemail),
    pickupLocation: str(participant.puntoencuentro),
    isScholarship: optionalYesNo(participant.becado),
    // Comidas (paz y salvo v2): nº de comidas del angelito y comida del viernes
    // del servidor. Opcionales en el Excel; si no vienen, quedan sin dato para
    // que un re-import no borre lo capturado en emaus.cc.
    mealCount: optionalNumber(participant.numerocomidas),
    takesFridayMeal: optionalYesNo(participant.comidaviernes),
    palancasCoordinator: str(participant.palancasencargado),
    palancasRequested: optionalYesNo(participant.palancaspedidas),
    palancasReceived: str(participant.palancas),
    palancasNotes: str(participant.notaspalancas),
    requestsSingleRoom: optionalYesNo(participant.habitacionindividual),
    isCancelled: str(participant.cancelado) === "S",
    notes: str(participant.notas),
  };
};

// Helper function to extract Excel-specific fields for table and bed assignments
const extractExcelAssignments = (
  participant: any,
): {
  tableName?: string;
  roomNumber?: string;
  tipousuario?: string;
  leadershipRole?: "lider" | "colider1" | "colider2" | null;
} => {
  const tipousuario = participant.tipousuario?.toString().trim();
  let leadershipRole: "lider" | "colider1" | "colider2" | null = null;

  // Determine leadership role based on tipousuario
  if (tipousuario === "1") {
    leadershipRole = "lider"; // Primero de Mesa
  } else if (tipousuario === "2") {
    leadershipRole = "colider1"; // Segundo de Mesa (will be assigned to colider1 or colider2 based on availability)
  }
  // tipousuario = '0' (Servidor sin mesa) and others get no leadership role

  return {
    tableName: participant.mesa?.toString().trim(),
    roomNumber: participant.habitacion?.toString().trim(),
    tipousuario,
    leadershipRole,
  };
};

// Helper function to find available colider slot in a table
const findAvailableColiderSlot = async (
  tableId: string,
  assignedLeadershipIds?: Set<string>,
): Promise<"colider1" | "colider2" | null> => {
  try {
    const table = await tableMesaRepository.findOne({
      where: { id: tableId },
      select: ["colider1Id", "colider2Id", "name"],
    });

    if (!table) {
      console.warn(
        `⚠️ Table with ID "${tableId}" not found when checking for colider slots`,
      );
      return null;
    }

    console.warn(
      `🔍 Checking colider slots in table "${table.name}" (ID: ${tableId}): colider1Id=${table.colider1Id}, colider2Id=${table.colider2Id}`,
    );

    // Check for available slots in order: colider1 first, then colider2
    if (!table.colider1Id) {
      return "colider1";
    }
    if (!table.colider2Id) {
      return "colider2";
    }

    // Additional check: if we have a tracking set, verify the same person isn't assigned to both slots
    if (assignedLeadershipIds && table.colider1Id && table.colider2Id) {
      if (table.colider1Id === table.colider2Id) {
        console.warn(
          `⚠️ Same participant assigned to both colider1 and colider2 in table "${table.name}": ${table.colider1Id}`,
        );
        console.warn(
          `🔧 Rejecting table "${table.name}" due to duplicate assignment - both slots have same participant`,
        );
        return null; // Reject this table entirely as it has duplicate assignments
      }
    }

    console.warn(
      `⚠️ No available colider slots in table "${table.name}" - both colider1 and colider2 are occupied`,
    );
    return null; // No available slots
  } catch (error) {
    console.error(
      `Error finding available colider slot in table "${tableId}":`,
      error,
    );
    return null;
  }
};

// New function to create multiple tables in a single transaction
const createTablesInBatch = async (
  retreatId: string,
  tableNames: string[],
): Promise<number> => {
  let tablesActuallyCreated = 0;
  try {
    await AppDataSource.transaction(async (transactionalEntityManager) => {
      const transactionalTableRepository =
        transactionalEntityManager.getRepository(TableMesa);

      for (const tableName of tableNames) {
        // Check if table already exists
        const existingTable = await transactionalTableRepository.findOne({
          where: { name: tableName, retreatId },
          select: ["id", "name"],
        });

        if (!existingTable) {
          const newTable = transactionalTableRepository.create({
            name: tableName,
            retreatId,
          });
          await transactionalTableRepository.save(newTable);
          tablesActuallyCreated++;
        }
      }
    });
    return tablesActuallyCreated;
  } catch (error: any) {
    console.error(`[Import] Batch table creation failed: ${error.message}`);
    throw error;
  }
};

// Helper function to check if participant is already a leader in any table
const checkExistingLeadership = async (
  participantId: string,
  retreatId?: string,
): Promise<{
  isLeader: boolean;
  role?: "lider" | "colider1" | "colider2";
  tableName?: string;
  tableId?: string;
}> => {
  try {
    // Check all three leadership roles (scoped to retreat if provided)
    const leaderWhere: any = { liderId: participantId };
    if (retreatId) leaderWhere.retreatId = retreatId;

    const leaderTable = await tableMesaRepository.findOne({
      where: leaderWhere,
      select: ["id", "name"],
      relations: ["lider"],
    });

    if (leaderTable) {
      return {
        isLeader: true,
        role: "lider",
        tableName: leaderTable.name,
        tableId: leaderTable.id,
      };
    }

    const coliderWhere1: any = { colider1Id: participantId };
    if (retreatId) coliderWhere1.retreatId = retreatId;

    const colider1Table = await tableMesaRepository.findOne({
      where: coliderWhere1,
      select: ["id", "name"],
    });

    if (colider1Table) {
      return {
        isLeader: true,
        role: "colider1",
        tableName: colider1Table.name,
        tableId: colider1Table.id,
      };
    }

    const coliderWhere2: any = { colider2Id: participantId };
    if (retreatId) coliderWhere2.retreatId = retreatId;

    const colider2Table = await tableMesaRepository.findOne({
      where: coliderWhere2,
      select: ["id", "name"],
    });

    if (colider2Table) {
      return {
        isLeader: true,
        role: "colider2",
        tableName: colider2Table.name,
        tableId: colider2Table.id,
      };
    }

    return { isLeader: false };
  } catch (error) {
    console.error(
      `Error checking existing leadership for participant ${participantId}:`,
      error,
    );
    return { isLeader: false };
  }
};

// Helper function to get the next bed number in a room
const getNextBedNumber = async (
  retreatId: string,
  roomNumber: string,
): Promise<string> => {
  try {
    const retreatBedRepository = AppDataSource.getRepository(RetreatBed);

    // Find existing beds in this room for this retreat
    const existingBeds = await retreatBedRepository.find({
      where: {
        retreatId,
        roomNumber: roomNumber.toString(),
      },
      select: ["bedNumber"],
      order: { bedNumber: "ASC" },
    });

    if (existingBeds.length === 0) {
      return "1"; // First bed in the room
    }

    // Extract numeric values from bed numbers and find the highest
    const bedNumbers = existingBeds.map((bed) => {
      const num = parseInt(bed.bedNumber);
      return isNaN(num) ? 0 : num;
    });

    const maxBedNumber = Math.max(...bedNumbers);
    return String(maxBedNumber + 1);
  } catch (error) {
    console.error(
      `Error getting next bed number for room "${roomNumber}":`,
      error,
    );
    return "1"; // Default to first bed if there's an error
  }
};

// Helper function to create a new RetreatBed for a room
const createRetreatBedForRoom = async (
  retreatId: string,
  roomNumber: string,
  participantType: "walker" | "server",
): Promise<{ bedId: string; wasCreated: boolean } | undefined> => {
  try {
    const retreatBedRepository = AppDataSource.getRepository(RetreatBed);

    // Get the next bed number for this room
    const bedNumber = await getNextBedNumber(retreatId, roomNumber);

    console.warn(
      `🔍 Checking if bed ${bedNumber} already exists in room "${roomNumber}" for ${participantType}`,
    );

    // Check if a bed with this room number and bed number already exists
    const existingBed = await retreatBedRepository.findOne({
      where: {
        retreatId,
        roomNumber: roomNumber.toString(),
        bedNumber,
      },
      select: ["id", "participantId", "defaultUsage"],
    });

    if (existingBed) {
      console.warn(
        `📋 Bed ${bedNumber} already exists in room "${roomNumber}" (ID: ${existingBed.id})`,
      );
      console.warn(
        `   - Current participant assignment: ${existingBed.participantId || "unassigned"}`,
      );

      // If the bed is unassigned or matches the required usage, return it
      if (
        !existingBed.participantId &&
        existingBed.defaultUsage ===
          (participantType === "walker"
            ? BedUsage.CAMINANTE
            : BedUsage.SERVIDOR)
      ) {
        console.warn(
          `✅ Using existing unassigned bed ${bedNumber} in room "${roomNumber}" for ${participantType}`,
        );
        return { bedId: existingBed.id, wasCreated: false };
      } else if (existingBed.participantId) {
        console.warn(
          `⚠️ Bed ${bedNumber} in room "${roomNumber}" is already assigned to participant ${existingBed.participantId}`,
        );
        // Try to find the next available bed number
        const nextBedNumber = (parseInt(bedNumber) + 1).toString();

        // Check if next bed number exists
        const nextExistingBed = await retreatBedRepository.findOne({
          where: {
            retreatId,
            roomNumber: roomNumber.toString(),
            bedNumber: nextBedNumber,
          },
          select: ["id", "participantId"],
        });

        if (!nextExistingBed) {
          const newBedId = await createNewBed(
            retreatBedRepository,
            retreatId,
            roomNumber,
            nextBedNumber,
            participantType,
          );
          return newBedId ? { bedId: newBedId, wasCreated: true } : undefined;
        } else {
          console.warn(
            `⚠️ Next bed ${nextBedNumber} also exists, cannot create bed in room "${roomNumber}"`,
          );
          return undefined;
        }
      } else {
        console.warn(
          `⚠️ Existing bed ${bedNumber} has different usage (${existingBed.defaultUsage}) than required (${participantType === "walker" ? BedUsage.CAMINANTE : BedUsage.SERVIDOR})`,
        );
        return undefined;
      }
    }

    // If no existing bed found, create a new one
    const newBedId = await createNewBed(
      retreatBedRepository,
      retreatId,
      roomNumber,
      bedNumber,
      participantType,
    );
    return newBedId ? { bedId: newBedId, wasCreated: true } : undefined;
  } catch (error: any) {
    console.error(
      `❌ Failed to create RetreatBed for room "${roomNumber}":`,
      error.message,
    );
    return undefined;
  }
};

// Helper function to actually create a new bed
const createNewBed = async (
  retreatBedRepository: any,
  retreatId: string,
  roomNumber: string,
  bedNumber: string,
  participantType: "walker" | "server",
): Promise<string> => {
  try {
    // Determine bed usage based on participant type
    const bedUsage =
      participantType === "walker" ? BedUsage.CAMINANTE : BedUsage.SERVIDOR;

    // Create new RetreatBed with sensible defaults
    const newBed = retreatBedRepository.create({
      roomNumber: roomNumber.toString(),
      bedNumber,
      floor: 1, // Default to ground floor
      type: BedType.NORMAL, // Use enum value
      defaultUsage: bedUsage,
      retreatId,
    });

    const savedBed = await retreatBedRepository.save(newBed);
    const savedBedArray = Array.isArray(savedBed) ? savedBed : [savedBed];
    console.warn(
      `🛏️ Created new RetreatBed ${savedBedArray[0].id} in room "${roomNumber}" (bed ${bedNumber}) for ${participantType}`,
    );

    return savedBedArray[0].id;
  } catch (error: any) {
    console.error(`❌ Failed to create new RetreatBed:`, error.message);
    throw error; // Re-throw to indicate failure
  }
};

// Helper function to find available bed by room number during import
const findAvailableBedByRoom = async (
  retreatId: string,
  roomNumber: string,
  participantType: "walker" | "server",
  assignedBedIds?: Set<string>,
): Promise<{ bedId: string; wasCreated: boolean } | undefined> => {
  if (!roomNumber) return undefined;

  try {
    const retreatBedRepository = AppDataSource.getRepository(RetreatBed);

    // Determine bed usage based on participant type
    const bedUsage =
      participantType === "walker" ? BedUsage.CAMINANTE : BedUsage.SERVIDOR;

    // Find first available bed in the specified room
    let whereCondition: any = {
      retreatId,
      roomNumber: roomNumber.toString(), // Convert to string to handle numeric Excel values
      participantId: IsNull(), // Must be unassigned
      defaultUsage: bedUsage, // Must match participant type
    };

    // If we have a tracking set of assigned bed IDs, exclude those beds
    if (assignedBedIds && assignedBedIds.size > 0) {
      whereCondition.id = Not(In(Array.from(assignedBedIds)));
    }

    const availableBed = await retreatBedRepository.findOne({
      where: whereCondition,
      select: ["id"],
      order: {
        bedNumber: "ASC", // Get the first bed in the room
      },
    });

    // If bed found, return its ID
    if (availableBed) {
      return { bedId: availableBed.id, wasCreated: false };
    }

    // No available bed found, try to create one
    console.warn(
      `🔍 No available bed found in room "${roomNumber}" for ${participantType}. Attempting to create new bed...`,
    );
    const bedResult = await createRetreatBedForRoom(
      retreatId,
      roomNumber,
      participantType,
    );

    if (bedResult) {
      if (bedResult.wasCreated) {
        console.warn(
          `✅ Created and assigned new bed in room "${roomNumber}" for ${participantType}`,
        );
      }
      return bedResult;
    } else {
      console.warn(
        `⚠️ Failed to create or find bed in room "${roomNumber}" for ${participantType}`,
      );
      return undefined;
    }
  } catch (error) {
    console.error(
      `Error finding available bed in room "${roomNumber}":`,
      error,
    );
    return undefined;
  }
};

// Helper function to create payment record during import
const createPaymentFromImport = async (
  participantId: string,
  retreatId: string,
  participantRawData: any,
  user: any,
): Promise<{ paymentCreated: boolean }> => {
  const paymentAmount = participantRawData.montopago?.trim();
  const paymentDate = participantRawData.fechapago?.trim();

  if (!paymentAmount || !paymentDate) {
    // No payment data in import, skip payment creation
    return { paymentCreated: false };
  }

  try {
    // Validate user is provided
    if (!user || !user.id) {
      console.error(
        "❌ No user provided for import - cannot create payment records",
      );
      return { paymentCreated: false };
    }

    const amount = parseFloat(paymentAmount);
    if (isNaN(amount) || amount <= 0) {
      return { paymentCreated: false }; // Skip invalid amounts
    }

    // Check if payment already exists for this participant in this retreat
    const existingPayments = await paymentRepository.find({
      where: { participantId, retreatId },
      relations: ["recordedByUser"],
    });

    const totalExistingPayments = existingPayments.reduce(
      (sum, payment) => sum + Number(payment.amount),
      0,
    );
    let paymentCreated = false;

    // Handle payment scenarios based on existing payments
    if (existingPayments.length === 0) {
      // No existing payments - create new payment
      const payment = paymentRepository.create({
        participantId,
        retreatId,
        amount,
        paymentDate: new Date(paymentDate),
        paymentMethod: "other", // Default for imports
        referenceNumber: "IMPORT",
        notes: "Imported from Excel/CSV file",
        recordedBy: user.id,
      });

      await paymentRepository.save(payment);
      paymentCreated = true;
    } else if (totalExistingPayments < amount) {
      // Existing payments sum less than imported amount - create adjustment payment
      const adjustmentAmount = amount - totalExistingPayments;
      const payment = paymentRepository.create({
        participantId,
        retreatId,
        amount: adjustmentAmount,
        paymentDate: new Date(paymentDate),
        paymentMethod: "other",
        referenceNumber: "IMPORT_ADJUSTMENT",
        notes: `Import adjustment - bringing total to $${amount} (existing: $${totalExistingPayments})`,
        recordedBy: user.id,
      });

      await paymentRepository.save(payment);
      console.warn(
        `✅ Created adjustment payment for participant ${participantId}: +$${adjustmentAmount} (total: $${amount})`,
      );
      paymentCreated = true;
    } else if (totalExistingPayments > amount) {
      // Existing payments sum exceeds imported amount - create refund/adjustment
      const refundAmount = totalExistingPayments - amount;
      const payment = paymentRepository.create({
        participantId,
        retreatId,
        amount: -Math.abs(refundAmount), // Negative amount for refund
        paymentDate: new Date(paymentDate),
        paymentMethod: "other",
        referenceNumber: "IMPORT_REFUND",
        notes: `Import adjustment - bringing total to $${amount} (excess: $${totalExistingPayments})`,
        recordedBy: user.id,
      });

      await paymentRepository.save(payment);
      console.warn(
        `⚠️ Created refund adjustment for participant ${participantId}: -$${Math.abs(refundAmount)} (total: $${amount})`,
      );
      paymentCreated = true;
    } else {
      // Total matches exactly - no action needed
      console.warn(
        `ℹ️ Payment amounts match for participant ${participantId}: $${amount} (no adjustment needed)`,
      );
    }

    return { paymentCreated };
  } catch (error: any) {
    console.error(
      `❌ Failed to create payment adjustment for participant ${participantId}: ${error.message}`,
    );
    // Don't throw error - continue with participant creation even if payment fails
    return { paymentCreated: false };
  }
};

export const convertWalkerToServer = async (
  participantId: string,
): Promise<Participant> => {
  const participant = await participantRepository.findOne({
    where: { id: participantId },
    relations: ["retreat"],
  });

  if (!participant) {
    throw new Error("Participant not found");
  }

  // Load current type from retreat_participants
  if (participant.retreatId) {
    const rpRepo = AppDataSource.getRepository(RetreatParticipant);
    const rp = await rpRepo.findOne({
      where: { participantId, retreatId: participant.retreatId },
    });
    if (rp) participant.type = rp.type as any;
  }

  if (participant.type === "server") {
    throw new Error("Participant is already a server");
  }

  // Update type to server in retreat_participants (ground truth)
  if (participant.retreatId) {
    try {
      await syncRetreatFields(participant.id, participant.retreatId, {
        type: "server",
      });
    } catch (err) {
      console.error("Error syncing type change to retreat_participants:", err);
    }
  }

  participant.type = "server";
  participant.lastUpdatedDate = new Date();
  const updated = await participantRepository.save(participant);
  updated.type = "server"; // Virtual field for response

  // Create activity if user is linked
  if (participant.userId) {
    const { UserActivity } = await import("../entities/userActivity.entity");
    const activityRepository = AppDataSource.getRepository(UserActivity);
    await activityRepository.save({
      userId: participant.userId,
      activityType: "became_server",
      description: "Se convirtió en servidor",
      metadata: { participantId, retreatId: participant.retreatId },
    });
  }

  return updated;
};

export const linkUserToParticipant = async (
  participantId: string,
  userId: string,
): Promise<Participant> => {
  const participant = await participantRepository.findOne({
    where: { id: participantId },
  });

  if (!participant) {
    throw new Error("Participant not found");
  }

  // Overlay virtual `type` from retreat_participants (source of truth).
  // `participant.type` is NOT a DB column on Participant, so `findOne`
  // returns it as undefined and the ternaries below would default to 'server'.
  if (participant.retreatId) {
    const rpRepo = AppDataSource.getRepository(RetreatParticipant);
    const rp = await rpRepo.findOne({
      where: {
        participantId: participant.id,
        retreatId: participant.retreatId,
      },
      select: ["type"],
    });
    if (rp?.type) {
      participant.type = rp.type as Participant["type"];
    }
  }

  const { User } = await import("../entities/user.entity");
  const userRepository = AppDataSource.getRepository(User);
  const user = await userRepository.findOne({
    where: { id: userId },
  });

  if (!user) {
    throw new Error("User not found");
  }

  // Update both sides
  participant.userId = userId;
  user.participantId = participantId;

  await participantRepository.save(participant);
  await userRepository.save(user);

  // Create participant history entry
  if (participant.retreatId) {
    try {
      const historyData: CreateHistoryData = {
        userId,
        participantId,
        retreatId: participant.retreatId,
        roleInRetreat:
          participant.type === "walker"
            ? "walker"
            : participant.type === "server" ||
                participant.type === "partial_server"
              ? "server"
              : "server",
        isPrimaryRetreat: false,
      };

      await createHistoryEntry(historyData);

      // Auto-set primary retreat for this user
      await autoSetPrimaryRetreat(userId);

      console.warn(
        `✅ Created participant history for user ${userId} when linking to participant ${participantId}`,
      );
    } catch (historyError) {
      // Log error but don't fail linking
      console.error(
        "Error creating participant history during link:",
        historyError,
      );
    }
  }

  // Create activity if the participant is a server
  if (participant.type === "server") {
    const { UserActivity } = await import("../entities/userActivity.entity");
    const activityRepository = AppDataSource.getRepository(UserActivity);
    await activityRepository.save({
      userId,
      activityType: "became_server",
      description: "Se vinculó como servidor",
      metadata: { participantId, retreatId: participant.retreatId },
    });
  }

  return participant;
};

export const unlinkUserFromParticipant = async (
  participantId: string,
): Promise<void> => {
  const participant = await participantRepository.findOne({
    where: { id: participantId },
  });

  if (!participant) {
    throw new Error("Participant not found");
  }

  if (!participant.userId) {
    throw new Error("Participant not linked to any user");
  }

  const { User } = await import("../entities/user.entity");
  const userRepository = AppDataSource.getRepository(User);
  const user = await userRepository.findOne({
    where: { id: participant.userId },
  });

  if (user) {
    user.participantId = null;
    await userRepository.save(user);
  }

  participant.userId = null;
  await participantRepository.save(participant);
};

export const autoAssignBedsForRetreat = async (
  retreatId: string,
): Promise<{ assigned: number; skipped: number }> => {
  const retreatBedRepository = AppDataSource.getRepository(RetreatBed);

  // Get all participants that are eligible for bed assignment and don't already have one
  const assignedParticipantIds = await retreatBedRepository
    .createQueryBuilder("bed")
    .select("bed.participantId")
    .where("bed.retreatId = :retreatId", { retreatId })
    .andWhere("bed.participantId IS NOT NULL")
    .getRawMany()
    .then((rows: any[]) => rows.map((r) => r.bed_participantId as string));

  // Query participants through retreat_participants for retreat-specific fields
  const rpRepo = AppDataSource.getRepository(RetreatParticipant);
  const rpRows = await rpRepo.find({
    where: { retreatId, isCancelled: false },
    relations: ["participant"],
  });

  const participants = rpRows
    .filter((rp) => rp.participant)
    .map((rp) => {
      const p = rp.participant!;
      p.type = rp.type as any;
      p.isCancelled = rp.isCancelled;
      p.tableId = rp.tableId;
      p.id_on_retreat = rp.idOnRetreat ?? undefined;
      p.family_friend_color = rp.familyFriendColor ?? undefined;
      p.spouseParticipantId = rp.spouseParticipantId ?? null;
      return p;
    });

  let eligible = participants.filter(
    (p) =>
      p.type !== "waiting" &&
      p.type !== "partial_server" &&
      p.birthDate &&
      !assignedParticipantIds.includes(p.id),
  );

  // Configuración de retiros de parejas: juntos en habitación (parejas primero,
  // como unidad) o dormitorios separados por género (filtro duro).
  const retreat = await AppDataSource.getRepository(Retreat).findOne({
    where: { id: retreatId },
    select: ["id", "retreat_type", "couplesShareRoom"],
  });
  const isCouplesRetreat = retreat?.retreat_type === "couples";
  const couplesShareRoom = isCouplesRetreat && retreat?.couplesShareRoom !== false;
  const genderMap =
    isCouplesRetreat && !couplesShareRoom
      ? await buildRoomGenderStatusMap(retreatBedRepository, retreatId)
      : undefined;

  // Sort: oldest first so they get bottom bunks/normal beds first,
  // then young walkers fill remaining top bunks (which they prefer anyway)
  const currentYear = new Date().getFullYear();
  eligible.sort((a, b) => {
    const ageA = currentYear - new Date(a.birthDate).getFullYear();
    const ageB = currentYear - new Date(b.birthDate).getFullYear();

    // Primary: oldest first (greedy: let those with strongest preference pick first)
    if (ageA !== ageB) return ageB - ageA;

    // Secondary: group snorers together
    const snoreA = a.snores ? 1 : 0;
    const snoreB = b.snores ? 1 : 0;
    if (snoreA !== snoreB) return snoreA - snoreB;

    // Tertiary: stable tie-break by lastName
    return (a.lastName || "").localeCompare(b.lastName || "");
  });

  // Build snore map once and update incrementally
  const snoreMap = await buildRoomSnoreStatusMap(
    retreatBedRepository,
    retreatId,
  );

  const assignedBedIds: string[] = [];
  let assigned = 0;
  let skipped = 0;

  // Parejas primero, como unidad (misma habitación). Los cónyuges que consigan
  // habitación salen de la lista individual; si no hay habitación con 2 camas
  // libres, caen al loop individual normal.
  if (couplesShareRoom) {
    const byId = new Map(eligible.map((p) => [p.id, p]));
    const processed = new Set<string>();
    for (const participant of eligible) {
      if (processed.has(participant.id)) continue;
      const spouse = participant.spouseParticipantId
        ? byId.get(participant.spouseParticipantId)
        : undefined;
      if (!spouse || processed.has(spouse.id)) continue;

      const pair = await assignBedsToCouple(
        participant,
        spouse,
        assignedBedIds,
        retreatBedRepository,
        snoreMap,
      );
      if (pair) {
        await retreatBedRepository.update(pair.bedA.id, {
          participantId: participant.id,
        });
        await retreatBedRepository.update(pair.bedB.id, {
          participantId: spouse.id,
        });
        assignedBedIds.push(pair.bedA.id, pair.bedB.id);
        assigned += 2;
        updateRoomSnoreStatus(snoreMap, participant, pair.bedA);
        processed.add(participant.id);
        processed.add(spouse.id);
      } else {
        console.warn(
          `⚠️ No room with 2 free beds for couple ${participant.id} + ${spouse.id}; falling back to individual assignment`,
        );
      }
    }
    eligible = eligible.filter((p) => !processed.has(p.id));
  }

  for (const participant of eligible) {
    const bedId = await assignBedToParticipant(
      participant,
      assignedBedIds,
      undefined,
      snoreMap,
      genderMap,
    );
    if (bedId) {
      await retreatBedRepository.update(bedId, {
        participantId: participant.id,
      });
      assignedBedIds.push(bedId);
      assigned++;

      // Update snore map incrementally
      const assignedBed = await retreatBedRepository.findOne({
        where: { id: bedId },
      });
      if (assignedBed) {
        updateRoomSnoreStatus(snoreMap, participant, assignedBed);
        if (genderMap) {
          updateRoomGenderStatus(genderMap, participant, assignedBed);
        }
      }
    } else {
      skipped++;
    }
  }

  return { assigned, skipped };
};

export const importParticipants = async (
  retreatId: string,
  participantsData: any[],
  user: any,
) => {
  let importedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let tablesCreated = 0;
  let bedsCreated = 0;
  let paymentsCreated = 0;
  const processedParticipantIds: string[] = [];

  // Sort participants so cancelled ones are processed first
  // This ensures cancelled participants don't interfere with active participant assignments
  const sortedParticipantsData = participantsData.sort((a, b) => {
    const aCancelled = String(a.cancelado ?? "").trim() === "S";
    const bCancelled = String(b.cancelado ?? "").trim() === "S";

    if (aCancelled && !bCancelled) return -1; // a is cancelled, b is not - a comes first
    if (!aCancelled && bCancelled) return 1; // b is cancelled, a is not - b comes first
    return 0; // both are the same (both cancelled or both not cancelled)
  });

  console.log(
    `[Import] Starting for retreat ${retreatId} with ${sortedParticipantsData.length} participants`,
  );
  const initialTableCount = await tableMesaRepository.count({
    where: { retreatId },
  });

  // First pass: Identify all tables that need to be created
  const tablesToCreate = new Set<string>();
  for (const participantRawData of participantsData) {
    const excelAssignments = extractExcelAssignments(participantRawData);
    if (excelAssignments.tableName) {
      tablesToCreate.add(excelAssignments.tableName.toString());
    }
  }

  // Create all needed tables in a single transaction
  if (tablesToCreate.size > 0) {
    const actualTablesCreated = await createTablesInBatch(
      retreatId,
      Array.from(tablesToCreate),
    );
    tablesCreated = actualTablesCreated;
  }

  // Initialize tracking to prevent duplicate assignments during import
  const assignedBedIds = new Set<string>();
  const bedAssignmentQueue: Array<{
    participant: any;
    bedNumber: string;
    roomNumber: string;
    participantType: "walker" | "server";
  }> = [];

  // Leadership role tracking to prevent same person from being assigned to multiple roles
  const assignedLeadershipIds = new Set<string>();
  const leadershipAssignmentQueue: Array<{
    participant: any;
    tableName: string;
    leadershipRole: "lider" | "colider1" | "colider2" | null;
    participantEmail: string;
  }> = [];

  // Second pass: Process participants and collect bed assignments
  const skippedDetails: Array<{ row: number; reason: string; name?: string }> =
    [];
  // Rows whose email already belonged to someone registered outside this
  // retreat: createParticipant updated that record with the row (§25.9).
  const reusedDetails: Array<{ row: number; name: string }> = [];

  for (let idx = 0; idx < sortedParticipantsData.length; idx++) {
    const participantRawData = sortedParticipantsData[idx];
    const mappedData = mapToEnglishKeys(participantRawData);
    const excelAssignments = extractExcelAssignments(participantRawData);

    if (!mappedData.email) {
      const name =
        `${String(participantRawData.nombre ?? "").trim()} ${String(participantRawData.apellidos ?? "").trim()}`.trim();
      skippedDetails.push({
        row: idx + 2,
        reason: "missing email",
        name: name || undefined,
      });
      skippedCount++;
      continue;
    }

    let participant: Participant;
    try {
      const importNormalizedEmail = mappedData.email.toLowerCase().trim();
      const existingParticipant = await participantRepository
        .createQueryBuilder("participant")
        .where(
          "LOWER(participant.email) = :email AND participant.retreatId = :retreatId",
          {
            email: importNormalizedEmail,
            retreatId,
          },
        )
        .getOne();

      if (existingParticipant) {
        const { type, ...updateData } = mappedData;

        // §25.8 — the email may belong to a team member who registered their
        // invitee with it. Updating would overwrite that member's record
        // (twice in prod, Buen Despacho II, Oct 2026), so skip and say why.
        const existingRp = await AppDataSource.getRepository(
          RetreatParticipant,
        ).findOne({
          where: { participantId: existingParticipant.id, retreatId },
          select: ["type"],
        });
        const existingType = existingRp?.type;
        const declaredType = String(participantRawData.tipousuario ?? "").trim()
          ? type
          : undefined;
        if (
          existingType &&
          declaredType &&
          isImportRoleConflict(existingType, declaredType)
        ) {
          const rowName =
            `${String(participantRawData.nombre ?? "").trim()} ${String(participantRawData.apellidos ?? "").trim()}`.trim();
          skippedDetails.push({
            row: idx + 2,
            reason: importRoleConflictReason(
              `${existingParticipant.firstName} ${existingParticipant.lastName}`.trim(),
              existingType,
              declaredType,
            ),
            name: rowName || mappedData.email,
          });
          skippedCount++;
          continue;
        }

        // The role check above only fires when both sides declare a role on
        // opposite sides of the walker/team line. Check the name too (same
        // rule as §25.9): a borrowed email can match this retreat's own
        // enrollment, and the update below would overwrite that record just
        // as silently — name, medication and emergency contacts included.
        const rowName = fullName(mappedData) || mappedData.email;
        if (isImportNameConflict(existingParticipant, mappedData)) {
          skippedDetails.push({
            row: idx + 2,
            reason: importNameConflictReason(
              fullName(existingParticipant),
              rowName,
              "in-retreat",
            ),
            name: rowName,
          });
          skippedCount++;
          continue;
        }

        const updatedParticipant = await updateParticipant(
          existingParticipant.id,
          updateData as UpdateParticipant,
          true, // skipRebalance
          true, // isImporting: sin auditoría fila a fila (ver la guarda en updateParticipant)
        );
        updatedCount++;
        processedParticipantIds.push(existingParticipant.id);
        // Use updatedParticipant (which has the virtual `type` overlaid from
        // retreat_participants via updateParticipant) instead of the raw
        // existingParticipant from the query builder — the latter has
        // `type === undefined` because it's not a DB column on Participant.
        participant = updatedParticipant ?? existingParticipant;
        if (participant.type == null && existingParticipant.retreatId) {
          const rpType = await AppDataSource.getRepository(
            RetreatParticipant,
          ).findOne({
            where: {
              participantId: existingParticipant.id,
              retreatId: existingParticipant.retreatId,
            },
            select: ["type"],
          });
          if (rpType?.type) {
            participant.type = rpType.type as Participant["type"];
          }
        }

        // Create payment record if payment data exists in import
        const paymentResult = await createPaymentFromImport(
          existingParticipant.id,
          retreatId,
          participantRawData,
          user,
        );
        if (paymentResult.paymentCreated) {
          paymentsCreated++;
        }
      } else {
        // §25.9 — the email may belong to someone registered outside this
        // retreat. createParticipant would reuse that record and overwrite
        // its personal and health data with this row: skip it when the row
        // names someone else, report it when it is the same person. Same
        // lookup as createParticipant, so both see the same record.
        const reusedParticipant = await participantRepository
          .createQueryBuilder("participant")
          .where("LOWER(participant.email) = :email", {
            email: importNormalizedEmail,
          })
          .orderBy("participant.registrationDate", "DESC")
          .getOne();
        const rowName = fullName(mappedData) || mappedData.email;
        if (reusedParticipant && isImportNameConflict(reusedParticipant, mappedData)) {
          skippedDetails.push({
            row: idx + 2,
            reason: importNameConflictReason(fullName(reusedParticipant), rowName),
            name: rowName,
          });
          skippedCount++;
          continue;
        }

        // A new enrollment from a file without these columns still starts at
        // "No" (the list shows N/A for null and its Yes/No filter is an exact
        // match). Only the update branch must leave them alone.
        const newParticipant = await createParticipant(
          {
            ...mappedData,
            palancasRequested: mappedData.palancasRequested ?? false,
            isScholarship: mappedData.isScholarship ?? false,
            requestsSingleRoom: mappedData.requestsSingleRoom ?? false,
            retreatId,
          } as CreateParticipant,
          false,
          true, // isImporting = true
          true, // skipCapacityCheck = true during import
        );
        importedCount++;
        processedParticipantIds.push(newParticipant.id);
        participant = newParticipant;
        if (reusedParticipant) {
          reusedDetails.push({ row: idx + 2, name: rowName });
        }

        // Create payment record if payment data exists in import
        const paymentResult = await createPaymentFromImport(
          newParticipant.id,
          retreatId,
          participantRawData,
          user,
        );
        if (paymentResult.paymentCreated) {
          paymentsCreated++;
        }
      }

      // Handle table assignment from Excel 'mesa' field (tables are pre-created in batch)
      if (excelAssignments.tableName && participant.type === "walker") {
        // Tables are pre-created, just find the existing one
        const existingTable = await tableMesaRepository.findOne({
          where: { name: excelAssignments.tableName.toString(), retreatId },
          select: ["id", "name"],
        });

        if (existingTable) {
          // Write tableId to retreat_participants (not participants)
          const rpRepo = AppDataSource.getRepository(RetreatParticipant);
          await rpRepo
            .createQueryBuilder()
            .update(RetreatParticipant)
            .set({ tableId: existingTable.id })
            .where('"participantId" = :pid', { pid: participant.id })
            .andWhere('"retreatId" = :rid', { rid: retreatId })
            .execute();
        } else {
          console.error(
            `[Import] Pre-created table "${excelAssignments.tableName}" not found`,
          );
        }
      }

      // Handle bed assignment from Excel 'habitacion' field - collect for batch processing
      if (
        excelAssignments.roomNumber &&
        participant.type !== "waiting" &&
        participant.type !== "partial_server"
      ) {
        bedAssignmentQueue.push({
          participant: participant,
          bedNumber: "", // Will be determined by findAvailableBedByRoom
          roomNumber: excelAssignments.roomNumber,
          participantType: participant.type,
        });
      }

      // Handle leadership role assignment from Excel 'tipousuario' field - collect for batch processing
      if (excelAssignments.leadershipRole && participant.type === "server") {
        // Only assign leadership if the participant also has a table assignment
        if (excelAssignments.tableName) {
          leadershipAssignmentQueue.push({
            participant: participant,
            tableName: excelAssignments.tableName,
            leadershipRole: excelAssignments.leadershipRole,
            participantEmail: participant.email,
          });
        }
      }
    } catch (error: any) {
      console.error(
        `[Import] Failed participant ${mappedData.email}: ${error.message}`,
      );
      skippedDetails.push({
        row: idx + 2,
        reason: `error: ${error.message}`,
        name: mappedData.email,
      });
      skippedCount++;
    }
  }

  // Process leadership assignments in batch to prevent duplicate role assignments
  for (const leadershipAssignment of leadershipAssignmentQueue) {
    const { participant, tableName, leadershipRole, participantEmail } =
      leadershipAssignment;

    // Fresh participant lookup to ensure we have the latest cancellation status
    const freshParticipant = await participantRepository.findOne({
      where: { id: participant.id },
      select: ["id", "email", "firstName", "lastName"],
    });
    if (!freshParticipant) continue;

    // Load retreat-specific fields from retreat_participants
    const freshRp = await AppDataSource.getRepository(
      RetreatParticipant,
    ).findOne({
      where: { participantId: freshParticipant.id, retreatId },
    });
    if (!freshRp || freshRp.isCancelled || freshRp.type !== "server") {
      continue;
    }

    // Check if this participant is already assigned to a leadership role in this batch
    if (assignedLeadershipIds.has(participant.id)) {
      continue;
    }

    // Check database for existing leadership assignments (from previous imports)
    const existingLeadership = await checkExistingLeadership(
      participant.id,
      retreatId,
    );

    // Find the pre-created table
    const existingTable = await tableMesaRepository.findOne({
      where: { name: tableName.toString(), retreatId },
      select: ["id", "name"],
    });

    if (existingTable) {
      // For colider1 role, find available slot (colider1 or colider2)
      let finalRole = leadershipRole;
      if (leadershipRole === "colider1") {
        const availableSlot = await findAvailableColiderSlot(
          existingTable.id,
          assignedLeadershipIds,
        );
        if (!availableSlot) {
          continue;
        }
        finalRole = availableSlot;
      }

      // Double-check: make sure this participant isn't already assigned to this table in any capacity
      const currentTableState = await tableMesaRepository.findOne({
        where: { id: existingTable.id },
        select: ["liderId", "colider1Id", "colider2Id"],
      });

      if (currentTableState) {
        const currentAssignments = [
          currentTableState.liderId,
          currentTableState.colider1Id,
          currentTableState.colider2Id,
        ];
        if (currentAssignments.includes(participant.id)) {
          continue;
        }
      }

      // Mark this participant as assigned to prevent multiple assignments in the same batch
      assignedLeadershipIds.add(participant.id);

      // Assign leadership role using existing function (which handles removing from other tables)
      if (finalRole) {
        await assignLeaderToTable(existingTable.id, participant.id, finalRole);
      } else {
        continue;
      }

      // Verify the assignment didn't create duplicates
      const verificationTableState = await tableMesaRepository.findOne({
        where: { id: existingTable.id },
        select: ["liderId", "colider1Id", "colider2Id"],
      });

      if (verificationTableState) {
        const assignments = [
          verificationTableState.liderId,
          verificationTableState.colider1Id,
          verificationTableState.colider2Id,
        ];
        const uniqueAssignments = assignments.filter((id) => id !== null);

        // Check for and fix duplicates
        if (uniqueAssignments.length !== new Set(uniqueAssignments).size) {
          console.error(
            `[Import] Duplicate assignment in table "${tableName}"`,
          );
          const duplicates = uniqueAssignments.filter(
            (id, index) => uniqueAssignments.indexOf(id) !== index,
          );
          for (const duplicateId of duplicates) {
            if (verificationTableState.colider1Id === duplicateId) {
              await tableMesaRepository.update(existingTable.id, {
                colider1Id: undefined,
              });
            } else if (verificationTableState.colider2Id === duplicateId) {
              await tableMesaRepository.update(existingTable.id, {
                colider2Id: undefined,
              });
            }
          }
        }
      }
    } else {
      console.error(
        `[Import] Pre-created table "${tableName}" not found for leadership`,
      );
    }
  }

  // Assign beds and tables using the new redesigned system
  try {
    await AppDataSource.transaction(async (transactionalEntityManager) => {
      const transactionalParticipantRepository =
        transactionalEntityManager.getRepository(Participant);
      const transactionalBedRepository =
        transactionalEntityManager.getRepository(RetreatBed);

      // Get all participants to process, loading virtual fields from retreat_participants
      const rpRepo =
        transactionalEntityManager.getRepository(RetreatParticipant);
      const rpRows = await rpRepo.find({
        where: { retreatId, participantId: In(processedParticipantIds) },
        relations: ["participant"],
      });
      const participantsToProcess = rpRows
        .filter((rp) => rp.participant)
        .map((rp) => {
          const p = rp.participant!;
          p.type = rp.type as any;
          p.isCancelled = rp.isCancelled;
          p.tableId = rp.tableId;
          p.id_on_retreat = rp.idOnRetreat ?? undefined;
          p.family_friend_color = rp.familyFriendColor ?? undefined;
          return p;
        });

      // Sort: oldest first so they get bottom bunks/normal beds first,
      // then young walkers fill remaining top bunks (which they prefer anyway)
      const currentYear = new Date().getFullYear();
      participantsToProcess.sort((a, b) => {
        const ageA = a.birthDate
          ? currentYear - new Date(a.birthDate).getFullYear()
          : 999;
        const ageB = b.birthDate
          ? currentYear - new Date(b.birthDate).getFullYear()
          : 999;

        // Primary: oldest first (greedy: let those with strongest preference pick first)
        if (ageA !== ageB) return ageB - ageA;

        // Secondary: group snorers together
        const snoreA = a.snores ? 1 : 0;
        const snoreB = b.snores ? 1 : 0;
        if (snoreA !== snoreB) return snoreA - snoreB;

        // Tertiary: stable tie-break by lastName
        return (a.lastName || "").localeCompare(b.lastName || "");
      });

      // Note: We no longer clear bed assignments here since they are now handled atomically
      // within the transaction along with all other assignments to ensure consistency

      // Track assigned beds to prevent duplicate assignments
      const assignedBedIds = new Set<string>();

      // Build snore map once for scoring-based bed assignment
      const importSnoreMap = await buildRoomSnoreStatusMap(
        transactionalBedRepository,
        retreatId,
      );

      // First, process Excel bed assignments within the transaction to ensure consistency
      for (const bedAssignment of bedAssignmentQueue) {
        const { participant, roomNumber, participantType } = bedAssignment;

        // Refresh participant data to get the latest cancellation status (handles duplicate rows in Excel)
        const freshParticipant =
          await transactionalParticipantRepository.findOne({
            where: { id: participant.id },
            select: ["id", "email", "firstName", "lastName"],
          });
        if (!freshParticipant) continue;

        // Load retreat-specific fields from retreat_participants
        const freshBedRp = await transactionalEntityManager
          .getRepository(RetreatParticipant)
          .findOne({
            where: { participantId: freshParticipant.id, retreatId },
          });
        if (freshBedRp?.isCancelled) {
          continue;
        }

        // Use the fresh participant data for all subsequent operations
        const participantForAssignment = freshParticipant;

        // Check if this participant already has a bed assigned in this retreat
        const hasExistingBedAssignment =
          await bedQueryUtils.participantHasBedAssignment(
            participantForAssignment.id,
            retreatId,
          );
        if (hasExistingBedAssignment) {
          const existingBed = await bedQueryUtils.getParticipantBedAssignment(
            participantForAssignment.id,
            retreatId,
          );
          if (existingBed) {
            assignedBedIds.add(existingBed.id);
          }
          continue;
        }

        // Find or create a bed that hasn't been assigned yet in this batch
        const bedResult = await findAvailableBedByRoom(
          retreatId,
          roomNumber,
          participantType,
          assignedBedIds,
        );

        if (bedResult) {
          const { bedId, wasCreated } = bedResult;

          // Mark this bed as assigned to prevent other participants from getting it
          assignedBedIds.add(bedId);

          // Update the bed to point to the participant within the transaction
          await transactionalBedRepository
            .createQueryBuilder()
            .update(RetreatBed)
            .set({ participantId: participantForAssignment.id })
            .where("id = :id", { id: bedId })
            .execute();

          // Track bed creation
          if (wasCreated) {
            bedsCreated++;
          }
        }
      }

      // Process participants one by one with atomic bed assignment for any remaining unassigned participants
      for (const participant of participantsToProcess) {
        // Skip cancelled participants entirely
        if (participant.isCancelled) {
          continue;
        }

        if (
          participant.type !== "waiting" &&
          participant.type !== "partial_server"
        ) {
          // Check if participant already has bed assignment in this retreat
          const hasExistingBedAssignment =
            await bedQueryUtils.participantHasBedAssignment(
              participant.id,
              retreatId,
            );
          const hasExistingTableAssignment = !!participant.tableId;

          if (hasExistingTableAssignment || hasExistingBedAssignment) {
            // Track existing bed assignments to prevent conflicts
            if (hasExistingBedAssignment) {
              const existingBed =
                await bedQueryUtils.getParticipantBedAssignment(
                  participant.id,
                  retreatId,
                );
              if (existingBed) {
                assignedBedIds.add(existingBed.id);
              }
            }
            continue;
          }

          // Use the new unified assignment function
          const { bedId, tableId } = await assignBedAndTableToParticipant(
            participant,
            assignedBedIds,
            transactionalEntityManager,
            importSnoreMap,
          );

          // Handle bed assignment
          if (bedId) {
            await transactionalBedRepository
              .createQueryBuilder()
              .update(RetreatBed)
              .set({ participantId: participant.id })
              .where("id = :id", { id: bedId })
              .execute();

            // Update snore map incrementally
            const assignedBed = await transactionalBedRepository.findOne({
              where: { id: bedId },
            });
            if (assignedBed) {
              updateRoomSnoreStatus(importSnoreMap, participant, assignedBed);
            }
          }

          // Handle table assignment. The source of truth for tableId is
          // retreat_participants. On Participant it is a virtual field populated
          // at query time, so updating it there throws
          // `Property "tableId" was not found in "Participant"`.
          if (tableId) {
            await rpRepo
              .createQueryBuilder()
              .update(RetreatParticipant)
              .set({ tableId })
              .where('"participantId" = :pid', { pid: participant.id })
              .andWhere('"retreatId" = :rid', { rid: retreatId })
              .execute();
          }
        }
      }
    });
  } catch (error: any) {
    console.error(`[Import] Transaction failed: ${error.message}`);
    throw error;
  }

  // Final verification: Check all tables that should exist based on our tracking
  const finalTableCount = await tableMesaRepository.count({
    where: { retreatId },
  });
  const expectedTableCount = initialTableCount + tablesCreated;

  if (finalTableCount !== expectedTableCount) {
    console.error(
      `[Import] Table count mismatch: expected ${expectedTableCount}, found ${finalTableCount}`,
    );
  }

  console.log(
    `[Import] Completed: imported=${importedCount}, updated=${updatedCount}, skipped=${skippedCount}, tables=${tablesCreated}, beds=${bedsCreated}, payments=${paymentsCreated}`,
  );

  if (skippedDetails.length > 0) {
    console.log(`[Import] Skipped participants details:`);
    for (const detail of skippedDetails) {
      console.log(
        `  Row ${detail.row}: ${detail.reason}${detail.name ? ` (${detail.name})` : ""}`,
      );
    }
  }

  // Un solo evento-resumen para toda la importación (no uno por participante).
  void domainAuditService.log({
    action: DomainAuditAction.PARTICIPANT_IMPORT,
    resourceType: "participant",
    resourceId: null,
    retreatId,
    metadata: {
      total: participantsData.length,
      importedCount,
      updatedCount,
      skippedCount,
      tablesCreated,
      bedsCreated,
      paymentsCreated,
    },
  });

  return {
    importedCount,
    updatedCount,
    skippedCount,
    skippedDetails,
    reusedDetails,
    tablesCreated,
    bedsCreated,
    paymentsCreated,
  };
};

/**
 * `occurredAt`: when the walker really arrived, as recorded on the device. The
 * web app queues check-ins without signal and sends them later
 * (specs/offline-mode, D7); without it, every queued arrival would get the time
 * of the sync. Absent → now, as before.
 */
export const setParticipantCheckIn = async (
  participantId: string,
  retreatId: string,
  checkedIn: boolean,
  occurredAt?: Date,
): Promise<{ checkedIn: boolean; checkedInAt: Date | null }> => {
  const rpRepo = AppDataSource.getRepository(RetreatParticipant);
  const rp = await rpRepo.findOne({ where: { participantId, retreatId } });
  if (!rp) {
    const err = new Error("Participant not found in retreat");
    (err as any).status = 404;
    throw err;
  }
  const previousCheckedIn = rp.checkedIn;
  rp.checkedIn = checkedIn;
  rp.checkedInAt = checkedIn ? (occurredAt ?? new Date()) : null;
  await rpRepo.save(rp);
  void domainAuditService.log({
    action: DomainAuditAction.PARTICIPANT_CHECKIN,
    resourceType: "participant",
    resourceId: participantId,
    retreatId,
    oldValues: { checkedIn: previousCheckedIn },
    newValues: { checkedIn },
  });
  emitReceptionCheckin({
    retreatId,
    participantId,
    checkedIn: rp.checkedIn,
    checkedInAt: rp.checkedInAt ? rp.checkedInAt.toISOString() : null,
  });
  return { checkedIn: rp.checkedIn, checkedInAt: rp.checkedInAt ?? null };
};

const ATTENDANCE_CONFIRMATION_VALUES = ["pending", "confirmed", "declined"] as const;
export type AttendanceConfirmation = (typeof ATTENDANCE_CONFIRMATION_VALUES)[number];

export const setAttendanceConfirmation = async (
  participantId: string,
  retreatId: string,
  status: AttendanceConfirmation,
): Promise<{ attendanceConfirmation: AttendanceConfirmation }> => {
  if (!ATTENDANCE_CONFIRMATION_VALUES.includes(status)) {
    const err = new Error("Invalid attendance confirmation status");
    (err as any).status = 400;
    throw err;
  }
  const rpRepo = AppDataSource.getRepository(RetreatParticipant);
  const rp = await rpRepo.findOne({ where: { participantId, retreatId } });
  if (!rp) {
    const err = new Error("Participant not found in retreat");
    (err as any).status = 404;
    throw err;
  }
  const previousStatus = rp.attendanceConfirmation;
  rp.attendanceConfirmation = status;
  await rpRepo.save(rp);
  void domainAuditService.log({
    action: DomainAuditAction.PARTICIPANT_ATTENDANCE_CONFIRMATION,
    resourceType: "participant",
    resourceId: participantId,
    retreatId,
    oldValues: { attendanceConfirmation: previousStatus },
    newValues: { attendanceConfirmation: status },
  });
  return { attendanceConfirmation: rp.attendanceConfirmation };
};

// --- Quick phone edit (palancas) --------------------------------------------
// PATCH /participants/:id/phones: surgical update of the walker's cell phone
// plus the two emergency-contact cell phones, for the case where whoever
// filled the registration form left their own number in the walker's record.
// Country-aware validation happens in the controller (same pattern as the
// public registration); here we canonicalize to the national number and audit
// the diff.
const QUICK_PHONE_FIELDS = [
  "cellPhone",
  "emergencyContact1CellPhone",
  "emergencyContact2CellPhone",
] as const;
export type QuickPhoneField = (typeof QUICK_PHONE_FIELDS)[number];

export const updateParticipantPhones = async (
  participantId: string,
  retreatId: string,
  fields: Partial<Record<QuickPhoneField, string>>,
  country?: string | null,
): Promise<{
  id: string;
  cellPhone: string;
  emergencyContact1CellPhone: string;
  emergencyContact2CellPhone: string | null;
}> => {
  // The three fields live on the global participant record, but the endpoint is
  // scoped per retreat (access check + who is in this retreat), same as
  // setAttendanceConfirmation.
  // Repos are resolved lazily on purpose: the module-level participantRepository
  // was created before the integration tests swap AppDataSource to the test
  // database, and hydrating through it mixes registries ("Class constructor
  // Participant cannot be invoked without 'new'"). Same note as
  // syncRetreatFields.
  const rpRepo = AppDataSource.getRepository(RetreatParticipant);
  const rp = await rpRepo.findOne({ where: { participantId, retreatId } });
  if (!rp) {
    const err = new Error("Participant not found in retreat");
    (err as any).status = 404;
    throw err;
  }
  const repo = AppDataSource.getRepository(Participant);
  const participant = await repo.findOneBy({ id: participantId });
  if (!participant) {
    const err = new Error("Participant not found");
    (err as any).status = 404;
    throw err;
  }

  const oldSnapshot = {
    cellPhone: participant.cellPhone,
    emergencyContact1CellPhone: participant.emergencyContact1CellPhone,
    emergencyContact2CellPhone: participant.emergencyContact2CellPhone,
  };
  for (const field of QUICK_PHONE_FIELDS) {
    const value = fields[field];
    if (value === undefined) continue; // field not touched
    // '' clears the field. Only emergencyContact2CellPhone is nullable; empty
    // required phones are rejected by the controller before reaching here.
    (participant as any)[field] =
      value === "" ? null : toNationalPhone(value, country);
  }
  const updated = await repo.save(participant);

  void domainAuditService.logUpdate("participant", participantId, oldSnapshot, {
    cellPhone: updated.cellPhone,
    emergencyContact1CellPhone: updated.emergencyContact1CellPhone,
    emergencyContact2CellPhone: updated.emergencyContact2CellPhone,
  }, {
    retreatId,
    fields: [...QUICK_PHONE_FIELDS],
  });

  return {
    id: updated.id,
    cellPhone: updated.cellPhone,
    emergencyContact1CellPhone: updated.emergencyContact1CellPhone,
    emergencyContact2CellPhone: updated.emergencyContact2CellPhone ?? null,
  };
};

export const getReceptionStats = async (retreatId: string) => {
  const rpRepo = AppDataSource.getRepository(RetreatParticipant);

  const walkers = await rpRepo.find({
    where: { retreatId, isCancelled: false, type: "walker" },
    relations: ["participant", "tableMesa"],
    order: { idOnRetreat: "ASC" },
  });

  const total = walkers.length;
  const arrived = walkers.filter((rp) => rp.checkedIn).length;
  const pending = walkers.filter((rp) => !rp.checkedIn);

  // Total pagado por participante en este retiro (suma de payments.amount)
  const paymentRepo = AppDataSource.getRepository(Payment);
  const paymentRows = await paymentRepo.find({ where: { retreatId } });
  const totalPaidByParticipant = new Map<string, number>();
  for (const payment of paymentRows) {
    const prev = totalPaidByParticipant.get(payment.participantId) ?? 0;
    totalPaidByParticipant.set(
      payment.participantId,
      prev + Number(payment.amount),
    );
  }

  const pendingList = pending.map((rp) => ({
    retreatParticipantId: rp.id,
    participantId: rp.participantId,
    idOnRetreat: rp.idOnRetreat,
    firstName: rp.participant?.firstName ?? "",
    lastName: rp.participant?.lastName ?? "",
    nickname: rp.participant?.nickname ?? null,
    cellPhone: rp.participant?.cellPhone ?? "",
    checkedIn: false,
    checkedInAt: null,
    totalPaid: rp.participantId
      ? (totalPaidByParticipant.get(rp.participantId) ?? 0)
      : 0,
    tableName: rp.tableMesa?.name ?? null,
    isScholarship: !!rp.isScholarship,
    paysAtHouse: !!rp.paysAtHouse,
  }));

  const arrivedList = walkers
    .filter((rp) => rp.checkedIn)
    .map((rp) => ({
      retreatParticipantId: rp.id,
      participantId: rp.participantId,
      idOnRetreat: rp.idOnRetreat,
      firstName: rp.participant?.firstName ?? "",
      lastName: rp.participant?.lastName ?? "",
      nickname: rp.participant?.nickname ?? null,
      cellPhone: rp.participant?.cellPhone ?? "",
      checkedIn: true,
      checkedInAt: rp.checkedInAt ?? null,
      totalPaid: rp.participantId
        ? (totalPaidByParticipant.get(rp.participantId) ?? 0)
        : 0,
      tableName: rp.tableMesa?.name ?? null,
      isScholarship: !!rp.isScholarship,
      paysAtHouse: !!rp.paysAtHouse,
    }));

  return { total, arrived, pending: total - arrived, pendingList, arrivedList };
};

export const findParticipantByDeleteToken = async (
  token: string,
): Promise<{
  firstName: string;
  lastName: string;
  email: string;
  retreatName: string | null;
} | null> => {
  const repo = AppDataSource.getRepository(Participant);
  const p = await repo.findOne({
    where: { dataDeleteToken: token },
    relations: ["retreat"],
  });
  if (!p || p.dataDeletedAt) return null;
  return {
    firstName: p.firstName,
    lastName: p.lastName,
    email: p.email,
    retreatName: p.retreat?.parish ?? null,
  };
};

/**
 * Anula los campos ESTRUCTURADOS de salud (medicación, dieta, discapacidad,
 * ronquidos, sacramentos, consentimiento). Compartido por el borrado ARCO
 * (`anonymizeParticipantByToken`, wipe completo pedido por la persona) y la
 * purga automática a 30 días del fin del retiro (`healthDataRetentionService`,
 * Fase 3 del plan de protección de datos de salud) — la purga automática NO
 * toca `notes` (ahí caben apuntes operativos sin relación con salud, y purgar
 * de más sin que nadie lo pidió sería peor que no purgar).
 *
 * Antes de existir este helper, la anonimización ARCO no anulaba
 * snores/hasMedication/hasDietaryRestrictions/sacraments — quedaban en la
 * ficha "(eliminada)". Con el helper compartido ambos flujos quedan
 * consistentes.
 */
export const clearHealthFields = (p: Participant): void => {
  p.medicationDetails = null as any;
  p.medicationSchedule = null as any;
  p.hasMedication = false;
  p.dietaryRestrictionsDetails = null as any;
  p.hasDietaryRestrictions = false;
  p.disabilitySupport = null;
  p.snores = false;
  p.sacraments = [];
  p.sensitiveDataConsentAt = null;
};

/** Anula los 12 campos de contactos de emergencia. Ver `clearHealthFields`. */
export const clearEmergencyContactFields = (p: Participant): void => {
  p.emergencyContact1Name = "";
  p.emergencyContact1Relation = "";
  p.emergencyContact1HomePhone = null as any;
  p.emergencyContact1WorkPhone = null as any;
  p.emergencyContact1CellPhone = "";
  p.emergencyContact1Email = null as any;
  p.emergencyContact2Name = null as any;
  p.emergencyContact2Relation = null as any;
  p.emergencyContact2HomePhone = null as any;
  p.emergencyContact2WorkPhone = null as any;
  p.emergencyContact2CellPhone = null as any;
  p.emergencyContact2Email = null as any;
};

export const anonymizeParticipantByToken = async (
  token: string,
): Promise<boolean> => {
  // Ids de miembros cuya foto hay que borrar de S3 una vez confirmada la
  // transacción.
  let photoMemberIds: string[] = [];

  const anonymized = await AppDataSource.transaction(async (em) => {
    const repo = em.getRepository(Participant);
    const p = await repo.findOne({ where: { dataDeleteToken: token } });
    if (!p || p.dataDeletedAt) return false;

    const anonEmail = `deleted-${p.id}@local`;
    p.firstName = "(eliminado)";
    p.lastName = "";
    p.nickname = "";
    p.email = anonEmail;
    p.cellPhone = "";
    p.homePhone = null as any;
    p.workPhone = null as any;
    p.street = "";
    p.houseNumber = "";
    p.postalCode = "";
    p.neighborhood = "";
    p.city = "";
    p.state = "";
    p.parish = null as any;
    p.occupation = "";
    clearHealthFields(p);
    clearEmergencyContactFields(p);
    p.invitedBy = null as any;
    p.inviterHomePhone = null as any;
    p.inviterWorkPhone = null as any;
    p.inviterCellPhone = null as any;
    p.inviterEmail = null as any;
    p.notes = null as any;
    p.palancasNotes = null as any;
    p.palancasReceived = null as any;
    p.dataDeleteToken = null;
    p.dataDeletedAt = new Date();
    p.lastUpdatedDate = new Date();

    await repo.save(p);

    // Fotos de rostro en las comunidades donde sea miembro. Anonimizar el
    // Participant no bastaba: la cara vive en `community_member` (modelo
    // overlay) y, en S3, en un objeto que sobreviviría a la solicitud de
    // borrado. Aquí se sueltan las referencias dentro de la misma transacción;
    // los objetos se borran después del commit, porque una llamada de red no
    // debe alargar ni poder abortar la transacción.
    const memberRepo = em.getRepository(CommunityMember);
    const membersWithPhoto = await memberRepo.find({
      where: { participantId: p.id },
    });
    photoMemberIds = membersWithPhoto
      .filter((m) => m.photoS3Key)
      .map((m) => m.id);
    if (membersWithPhoto.some((m) => m.photoUrl || m.photoS3Key)) {
      await memberRepo.update(
        { participantId: p.id },
        { photoUrl: null, photoS3Key: null },
      );
    }
    // Face tags on meeting group photos (public album): the box points at this person's
    // face in a published photo, so it goes with the rest of the face data.
    if (membersWithPhoto.length > 0) {
      await em.getRepository(CommunityMeetingPhotoTag).delete({
        memberId: In(membersWithPhoto.map((m) => m.id)),
      });
    }

    // Retiros de parejas: desvincular al cónyuge en TODOS los retiros, en los DOS
    // sentidos. La fila anonimizada no debe seguir referenciada como pareja de
    // nadie, ni conservar ella misma el puntero a su cónyuge: `findAllParticipants`
    // resuelve `spouseName` desde ese id, así que el registro "(eliminado)" seguía
    // mostrando el nombre real de su pareja. Con quién estaba casada es dato de
    // quien pidió el borrado, y tiene que irse con él.
    const rpRepo = em.getRepository(RetreatParticipant);
    await rpRepo.update({ spouseParticipantId: p.id }, { spouseParticipantId: null });
    await rpRepo.update({ participantId: p.id }, { spouseParticipantId: null });

    // GDPR: registrar SOLO el hecho de la anonimización (id/acción/retiro),
    // nunca los valores eliminados.
    void domainAuditService.log({
      action: DomainAuditAction.PARTICIPANT_ANONYMIZE,
      resourceType: "participant",
      resourceId: p.id,
      retreatId: p.retreatId ?? null,
      metadata: { gdpr: true },
    });

    return true;
  });

  // Best-effort fuera de la transacción: si S3 falla, la referencia en base ya
  // desapareció y el objeto queda para una limpieza aparte. Nunca al revés.
  if (anonymized && photoMemberIds.length > 0 && avatarStorageService.isS3Storage()) {
    for (const memberId of photoMemberIds) {
      try {
        await s3Service.deleteCommunityMemberPhoto(memberId);
      } catch (err) {
        console.warn(
          `[participantService] no se pudo borrar de S3 la foto del miembro ${memberId} tras la anonimización:`,
          err,
        );
      }
    }
  }

  return anonymized;
};

// --- Email correction (global identity) --------------------------------------
// PATCH /participants/:id/email — specs/participant-email-change (D1-D7).
// The email is the participant's GLOBAL identity: it drives the account
// auto-link and the import ficha reuse, so correcting it must drag its
// consequences along (collision validation, user link, community overlays,
// message queue) and leave an audit trail. The generic PATCH never touches
// email (the controller strips it): this is the only door.

export type ParticipantEmailChangeErrorCode =
  | "EMAIL_OWNED_BY_OTHER"
  | "EMAIL_OWNED_BY_SAME_PERSON"
  | "EMAIL_UNIQUE_VIOLATION";

/** Every rejection is a collision the admin must resolve by hand → 409. */
export class ParticipantEmailChangeError extends Error {
  constructor(
    public readonly code: ParticipantEmailChangeErrorCode,
    message: string,
    public readonly status = 409,
  ) {
    super(message);
    this.name = "ParticipantEmailChangeError";
  }
}

export interface ChangeParticipantEmailEffects {
  /** A user account with the new email existed and the ficha had no link (D4). */
  userLinked: boolean;
  /** An account still carries the OLD email — login fix is a separate flow (D4). */
  userWithOldEmail: boolean;
  /** community_member overlays equal to the old email, cleared to null (D5). */
  overlaysCleared: number;
  /** Per active retreat, the result of regenerating the queued messages (D6). */
  queueRegenerated: Array<{
    retreatId: string;
    regenerated: number;
    skipped: number;
  }>;
  /** Retreats where a spouse (same retreat, different gender) already uses the new email. */
  spouseShareRetreats: string[];
}

export interface ChangeParticipantEmailResult {
  participant: { id: string; email: string };
  changed: boolean;
  effects: ChangeParticipantEmailEffects;
}

/** Short SHA-256 of an email for the audit log — correlation without PII. */
const emailAuditHash = (email: string): string =>
  crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 12);

export const changeParticipantEmail = async (
  participantId: string,
  rawEmail: string,
  contextRetreatId?: string,
): Promise<ChangeParticipantEmailResult> => {
  // Repos are resolved lazily on purpose (same reason as updateParticipantPhones:
  // the module-level ones predate the test-DB swap).
  const repo = AppDataSource.getRepository(Participant);
  const participant = await repo.findOneBy({ id: participantId });
  if (!participant) {
    const err = new Error("Participant not found");
    (err as any).status = 404;
    throw err;
  }

  const newEmail = normalizeEmail(rawEmail);
  const oldEmail = normalizeEmail(participant.email ?? "");
  const newEmailLower = newEmail.toLowerCase();
  const oldEmailLower = oldEmail.toLowerCase();

  // (a) Same address (case-insensitive): no-op. The UI surfaces `changed:false`
  // instead of pretending a correction happened; nothing is audited or linked.
  if (newEmailLower === oldEmailLower) {
    return {
      participant: { id: participant.id, email: participant.email },
      changed: false,
      effects: {
        userLinked: false,
        userWithOldEmail: false,
        overlaysCleared: 0,
        queueRegenerated: [],
        spouseShareRetreats: [],
      },
    };
  }

  // --- Collision validation (D3): always reject, never merge ---------------
  // Global check against LOWER(email), not just this retreat: a silent
  // cross-retreat duplicate is what breaks findParticipantByEmail reuse later.
  const others = await repo
    .createQueryBuilder("participant")
    .where("LOWER(participant.email) = :email", { email: newEmailLower })
    .andWhere("participant.id != :id", { id: participantId })
    .getMany();

  // Participations of this participant, loaded once: the collision branch needs
  // them for the shared-retreat math and the queue branch reuses them below
  // (the email change never touches memberships).
  const rpRepo = AppDataSource.getRepository(RetreatParticipant);
  const participations = await rpRepo.find({ where: { participantId } });
  const selfRetreatIds = new Set(participations.map((r) => r.retreatId));

  const spouseShareRetreats: string[] = [];
  if (others.length > 0) {
    const rows = await rpRepo.find({
      where: { participantId: In(others.map((o) => o.id)) },
    });
    const retreatIdsOf = (pid: string): Set<string> =>
      new Set(rows.filter((r) => r.participantId === pid).map((r) => r.retreatId));

    for (const other of others) {
      const otherRetreatIds = retreatIdsOf(other.id);
      const shared = [...otherRetreatIds].filter((rid) => selfRetreatIds.has(rid));

      // Spouse exception: same retreat with both genders set and different.
      // UQ_participants_email_retreat carves exactly this case out so a couple
      // can share a family address — allowed, but reported back so the admin
      // can catch a data-entry slip. Deduped: several opposite-gender fichas
      // sharing the family address in one retreat must not double-count it.
      const spouseCase =
        shared.length > 0 &&
        !!participant.gender &&
        !!other.gender &&
        participant.gender !== other.gender;
      if (spouseCase) {
        for (const rid of shared) {
          if (!spouseShareRetreats.includes(rid)) spouseShareRetreats.push(rid);
        }
        continue;
      }

      // Clearly another person → pedagogical 409, same shape as the import
      // (importEmailReuse): whose the address is, where that ficha lives, and
      // that nothing was touched. "Este retiro" means the retreat the caller
      // is correcting FROM (contextRetreatId), not any retreat the two fichas
      // happen to share — otherwise the admin hunts for the owner in the
      // wrong retreat.
      if (isImportNameConflict(other, participant)) {
        const inContextRetreat =
          !!contextRetreatId && shared.includes(contextRetreatId);
        throw new ParticipantEmailChangeError(
          "EMAIL_OWNED_BY_OTHER",
          `el correo ya es de ${fullName(other)}, ` +
            (inContextRetreat
              ? "inscrito en este retiro"
              : "registrado fuera de este retiro") +
            `, y la ficha que corriges es de ${fullName(participant)}. No se tocó la ficha de ${fullName(other)}: ` +
            `verifica que el correo sea propio de ${fullName(participant)}`,
        );
      }

      // Seems to be the same person in two fichas sharing one address. That is
      // what breaks global email reuse, and it is fixed by merging the fichas,
      // not by re-emailing one of them.
      throw new ParticipantEmailChangeError(
        "EMAIL_OWNED_BY_SAME_PERSON",
        `el correo ya está en la ficha de ${fullName(other)} y parece la misma persona ` +
          `(${fullName(participant)}). Usa la fusión de fichas para unificarlas antes de corregir el correo`,
      );
    }
  }

  // --- User account link (D4) ----------------------------------------------
  // Same criterion as the auto-link at creation: if an account with the new
  // email exists and the ficha has no link, adopt it. If the ficha already has
  // a link, nothing is touched (users.email is login identity, out of scope).
  const userRepo = AppDataSource.getRepository(User);
  let userLinked = false;
  if (!participant.userId) {
    const matchingUser = await userRepo
      .createQueryBuilder("user")
      .where("LOWER(user.email) = :email", { email: newEmailLower })
      .getOne();
    if (matchingUser) {
      participant.userId = matchingUser.id;
      userLinked = true;
    }
  }
  // Does an account still carry the OLD address? That account points at a
  // mailbox its owner does not control; fixing users.email is a separate flow.
  let userWithOldEmail = false;
  if (oldEmailLower) {
    const staleUser = await userRepo
      .createQueryBuilder("user")
      .where("LOWER(user.email) = :email", { email: oldEmailLower })
      .getOne();
    userWithOldEmail = !!staleUser;
  }

  // --- Persist ---------------------------------------------------------------
  participant.email = newEmail;
  participant.lastUpdatedDate = new Date();
  let saved: Participant;
  try {
    saved = await repo.save(participant);
  } catch (err) {
    // Race or an edge the pre-checks missed (e.g. same retreat with the same
    // COALESCE(gender,'')): surface the unique index as a 409, not a 500.
    const msg = err instanceof Error ? err.message : String(err);
    if (/UNIQUE constraint failed|UQ_participants_email_retreat/i.test(msg)) {
      throw new ParticipantEmailChangeError(
        "EMAIL_UNIQUE_VIOLATION",
        "otra ficha de este retiro ya usa ese correo (índice único); revísala antes de volver a intentar",
      );
    }
    throw err;
  }

  // Reciprocal link, same as createParticipant: the matched user adopts this
  // ficha if it had none. Only after the save, so a failed save leaves no
  // side effects on the user row.
  if (userLinked) {
    await userRepo
      .createQueryBuilder()
      .update(User)
      .set({ participantId: saved.id })
      .where("id = :id AND participantId IS NULL", { id: saved.userId })
      .execute();
  }

  // --- Community overlays (D5) ----------------------------------------------
  // An overlay email equal to the old address keeps winning over the
  // participant (resolveMemberProfile), so the community would keep writing to
  // the wrong mailbox forever. Clear those overlays to null so the fallback
  // picks up the corrected address.
  const memberRepo = AppDataSource.getRepository(CommunityMember);
  const members = await memberRepo.find({ where: { participantId: saved.id } });
  const overlayIdsToClear = members
    .filter((m) => (m.email ?? "").trim().toLowerCase() === oldEmailLower)
    .map((m) => m.id);
  if (overlayIdsToClear.length > 0) {
    await memberRepo.update(overlayIdsToClear, { email: null });
  }

  // --- Message queue (D6) ---------------------------------------------------
  // scheduled_message freezes resolvedContact (with the email) when queued, so
  // pending rows would keep leaving for the old address.
  // regenerateQueuedForRetreat is the existing audited remedy; it works per
  // retreat, so run it for every ACTIVE retreat of this participant. "Active"
  // uses the same TZ-aware rule as the message engine (the retreat lives its
  // last day in its own timezone) — plus any retreat, closed or not, where
  // THIS participant still has undispatched rows: days_after_retreat sequences
  // keep dispatching AFTER_RETREAT_GRACE_DAYS past the end (and WhatsApp rows
  // sit in the coordinator's tray as `queued`), so those frozen rows must not
  // keep leaving for the old address either.
  const queueRegenerated: ChangeParticipantEmailEffects["queueRegenerated"] = [];
  const retreatRepo = AppDataSource.getRepository(Retreat);
  const smRepo = AppDataSource.getRepository(ScheduledMessage);
  const undispatchedRetreatIds = new Set(
    (
      await smRepo.find({
        where: {
          participantId: saved.id,
          status: In(["pending", "processing", "queued"]),
        },
        select: { retreatId: true },
      })
    ).map((m) => m.retreatId),
  );
  const retreatIds = [
    ...new Set([
      ...participations.map((rp) => rp.retreatId),
      ...undispatchedRetreatIds,
    ]),
  ];
  if (retreatIds.length > 0) {
    const retreats = await retreatRepo.find({ where: { id: In(retreatIds) } });
    for (const retreat of retreats) {
      if (
        messageSequenceService.isRetreatClosed(retreat, undefined) &&
        !undispatchedRetreatIds.has(retreat.id)
      ) {
        continue;
      }
      try {
        const r = await messageSequenceService.regenerateQueuedForRetreat(retreat.id);
        queueRegenerated.push({ retreatId: retreat.id, ...r });
      } catch (err) {
        // The email is already corrected; a failed regeneration must not fail
        // the request. The remedy stays available by hand per retreat.
        console.error(
          `[participantService] queue regeneration failed for retreat ${retreat.id} after email change:`,
          err,
        );
      }
    }
  }

  // Hashes only — the plaintext email never enters the audit log.
  void domainAuditService.log({
    action: DomainAuditAction.PARTICIPANT_EMAIL_CHANGE,
    resourceType: "participant",
    resourceId: saved.id,
    retreatId: contextRetreatId ?? saved.retreatId ?? null,
    metadata: {
      oldEmailHash: emailAuditHash(oldEmail),
      newEmailHash: emailAuditHash(newEmail),
      userLinked,
      userWithOldEmail,
      overlaysCleared: overlayIdsToClear.length,
      queueRegenerated,
      spouseShareRetreats,
    },
  });

  return {
    participant: { id: saved.id, email: saved.email },
    changed: true,
    effects: {
      userLinked,
      userWithOldEmail,
      overlaysCleared: overlayIdsToClear.length,
      queueRegenerated,
      spouseShareRetreats,
    },
  };
};
