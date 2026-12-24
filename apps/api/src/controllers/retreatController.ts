import { Request, Response, NextFunction } from "express";
import {
  getRetreatsForUser,
  createRetreat as createRetreatService,
  deleteRetreat as deleteRetreatService,
  getRetreatDeletionImpact as getRetreatDeletionImpactService,
  findById,
  findBySlug,
  findPublicRetreats,
  isSlugAvailable,
  update,
  refreshRetreatBedsFromHouse,
} from "../services/retreatService";
import { isRetreatPast } from "../services/participantService";
import { listShirtTypes } from "../services/shirtTypeService";
import { countAiAssistantRefusals, countAiAssistantRefusalsByRetreat } from "../services/aiAssistantService";
import {
  AuthenticatedRequest,
  authorizationService,
  ensureRetreatAccess,
} from "../middleware/authorization";
import { CommunityService } from "../services/communityService";
import { AppDataSource } from "../data-source";
import { Retreat } from "../entities/retreat.entity";
import { Participant } from "../entities/participant.entity";
import { RetreatParticipant } from "../entities/retreatParticipant.entity";
import {
  retreatMemoryService,
  presignRetreatMemoryUrls,
  presignMemoryPhoto,
  tablePhotosForRetreats,
} from "../services/retreatMemoryService";
import { s3Service } from "../services/s3Service";
import {
	cloneFromRetreat as cloneRetreatSections,
	RetreatCloneError,
} from "../services/retreatCloneService";

export const getAllRetreats = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = (req as any).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    // Only return retreats the user has access to
    const retreats = await getRetreatsForUser(userId);
    await Promise.all(retreats.map(presignRetreatMemoryUrls));
    const refusals = await countAiAssistantRefusalsByRetreat(retreats.map((retreat: any) => retreat.id));
    res.json(
      retreats.map((retreat: any) => ({
        ...retreat,
        aiAssistantRefusals: refusals.get(retreat.id) ?? 0,
      })),
    );
  } catch (error) {
    next(error);
  }
};

export const getRetreatById = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const retreat = await findById(req.params.id);
    if (!retreat) {
      return res.status(404).json({ message: "Retreat not found" });
    }
    // `retreat:read` is held by the default role of every account, so this route
    // answers anyone signed in. Whoever has no place in the retreat gets what the
    // public already sees of it — the flyer data when it is public, name and
    // dates otherwise — never the full record or the signed memory photos.
    // Same two doors as the retreat list (getRetreatsForUser): a role in the
    // retreat, or having created it.
    const userId = (req as any).user?.id;
    const belongs =
      !!userId &&
      (retreat.createdBy === userId ||
        (await authorizationService.hasRetreatAccess(userId, retreat.id)));
    if (!belongs) {
      if (retreat.isPublic) {
        return res.json(buildPublicRetreatDetail(retreat, await listShirtTypes(retreat.id)));
      }
      return res.json({
        id: retreat.id,
        parish: retreat.parish,
        startDate: retreat.startDate,
        endDate: retreat.endDate,
        isPublic: false,
      });
    }
    const found = await presignRetreatMemoryUrls(retreat);
    res.json({ ...found, aiAssistantRefusals: await countAiAssistantRefusals(retreat.id) });
  } catch (error) {
    next(error);
  }
};

export const getPublicRetreats = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    // Find all public retreats starting in the future
    const retreats = await findPublicRetreats();
    // Whitelist mínimo para la tarjeta del listado en el landing (nombre,
    // ciudad, fechas). Costo/forma de pago/teléfonos/notas de apertura y
    // cierre viajan solo en el detalle de un retiro concreto
    // (getRetreatByIdPublic) — ver docstring de buildPublicRetreatDetail.
    res.json(
      retreats.map((r) => ({
        id: r.id,
        parish: r.parish,
        startDate: r.startDate,
        endDate: r.endDate,
        slug: r.slug ?? null,
        retreat_type: r.retreat_type ?? null,
        // Retiros "Anunciados" (isPublic sin registrationOpen) pintan el badge
        // de Próximamente y deshabilitan los CTAs del volante.
        registrationOpen: r.registrationOpen ?? true,
        house: r.house ? { city: r.house.city ?? null, state: r.house.state ?? null } : null,
      })),
    );
  } catch (error) {
    next(error);
  }
};

export const getActiveRetreats = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { findActiveRetreats } = await import("../services/retreatService");
    const retreats = await findActiveRetreats();
    res.json({ active: retreats.length > 0, retreats });
  } catch (error) {
    next(error);
  }
};

/**
 * DTO de un retiro público, compartido por `getRetreatByIdPublic` y
 * `getRetreatBySlugPublic` — el detalle de UN retiro concreto.
 *
 * Incluye costo/forma de pago/teléfonos de contacto/notas de apertura y
 * cierre a propósito: `PublicRetreatFlyerModal.vue` los muestra igual que
 * un volante físico de retiro los mostraría. La diferencia con un volante de
 * papel es que aquí SOLO se sirven al pedir el detalle de un retiro
 * específico (por id o slug) — nunca en el listado (`getPublicRetreats`),
 * que antes devolvía la entidad completa y permitía juntar de un jalón el
 * costo/pago/teléfonos de TODOS los retiros públicos sin que nadie hubiera
 * abierto el volante de ninguno (material listo para suplantar a la
 * organización pidiendo depósitos). Ver skill security-best-practices,
 * sección "Endpoints públicos: whitelist de campos".
 */
function buildPublicRetreatDetail(
  retreat: Retreat,
  shirtTypes: Awaited<ReturnType<typeof listShirtTypes>>,
) {
  return {
    id: retreat.id,
    parish: retreat.parish,
    isPublic: retreat.isPublic,
    // Drives the "registration opens soon" screen on the public registration
    // views (announced retreat: listed on the landing, sign-up not open yet).
    registrationOpen: retreat.registrationOpen ?? true,
    startDate: retreat.startDate,
    endDate: retreat.endDate,
    isRegistrationClosed: isRetreatPast(retreat.endDate),
    flyer_options: retreat.flyer_options || {},
    slug: retreat.slug,
    // Drives the redirect away from the built-in walker form when the parish
    // runs its own registration.
    externalRegistrationUrl: retreat.externalRegistrationUrl ?? null,
    country: retreat.house?.country ?? null,
    // El registro público de parejas se activa con retreat_type='couples'.
    retreat_type: retreat.retreat_type ?? null,
    // Valor por comida: el registro solo pregunta comidas si es > 0.
    mealCost: retreat.mealCost ?? null,
    shirtTypes,
    // --- Datos del volante público (ver docstring de la función) ---
    retreat_number_version: retreat.retreat_number_version ?? null,
    walkerArrivalTime: retreat.walkerArrivalTime ?? null,
    cost: retreat.cost ?? null,
    paymentInfo: retreat.paymentInfo ?? null,
    paymentMethods: retreat.paymentMethods ?? null,
    openingNotes: retreat.openingNotes ?? null,
    closingNotes: retreat.closingNotes ?? null,
    thingsToBringNotes: retreat.thingsToBringNotes ?? null,
    contactPhones: retreat.contactPhones ?? null,
    house: retreat.house
      ? {
          address1: retreat.house.address1 ?? null,
          address2: retreat.house.address2 ?? null,
          city: retreat.house.city ?? null,
          state: retreat.house.state ?? null,
          zipCode: retreat.house.zipCode ?? null,
          country: retreat.house.country ?? null,
          googleMapsUrl: retreat.house.googleMapsUrl ?? null,
        }
      : null,
  };
}

export const getRetreatByIdPublic = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const retreat = await findById(req.params.id);
    // SECURITY: sin login. `buildPublicRetreatDetail` incluye paymentInfo,
    // contactPhones y la dirección de la casa — nunca servirlos para un
    // retiro que la organización no marcó público (createParticipant exige
    // lo mismo, ver RETREAT_NOT_PUBLIC en assertRetreatAcceptsRegistrations).
    if (!retreat || !retreat.isPublic) {
      return res.status(404).json({ message: "Retreat not found" });
    }
    const shirtTypes = await listShirtTypes(retreat.id);
    // Return all flyer data needed for registration form
    res.json(buildPublicRetreatDetail(retreat, shirtTypes));
  } catch (error) {
    next(error);
  }
};

export const getRetreatBySlugPublic = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const retreat = await findBySlug(req.params.slug);
    // SECURITY: mismo guard que getRetreatByIdPublic — ver comentario ahí.
    if (!retreat || !retreat.isPublic) {
      return res.status(404).json({ message: "Retreat not found" });
    }
    const shirtTypes = await listShirtTypes(retreat.id);
    res.json(buildPublicRetreatDetail(retreat, shirtTypes));
  } catch (error) {
    next(error);
  }
};

export const checkSlugAvailability = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { slug } = req.params;
    const excludeId = req.query.excludeId as string | undefined;
    const available = await isSlugAvailable(slug, excludeId);
    res.json({ available });
  } catch (error) {
    next(error);
  }
};

/**
 * Un retiro PUEDE pertenecer a una comunidad (`retreat.communityId`), y ese
 * vínculo es lo que autoriza a la pantalla de mesas a leer la asistencia a
 * reuniones del equipo servidor. Por eso ponerlo no puede ser libre: quien lo
 * hace tiene que administrar esa comunidad. Sin esta comprobación, cualquiera
 * con `retreat:update` podría colgar su retiro de una comunidad ajena — la
 * lectura seguiría protegida por `requireCommunityAccess`, pero el vínculo
 * falso ensucia el modelo y sostiene una escalada futura.
 *
 * Desvincular (`null`) no requiere permisos de comunidad: soltar el vínculo no
 * da acceso a nada.
 */
const assertCanLinkCommunity = async (
  body: Record<string, unknown>,
  userId: string | undefined,
): Promise<void> => {
  if (!("communityId" in body)) return;
  const communityId = body.communityId;
  if (communityId == null) return;
  if (!userId) {
    const error: any = new Error("Unauthorized");
    error.statusCode = 401;
    throw error;
  }
  const isSuperadmin = await authorizationService.hasRole(userId, "superadmin");
  // Instanciado aquí y no a nivel de módulo: CommunityService resuelve sus
  // repositorios en el constructor, y el harness de Jest reemplaza
  // AppDataSource despues del import — capturarlos al importar deja el
  // servicio hablando con la base equivocada.
  const role = await new CommunityService().getViewerRoleForCommunity(
    userId,
    String(communityId),
    isSuperadmin,
  );
  if (!role) {
    const error: any = new Error(
      "No administras esa comunidad, así que no puedes vincularle este retiro",
    );
    error.statusCode = 403;
    throw error;
  }
};

export const updateRetreat = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = (req as any).user?.id;
    const retreatId = req.params.id;
    const body = req.body ?? {};

    // A full edit demands retreat:update in THIS retreat, not merely
    // somewhere. Round 3 (2026-12-10) closes a bypass of the round-2 check:
    // it keyed the exception on "communityId" being present, so ANY body
    // carrying that key skipped the crossing entirely — and an unlink
    // (communityId: null) also skipped assertCanLinkCommunity, letting anyone
    // with retreat:update elsewhere rewrite every field of any retreat.
    const canEditRetreat = await authorizationService.hasPermissionInRetreat(
      userId,
      retreatId,
      "retreat:update",
    );
    if (!canEditRetreat) {
      // Narrow door for community admins that don't belong to the retreat:
      // they may change ONLY the link of their own community, nothing else.
      const keys = Object.keys(body);
      const isPureLinkChange = keys.length === 1 && keys[0] === "communityId";
      if (!isPureLinkChange) {
        return res.status(403).json({ message: "Forbidden" });
      }
      if (body.communityId != null) {
        // Link: the caller must administer the TARGET community.
        await assertCanLinkCommunity(body, userId);
      } else {
        // Unlink: the caller must administer the community being removed.
        const current = await findById(retreatId);
        if (!current) {
          return res.status(404).json({ message: "Retreat not found" });
        }
        if (current.communityId == null) {
          return res.status(403).json({ message: "Forbidden" });
        }
        await assertCanLinkCommunity({ communityId: current.communityId }, userId);
      }
      const linked = await update(retreatId, { communityId: body.communityId }, false);
      if (!linked) {
        return res.status(404).json({ message: "Retreat not found" });
      }
      return res.json(linked);
    }

    const refreshBeds = req.query.refreshBeds === "true";
    await assertCanLinkCommunity(body, userId);
    const retreat = await update(retreatId, body, refreshBeds);
    if (!retreat) {
      return res.status(404).json({ message: "Retreat not found" });
    }
    res.json(retreat);
  } catch (error: any) {
    if (error.statusCode === 409 || error.statusCode === 403 || error.statusCode === 401) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    next(error);
  }
};

/**
 * POST /retreats/:id/clone-from — copia secciones configurables de un retiro
 * anterior (mesas, responsabilidades, MAM, inventario, …) a este retiro.
 * Solo en retiros sin participantes inscritos; cada sección reemplaza los
 * defaults sembrados al crear.
 */
export const cloneRetreatFrom = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    // The target is written: full crossing (retreat:update in THIS retreat).
    if (!(await ensureRetreatAccess(req, res, req.params.id))) return;
    // The source is only read. Round 2 demanded retreat:update there too and
    // broke the normal clone flow — the coordinator of the new retreat is
    // often just a member of the previous one. Reading its configuration
    // needs retreat:read in the source (every retreat role has it).
    const { sourceRetreatId, sections } = req.body;
    if (
      !(await authorizationService.hasPermissionInRetreat(
        (req as any).user?.id,
        sourceRetreatId,
        "retreat:read",
      ))
    ) {
      return res.status(403).json({ message: "No tienes acceso al retiro de origen" });
    }
    const result = await cloneRetreatSections(
      req.params.id,
      sourceRetreatId,
      sections,
      (req as any).user?.id,
    );
    res.json(result);
  } catch (error: any) {
    if (error instanceof RetreatCloneError) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    next(error);
  }
};

export const deleteRetreat = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = (req as any).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    // Retreat-scoped crossing (fix 2026-12-08, round 2).
    if (!(await ensureRetreatAccess(req, res, req.params.id))) return;
    await deleteRetreatService(req.params.id, { id: userId });
    res.status(204).send();
  } catch (error: any) {
    const status = error?.statusCode;
    if (status === 404 || status === 403 || status === 409) {
      return res.status(status).json({ message: error.message });
    }
    next(error);
  }
};

export const getRetreatDeletionImpact = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    // Crossing BEFORE the lookup: answering 404 for a missing retreat and
    // 403 for an existing one tells a caller without access which ids exist.
    if (!(await ensureRetreatAccess(req, res, req.params.id))) return;
    const retreat = await findById(req.params.id);
    if (!retreat) {
      return res.status(404).json({ message: "Retreat not found" });
    }
    const impact = await getRetreatDeletionImpactService(req.params.id);
    res.json(impact);
  } catch (error) {
    next(error);
  }
};

export const createRetreat = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    await assertCanLinkCommunity(req.body, userId);

    // Add creator to the retreat data
    const retreatData = {
      ...req.body,
      createdBy: userId,
    };

    const newRetreat = await createRetreatService(retreatData);

    // Automatically assign admin role to the creator for this retreat
    // Note: Temporarily disabled to isolate 500 error
    // try {
    // 	await retreatRoleService.inviteUserToRetreat(newRetreat.id, req.user!.email, 'admin', userId);
    // } catch (roleError) {
    // 	console.error('Error assigning admin role to retreat creator:', roleError);
    // 	// Don't fail the retreat creation if role assignment fails
    // }

    res.status(201).json(newRetreat);
  } catch (error: any) {
    // 403/401 salen de `assertCanLinkCommunity`. El errorHandler global solo
    // traduce el 413, así que sin esto un vínculo a comunidad ajena responde
    // 500 en vez del 403 con su explicación (mismo catch que updateRetreat).
    if (error.statusCode === 409 || error.statusCode === 403 || error.statusCode === 401) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    next(error);
  }
};

export const exportRoomLabelsToDocx = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id: retreatId } = req.params;

    // Validate retreatId is a valid UUID
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        retreatId,
      )
    ) {
      return res.status(400).json({ message: "Invalid retreat ID" });
    }

    // Retreat-scoped crossing (fix 2026-12-08, round 2, audit H7).
    if (!(await ensureRetreatAccess(req, res, retreatId))) return;

    // Import the service function to avoid circular dependencies
    const { exportRoomLabelsToDocx } = await import("../services/roomService");
    const buffer = await exportRoomLabelsToDocx(retreatId);

    // Set headers for file download
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="etiquetas-habitaciones-${retreatId}.docx"`,
    );
    res.setHeader("Content-Length", buffer.length);

    // Send the file
    res.send(buffer);
  } catch (error: any) {
    console.error("Error exporting room labels to DOCX:", error);
    next(error);
  }
};

export const exportBadgesToDocx = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id: retreatId } = req.params;

    // Validate retreatId is a valid UUID
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        retreatId,
      )
    ) {
      return res.status(400).json({ message: "Invalid retreat ID" });
    }

    // Retreat-scoped crossing (fix 2026-12-08, round 2, audit H7).
    if (!(await ensureRetreatAccess(req, res, retreatId))) return;

    // Import the service function to avoid circular dependencies
    const { exportBadgesToDocx } = await import("../services/badgeService");
    const buffer = await exportBadgesToDocx(retreatId);

    if (!buffer) {
      return res.status(404).json({
        message:
          "No se pudieron generar los gafetes. Verifica que hay participantes asignados.",
      });
    }

    // Set headers for file download
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="gafetes-participantes-${retreatId}.docx"`,
    );
    res.setHeader("Content-Length", buffer.length);

    // Send the file
    res.send(buffer);
  } catch (error: any) {
    console.error("Error exporting badges to DOCX:", error);
    next(error);
  }
};

// ---------------------------------------------------------------------------
// Legacy single-value endpoints (kept for cached clients). They now delegate
// to the gallery service so the new child tables stay the source of truth.
// ---------------------------------------------------------------------------

export const uploadRetreatMemoryPhoto = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id: retreatId } = req.params;
    const { photoData } = req.body;

    if (!photoData) {
      return res.status(400).json({ message: "photoData is required" });
    }

    const retreat = await findById(retreatId);
    if (!retreat) {
      return res.status(404).json({ message: "Retreat not found" });
    }

    const photo = await retreatMemoryService.addPhoto(retreatId, photoData);
    res.json({ memoryPhotoUrl: await s3Service.presignPrivateUrl(photo.url) });
  } catch (error) {
    next(error);
  }
};

export const updateRetreatMemory = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id: retreatId } = req.params;
    const { musicPlaylistUrl } = req.body;

    const retreat = await findById(retreatId);
    if (!retreat) {
      return res.status(404).json({ message: "Retreat not found" });
    }

    if (musicPlaylistUrl) {
      await retreatMemoryService.addSong(retreatId, { url: musicPlaylistUrl });
    }

    const refreshed = await findById(retreatId);
    res.json({
      musicPlaylistUrl: refreshed?.musicPlaylistUrl,
      memoryPhotoUrl: await s3Service.presignPrivateUrl(refreshed?.memoryPhotoUrl),
    });
  } catch (error) {
    next(error);
  }
};

// ---------------------------------------------------------------------------
// Gallery endpoints (multiple photos + songs, with a designated primary).
// ---------------------------------------------------------------------------

export const getRetreatMemories = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id: retreatId } = req.params;
    const memories = await retreatMemoryService.listMemories(retreatId);
    res.json(memories);
  } catch (error) {
    next(error);
  }
};

export const addRetreatMemoryPhoto = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id: retreatId } = req.params;
    const { photoData } = req.body;
    if (!photoData) {
      return res.status(400).json({ message: "photoData is required" });
    }
    const photo = await retreatMemoryService.addPhoto(retreatId, photoData);
    res.status(201).json(await presignMemoryPhoto(photo));
  } catch (error) {
    next(error);
  }
};

export const deleteRetreatMemoryPhoto = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id: retreatId, photoId } = req.params;
    await retreatMemoryService.deletePhoto(retreatId, photoId);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
};

export const setPrimaryRetreatMemoryPhoto = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id: retreatId, photoId } = req.params;
    await retreatMemoryService.setPrimaryPhoto(retreatId, photoId);
    const memories = await retreatMemoryService.listMemories(retreatId);
    res.json(memories);
  } catch (error) {
    next(error);
  }
};

export const addRetreatMemorySong = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id: retreatId } = req.params;
    const { url, title } = req.body;
    const song = await retreatMemoryService.addSong(retreatId, { url, title });
    res.status(201).json(song);
  } catch (error) {
    next(error);
  }
};

export const updateRetreatMemorySong = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id: retreatId, songId } = req.params;
    const { url, title } = req.body;
    const song = await retreatMemoryService.updateSong(retreatId, songId, { url, title });
    res.json(song);
  } catch (error) {
    next(error);
  }
};

export const deleteRetreatMemorySong = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id: retreatId, songId } = req.params;
    await retreatMemoryService.deleteSong(retreatId, songId);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
};

export const setPrimaryRetreatMemorySong = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id: retreatId, songId } = req.params;
    await retreatMemoryService.setPrimarySong(retreatId, songId);
    const memories = await retreatMemoryService.listMemories(retreatId);
    res.json(memories);
  } catch (error) {
    next(error);
  }
};

// Import every minute-by-minute item's music into the gallery. Only allowed
// once the retreat has ended.
export const importRetreatMemorySongsFromMam = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id: retreatId } = req.params;
    const retreat = await findById(retreatId);
    if (!retreat) {
      return res.status(404).json({ message: "Retreat not found" });
    }
    if (!isRetreatPast(retreat.endDate)) {
      return res
        .status(400)
        .json({ message: "El retiro aún no ha terminado." });
    }

    const { imported, skipped } =
      await retreatMemoryService.importSongsFromMam(retreatId);
    const memories = await retreatMemoryService.listMemories(retreatId);
    res.json({ imported, skipped, songs: memories.songs });
  } catch (error) {
    next(error);
  }
};

export const getAttendedRetreats = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = (req as any).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const participantRepo = AppDataSource.getRepository(Participant);
    const retreatParticipantRepo =
      AppDataSource.getRepository(RetreatParticipant);

    // Source 1: legacy/per-retreat participants table linked by userId
    const participants = await participantRepo.find({
      where: { userId },
      relations: ["retreat", "retreat.memoryPhotos", "retreat.memorySongs"],
    });

    // Source 2: retreat_participants junction (a single participant may
    // attend multiple retreats via this table)
    const retreatParticipations = await retreatParticipantRepo.find({
      where: { userId },
      relations: ["retreat", "retreat.memoryPhotos", "retreat.memorySongs"],
    });

    const retreatsById = new Map<string, Retreat>();
    for (const p of participants) {
      if (p.retreat) retreatsById.set(p.retreat.id, p.retreat);
    }
    for (const rp of retreatParticipations) {
      if (rp.retreat) retreatsById.set(rp.retreat.id, rp.retreat);
    }

    const attended = Array.from(retreatsById.values());
    await Promise.all(attended.map(presignRetreatMemoryUrls));
    // Table photos (spec table-memory-photo) join each retreat's gallery; they
    // come back already presigned, so they are appended after the presign pass
    // instead of going through it twice. One batched query for all attended
    // retreats (spec tables-second-cycle D3) instead of one per retreat.
    const tablePhotosByRetreat = await tablePhotosForRetreats(
      attended.map((r) => r.id),
    );
    for (const retreat of attended) {
      const tablePhotos = tablePhotosByRetreat.get(retreat.id) ?? [];
      if (tablePhotos.length > 0) {
        (retreat as any).memoryPhotos = [
          ...(retreat.memoryPhotos ?? []),
          ...tablePhotos,
        ];
      }
    }
    res.json(attended);
  } catch (error) {
    next(error);
  }
};

export const refreshRetreatBeds = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id } = req.params;
    const retreat = await findById(id);
    if (!retreat) {
      return res.status(404).json({ message: "Retreat not found" });
    }
    // Retreat-scoped crossing (fix 2026-12-08, round 2): retreat:update in THIS retreat.
    if (!(await ensureRetreatAccess(req, res, retreat.id))) return;
    if (!retreat.houseId) {
      return res.status(400).json({ message: "Retreat has no house assigned" });
    }
    await refreshRetreatBedsFromHouse(id, retreat.houseId);
    const { autoAssignBedsForRetreat } = await import(
      "../services/participantService"
    );
    await autoAssignBedsForRetreat(id);
    res.json({ message: "Retreat beds refreshed successfully" });
  } catch (error) {
    next(error);
  }
};
