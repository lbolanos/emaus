import axios from "axios";
import { useToast } from "@repo/ui";
import type {
  TableMesa,
  RetreatCloneResult,
  RetreatCloneSections,
  Community,
  CommunityMember,
  ImportMembersSkip,
  CommunityMeeting,
  CommunityAdmin,
  CommunityAttendance,
  CommunityAttendanceStats,
  RetreatServerAttendance,
  DuplicateCandidate,
  MergePreview,
  CommunityDuplicateDismissal,
  MemberState,
  MessageTemplate,
  SavedSegment,
  SegmentFilters,
  MessageSequence,
  GlobalMessageSequence,
  ParticipantFollowUp,
  CrmTask,
  FollowUpStatus,
  ParticipantNote,
  TimelineEvent,
  SequenceStepPreview,
  Retreat,
  Participant,
  FlyerTemplate,
  Letter,
  LetterAttachment,
  LetterFolderRow,
  LetterMailboxRow,
  LetterPrintBatchEntry,
  LetterStatus,
} from "@repo/types";
import type { AssignmentDocumentsData } from "@repo/utils";
import { setupCsrfInterceptor } from "@/utils/csrf";
import { getApiUrl } from "@/config/runtimeConfig";
import { isOfflineModeEnabled } from "@/offline/flag";
import {
  answerFromCache,
  applyOverlay,
  getCacheUser,
  matchCacheableRoute,
  OfflineNoDataError,
  pathOf,
  saveResponse,
  waitForOverlay,
  type RequestLike,
} from "@/offline/readCache";
import {
  connectivity,
  isNetworkError,
  reportNetworkFailure,
  reportSuccess,
} from "@/offline/connectivity";
import { enqueue, newIdempotencyKey } from "@/offline/outbox";
import { matchQueueable, type OutboxMeta, type QueueableMatch } from "@/offline/outboxKinds";
import { noteQueuedWrite } from "@/offline/queuedToast";

// Helper de mensajes de error legibles (módulo puro, sin side-effects).
export { apiErrorMessage } from "./apiError";

// Extend axios request config to include metadata
declare module "axios" {
  interface InternalAxiosRequestConfig {
    metadata?: {
      startTime?: number;
    };
  }
}

export const api = axios.create({
  baseURL: getApiUrl(),
  withCredentials: true,
  headers: {
    "Content-Type": "application/json",
  },
});

// Apply CSRF interceptor to this axios instance
setupCsrfInterceptor(api);

// Response interceptor for error handling
api.interceptors.response.use(
  (response) => {
    // Handle rotated CSRF token
    const newToken = response.headers["x-csrf-token-new"];
    if (newToken) {
      sessionStorage.setItem("csrfToken", newToken);
    }

    return response;
  },
  (error) => {
    const { toast } = useToast();

    if (error.response?.status === 401) {
      // Unauthorized - clear auth state
      //authStore.logout();
      toast({
        title: "Sesión expirada",
        description:
          "Tu sesión ha expirado. Por favor inicia sesión nuevamente.",
        variant: "destructive",
      });
    }
    // 403 errors are handled individually by stores/components to avoid toast spam

    return Promise.reject(error);
  },
);

// ── Working without signal (specs/offline-mode, M2) ─────────────────────────
// The GETs of the retreat views (offline/readCache.ts) get a timeout — with a bad
// signal a request can otherwise hang until nginx gives up at 60 s — and their
// answers are saved on the device. When one of them fails for lack of signal,
// the saved answer is returned instead, marked `fromCache`.
const READ_TIMEOUT_MS = 15_000;

api.interceptors.request.use((config) => {
  if (
    isOfflineModeEnabled() &&
    !config.timeout &&
    matchCacheableRoute(config as RequestLike)
  ) {
    config.timeout = READ_TIMEOUT_MS;
  }
  return config;
});

api.interceptors.response.use(
  async (response) => {
    reportSuccess();
    // Only with a session: public pages never touch the device storage.
    if (isOfflineModeEnabled() && getCacheUser() && matchCacheableRoute(response.config as RequestLike)) {
      // Save the server's truth; show it with the writes still waiting on top.
      void saveResponse(response.config as RequestLike, response.data);
      await waitForOverlay().catch(() => {});
      response.data = applyOverlay(response.config as RequestLike, response.data);
    }
    return response;
  },
  async (error) => {
    if (error?.response) {
      // The server answered (even with an error): there is connection.
      reportSuccess();
      return Promise.reject(error);
    }
    if (isNetworkError(error)) reportNetworkFailure();
    if (!isOfflineModeEnabled() || !error?.config) return Promise.reject(error);
    const answer = await answerFromCache(error.config as RequestLike, error);
    if (answer === null) return Promise.reject(error);
    if (answer instanceof OfflineNoDataError) return Promise.reject(answer);
    return answer;
  },
);

// ── Writes that can wait for signal (specs/offline-mode, M4) ─────────────────
// The 11 writes of offline/outboxKinds.ts always travel with an Idempotency-Key
// and the device time. Without signal they are queued on the device and the
// caller gets the answer it expects (status 202, `queued: true`); with a bad
// signal, a write that gets no answer within 10 s is queued with the SAME key, so
// if the first attempt did reach the server the resend is replayed, not repeated.
const WRITE_TIMEOUT_MS = 10_000;

interface OfflineOpConfig {
  key: string;
  occurredAt: string;
  path: string;
  match: QueueableMatch;
  /** Label data set by the caller via `config.offlineMeta`; never sent to the server. */
  meta?: Partial<OutboxMeta>;
}

const parseBody = (data: unknown): any => {
  if (typeof data !== "string") return data;
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
};

async function queueWrite(config: any) {
  const op: OfflineOpConfig = config.offlineOp;
  const { response } = await enqueue({
    match: op.match,
    method: config.method,
    path: op.path,
    body: parseBody(config.data),
    key: op.key,
    occurredAt: op.occurredAt,
    meta: op.meta,
  });
  // The screen's next toast says "saved on the phone" (or the queue shows its own).
  noteQueuedWrite();
  return {
    data: response,
    status: 202,
    statusText: "Queued offline",
    headers: {},
    config,
    request: {},
    queued: true,
  };
}

api.interceptors.request.use((config) => {
  const cfg = config as any;
  if (!isOfflineModeEnabled() || cfg.outboxReplay) return config;
  const path = pathOf(cfg as RequestLike);
  const body = parseBody(cfg.data);
  const match = matchQueueable(cfg.method, path, body);
  if (!match) return config;

  const occurredAt = new Date().toISOString();
  const key = newIdempotencyKey();
  config.headers["Idempotency-Key"] = key;
  config.headers["X-Client-Time"] = occurredAt;
  if (match.def.stampBody) cfg.data = { ...(body ?? {}), occurredAt };
  if (!config.timeout) config.timeout = WRITE_TIMEOUT_MS;
  cfg.offlineOp = { key, occurredAt, path, match, meta: cfg.offlineMeta } satisfies OfflineOpConfig;

  if (!connectivity.online) {
    // Known to be offline: do not even try (and do not wait for a CSRF token).
    cfg.offlineQueued = true;
    cfg.adapter = (adapterConfig: any) => queueWrite(adapterConfig);
  }
  return config;
});

api.interceptors.response.use(undefined, async (error) => {
  const cfg = error?.config as any;
  if (!cfg?.offlineOp || error?.response || !isNetworkError(error)) {
    return Promise.reject(error);
  }
  try {
    return await queueWrite(cfg);
  } catch {
    return Promise.reject(error);
  }
});

export default api;

// TableMesa API functions
export const getTablesByRetreat = async (
  retreatId: string,
): Promise<TableMesa[]> => {
  const response = await api.get(`/tables/retreat/${retreatId}`);
  return response.data;
};

/** Renames a table. The API only accepts `name`; it answers 409 if another table of the retreat uses it. */
export const updateTable = async (
  tableId: string,
  data: { name: string },
): Promise<TableMesa> => {
  const response = await api.put(`/tables/${tableId}`, data);
  return response.data;
};

/** Uploads or replaces the group photo of a table (spec table-memory-photo). */
export const uploadTablePhoto = async (
  tableId: string,
  photoData: string,
): Promise<TableMesa> => {
  const response = await api.put(`/tables/${tableId}/photo`, { photoData });
  return response.data;
};

/** Removes the group photo of a table (spec table-memory-photo). */
export const deleteTablePhoto = async (tableId: string): Promise<TableMesa> => {
  const response = await api.delete(`/tables/${tableId}/photo`);
  return response.data;
};

export const assignLeaderToTable = async (
  tableId: string,
  participantId: string,
  role: "lider" | "colider1" | "colider2",
): Promise<TableMesa> => {
  const response = await api.post(`/tables/${tableId}/leader/${role}`, {
    participantId,
  });
  return response.data;
};

export const assignWalkerToTable = async (
  tableId: string,
  participantId: string,
): Promise<TableMesa> => {
  const response = await api.post(`/tables/${tableId}/walkers`, {
    participantId,
  });
  return response.data;
};

export const unassignLeader = async (
  tableId: string,
  role: "lider" | "colider1" | "colider2",
): Promise<TableMesa> => {
  const response = await api.delete(`/tables/${tableId}/leader/${role}`);
  return response.data;
};

export const unassignWalker = async (
  tableId: string,
  walkerId: string,
): Promise<TableMesa> => {
  const response = await api.delete(`/tables/${tableId}/walkers/${walkerId}`);
  return response.data;
};

export const clearAllTables = async (retreatId: string): Promise<void> => {
  await api.post(`/tables/clear-all/${retreatId}`);
};

export const deleteEmptyTables = async (
  retreatId: string,
): Promise<{ deletedCount: number; deletedNames: string[] }> => {
  const response = await api.post(`/tables/delete-empty/${retreatId}`);
  return response.data;
};

export const exportTablesToDocx = async (retreatId: string): Promise<void> => {
  const response = await api.post(
    `/tables/export/${retreatId}`,
    {},
    {
      responseType: "blob",
    },
  );

  // Create a download link for the file
  const url = window.URL.createObjectURL(
    new Blob([response.data], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.setAttribute("download", `mesas-retiro-${retreatId}.docx`);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
};

// Vision Assignment API functions
export interface AssignmentProposal {
  idOnRetreat: number;
  participantId: string | null;
  participantName: string | null;
  tableName: string;
  tableId: string | null;
  valid: boolean;
  error?: string;
}

export interface AnalysisResult {
  proposals: AssignmentProposal[];
  unreadable: Array<{ description: string; possibleId?: number }>;
  notes: string;
}

export interface ExecutionResult {
  idOnRetreat: number;
  participantName: string;
  tableName: string;
  success: boolean;
  error?: string;
}

export const analyzeLotteryPhoto = async (
  retreatId: string,
  imageBase64: string,
  contentType: string,
): Promise<AnalysisResult> => {
  const response = await api.post("/vision-assignment/analyze", {
    imageBase64,
    contentType,
    retreatId,
  });
  return response.data;
};

export const executeLotteryAssignments = async (
  retreatId: string,
  assignments: Array<{
    participantId: string;
    tableId: string;
    idOnRetreat: number;
    participantName: string;
    tableName: string;
  }>,
): Promise<{ results: ExecutionResult[] }> => {
  const response = await api.post("/vision-assignment/execute", {
    retreatId,
    assignments,
  });
  return response.data;
};

// Service Teams API functions
import type { ServiceTeam } from "@repo/types";

export const getServiceTeamsByRetreat = async (
  retreatId: string,
): Promise<ServiceTeam[]> => {
  const response = await api.get(`/service-teams/retreat/${retreatId}`);
  return response.data;
};

export const createServiceTeam = async (data: any): Promise<ServiceTeam> => {
  const response = await api.post("/service-teams", data);
  return response.data;
};

export const updateServiceTeam = async (
  id: string,
  data: any,
): Promise<ServiceTeam> => {
  const response = await api.put(`/service-teams/${id}`, data);
  return response.data;
};

export const deleteServiceTeam = async (id: string): Promise<void> => {
  await api.delete(`/service-teams/${id}`);
};

export const addServiceTeamMember = async (
  teamId: string,
  participantId: string,
  role?: string,
  sourceTeamId?: string,
): Promise<ServiceTeam> => {
  const response = await api.post(`/service-teams/${teamId}/members`, {
    participantId,
    role,
    sourceTeamId,
  });
  return response.data;
};

export const removeServiceTeamMember = async (
  teamId: string,
  participantId: string,
): Promise<ServiceTeam> => {
  const response = await api.delete(
    `/service-teams/${teamId}/members/${participantId}`,
  );
  return response.data;
};

export const assignServiceTeamLeader = async (
  teamId: string,
  participantId: string,
  sourceTeamId?: string,
): Promise<ServiceTeam> => {
  const response = await api.put(`/service-teams/${teamId}/leader`, {
    participantId,
    sourceTeamId,
  });
  return response.data;
};

export const unassignServiceTeamLeader = async (
  teamId: string,
): Promise<ServiceTeam> => {
  const response = await api.delete(`/service-teams/${teamId}/leader`);
  return response.data;
};

export const initializeDefaultServiceTeams = async (
  retreatId: string,
): Promise<ServiceTeam[]> => {
  const response = await api.post(`/service-teams/initialize/${retreatId}`);
  return response.data;
};

export const exportServiceTeamsToDocx = async (
  retreatId: string,
): Promise<void> => {
  const response = await api.post(
    `/service-teams/export/${retreatId}`,
    {},
    { responseType: "blob" },
  );
  const url = window.URL.createObjectURL(
    new Blob([response.data], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.setAttribute("download", `equipos-servicio-${retreatId}.docx`);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
};

export const exportResponsibilitiesToDocx = async (
  retreatId: string,
): Promise<void> => {
  const response = await api.post(
    `/responsibilities/export/${retreatId}`,
    {},
    { responseType: "blob" },
  );
  const url = window.URL.createObjectURL(
    new Blob([response.data], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.setAttribute("download", `responsabilidades-${retreatId}.docx`);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
};

export const searchSpeakers = async (query: string, retreatId: string) => {
  const response = await api.get("/responsibilities/search-speakers", {
    params: { q: query, retreatId },
  });
  return response.data;
};

export const getPalanqueroOptions = async (
  retreatId: string,
): Promise<{ value: string; label: string }[]> => {
  const response = await api.get("/responsibilities/palanquero-options", {
    params: { retreatId },
  });
  return response.data;
};

export const getResponsibilityDocumentation = async (
  name: string,
): Promise<{ name: string; markdown: string } | null> => {
  try {
    const response = await api.get("/responsibilities/documentation", {
      params: { name },
    });
    return response.data;
  } catch (err: any) {
    if (err?.response?.status === 404) return null;
    throw err;
  }
};

export const listResponsibilityDocumentationKeys = async (): Promise<{
  charlas: string[];
  responsibilities: string[];
}> => {
  const response = await api.get("/responsibilities/documentation/keys");
  return response.data;
};

export const createAndAssignSpeaker = async (
  responsabilityId: string,
  data: {
    firstName: string;
    lastName: string;
    cellPhone?: string;
    email?: string;
    retreatId: string;
  },
) => {
  const response = await api.post(
    `/responsibilities/${responsabilityId}/create-speaker`,
    data,
  );
  return response.data;
};

export const refreshRetreatBedsFromHouse = async (
  retreatId: string,
): Promise<void> => {
  await api.post(`/retreats/${retreatId}/refresh-beds`, {});
};

/**
 * Copia secciones configurables (mesas, responsabilidades, MAM, inventario, …)
 * de un retiro anterior a uno recién creado. Cada sección seleccionada
 * reemplaza los defaults; la respuesta trae counts por sección y warnings.
 */
export const cloneRetreatSections = async (
  retreatId: string,
  sourceRetreatId: string,
  sections: RetreatCloneSections,
): Promise<RetreatCloneResult> => {
  const response = await api.post(`/retreats/${retreatId}/clone-from`, {
    sourceRetreatId,
    sections,
  });
  return response.data;
};

export const exportRoomLabelsToDocx = async (
  retreatId: string,
): Promise<void> => {
  const response = await api.post(
    `/retreats/${retreatId}/export-room-labels`,
    {},
    {
      responseType: "blob",
    },
  );

  // Create a download link for the file
  const url = window.URL.createObjectURL(
    new Blob([response.data], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.setAttribute("download", `etiquetas-habitaciones-${retreatId}.docx`);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
};

export const exportBadgesToDocx = async (retreatId: string): Promise<void> => {
  const response = await api.post(
    `/retreats/${retreatId}/export-badges`,
    {},
    {
      responseType: "blob",
    },
  );

  // Create a download link for the file
  const url = window.URL.createObjectURL(
    new Blob([response.data], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.setAttribute("download", `gafetes-participantes-${retreatId}.docx`);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
};

// Retreat Role Management API functions
export const getRetreatUsers = async (retreatId: string) => {
  const response = await api.get(`/retreat-roles/retreat/${retreatId}/users`);
  return response.data;
};

export const inviteUserToRetreat = async (
  retreatId: string,
  data: {
    email: string;
    roleName: string;
    expiresAt?: Date;
    message?: string;
  },
) => {
  const response = await api.post(
    `/retreat-roles/retreat/${retreatId}/invite`,
    data,
  );
  return response.data;
};

export const removeUserFromRetreat = async (
  retreatId: string,
  userId: string,
) => {
  const response = await api.delete(
    `/retreat-roles/retreat/${retreatId}/users/${userId}`,
  );
  return response.data;
};

export const updateUserRetreatRole = async (
  retreatId: string,
  userId: string,
  data: {
    roleId: number;
    expiresAt?: Date;
  },
) => {
  const response = await api.put(
    `/retreat-roles/retreat/${retreatId}/users/${userId}`,
    data,
  );
  return response.data;
};

// Role Request API functions
export const getRoleRequests = async (retreatId?: string) => {
  const url = retreatId
    ? `/role-requests/retreat/${retreatId}`
    : "/role-requests";
  const response = await api.get(url);
  return response.data;
};

export const createRoleRequest = async (data: {
  retreatId: string;
  requestedRole: string;
  message?: string;
}) => {
  const response = await api.post("/role-requests", data);
  return response.data;
};

export const updateRoleRequest = async (
  requestId: string,
  data: {
    status: "approved" | "rejected";
    rejectionReason?: string;
  },
) => {
  const response = await api.put(`/role-requests/${requestId}`, data);
  return response.data;
};

export const getUserRoleRequests = async () => {
  const response = await api.get("/role-requests/user");
  return response.data;
};

// Permission Override API functions
export const setPermissionOverrides = async (
  retreatId: string,
  userId: string,
  data: {
    overrides: Array<{
      resource: string;
      operation: string;
      granted: boolean;
      reason?: string;
      expiresAt?: Date;
    }>;
    reason?: string;
  },
) => {
  const response = await api.post(
    `/permission-overrides/retreats/${retreatId}/users/${userId}/overrides`,
    data,
  );
  return response.data;
};

export const getPermissionOverrides = async (
  retreatId: string,
  userId: string,
) => {
  const response = await api.get(
    `/permission-overrides/retreats/${retreatId}/users/${userId}/overrides`,
  );
  return response.data;
};

export const clearPermissionOverrides = async (
  retreatId: string,
  userId: string,
) => {
  const response = await api.delete(
    `/permission-overrides/retreats/${retreatId}/users/${userId}/overrides`,
  );
  return response.data;
};

export const getRetreatPermissionOverrides = async (retreatId: string) => {
  const response = await api.get(
    `/permission-overrides/retreats/${retreatId}/overrides`,
  );
  return response.data;
};

export const getUserEffectivePermissions = async (
  retreatId: string,
  userId: string,
) => {
  const response = await api.get(
    `/permission-overrides/retreats/${retreatId}/users/${userId}/effective-permissions`,
  );
  return response.data;
};

// RBAC Management API functions
export const getRetreatUsersWithFilters = async (
  retreatId: string,
  options?: {
    role?: string;
    status?: string;
    limit?: number;
    offset?: number;
  },
) => {
  const params = new URLSearchParams();
  if (options?.role) params.append("role", options.role);
  if (options?.status) params.append("status", options.status);
  if (options?.limit) params.append("limit", options.limit.toString());
  if (options?.offset) params.append("offset", options.offset.toString());

  const response = await api.get(
    `/retreat-roles/${retreatId}/users?${params.toString()}`,
  );
  return response.data;
};

export const assignRetreatRole = async (data: {
  userId: string;
  retreatId: string;
  roleId: number;
  invitedBy?: string;
  expiresAt?: Date;
}) => {
  const response = await api.post("/retreat-roles", data);
  return response.data;
};

export const revokeRetreatRole = async (
  retreatId: string,
  userId: string,
  roleId: number,
) => {
  const response = await api.delete(
    `/retreat-roles/${retreatId}/users/${userId}`,
    {
      data: { roleId },
    },
  );
  return response.data;
};

export const getUserRetreatPermissions = async (
  retreatId: string,
  userId: string,
) => {
  const response = await api.get(
    `/retreat-roles/${retreatId}/users/${userId}/permissions`,
  );
  return response.data;
};

export const getAvailableRoles = async () => {
  const response = await api.get("/roles");
  return response.data;
};

export const getAvailablePermissions = async () => {
  const response = await api.get("/permissions");
  return response.data;
};

// Permission Delegation API functions
export const delegatePermissions = async (data: {
  fromUserId: string;
  toUserId: string;
  retreatId: string;
  permissions: string[];
  expiresAt: Date;
}) => {
  const response = await api.post("/permission-delegations", data);
  return response.data;
};

export const getPermissionDelegations = async (retreatId: string) => {
  const response = await api.get(`/permission-delegations/${retreatId}`);
  return response.data;
};

export const revokePermissionDelegation = async (delegationId: string) => {
  const response = await api.delete(`/permission-delegations/${delegationId}`);
  return response.data;
};

// Audit Log API functions
export const getAuditLogs = async (
  retreatId: string,
  options?: {
    actionType?: string;
    resourceType?: string;
    targetUserId?: string;
    limit?: number;
    offset?: number;
    startDate?: string;
    endDate?: string;
  },
) => {
  const params = new URLSearchParams();
  if (options?.actionType) params.append("actionType", options.actionType);
  if (options?.resourceType)
    params.append("resourceType", options.resourceType);
  if (options?.targetUserId)
    params.append("targetUserId", options.targetUserId);
  if (options?.limit) params.append("limit", options.limit.toString());
  if (options?.offset) params.append("offset", options.offset.toString());
  if (options?.startDate) params.append("startDate", options.startDate);
  if (options?.endDate) params.append("endDate", options.endDate);

  const response = await api.get(
    `/audit/retreat/${retreatId}?${params.toString()}`,
  );
  return response.data;
};

export const getUserAuditLogs = async (
  userId: string,
  options?: {
    retreatId?: string;
    limit?: number;
    offset?: number;
  },
) => {
  const params = new URLSearchParams();
  if (options?.retreatId) params.append("retreatId", options.retreatId);
  if (options?.limit) params.append("limit", options.limit.toString());
  if (options?.offset) params.append("offset", options.offset.toString());

  const response = await api.get(`/audit/user/${userId}?${params.toString()}`);
  return response.data;
};

export const getAuditStats = async (
  retreatId: string,
  options?: {
    startDate?: string;
    endDate?: string;
  },
) => {
  const params = new URLSearchParams();
  if (options?.startDate) params.append("startDate", options.startDate);
  if (options?.endDate) params.append("endDate", options.endDate);

  const response = await api.get(
    `/audit/retreat/${retreatId}/stats?${params.toString()}`,
  );
  return response.data;
};

// Auditoría de dominio (participantes, mesas, camas/casas, pagos, retiros)
export const getDomainAuditLogs = async (
  retreatId: string,
  options?: {
    action?: string;
    resourceType?: string;
    resourceId?: string;
    actorUserId?: string;
    limit?: number;
    offset?: number;
    startDate?: string;
    endDate?: string;
  },
) => {
  const params = new URLSearchParams();
  if (options?.action) params.append("action", options.action);
  if (options?.resourceType)
    params.append("resourceType", options.resourceType);
  if (options?.resourceId) params.append("resourceId", options.resourceId);
  if (options?.actorUserId)
    params.append("actorUserId", options.actorUserId);
  if (options?.limit) params.append("limit", options.limit.toString());
  if (options?.offset) params.append("offset", options.offset.toString());
  if (options?.startDate) params.append("startDate", options.startDate);
  if (options?.endDate) params.append("endDate", options.endDate);

  const response = await api.get(
    `/domain-audit/retreat/${retreatId}?${params.toString()}`,
  );
  return response.data;
};

// Payment API functions
export const createPayment = async (paymentData: any) => {
  const response = await api.post("/payments", paymentData);
  return response.data;
};

export const getPayments = async (filters?: {
  retreatId?: string;
  participantId?: string;
  startDate?: string;
  endDate?: string;
  paymentMethod?: string;
}) => {
  const params = new URLSearchParams();
  if (filters?.retreatId) params.append("retreatId", filters.retreatId);
  if (filters?.participantId)
    params.append("participantId", filters.participantId);
  if (filters?.startDate) params.append("startDate", filters.startDate);
  if (filters?.endDate) params.append("endDate", filters.endDate);
  if (filters?.paymentMethod)
    params.append("paymentMethod", filters.paymentMethod);

  const response = await api.get(`/payments?${params.toString()}`);
  return response.data;
};

export const getPaymentById = async (paymentId: string) => {
  const response = await api.get(`/payments/${paymentId}`);
  return response.data;
};

export const updatePayment = async (paymentId: string, paymentData: any) => {
  const response = await api.put(`/payments/${paymentId}`, paymentData);
  return response.data;
};

export const deletePayment = async (paymentId: string) => {
  const response = await api.delete(`/payments/${paymentId}`);
  return response.data;
};

export const getPaymentsByParticipant = async (participantId: string) => {
  const response = await api.get(`/payments/participant/${participantId}`);
  return response.data;
};

export const getPaymentsByRetreat = async (retreatId: string) => {
  const response = await api.get(`/payments/retreat/${retreatId}`);
  return response.data;
};

export const getPaymentSummaryByRetreat = async (retreatId: string) => {
  const response = await api.get(`/payments/retreat/${retreatId}/summary`);
  return response.data;
};

// Participant Debt API functions (deudas manuales para servidores/angelitos)
export const createParticipantDebt = async (debtData: {
  participantId: string;
  retreatId?: string;
  amount: number;
  description?: string;
}) => {
  const response = await api.post("/participant-debts", debtData);
  return response.data;
};

export const updateParticipantDebt = async (
  debtId: string,
  debtData: { amount?: number; description?: string },
) => {
  const response = await api.put(`/participant-debts/${debtId}`, debtData);
  return response.data;
};

export const deleteParticipantDebt = async (debtId: string) => {
  const response = await api.delete(`/participant-debts/${debtId}`);
  return response.data;
};

export const getDebtsByParticipant = async (participantId: string) => {
  const response = await api.get(
    `/participant-debts/participant/${participantId}`,
  );
  return response.data;
};

export const getDebtsByRetreat = async (retreatId: string) => {
  const response = await api.get(`/participant-debts/retreat/${retreatId}`);
  return response.data;
};

// Participant API functions
export const getWalkersByRetreat = async (
  retreatId: string,
): Promise<any[]> => {
  const response = await api.get("/participants", {
    params: {
      retreatId,
      type: "walker",
    },
  });
  return response.data;
};

/**
 * Cancelled participants of a retreat. Views that hide them (the tables board)
 * still need the list to explain why a search comes up empty.
 */
export const getCancelledParticipants = async (retreatId: string): Promise<Participant[]> => {
  const response = await api.get("/participants", {
    params: { retreatId, isCancelled: "true" },
  });
  return response.data;
};

export const getParticipantsByRetreat = async (
  retreatId: string,
  type?: "walker" | "server" | "waiting" | "partial_server" | undefined,
): Promise<Participant[]> => {
  const params: Record<string, string> = { retreatId };
  if (type) {
    params.type = type;
  }
  const response = await api.get("/participants", { params });
  return response.data;
};

import type { ShirtReportResponse, ShirtOrderEstimate } from "@repo/types";

export const getShirtReport = async (
  retreatId: string,
): Promise<ShirtReportResponse> => {
  const response = await api.get(`/retreats/${retreatId}/shirt-report`);
  return response.data;
};

export const getPotentialMembersFromRetreat = async (
  communityId: string,
  retreatId: string,
): Promise<any[]> => {
  const response = await api.get(
    `/communities/${communityId}/members/potential`,
    {
      params: { retreatId },
    },
  );
  return response.data;
};

export const getParticipantById = async (participantId: string, retreatId?: string) => {
  const response = await api.get(`/participants/${participantId}`, {
    params: retreatId ? { retreatId } : undefined,
  });
  return response.data;
};

/**
 * Returns the earliest upcoming community meeting for this participant.
 *
 * - Con `communityId` → restringe a esa comunidad (caso normal cuando se
 *   envía un mensaje desde el contexto de una comunidad específica).
 * - Sin `communityId` → busca entre todas las comunidades del participante
 *   y devuelve la más temprana (fallback para retreat-context).
 *
 * Usado por MessageDialog para resolver `{retreat.next_meeting_date}` en
 * plantillas post-retiro. Devuelve nulls cuando no hay membership válida
 * o no hay reuniones próximas.
 */
export const getParticipantNextMeeting = async (
  participantId: string,
  communityId?: string,
): Promise<{
  meetingId: string | null;
  nextMeetingDate: string | null;
  formattedDate: string | null;
  title: string | null;
  communityId: string | null;
  communityName: string | null;
}> => {
  const response = await api.get(`/participants/${participantId}/next-meeting`, {
    params: communityId ? { communityId } : undefined,
  });
  return response.data;
};

/**
 * Resumen del pedido de prendas de un participante en un retiro, para
 * resolver `{participant.shirtOrderSummary}`/`{participant.shirtCharge}` al
 * enviar un mensaje manual (el motor de secuencias automáticas ya las
 * resuelve solo, server-side). Mismo patrón que `getParticipantNextMeeting`.
 */
export const getParticipantShirtOrder = async (
  participantId: string,
  retreatId: string,
): Promise<{ shirtOrderSummary: string; shirtCharge: number }> => {
  const response = await api.get(`/participants/${participantId}/shirt-order`, {
    params: { retreatId },
  });
  return response.data;
};

export async function updateBagMade(
  retreatId: string,
  participantId: string,
  bagMade: boolean,
): Promise<void> {
  await api.patch(
    `/history/retreat/${retreatId}/participant/${participantId}/bag-made`,
    { bagMade },
  );
}

/**
 * Chulo del coordinador: el servidor confirmó su pedido de camisetas (respuesta
 * al mensaje de la secuencia SERVER_SHIRT_CONFIRMATION). `true` estampa el
 * timestamp, `false` lo limpia.
 */
export async function updateShirtOrderConfirmation(
  retreatId: string,
  participantId: string,
  confirmed: boolean,
): Promise<void> {
  await api.patch(
    `/history/retreat/${retreatId}/participant/${participantId}/shirt-order-confirmation`,
    { confirmed },
  );
}

/** Saves the walker estimate of the shirts purchase; `null` clears it. */
export async function setShirtOrderEstimate(
  retreatId: string,
  estimate: ShirtOrderEstimate | null,
): Promise<void> {
  const url = `/retreats/${retreatId}/shirt-order-estimate`;
  if (estimate === null) {
    await api.delete(url);
  } else {
    await api.put(url, estimate);
  }
}

/**
 * Check if a participant exists by email (for server registration flow)
 * Returns existence status and participant details if found
 */
export const checkParticipantExists = async (
  email: string,
  recaptchaToken?: string,
  retreatId?: string,
): Promise<{
  exists: boolean;
  firstName?: string;
  lastName?: string;
  message?: string;
  registeredInRetreat?: boolean;
  registeredType?: "walker" | "server" | "waiting" | "partial_server";
  registeredGroup?: "walker" | "server";
  alreadyRegisteredMessage?: string;
}> => {
  const params: Record<string, string> = {};
  if (recaptchaToken != null) params.recaptchaToken = recaptchaToken;
  if (retreatId) params.retreatId = retreatId;
  const response = await api.get(
    `/participants/check-email/${encodeURIComponent(email)}`,
    {
      params: Object.keys(params).length > 0 ? params : undefined,
    },
  );
  return response.data;
};

export const confirmExistingRegistration = async (
  email: string,
  retreatId: string,
  type: string,
  recaptchaToken: string,
  shirtSizes?: { shirtTypeId: string; size: string }[],
  availability?: { startTime: string; endTime: string }[],
  meals?: { mealCount?: number | null; takesFridayMeal?: boolean | null },
  emailProofTicket?: string,
): Promise<{
  success: boolean;
  firstName: string;
  lastName: string;
  registrationNumber?: number | null;
}> => {
  const response = await api.post("/participants/confirm-registration", {
    email,
    retreatId,
    type,
    recaptchaToken,
    shirtSizes,
    availability,
    mealCount: meals?.mealCount ?? null,
    takesFridayMeal: meals?.takesFridayMeal ?? null,
    ...(emailProofTicket ? { emailProofTicket } : {}),
  });
  return response.data;
};

/**
 * Round 5, B1: registering over a record that already carries the email takes
 * proof that the email is one's own. Asks the API to mail a one-time code to
 * the address; `required` is false when the email has no record to protect.
 */
export const requestEmailProofCode = async (
  email: string,
  recaptchaToken?: string,
): Promise<{ required: boolean; expiresInSeconds: number }> => {
  const response = await api.post('/participants/email-proof/request', {
    email,
    ...(recaptchaToken ? { recaptchaToken } : {}),
  });
  return response.data;
};

/** Exchanges the mailed code for the ticket the registration endpoints accept. */
export const verifyEmailProofCode = async (
  email: string,
  code: string,
  recaptchaToken?: string,
): Promise<{ ticket: string; expiresInSeconds: number }> => {
  const response = await api.post('/participants/email-proof/verify', {
    email,
    code,
    ...(recaptchaToken ? { recaptchaToken } : {}),
  });
  return response.data;
};

// Public self-service data deletion (GDPR/LFPDPPP)
export const getParticipantByDeleteToken = async (
  token: string,
): Promise<{
  firstName: string;
  lastName: string;
  email: string;
  retreatName: string | null;
}> => {
  const response = await api.get(
    `/participants/delete-data/${encodeURIComponent(token)}`,
  );
  return response.data;
};

export const deleteParticipantByDeleteToken = async (
  token: string,
): Promise<{ success: boolean }> => {
  const response = await api.post(
    `/participants/delete-data/${encodeURIComponent(token)}`,
  );
  return response.data;
};

// Email API functions
export const getSmtpConfig = async () => {
  const response = await api.get("/participant-communications/email/config");
  return response.data;
};

export const sendEmailViaBackend = async (data: {
  to: string;
  subject: string;
  html: string;
  text?: string;
  participantId: string;
  retreatId: string;
  templateId?: string;
  templateName?: string;
}) => {
  const response = await api.post(
    "/participant-communications/email/send",
    data,
  );
  return response.data;
};

export const sendTestEmail = async (to: string) => {
  const response = await api.post("/participant-communications/email/test", {
    to,
  });
  return response.data;
};

export const verifySmtpConnection = async () => {
  const response = await api.post("/participant-communications/email/verify");
  return response.data;
};

export type LatestSendByParticipant = Record<
  string,
  { sentAt: string; messageType: "whatsapp" | "email" }
>;

/** Last send per participant of one template type ("ya enviado" marks). */
export const getLatestSendsByTemplateType = async (
  retreatId: string,
  type: string,
): Promise<LatestSendByParticipant> => {
  const response = await api.get(
    `/participant-communications/retreat/${retreatId}/latest-by-template-type`,
    { params: { type } },
  );
  return response.data;
};

// Community Communication API functions
export const sendCommunityEmailViaBackend = async (data: {
  to: string;
  subject: string;
  html: string;
  text?: string;
  communityMemberId: string;
  communityId: string;
  templateId?: string;
  templateName?: string;
}) => {
  const response = await api.post("/community-communications/email/send", data);
  return response.data;
};

// Telemetry API functions
export const getTelemetryHealth = async () => {
  const response = await api.get("/telemetry/health");
  return response.data;
};

export const getAggregatedMetrics = async (
  startDate: string,
  endDate: string,
) => {
  const response = await api.get("/telemetry/metrics/aggregated", {
    params: { startDate, endDate },
  });
  return response.data;
};

export const getBusinessMetrics = async (
  startDate: string,
  endDate: string,
) => {
  const response = await api.get("/telemetry/business", {
    params: { startDate, endDate },
  });
  return response.data;
};

export const getUserBehaviorMetrics = async (
  startDate: string,
  endDate: string,
) => {
  const response = await api.get("/telemetry/user-behavior", {
    params: { startDate, endDate },
  });
  return response.data;
};

export const getSystemHealthMetrics = async (
  startDate: string,
  endDate: string,
) => {
  const response = await api.get("/telemetry/system-health", {
    params: { startDate, endDate },
  });
  return response.data;
};

export const getMetricsTimeSeries = async (
  metricType: string,
  startDate: string,
  endDate: string,
  interval: "hour" | "day" | "week" | "month" = "hour",
) => {
  const response = await api.get("/telemetry/metrics/timeseries", {
    params: { metricType, startDate, endDate, interval },
  });
  return response.data;
};

export const cleanupTelemetryData = async (retentionDays: number = 90) => {
  const response = await api.post("/telemetry/cleanup", { retentionDays });
  return response.data;
};

// Tag API functions
export const getAllTags = async (retreatId?: string) => {
  const params = retreatId ? { retreatId } : {};
  const response = await api.get("/tags", { params });
  return response.data;
};

export const getTagById = async (tagId: string) => {
  const response = await api.get(`/tags/${tagId}`);
  return response.data;
};

export const createTag = async (
  tagData: { name: string; color?: string; description?: string },
  retreatId: string,
) => {
  const response = await api.post("/tags", { ...tagData, retreatId });
  return response.data;
};

export const updateTag = async (
  tagId: string,
  tagData: { name?: string; color?: string; description?: string },
  retreatId: string,
) => {
  const response = await api.put(`/tags/${tagId}`, { ...tagData, retreatId });
  return response.data;
};

export const deleteTag = async (tagId: string, retreatId: string) => {
  const response = await api.delete(`/tags/${tagId}`, {
    params: { retreatId },
  });
  return response.data;
};

export const getParticipantTags = async (participantId: string) => {
  const response = await api.get(`/tags/participant/${participantId}`);
  return response.data;
};

export const assignTagToParticipant = async (
  participantId: string,
  tagId: string,
) => {
  const response = await api.post(
    `/tags/participant/${participantId}/${tagId}`,
  );
  return response.data;
};

export const removeTagFromParticipant = async (
  participantId: string,
  tagId: string,
) => {
  const response = await api.delete(
    `/tags/participant/${participantId}/${tagId}`,
  );
  return response.data;
};

export const checkTagConflict = async (
  leaderIds: string[],
  walkerIds: string[],
) => {
  const response = await api.post("/tags/check-conflict", {
    leaderIds,
    walkerIds,
  });
  return response.data;
};

// Community API functions

export async function getCommunities(): Promise<Community[]> {
  const response = await api.get("/communities");
  return response.data;
}

// G4: Comunidades donde el user actual es miembro activo, con próximas reuniones
export async function getMyCommunities(): Promise<Array<{
  community: Community;
  memberId: string;
  joinedAt: string;
  upcomingMeetings: Array<{ id: string; title: string; startDate: string; description?: string }>;
}>> {
  const response = await api.get("/communities/my");
  return response.data;
}

// G3: Disparar notificación manual a miembros sobre una reunión
export async function notifyMeetingMembers(communityId: string, meetingId: string): Promise<void> {
  await api.post(`/communities/${communityId}/meetings/${meetingId}/notify`);
}

export async function getCommunityById(id: string): Promise<Community> {
  const response = await api.get(`/communities/${id}`);
  return response.data;
}

/** A community's saved meeting-flyer design, for "Copiar diseño de…" in the editor. */
export async function getCommunityFlyerOptions(
  communityId: string,
): Promise<Record<string, any> | null> {
  const community = await getCommunityById(communityId);
  return ((community as any)?.flyerOptions as Record<string, any> | null | undefined) ?? null;
}

export async function createCommunity(data: any): Promise<Community> {
  const response = await api.post("/communities", data);
  return response.data;
}

export async function updateCommunity(
  id: string,
  data: any,
): Promise<Community> {
  const response = await api.put(`/communities/${id}`, data);
  return response.data;
}

export async function deleteCommunity(id: string): Promise<void> {
  await api.delete(`/communities/${id}`);
}

export async function getCommunityMembers(
  communityId: string,
  state?: string,
): Promise<CommunityMember[]> {
  const response = await api.get(`/communities/${communityId}/members`, {
    params: { state },
  });
  return response.data;
}

/** Fila del panel "Cumplen pronto". El año y la edad llegan en null si el
 *  usuario no es owner de la comunidad. */
export interface UpcomingBirthday {
  memberId: string;
  participantId: string;
  fullName: string;
  email: string;
  cellPhone: string;
  /** URL firmada de la foto (caduca en 1 h) o null. */
  photoUrl: string | null;
  state: string;
  birthdayMonthDay: string;
  birthdayYear: number | null;
  turningAge: number | null;
  daysUntil: number;
  alreadyGreeted: boolean;
}

export async function getUpcomingBirthdays(
  communityId: string,
  windowDays = 30,
): Promise<UpcomingBirthday[]> {
  const response = await api.get(`/communities/${communityId}/birthdays`, {
    params: { window: windowDays },
  });
  return response.data;
}

/** Candidato a vínculo que devuelve el 409 EXISTING_PARTICIPANT_FOUND (identidad mínima, sin contacto). */
export interface MemberCandidate {
  participantId: string;
  firstName: string;
  lastName: string;
  matchedBy: 'email' | 'phone';
}

export async function createCommunityMember(
  communityId: string,
  participantData: {
    firstName: string;
    lastName: string;
    email: string;
    cellPhone: string;
    /** 'YYYY-MM-DD' o 'MM-DD' (año desconocido). */
    birthDate?: string;
    joinedAt?: string;
    /** Fase 2a: el admin confirmó vincular a este Participant existente. */
    linkParticipantId?: string;
    /** Fase 2b: el admin confirmó "es otra persona" — saltar el lookup. */
    forceNewParticipant?: boolean;
  },
): Promise<CommunityMember & { linked?: true; matchedBy?: 'email' | 'phone'; changedFields?: string[] }> {
  const response = await api.post(
    `/communities/${communityId}/members/create`,
    participantData,
  );
  return response.data;
}

export async function importMembersFromRetreat(
  communityId: string,
  retreatId: string,
  participantIds: string[],
): Promise<{ imported: CommunityMember[]; skipped: ImportMembersSkip[] }> {
  const response = await api.post(
    `/communities/${communityId}/members/import`,
    {
      retreatId,
      participantIds,
    },
  );
  return response.data;
}

export async function updateCommunityMemberState(
  communityId: string,
  memberId: string,
  state: string,
): Promise<CommunityMember> {
  const response = await api.put(
    `/communities/${communityId}/members/${memberId}`,
    { state },
  );
  return response.data;
}

export async function removeCommunityMember(
  communityId: string,
  memberId: string,
): Promise<void> {
  await api.delete(`/communities/${communityId}/members/${memberId}`);
}

export async function getCommunityMeetings(
  communityId: string,
): Promise<CommunityMeeting[]> {
  const response = await api.get(`/communities/${communityId}/meetings`);
  return response.data;
}

export async function createCommunityMeeting(
  communityId: string,
  data: any,
): Promise<CommunityMeeting> {
  const response = await api.post(`/communities/${communityId}/meetings`, data);
  return response.data;
}

export async function updateCommunityMeeting(
  meetingId: string,
  data: any,
  scope: "this" | "all" | "all_future" = "this",
): Promise<CommunityMeeting | CommunityMeeting[]> {
  const response = await api.put(
    `/communities/meetings/${meetingId}?scope=${scope}`,
    data,
  );
  return response.data;
}

export async function deleteCommunityMeeting(
  meetingId: string,
  scope: "this" | "all" | "all_future" = "this",
): Promise<void> {
  await api.delete(`/communities/meetings/${meetingId}?scope=${scope}`);
}

// Reusable flyer designs. The list already comes filtered by what the user may see:
// their own plus those shared with communities they administer.
export async function getFlyerTemplates(): Promise<FlyerTemplate[]> {
  const response = await api.get('/flyer-templates');
  return response.data;
}

export async function createFlyerTemplate(payload: {
  name: string;
  scope: 'personal' | 'community';
  communityId?: string | null;
  layout: Record<string, any>;
}): Promise<FlyerTemplate> {
  const response = await api.post('/flyer-templates', payload);
  return response.data;
}

export async function updateFlyerTemplate(
  id: string,
  payload: { name?: string; layout?: Record<string, any> },
): Promise<FlyerTemplate> {
  const response = await api.put(`/flyer-templates/${id}`, payload);
  return response.data;
}

export async function deleteFlyerTemplate(id: string): Promise<void> {
  await api.delete(`/flyer-templates/${id}`);
}

/**
 * Stores an image for use as flyer artwork and returns its public URL.
 * `dataUrl` must be a data URI — see resizeImageToDataUrl, which reads with
 * FileReader because the production CSP blocks `blob:` image sources.
 */
export async function uploadFlyerAsset(
  kind: 'bodyBackground' | 'headerBackground' | 'footerBackground' | 'logo',
  dataUrl: string,
): Promise<string> {
  const response = await api.post('/flyer-assets', { kind, dataUrl });
  return response.data.url;
}

export async function setCommunityMeetingPhoto(
  meetingId: string,
  photoData: string,
): Promise<CommunityMeeting> {
  const response = await api.put(`/communities/meetings/${meetingId}/photo`, {
    photoData,
  });
  return response.data;
}

export async function deleteCommunityMeetingPhoto(
  meetingId: string,
): Promise<CommunityMeeting> {
  const response = await api.delete(`/communities/meetings/${meetingId}/photo`);
  return response.data;
}

// Community flyer background: a gallery preset (repo public asset) or an
// uploaded image (data-URI; the API validates magic bytes + 2MB).
import type { FlyerBackgroundPreset } from '@repo/types';

export async function setCommunityFlyerBackground(
  communityId: string,
  background: { imageDataUrl: string } | { preset: FlyerBackgroundPreset },
): Promise<Community> {
  const response = await api.put(`/communities/${communityId}/flyer-background`, background);
  return response.data;
}

export async function deleteCommunityFlyerBackground(
  communityId: string,
): Promise<Community> {
  const response = await api.delete(`/communities/${communityId}/flyer-background`);
  return response.data;
}

export async function setCommunityFlyerCardOpacity(
  communityId: string,
  opacity: number,
): Promise<Community> {
  const response = await api.put(`/communities/${communityId}/flyer-card-opacity`, {
    opacity,
  });
  return response.data;
}

// Community meeting flyer design (the "Personalizado" style). The PUT replaces
// the whole column: callers must send the complete options object.
import type { MeetingFlyerOptions } from '@repo/types';

export async function setCommunityFlyerOptions(
  communityId: string,
  flyerOptions: MeetingFlyerOptions,
): Promise<Community> {
  const response = await api.put(`/communities/${communityId}/flyer-options`, {
    flyerOptions,
  });
  return response.data;
}

export async function deleteCommunityFlyerOptions(
  communityId: string,
): Promise<Community> {
  const response = await api.delete(`/communities/${communityId}/flyer-options`);
  return response.data;
}

export async function createNextMeetingInstance(
  meetingId: string,
): Promise<CommunityMeeting & { isPastDate?: boolean }> {
  const response = await api.post(
    `/communities/meetings/${meetingId}/next-instance`,
  );
  return response.data;
}

export async function getCommunityAttendance(
  communityId: string,
  meetingId: string,
): Promise<CommunityAttendance[]> {
  const response = await api.get(
    `/communities/${communityId}/meetings/${meetingId}/attendance`,
  );
  return response.data;
}

export async function recordCommunityAttendance(
  communityId: string,
  meetingId: string,
  records: any[],
): Promise<CommunityAttendance[]> {
  const response = await api.post(
    `/communities/${communityId}/meetings/${meetingId}/attendance`,
    records,
  );
  return response.data;
}

/**
 * Without signal the write is queued on the device (outbox kind `community.attendance`) and
 * the answer comes back with `queued: true`. `memberName` only labels the pending change in
 * the queue; it is not sent to the server.
 */
export async function recordSingleCommunityAttendance(
  communityId: string,
  meetingId: string,
  memberId: string,
  attended: boolean,
  opts: { memberName?: string } = {},
): Promise<CommunityAttendance & { queued?: boolean }> {
  const response = await api.post(
    `/communities/${communityId}/meetings/${meetingId}/attendance/single`,
    { memberId, attended },
    { offlineMeta: opts.memberName ? { name: opts.memberName } : undefined } as any,
  );
  return (response as any).queued ? { ...response.data, queued: true } : response.data;
}

// ── Asistencia con foto de grupo y álbum público (specs/community-attendance-faces) ──

/** [ymin, xmin, ymax, xmax], normalizada de 0 a 1000. */
export type FaceBox = [number, number, number, number];

export interface FaceMatchFace {
  box: FaceBox;
  /** Recorte de la cara, data URL JPEG (≤ 512 px). */
  crop: string;
  suggestedMemberId: string | null;
}

export interface FaceMatchResult {
  faces: FaceMatchFace[];
  /** El modelo falló: la revisión abre sin sugerencias (D12). */
  degraded?: boolean;
  reason?: "busy" | "quota" | "timeout" | "error";
}

export interface FaceMatchConfirmInput {
  present: string[];
  photos?: { memberId: string; crop: string }[];
  tags?: { memberId: string; box: FaceBox }[];
}

export interface FaceMatchConfirmResult {
  attendanceMarked: number;
  photosSet: number;
  tagsSaved: number;
  skippedOptOut: number;
}

export interface PublicMeetingAlbum {
  communityName: string;
  meetingTitle: string;
  startDate: string;
  timezone: string;
  photoUrl: string;
  tags: { name: string; box: FaceBox }[];
}

/** Owner/superadmin. */
export async function setCommunityFaceRecognition(
  communityId: string,
  enabled: boolean,
): Promise<{ id: string; faceRecognitionEnabled: boolean }> {
  const response = await api.patch(`/communities/${communityId}/face-recognition`, { enabled });
  return response.data;
}

export async function setMemberFaceRecognitionOptOut(
  communityId: string,
  memberId: string,
  optOut: boolean,
): Promise<{ id: string; faceRecognitionOptOut: boolean }> {
  const response = await api.patch(
    `/communities/${communityId}/members/${memberId}/face-recognition`,
    { optOut },
  );
  return response.data;
}

/** `image`: data URL de la foto de grupo (≤ 3.4 MB antes de base64). 403 si la función está apagada. */
export async function analyzeMeetingGroupPhoto(
  communityId: string,
  meetingId: string,
  image: string,
): Promise<FaceMatchResult> {
  const response = await api.post(
    `/communities/${communityId}/meetings/${meetingId}/face-match`,
    { image },
    { timeout: 90_000 },
  );
  return response.data;
}

export async function confirmMeetingFaceMatch(
  communityId: string,
  meetingId: string,
  input: FaceMatchConfirmInput,
): Promise<FaceMatchConfirmResult> {
  const response = await api.post(
    `/communities/${communityId}/meetings/${meetingId}/face-match/confirm`,
    { present: input.present, photos: input.photos ?? [], tags: input.tags ?? [] },
  );
  return response.data;
}

/** 409 si la reunión no tiene foto. Volver a publicar devuelve el mismo token. */
export async function publishMeetingAlbum(
  communityId: string,
  meetingId: string,
): Promise<{ albumToken: string; albumPublishedAt: string }> {
  const response = await api.post(`/communities/${communityId}/meetings/${meetingId}/album`);
  return response.data;
}

export async function unpublishMeetingAlbum(communityId: string, meetingId: string): Promise<void> {
  await api.delete(`/communities/${communityId}/meetings/${meetingId}/album`);
}

/** Público (sin sesión). 404 si el token no existe o el álbum se despublicó. */
export async function getPublicMeetingAlbum(token: string): Promise<PublicMeetingAlbum> {
  const response = await api.get(`/communities/public/album/${encodeURIComponent(token)}`);
  return response.data;
}

// Asistencia de UN miembro a través de todas las reuniones de la comunidad.
export async function getMemberAttendance(
  communityId: string,
  memberId: string,
): Promise<{ meetingId: string; attended: boolean }[]> {
  const response = await api.get(
    `/communities/${communityId}/members/${memberId}/attendance`,
  );
  return response.data;
}

// Upsert de asistencia de UN miembro en VARIAS reuniones (una llamada).
export async function bulkRecordMemberAttendance(
  communityId: string,
  memberId: string,
  records: { meetingId: string; attended: boolean }[],
): Promise<{ updated: number }> {
  const response = await api.post(
    `/communities/${communityId}/members/${memberId}/attendance/bulk`,
    { records },
  );
  return response.data;
}

export async function getCommunityDashboardStats(
  communityId: string,
): Promise<any> {
  const response = await api.get(`/communities/${communityId}/dashboard`);
  return response.data;
}

/**
 * Filtros del reporte de asistencia. Se omiten los vacíos: el backend
 * rechazaría un `meetingType=""` (enum) con un 400.
 */
export interface AttendanceStatsParams {
  meetingType?: string;
  seriesId?: string;
  from?: string;
  to?: string;
  /** Acota el ranking al equipo servidor de este retiro. */
  retreatId?: string;
}

const attendanceParams = (params: AttendanceStatsParams = {}) => {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value) out[key] = value;
  }
  return out;
};

export async function getCommunityAttendanceStats(
  communityId: string,
  params: AttendanceStatsParams = {},
): Promise<CommunityAttendanceStats> {
  const response = await api.get(
    `/communities/${communityId}/attendance-stats`,
    { params: attendanceParams(params) },
  );
  return response.data;
}

/**
 * Asistencia del equipo servidor de un retiro, proyectada desde el padrón de la
 * comunidad a la que el retiro está vinculado. El `communityId` va en la ruta
 * porque el permiso que se comprueba es el de la comunidad, no el del retiro.
 */
/**
 * Asistencia del equipo servidor a las preparaciones DE ESE RETIRO. Sin
 * parámetros: el conjunto lo delimita el calendario del retiro, no un filtro.
 */
export async function getRetreatServerAttendance(
  communityId: string,
  retreatId: string,
): Promise<RetreatServerAttendance> {
  const response = await api.get(
    `/communities/${communityId}/server-attendance/${retreatId}`,
  );
  return response.data;
}

/**
 * Candidatos a duplicado en el ámbito de una comunidad. Sólo PROPONE: la
 * comparación de nombres dobla acentos (y la ñ), así que puede juntar a dos
 * personas distintas que comparten teléfono. Confirma siempre una persona.
 */
export async function getCommunityDuplicates(
  communityId: string,
): Promise<DuplicateCandidate[]> {
  const response = await api.get(`/communities/${communityId}/duplicates`);
  return response.data;
}

/**
 * Cuántos pares de duplicados hay pendientes, para el badge del botón
 * "Duplicados". Mismo criterio que el listado (loadDuplicateGroups en el
 * servidor), sin su costo por ficha.
 */
export async function getCommunityDuplicateCount(communityId: string): Promise<number> {
  const response = await api.get(`/communities/${communityId}/duplicates/count`);
  return response.data.count;
}

/** Qué pasaría al fusionar dos fichas, sin tocar nada. */
export async function previewParticipantMerge(
  communityId: string,
  keepId: string,
  mergeId: string,
): Promise<MergePreview> {
  const response = await api.get(`/communities/${communityId}/duplicates/preview`, {
    params: { keepId, mergeId },
  });
  return response.data;
}

/**
 * Registra en la auditoría de dominio que se exportó un archivo con columnas
 * de salud/contacto de emergencia. El servidor ya validó `participant:health`
 * al momento de entregar esos datos al listado (Fase 1); esta llamada solo
 * deja constancia de CUÁNDO se exportaron a un archivo. Best-effort — un
 * fallo aquí no debe bloquear la descarga, que ya ocurrió en el cliente.
 */
export async function auditHealthDataExport(
  retreatId: string | undefined,
  count: number,
  format: string,
): Promise<void> {
  try {
    await api.post('/participants/health-export-audit', { retreatId, count, format });
  } catch {
    // Fire-and-forget: no interrumpir la descarga ya generada.
  }
}

/** Fusiona dos fichas. Se niega si el preview trae bloqueos. */
export async function mergeParticipantDuplicates(
  communityId: string,
  keepId: string,
  mergeId: string,
  /** Huella que detectó el par (email/phone/name); va al audit log del merge. */
  matchedBy?: DuplicateCandidate['matchedBy'],
): Promise<MergePreview> {
  const response = await api.post(`/communities/${communityId}/duplicates/merge`, {
    keepId,
    mergeId,
    ...(matchedBy ? { matchedBy } : {}),
  });
  return response.data;
}

/**
 * Descarta un falso positivo: "no son la misma persona". El par deja de
 * proponerse (listado, badge, hint) hasta que se deshaga el descarte.
 */
export async function dismissCommunityDuplicatePair(
  communityId: string,
  participantAId: string,
  participantBId: string,
): Promise<CommunityDuplicateDismissal> {
  const response = await api.post(`/communities/${communityId}/duplicates/dismiss`, {
    participantAId,
    participantBId,
  });
  return response.data;
}

/** Pares ya descartados, con nombres: la sección con Deshacer. */
export async function getCommunityDuplicateDismissals(
  communityId: string,
): Promise<CommunityDuplicateDismissal[]> {
  const response = await api.get(`/communities/${communityId}/duplicates/dismissals`);
  return response.data;
}

/** Deshace un descarte: el par vuelve a proponerse. */
export async function undoCommunityDuplicateDismissal(
  communityId: string,
  dismissalId: string,
): Promise<void> {
  await api.delete(`/communities/${communityId}/duplicates/dismissals/${dismissalId}`);
}

/**
 * Crea (o engancha) la reunión de UNA preparación. El botón de la fila, para
 * cuando el coordinador añade una semana suelta y sólo le falta esa.
 */
export async function createPreparationCommunityMeeting(preparationId: string): Promise<{
  preparationId: string;
  meetingId: string;
  outcome: 'created' | 'adopted' | 'linked' | 'mismatched';
}> {
  const response = await api.post(
    `/retreat-preparations/${preparationId}/community-meeting`,
  );
  return response.data;
}

/** Materializa el calendario de preparaciones como reuniones de la comunidad. */
export async function syncPreparationsToCommunity(retreatId: string): Promise<{
  created: number;
  adopted: number;
  mismatched: { preparationId: string; meetingId: string; calendarDay: string; meetingDay: string }[];
  skipped: number;
}> {
  const response = await api.post(
    `/retreat-preparations/retreats/${retreatId}/sync-community-meetings`,
  );
  return response.data;
}

// Public API functions
export async function getPublicRetreats(): Promise<Retreat[]> {
  const response = await api.get("/retreats/public");
  return response.data;
}

/**
 * Detalle completo de UN retiro público (costo, forma de pago, teléfonos de
 * contacto, dirección, notas de apertura/cierre) — lo que necesita
 * `PublicRetreatFlyerModal`. A propósito NO viene en `getPublicRetreats`
 * (el listado): ver el comentario en `buildPublicRetreatDetail` del backend.
 */
/**
 * Design-only read of another retreat: copying its flyer must not touch the
 * global selected retreat (the app's retreat switcher follows that state).
 */
export async function getRetreatFlyerOptions(retreatId: string): Promise<Record<string, any> | null> {
  const response = await api.get(`/retreats/${retreatId}`);
  return (response.data as any)?.flyer_options ?? null;
}

export async function getPublicRetreatDetail(retreatId: string): Promise<Retreat> {
  const response = await api.get(`/retreats/public/${retreatId}`);
  return response.data;
}

export async function getPublicCommunities(): Promise<Community[]> {
  const response = await api.get("/communities/public");
  return response.data;
}

export async function getPublicCommunityMeetings(): Promise<
  CommunityMeeting[]
> {
  const response = await api.get("/communities/public/meetings");
  return response.data;
}

// Public join request (no auth required, uses fetch directly)
export async function publicCommunityJoinRequest(
  communityId: string,
  data: {
    firstName: string;
    lastName: string;
    email: string;
    cellPhone?: string;
    /** Opcional: 'YYYY-MM-DD' o 'MM-DD' (año desconocido). */
    birthDate?: string;
    recaptchaToken?: string;
  },
): Promise<CommunityMember> {
  const response = await fetch(`/api/communities/${communityId}/join-public`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    credentials: "include",
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    let errorMessage = "Failed to submit join request";
    try {
      const error = await response.json();
      errorMessage = error.message || errorMessage;
    } catch {
      errorMessage = `Server error: ${response.status} ${response.statusText}`;
    }
    throw new Error(errorMessage);
  }

  return response.json();
}

export interface PublicRegisterCommunityInput {
  name: string;
  description?: string;
  address1: string;
  address2?: string;
  city: string;
  state: string;
  zipCode: string;
  country: string;
  latitude: number;
  longitude: number;
  googleMapsUrl?: string;
  parish?: string;
  diocese?: string;
  website?: string;
  facebookUrl?: string;
  instagramUrl?: string;
  contactName: string;
  contactEmail: string;
  contactPhone?: string;
  defaultMeetingDayOfWeek?: string;
  defaultMeetingInterval?: number;
  defaultMeetingTime?: string;
  defaultMeetingDurationMinutes?: number;
  defaultMeetingDescription?: string;
  recaptchaToken: string;
}

// Public community registration (no auth required, uses fetch directly)
export async function publicRegisterCommunity(
  data: PublicRegisterCommunityInput,
): Promise<{ id: string; status: string; message: string }> {
  const response = await fetch(`/api/communities/public/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    let errorMessage = "Failed to register community";
    try {
      const error = await response.json();
      errorMessage = error.message || errorMessage;
    } catch {
      errorMessage = `Server error: ${response.status} ${response.statusText}`;
    }
    throw new Error(errorMessage);
  }

  return response.json();
}

export async function listPendingCommunities(): Promise<Community[]> {
  const response = await api.get(`/communities/pending`);
  return response.data;
}

export async function approveCommunity(id: string): Promise<Community> {
  const response = await api.post(`/communities/${id}/approve`);
  return response.data;
}

export async function rejectCommunity(
  id: string,
  rejectionReason?: string,
): Promise<Community> {
  const response = await api.post(`/communities/${id}/reject`, {
    rejectionReason,
  });
  return response.data;
}

export async function getCommunityAdmins(
  communityId: string,
): Promise<CommunityAdmin[]> {
  const response = await api.get(`/communities/${communityId}/admins`);
  return response.data;
}

export async function inviteCommunityAdmin(
  communityId: string,
  email: string,
): Promise<CommunityAdmin> {
  const response = await api.post(`/communities/${communityId}/admins/invite`, {
    email,
  });
  return response.data;
}

export async function addCommunityAdmin(
  communityId: string,
  userId: string,
): Promise<CommunityAdmin> {
  const response = await api.post(`/communities/${communityId}/admins/add`, {
    userId,
  });
  return response.data;
}

export async function getCommunityInvitationStatus(
  token: string,
): Promise<any> {
  const response = await api.get(`/communities/invitations/status/${token}`);
  return response.data;
}

export async function acceptCommunityInvitation(
  token: string,
  recaptchaToken?: string,
): Promise<CommunityAdmin> {
  const response = await api.post("/communities/invitations/accept", {
    token,
    recaptchaToken,
  });
  return response.data;
}

export async function revokeCommunityAdmin(
  communityId: string,
  userId: string,
): Promise<void> {
  await api.delete(`/communities/${communityId}/admins/${userId}`);
}

export async function updateMemberNotes(
  communityId: string,
  memberId: string,
  notes: string | null,
): Promise<CommunityMember> {
  const response = await api.patch(
    `/communities/${communityId}/members/${memberId}/notes`,
    {
      notes,
    },
  );
  return response.data;
}

/**
 * Edita el perfil básico (firstName/lastName/email/cellPhone) del
 * Participant subyacente de un miembro de comunidad. Útil para corregir
 * datos incompletos de miembros creados por el bot/import en bulk sin
 * necesidad de permiso `participant:update` global.
 */
export async function updateMemberProfile(
  communityId: string,
  memberId: string,
  profile: {
    firstName?: string;
    lastName?: string;
    email?: string;
    cellPhone?: string;
    /** 'YYYY-MM-DD', 'MM-DD' (año desconocido) o '' para limpiar. */
    birthDate?: string;
    joinedAt?: string;
  },
): Promise<CommunityMember> {
  const response = await api.patch(
    `/communities/${communityId}/members/${memberId}/profile`,
    profile,
  );
  return response.data;
}

/**
 * Actualiza solo el cumpleaños. Endpoint aparte del perfil: este NO es
 * owner-only, así que cualquier coordinador puede capturar las fechas.
 */
export async function updateCommunityMemberBirthday(
  communityId: string,
  memberId: string,
  birthDate: string,
): Promise<CommunityMember> {
  const response = await api.patch(
    `/communities/${communityId}/members/${memberId}/birthday`,
    { birthDate },
  );
  return response.data;
}

/** Sube o reemplaza la foto de rostro de un miembro (data-URI base64). */
export async function setCommunityMemberPhoto(
  communityId: string,
  memberId: string,
  photoData: string,
): Promise<CommunityMember> {
  const response = await api.post(
    `/communities/${communityId}/members/${memberId}/photo`,
    { photoData },
  );
  return response.data;
}

export async function deleteCommunityMemberPhoto(
  communityId: string,
  memberId: string,
): Promise<CommunityMember> {
  const response = await api.delete(
    `/communities/${communityId}/members/${memberId}/photo`,
  );
  return response.data;
}

export async function getMemberTimeline(
  communityId: string,
  memberId: string,
): Promise<any> {
  const response = await api.get(
    `/communities/${communityId}/members/${memberId}/timeline`,
  );
  return response.data;
}

// Community Message Template API functions
export async function getCommunityMessageTemplates(
  communityId: string,
): Promise<MessageTemplate[]> {
  const response = await api.get(`/message-templates/community/${communityId}`);
  return response.data;
}

export async function createCommunityMessageTemplate(
  communityId: string,
  templateData: Omit<MessageTemplate, "id" | "createdAt" | "updatedAt">,
): Promise<MessageTemplate> {
  const response = await api.post(
    `/message-templates/community/${communityId}`,
    templateData,
  );
  return response.data;
}

export async function updateCommunityMessageTemplate(
  communityId: string,
  id: string,
  templateData: Partial<MessageTemplate>,
): Promise<MessageTemplate> {
  const response = await api.put(
    `/message-templates/community/${communityId}/${id}`,
    templateData,
  );
  return response.data;
}

export async function deleteCommunityMessageTemplate(
  communityId: string,
  id: string,
): Promise<void> {
  await api.delete(`/message-templates/community/${communityId}/${id}`);
}

// Newsletter API functions
export async function subscribeToNewsletter(
  email: string,
  recaptchaToken?: string,
): Promise<{
  id: string;
  email: string;
  isActive: boolean;
  subscribedAt: string;
  alreadySubscribed?: boolean;
}> {
  const response = await api.post("/newsletter/subscribe", {
    email,
    recaptchaToken,
  });
  return response.data;
}

// Password change API function
export async function changePassword(
  currentPassword: string | undefined,
  newPassword: string,
): Promise<{
  message: string;
}> {
  const response = await api.post("/auth/password/change", {
    ...(currentPassword !== undefined && { currentPassword }),
    newPassword,
  });
  return response.data;
}

// Get auth status (includes whether user has password)
export async function getAuthStatus(): Promise<any> {
  const response = await api.get("/auth/status");
  return response.data;
}

// ==================== SOCIAL SYSTEM API FUNCTIONS ====================

// Profile API functions
export async function getUserProfile(): Promise<any> {
  const response = await api.get("/social/profile");
  return response.data;
}

export async function updateUserProfile(data: {
  bio?: string;
  location?: string;
  website?: string;
  showEmail?: boolean;
  showPhone?: boolean;
  showRetreats?: boolean;
  interests?: string[];
  skills?: string[];
  avatarUrl?: string;
  favoriteMenuItems?: string[];
}): Promise<any> {
  const response = await api.put("/social/profile", data);
  return response.data;
}

export async function getPublicProfile(userId: string): Promise<any> {
  const response = await api.get(`/social/profile/${userId}`);
  return response.data;
}

export async function searchUsers(
  query: string,
  filters?: {
    interests?: string[];
    skills?: string[];
    location?: string;
    retreatId?: string;
  },
): Promise<any[]> {
  const params = new URLSearchParams();
  params.append("q", query);
  if (filters?.interests?.length) {
    filters.interests.forEach((i) => params.append("interests", i));
  }
  if (filters?.skills?.length) {
    filters.skills.forEach((s) => params.append("skills", s));
  }
  if (filters?.location) {
    params.append("location", filters.location);
  }
  if (filters?.retreatId) {
    params.append("retreatId", filters.retreatId);
  }

  const response = await api.get(`/social/search?${params.toString()}`);
  return response.data;
}

export async function linkUserToParticipant(
  participantId: string,
): Promise<any> {
  const response = await api.post(`/social/link/participant/${participantId}`);
  return response.data;
}

export async function unlinkUserFromParticipant(): Promise<void> {
  const response = await api.delete("/social/link/participant");
  return response.data;
}

export async function updateAvatar(avatarUrl: string): Promise<any> {
  const response = await api.put("/social/profile/avatar", { avatarUrl });
  return response.data;
}

export async function removeAvatar(): Promise<any> {
  const response = await api.delete("/social/profile/avatar");
  return response.data;
}

// Friend API functions
export async function sendFriendRequest(friendId: string): Promise<any> {
  const response = await api.post("/social/friends/request", { friendId });
  return response.data;
}

export async function acceptFriendRequest(requesterId: string): Promise<any> {
  const response = await api.put("/social/friends/accept", { requesterId });
  return response.data;
}

export async function rejectFriendRequest(requesterId: string): Promise<void> {
  const response = await api.delete("/social/friends/request", {
    data: { requesterId },
  });
  return response.data;
}

export async function removeFriend(friendId: string): Promise<void> {
  const response = await api.delete(`/social/friends/${friendId}`);
  return response.data;
}

export async function getFriends(): Promise<any[]> {
  const response = await api.get("/social/friends");
  return response.data;
}

export async function getPendingRequests(): Promise<any[]> {
  const response = await api.get("/social/friends/pending");
  return response.data;
}

export async function getSentRequests(): Promise<any[]> {
  const response = await api.get("/social/friends/sent");
  return response.data;
}

// Follow API functions
export async function followUser(userId: string): Promise<any> {
  const response = await api.post(`/social/follow/${userId}`);
  return response.data;
}

export async function unfollowUser(userId: string): Promise<void> {
  const response = await api.delete(`/social/follow/${userId}`);
  return response.data;
}

export async function getFollowers(): Promise<any[]> {
  const response = await api.get("/social/followers");
  return response.data;
}

export async function getFollowing(): Promise<any[]> {
  const response = await api.get("/social/following");
  return response.data;
}

// Blocking API functions
export async function blockUser(userId: string): Promise<void> {
  const response = await api.post(`/social/block/${userId}`);
  return response.data;
}

export async function unblockUser(userId: string): Promise<void> {
  const response = await api.delete(`/social/block/${userId}`);
  return response.data;
}

export async function getBlockedUsers(): Promise<any[]> {
  const response = await api.get("/social/blocked");
  return response.data;
}

// ==================== TESTIMONIAL API FUNCTIONS ====================

export async function createTestimonial(data: {
  content: string;
  retreatId?: string | null;
  visibility?: "public" | "friends" | "retreat_participants" | "private";
  allowLandingPage?: boolean;
}): Promise<any> {
  const response = await api.post("/testimonials", data);
  return response.data;
}

export async function getTestimonials(): Promise<any[]> {
  const response = await api.get("/testimonials");
  return response.data;
}

export async function getTestimonialsByRetreat(
  retreatId: string,
): Promise<any[]> {
  const response = await api.get(`/testimonials/retreat/${retreatId}`);
  return response.data;
}

export async function getUserTestimonials(userId: string): Promise<any[]> {
  const response = await api.get(`/testimonials/user/${userId}`);
  return response.data;
}

export async function updateTestimonial(
  id: number,
  data: {
    content?: string;
    visibility?: "public" | "friends" | "retreat_participants" | "private";
    allowLandingPage?: boolean;
  },
): Promise<any> {
  const response = await api.put(`/testimonials/${id}`, data);
  return response.data;
}

export async function deleteTestimonial(id: number): Promise<void> {
  await api.delete(`/testimonials/${id}`);
}

export async function approveTestimonialForLanding(id: number): Promise<any> {
  const response = await api.put(`/testimonials/${id}/approve-landing`);
  return response.data;
}

export async function revokeLandingApproval(id: number): Promise<any> {
  const response = await api.put(`/testimonials/${id}/revoke-landing`);
  return response.data;
}

export async function getLandingTestimonials(): Promise<any[]> {
  const response = await api.get("/landing/testimonials");
  return response.data;
}

export async function getTestimonialDefaultVisibility(): Promise<{
  testimonialVisibilityDefault:
    | "public"
    | "friends"
    | "retreat_participants"
    | "private";
}> {
  const response = await api.get("/testimonials/settings/default-visibility");
  return response.data;
}

export async function setTestimonialDefaultVisibility(
  visibility: "public" | "friends" | "retreat_participants" | "private",
): Promise<{ message: string; testimonialVisibilityDefault: string }> {
  const response = await api.put("/testimonials/settings/default-visibility", {
    testimonialVisibilityDefault: visibility,
  });
  return response.data;
}

// Retreat Memory API functions
export async function uploadRetreatMemoryPhoto(
  retreatId: string,
  photoData: string,
): Promise<{ memoryPhotoUrl: string }> {
  const response = await api.post(`/retreats/${retreatId}/memory-photo`, {
    photoData,
  });
  return response.data;
}

export async function updateRetreatMemory(
  retreatId: string,
  data: { musicPlaylistUrl?: string },
): Promise<{ musicPlaylistUrl?: string; memoryPhotoUrl?: string }> {
  const response = await api.put(`/retreats/${retreatId}/memory`, data);
  return response.data;
}

export async function getAttendedRetreats(): Promise<Retreat[]> {
  const response = await api.get("/retreats/attended");
  return response.data;
}

export interface RetreatDeletionImpact {
  activeParticipants: number;
  totalRegistrations: number;
  payments: number;
  tables: number;
  scheduledMessages: number;
}

export async function getRetreatDeletionImpact(
  id: string,
): Promise<RetreatDeletionImpact> {
  const response = await api.get(`/retreats/${id}/deletion-impact`);
  return response.data;
}

// ==================== RETREAT MEMORY GALLERY API ====================

import type { RetreatMemoryPhoto, RetreatMemorySong } from "@repo/types";
import type { SequenceRunResult, SequencePastStep } from "@repo/types";

export interface RetreatMemories {
  photos: RetreatMemoryPhoto[];
  songs: RetreatMemorySong[];
}

export async function getRetreatMemories(
  retreatId: string,
): Promise<RetreatMemories> {
  const response = await api.get(`/retreats/${retreatId}/memories`);
  return response.data;
}

export async function addRetreatMemoryPhoto(
  retreatId: string,
  photoData: string,
): Promise<RetreatMemoryPhoto> {
  const response = await api.post(`/retreats/${retreatId}/memory-photos`, {
    photoData,
  });
  return response.data;
}

export async function deleteRetreatMemoryPhoto(
  retreatId: string,
  photoId: string,
): Promise<void> {
  await api.delete(`/retreats/${retreatId}/memory-photos/${photoId}`);
}

export async function setPrimaryRetreatMemoryPhoto(
  retreatId: string,
  photoId: string,
): Promise<RetreatMemories> {
  const response = await api.put(
    `/retreats/${retreatId}/memory-photos/${photoId}/primary`,
  );
  return response.data;
}

export async function addRetreatMemorySong(
  retreatId: string,
  data: { url: string; title?: string },
): Promise<RetreatMemorySong> {
  const response = await api.post(`/retreats/${retreatId}/memory-songs`, data);
  return response.data;
}

export async function updateRetreatMemorySong(
  retreatId: string,
  songId: string,
  data: { url?: string; title?: string },
): Promise<RetreatMemorySong> {
  const response = await api.put(
    `/retreats/${retreatId}/memory-songs/${songId}`,
    data,
  );
  return response.data;
}

export async function deleteRetreatMemorySong(
  retreatId: string,
  songId: string,
): Promise<void> {
  await api.delete(`/retreats/${retreatId}/memory-songs/${songId}`);
}

export async function setPrimaryRetreatMemorySong(
  retreatId: string,
  songId: string,
): Promise<RetreatMemories> {
  const response = await api.put(
    `/retreats/${retreatId}/memory-songs/${songId}/primary`,
  );
  return response.data;
}

export async function importRetreatMemorySongsFromMam(
  retreatId: string,
): Promise<{ imported: number; skipped: number; songs: RetreatMemorySong[] }> {
  const response = await api.post(
    `/retreats/${retreatId}/memory-songs/import-from-mam`,
  );
  return response.data;
}

// ==================== RETREAT PARTICIPANT API ====================

export type RoleInRetreat =
  | "walker"
  | "server"
  | "leader"
  | "coordinator"
  | "charlista";

export interface RetreatParticipant {
  id: string;
  userId: string;
  participantId: string | null;
  retreatId: string;
  roleInRetreat: RoleInRetreat;
  isPrimaryRetreat: boolean;
  notes?: string;
  metadata?: Record<string, any>;
  createdAt: string;
  retreat?: {
    id: string;
    parish: string;
    startDate: string;
    endDate: string;
    house?: {
      id: string;
      name: string;
    };
  };
  participant?: {
    id: string;
    firstName: string;
    lastName: string;
    type: string;
  };
  user?: {
    id: string;
    displayName: string;
    email: string;
    profile?: {
      bio?: string;
      avatarUrl?: string;
    };
  };
}

/**
 * Get complete retreat history for the authenticated user
 */
export async function getUserRetreatHistory(): Promise<RetreatParticipant[]> {
  const response = await api.get("/history/my-retreats");
  return response.data;
}

/**
 * Get retreat history for the authenticated user filtered by role
 */
export async function getUserRetreatHistoryByRole(
  role: RoleInRetreat,
): Promise<RetreatParticipant[]> {
  const response = await api.get(`/history/my-retreats/role/${role}`);
  return response.data;
}

/**
 * Get the authenticated user's primary retreat
 */
export async function getPrimaryRetreat(): Promise<RetreatParticipant> {
  const response = await api.get("/history/my-retreats/primary");
  return response.data;
}

/**
 * Get retreat history for a specific user (admin/coordinator only)
 */
export async function getUserRetreatHistoryById(
  userId: string,
): Promise<RetreatParticipant[]> {
  const response = await api.get(`/history/user/${userId}`);
  return response.data;
}

/**
 * Get history for a specific user and retreat
 */
export async function getUserHistoryForRetreat(
  userId: string,
  retreatId: string,
): Promise<RetreatParticipant> {
  const response = await api.get(
    `/history/user/${userId}/retreat/${retreatId}`,
  );
  return response.data;
}

/**
 * Get all participants (history) for a specific retreat
 */
export async function getParticipantsHistoryByRetreat(
  retreatId: string,
): Promise<RetreatParticipant[]> {
  const response = await api.get(`/history/retreat/${retreatId}/participants`);
  return response.data;
}

/**
 * Get all history entries for a specific participant
 */
export async function getHistoryByParticipantId(
  participantId: string,
): Promise<RetreatParticipant[]> {
  const response = await api.get(`/history/participant/${participantId}`);
  return response.data;
}

/**
 * Get participants by role for a specific retreat
 */
export async function getParticipantsByRole(
  retreatId: string,
  role: RoleInRetreat,
): Promise<RetreatParticipant[]> {
  const response = await api.get(`/history/retreat/${retreatId}/role/${role}`);
  return response.data;
}

/**
 * Get charlistas (speakers) for a retreat or globally
 */
export async function getCharlistas(
  retreatId?: string,
): Promise<RetreatParticipant[]> {
  const params = retreatId ? `?retreatId=${retreatId}` : "";
  const response = await api.get(`/history/charlistas${params}`);
  return response.data;
}

// ==================== AI CHAT API ====================

export async function getAiChatStatus(): Promise<{ configured: boolean }> {
  const response = await api.get("/ai-chat/status");
  return response.data;
}

export async function saveChatConversation(data: {
  id?: string;
  messages: any[];
  retreatId?: string;
  communityId?: string;
  title?: string;
}): Promise<{ id: string }> {
  const response = await api.post("/ai-chat/conversations", data);
  return response.data;
}

export async function getChatConversations(): Promise<
  {
    id: string;
    title: string | null;
    retreatId: string | null;
    communityId: string | null;
    createdAt: string;
    updatedAt: string;
  }[]
> {
  const response = await api.get("/ai-chat/conversations");
  return response.data;
}

export async function getChatConversation(id: string): Promise<{
  id: string;
  title: string | null;
  retreatId: string | null;
  messages: any[];
  createdAt: string;
  updatedAt: string;
}> {
  const response = await api.get(`/ai-chat/conversations/${id}`);
  return response.data;
}

export async function deleteChatConversation(id: string): Promise<void> {
  await api.delete(`/ai-chat/conversations/${id}`);
}

// ==================== TTS API ====================

export async function ttsSpeak(text: string, voice?: string): Promise<Blob> {
  const response = await api.post(
    "/tts/speak",
    { text, voice },
    { responseType: "blob" },
  );
  return response.data;
}

export async function ttsVoices(): Promise<
  { id: string; name: string; locale: string; gender: string }[]
> {
  const response = await api.get("/tts/voices");
  return response.data;
}

// ==================== PUBLIC ATTENDANCE API ====================

// The public sheet's link (round 5, B2): the URL carries a per-meeting token that
// only someone with access to the meeting gets from the API.
export async function getAttendanceLink(communityId: string, meetingId: string): Promise<string> {
  const response = await api.get<{ url: string }>(
    `/communities/${communityId}/meetings/${meetingId}/attendance-link`,
  );
  return response.data.url;
}

export async function getPublicAttendance(
  communityId: string,
  meetingId: string,
  sheetToken: string,
): Promise<{
  members: any[];
  communityName: string;
  meetingTitle: string;
  meetingStartDate: string;
}> {
  const response = await api.get(
    `/communities/public/attendance/${communityId}/${meetingId}`,
    { params: { t: sheetToken } },
  );
  return response.data;
}

export async function togglePublicAttendance(
  communityId: string,
  meetingId: string,
  sheetToken: string,
  data: { memberId: string; attended: boolean; recaptchaToken?: string },
): Promise<void> {
  await api.post(
    `/communities/public/attendance/${communityId}/${meetingId}`,
    data,
    { params: { t: sheetToken } },
  );
}

export const analyzeTablePhoto = async (
  retreatId: string,
  tableId: string,
  imageBase64: string,
  contentType: string,
) => {
  const response = await api.post("/vision-assignment/analyze-table", {
    retreatId,
    tableId,
    imageBase64,
    contentType,
  });
  return response.data as {
    proposals: Array<{
      idOnRetreat: number;
      participantId: string | null;
      participantName: string | null;
      tableName: string;
      tableId: string | null;
      valid: boolean;
      error?: string;
    }>;
    unreadable: Array<{ description: string }>;
    notes: string;
  };
};

export const executeTableAssignments = async (
  retreatId: string,
  assignments: Array<{
    participantId: string;
    tableId: string;
    idOnRetreat: number;
    participantName: string;
    tableName: string;
  }>,
) => {
  const response = await api.post("/vision-assignment/execute", {
    retreatId,
    assignments,
  });
  return response.data as {
    results: Array<{
      idOnRetreat: number;
      participantName: string;
      tableName: string;
      success: boolean;
      error?: string;
    }>;
  };
};

// ==================== SANTISIMO API ====================

export interface SantisimoSlotWithSignups {
  id: string;
  retreatId: string;
  startTime: string;
  endTime: string;
  capacity: number;
  isDisabled: boolean;
  intention: string | null;
  notes: string | null;
  mealWindow: boolean;
  signedUpCount: number;
  signups: Array<{
    id: string;
    slotId: string;
    name: string;
    phone: string | null;
    email: string | null;
    userId: string | null;
    createdAt: string;
  }>;
}

export interface PublicSantisimoSlot {
  id: string;
  startTime: string;
  endTime: string;
  capacity: number;
  isDisabled: boolean;
  intention: string | null;
  signedUpCount: number;
  signups: Array<{ firstName: string }>;
}

export interface PublicSantisimoSchedule {
  retreat: {
    id: string;
    parish: string;
    startDate: string;
    endDate: string;
    slug?: string;
  };
  slots: PublicSantisimoSlot[];
}

export interface PublicSantisimoInviteSlot {
  id: string;
  startTime: string;
  endTime: string;
  capacity: number;
  signedUpCount: number;
  mealWindow: boolean;
  isDisabled: boolean;
  intention: string | null;
  selectable: boolean;
}

/**
 * Datos del enlace personal cifrado `/santisimo/servidor/:token`
 * (specs/santisimo-guardia-links). Los slots pasados no vienen y
 * `selectable` ya descuenta el cupo propio del servidor.
 */
export interface PublicSantisimoInvite {
  participant: { firstName: string | null; fullName: string | null };
  retreat: { parish: string | null; startDate: string; endDate: string };
  current: {
    slotId: string;
    startTime: string;
    endTime: string;
    mealWindow: boolean;
  } | null;
  slots: PublicSantisimoInviteSlot[];
}

export interface PublicSantisimoInviteSignup {
  slotId: string;
  startTime: string;
  endTime: string;
}

export const santisimoApi = {
  // Admin
  async listSlots(retreatId: string): Promise<SantisimoSlotWithSignups[]> {
    const r = await api.get(`/santisimo/retreats/${retreatId}/slots`);
    return r.data;
  },
  /**
   * Mapa participantId → enlace personal de guardia de los servidores del
   * retiro (specs/santisimo-guardia-links). Lo fetchean los componentes de
   * envío para resolver `{participant.santisimoGuardiaLink}`: el navegador
   * no puede cifrar el token, el servidor lo construye.
   */
  async getGuardiaLinks(retreatId: string): Promise<Record<string, string>> {
    const r = await api.get(`/santisimo/retreats/${retreatId}/guardia-links`);
    return r.data.links;
  },
  async createSlot(
    retreatId: string,
    data: {
      startTime: string;
      endTime: string;
      capacity?: number;
      isDisabled?: boolean;
      intention?: string | null;
      notes?: string | null;
    },
  ): Promise<SantisimoSlotWithSignups> {
    const r = await api.post(`/santisimo/retreats/${retreatId}/slots`, data);
    return r.data;
  },
  async generateSlots(
    retreatId: string,
    data: {
      startDateTime: string;
      endDateTime: string;
      slotMinutes?: number;
      capacity?: number;
      clearExisting?: boolean;
    },
  ): Promise<SantisimoSlotWithSignups[]> {
    const r = await api.post(
      `/santisimo/retreats/${retreatId}/slots/generate`,
      data,
    );
    return r.data;
  },
  /**
   * Acción destructiva: borra TODOS los slots e inscripciones del Santísimo,
   * re-materializa los items con type='santisimo' desde el template usando
   * la timezone actual del retiro, y regenera los slots desde esos items
   * frescos. Útil tras cambiar la timezone o el template.
   */
  async regenerateFromSchedule(retreatId: string): Promise<{
    deleted: number;
    created: number;
    replacedItems: number;
    removedTemplateItems: number;
    slots: SantisimoSlotWithSignups[];
  }> {
    const r = await api.post(
      `/santisimo/retreats/${retreatId}/slots/regenerate-from-schedule`,
    );
    return r.data;
  },
  async updateSlot(
    id: string,
    data: Partial<{
      startTime: string;
      endTime: string;
      capacity: number;
      isDisabled: boolean;
      intention: string | null;
      notes: string | null;
    }>,
  ): Promise<SantisimoSlotWithSignups> {
    const r = await api.patch(`/santisimo/slots/${id}`, data);
    return r.data;
  },
  async deleteSlot(id: string): Promise<void> {
    await api.delete(`/santisimo/slots/${id}`);
  },
  async listSignups(slotId: string) {
    const r = await api.get(`/santisimo/slots/${slotId}/signups`);
    return r.data as SantisimoSlotWithSignups["signups"];
  },
  async adminCreateSignup(
    retreatId: string,
    data: {
      slotId: string;
      name: string;
      phone?: string | null;
      email?: string | null;
      userId?: string | null;
    },
  ) {
    const r = await api.post(`/santisimo/retreats/${retreatId}/signups`, data);
    return r.data;
  },
  async deleteSignup(id: string): Promise<void> {
    await api.delete(`/santisimo/signups/${id}`);
  },

  // Angelito availability per retreat
  async getParticipantAvailability(
    retreatId: string,
    participantId: string,
  ): Promise<Array<{ id: string; startTime: string; endTime: string }>> {
    const r = await api.get(
      `/santisimo/retreats/${retreatId}/participants/${participantId}/availability`,
    );
    return r.data;
  },
  async setParticipantAvailability(
    retreatId: string,
    participantId: string,
    blocks: Array<{ startTime: string; endTime: string }>,
  ): Promise<Array<{ id: string; startTime: string; endTime: string }>> {
    const r = await api.put(
      `/santisimo/retreats/${retreatId}/participants/${participantId}/availability`,
      { blocks },
    );
    return r.data;
  },
  // Slots de Santísimo asignados a un participante en un retiro
  async getParticipantAssignedSlots(retreatId: string, participantId: string): Promise<{
    signupId: string;
    slotId: string;
    startTime: string;
    endTime: string;
    mealWindow: boolean;
    autoAssigned: boolean;
  }[]> {
    const r = await api.get(`/santisimo/retreats/${retreatId}/participants/${participantId}/assigned-slots`);
    return r.data;
  },
  async getMealWindowAngelitoCoverage(retreatId: string): Promise<Record<string, number>> {
    const r = await api.get(
      `/santisimo/retreats/${retreatId}/mealwindow-coverage`,
    );
    return r.data;
  },
  async listEligibleServersForSlot(
    retreatId: string,
    slotId: string,
    options?: { ignoreAvailability?: boolean },
  ): Promise<
    Array<{
      id: string;
      firstName: string;
      lastName: string;
      nickname?: string;
      cellPhone?: string | null;
      email?: string | null;
      type: 'server' | 'partial_server';
      availability?: Array<{ id: string; startTime: string; endTime: string }>;
    }>
  > {
    const r = await api.get(
      `/santisimo/retreats/${retreatId}/slots/${slotId}/eligible-servers`,
      { params: options?.ignoreAvailability ? { ignoreAvailability: 'true' } : {} },
    );
    return r.data;
  },

  // Public (no CSRF token required, but endpoint is whitelisted)
  async publicGetSchedule(slug: string): Promise<PublicSantisimoSchedule> {
    const r = await api.get(`/santisimo/public/${slug}`);
    return r.data;
  },
  async publicSignUp(
    slug: string,
    data: {
      slotIds: string[];
      name: string;
      phone?: string;
      email?: string;
      recaptchaToken?: string;
    },
  ): Promise<{
    signups: Array<{ id: string; slotId: string; cancelToken: string | null }>;
  }> {
    const r = await api.post(`/santisimo/public/${slug}/signups`, data);
    return r.data;
  },
  async publicCancel(token: string): Promise<void> {
    await api.delete(`/santisimo/public/signups/${token}`);
  },

  // Public personal invite (specs/santisimo-guardia-links): the token encodes
  // retreat + participant server-side; the browser never builds it.
  async getPublicInvite(token: string): Promise<PublicSantisimoInvite> {
    const r = await api.get(`/santisimo/public/invite/${token}`);
    return r.data;
  },
  async publicInviteSignup(token: string, slotId: string): Promise<PublicSantisimoInviteSignup> {
    const r = await api.post(`/santisimo/public/invite/${token}/signup`, { slotId });
    return r.data.signup;
  },
  async publicInviteCancel(token: string): Promise<void> {
    await api.delete(`/santisimo/public/invite/${token}/signup`);
  },
};

// ── Recepción ──────────────────────────────────────────────────────────────

export interface ReceptionParticipant {
  retreatParticipantId: string;
  participantId: string | null;
  idOnRetreat: number | null;
  firstName: string;
  lastName: string;
  /** Many people introduce themselves by their nickname at the door. */
  nickname: string | null;
  cellPhone: string;
  checkedIn: boolean;
  checkedInAt: string | null;
  totalPaid: number;
  tableName: string | null;
  isScholarship: boolean;
  /** Walker committed to pay on arrival (specs/pays-at-house, D7 badge). */
  paysAtHouse: boolean;
}

export interface ReceptionStats {
  total: number;
  arrived: number;
  pending: number;
  pendingList: ReceptionParticipant[];
  arrivedList: ReceptionParticipant[];
}

export async function getReceptionStats(retreatId: string): Promise<ReceptionStats> {
  const r = await api.get(`/participants/reception/${retreatId}`);
  return r.data;
}

/**
 * Cancels (or reactivates) a participant in one retreat with an explicit body —
 * never the full record. The server frees their bed and table. This exact shape
 * is the one the offline outbox can queue (specs/offline-mode, FR-15b): the
 * no-show is cancelled on Saturday morning at the retreat house.
 */
export async function setParticipantCancelled(
  participantId: string,
  retreatId: string,
  isCancelled: boolean,
): Promise<{ id: string; isCancelled: boolean }> {
  const r = await api.put(`/participants/${participantId}`, {
    isCancelled,
    contextRetreatId: retreatId,
  });
  return r.data;
}

export async function checkInParticipant(
  participantId: string,
  retreatId: string,
  checkedIn: boolean,
): Promise<{ checkedIn: boolean; checkedInAt: string | null }> {
  const r = await api.put(`/participants/${participantId}/checkin`, { retreatId, checkedIn });
  return r.data;
}

export type AttendanceConfirmation = 'pending' | 'confirmed' | 'declined';

export async function setAttendanceConfirmation(
  participantId: string,
  retreatId: string,
  attendanceConfirmation: AttendanceConfirmation,
): Promise<{ attendanceConfirmation: AttendanceConfirmation }> {
  const r = await api.patch(`/participants/${participantId}/attendance-confirmation`, {
    retreatId,
    attendanceConfirmation,
  });
  return r.data;
}

// Quick phone edit (palancas): only the changed fields travel; the server
// validates against the retreat house's country and canonicalizes. The
// contract lives in @repo/types (quickPhoneFieldsSchema) — one source of truth
// for the payload and the narrow response.
import type { QuickPhoneFields, QuickPhoneResult as QuickPhoneResultType } from '@repo/types';

export type QuickPhonePatch = QuickPhoneFields;
export type QuickPhoneResult = QuickPhoneResultType;

export async function updateParticipantPhones(
  participantId: string,
  retreatId: string,
  phones: QuickPhonePatch,
): Promise<QuickPhoneResult> {
  const r = await api.patch(`/participants/${participantId}/phones`, {
    retreatId,
    ...phones,
  });
  return r.data;
}

// ---------- Email correction (global identity, specs/participant-email-change) ----------

export interface ParticipantEmailChangeEffects {
  userLinked: boolean;
  userWithOldEmail: boolean;
  overlaysCleared: number;
  queueRegenerated: Array<{ retreatId: string; regenerated: number; skipped: number }>;
  spouseShareRetreats: string[];
}

export interface ParticipantEmailChangeResult {
  participant: { id: string; email: string };
  changed: boolean;
  effects: ParticipantEmailChangeEffects;
}

/**
 * Correct a participant's email — their global identity, not a profile field.
 * Dedicated endpoint (the generic PUT strips `email` server-side): the API
 * validates collisions against other fichas (409 with a message naming the
 * owner), links the user account when the ficha has none, clears community
 * overlays still pointing at the old address and regenerates the pending
 * message queue of the participant's active retreats.
 */
export async function changeParticipantEmail(
  participantId: string,
  email: string,
  contextRetreatId?: string,
): Promise<ParticipantEmailChangeResult> {
  const r = await api.patch(`/participants/${participantId}/email`, {
    email,
    ...(contextRetreatId ? { contextRetreatId } : {}),
  });
  return r.data;
}

// ---------- Minuto a Minuto (schedule) ----------

export interface ScheduleTemplateSetDTO {
  id: string;
  name: string;
  description?: string | null;
  sourceTag?: string | null;
  isActive: boolean;
  isDefault: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface ResponsabilityAttachmentDTO {
  id: string;
  responsabilityName: string;
  kind: "file" | "markdown";
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  storageUrl: string;
  content?: string | null;
  description?: string | null;
  sortOrder: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface ScheduleTemplateDTO {
  id: string;
  templateSetId?: string | null;
  name: string;
  description?: string | null;
  type: string;
  defaultDurationMinutes: number;
  defaultOrder: number;
  defaultDay: number;
  defaultStartTime?: string | null;
  requiresResponsable: boolean;
  allowedResponsibilityTypes?: string | null;
  responsabilityName?: string | null;
  documentName?: string | null;
  documentAudience?: 'responsables' | 'table_leaders';
  musicTrackUrl?: string | null;
  palanquitaNotes?: string | null;
  planBNotes?: string | null;
  blocksSantisimoAttendance: boolean;
  locationHint?: string | null;
  isActive: boolean;
  attachments?: ResponsabilityAttachmentDTO[];
  createdAt?: string;
  updatedAt?: string;
}

export interface RetreatScheduleItemDTO {
  id: string;
  retreatId: string;
  scheduleTemplateId?: string | null;
  name: string;
  type: string;
  day: number;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  orderInDay: number;
  status: "pending" | "active" | "completed" | "delayed" | "skipped";
  responsabilityId?: string | null;
  /** Relation already loaded by `GET /schedule/retreats/:id/items` (listForRetreat). */
  responsability?: { id: string; name: string } | null;
  location?: string | null;
  notes?: string | null;
  musicTrackUrl?: string | null;
  palanquitaNotes?: string | null;
  planBNotes?: string | null;
  blocksSantisimoAttendance: boolean;
  actualStartTime?: string | null;
  actualEndTime?: string | null;
  responsables?: Array<{
    id?: string;
    participantId: string;
    role?: string | null;
    participant?: { id: string; firstName: string; lastName: string; nickname: string };
  }>;
  // Nombre canónico del documento del momento (propio de la plantilla, de su
  // responsabilidad o, si el retiro no la tiene, el de la plantilla).
  documentName?: string | null;
  attachments?: ResponsabilityAttachmentDTO[];
}

export const scheduleTemplateApi = {
  async list(setId?: string): Promise<ScheduleTemplateDTO[]> {
    const r = await api.get("/schedule-templates", {
      params: setId ? { setId } : {},
    });
    return r.data;
  },
  // --- Template sets ---
  async listSets(): Promise<ScheduleTemplateSetDTO[]> {
    const r = await api.get("/schedule-templates/sets");
    return r.data;
  },
  async createSet(data: Partial<ScheduleTemplateSetDTO>): Promise<ScheduleTemplateSetDTO> {
    const r = await api.post("/schedule-templates/sets", data);
    return r.data;
  },
  async updateSet(
    id: string,
    data: Partial<ScheduleTemplateSetDTO>,
  ): Promise<ScheduleTemplateSetDTO> {
    const r = await api.patch(`/schedule-templates/sets/${id}`, data);
    return r.data;
  },
  async removeSet(id: string): Promise<void> {
    await api.delete(`/schedule-templates/sets/${id}`);
  },
  async get(id: string): Promise<ScheduleTemplateDTO> {
    const r = await api.get(`/schedule-templates/${id}`);
    return r.data;
  },
  async create(data: Partial<ScheduleTemplateDTO>): Promise<ScheduleTemplateDTO> {
    const r = await api.post("/schedule-templates", data);
    return r.data;
  },
  async update(
    id: string,
    data: Partial<ScheduleTemplateDTO>,
  ): Promise<ScheduleTemplateDTO> {
    const r = await api.patch(`/schedule-templates/${id}`, data);
    return r.data;
  },
  async remove(id: string): Promise<void> {
    await api.delete(`/schedule-templates/${id}`);
  },
};

// --- Tareas Pre-Retiro (checklist "Qué Hacer y Cuándo") ---

export type PreRetreatTaskStatus = "pending" | "in_progress" | "done" | "not_applicable";

export interface PreRetreatTaskTemplateSetDTO {
  id: string;
  name: string;
  description?: string | null;
  sourceTag?: string | null;
  isActive: boolean;
  isDefault: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface PreRetreatTaskTemplateDTO {
  id: string;
  templateSetId?: string | null;
  parentId?: string | null;
  name: string;
  description?: string | null;
  dueOffsetDays?: number | null;
  defaultOrder: number;
  supportNotes?: string | null;
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface RetreatPreRetreatTaskDTO {
  id: string;
  retreatId: string;
  templateId?: string | null;
  parentId?: string | null;
  name: string;
  description?: string | null;
  dueOffsetDays?: number | null;
  dueDate?: string | null;
  status: PreRetreatTaskStatus;
  responsibleParticipantId?: string | null;
  responsibleText?: string | null;
  notes?: string | null;
  supportNotes?: string | null;
  sortOrder: number;
  completedAt?: string | null;
  responsible?: {
    id: string;
    firstName?: string | null;
    lastName?: string | null;
    nickname?: string | null;
  } | null;
  children?: RetreatPreRetreatTaskDTO[];
  progress?: { done: number; total: number };
  createdAt?: string;
  updatedAt?: string;
}

export const preRetreatTaskTemplateApi = {
  async list(setId?: string): Promise<PreRetreatTaskTemplateDTO[]> {
    const r = await api.get("/pre-retreat-task-templates", {
      params: setId ? { setId } : {},
    });
    return r.data;
  },
  async listSets(): Promise<PreRetreatTaskTemplateSetDTO[]> {
    const r = await api.get("/pre-retreat-task-templates/sets");
    return r.data;
  },
  async createSet(
    data: Partial<PreRetreatTaskTemplateSetDTO>,
  ): Promise<PreRetreatTaskTemplateSetDTO> {
    const r = await api.post("/pre-retreat-task-templates/sets", data);
    return r.data;
  },
  async updateSet(
    id: string,
    data: Partial<PreRetreatTaskTemplateSetDTO>,
  ): Promise<PreRetreatTaskTemplateSetDTO> {
    const r = await api.patch(`/pre-retreat-task-templates/sets/${id}`, data);
    return r.data;
  },
  async removeSet(id: string): Promise<void> {
    await api.delete(`/pre-retreat-task-templates/sets/${id}`);
  },
  async create(data: Partial<PreRetreatTaskTemplateDTO>): Promise<PreRetreatTaskTemplateDTO> {
    const r = await api.post("/pre-retreat-task-templates", data);
    return r.data;
  },
  async update(
    id: string,
    data: Partial<PreRetreatTaskTemplateDTO>,
  ): Promise<PreRetreatTaskTemplateDTO> {
    const r = await api.patch(`/pre-retreat-task-templates/${id}`, data);
    return r.data;
  },
  async remove(id: string): Promise<void> {
    await api.delete(`/pre-retreat-task-templates/${id}`);
  },
};

export const preRetreatTaskApi = {
  async list(retreatId: string): Promise<RetreatPreRetreatTaskDTO[]> {
    const r = await api.get(`/pre-retreat-tasks/retreats/${retreatId}/tasks`);
    return r.data;
  },
  async create(
    retreatId: string,
    data: Partial<RetreatPreRetreatTaskDTO>,
  ): Promise<RetreatPreRetreatTaskDTO> {
    const r = await api.post(`/pre-retreat-tasks/retreats/${retreatId}/tasks`, data);
    return r.data;
  },
  async update(
    id: string,
    data: Partial<RetreatPreRetreatTaskDTO>,
  ): Promise<RetreatPreRetreatTaskDTO> {
    const r = await api.patch(`/pre-retreat-tasks/tasks/${id}`, data);
    return r.data;
  },
  async setStatus(id: string, status: PreRetreatTaskStatus): Promise<RetreatPreRetreatTaskDTO> {
    const r = await api.post(`/pre-retreat-tasks/tasks/${id}/status`, { status });
    return r.data;
  },
  async remove(id: string): Promise<void> {
    await api.delete(`/pre-retreat-tasks/tasks/${id}`);
  },
  async materialize(
    retreatId: string,
    opts: { templateSetId?: string; clearExisting?: boolean } = {},
  ): Promise<RetreatPreRetreatTaskDTO[]> {
    const r = await api.post(`/pre-retreat-tasks/retreats/${retreatId}/materialize`, opts);
    return r.data;
  },
  async addMissing(
    retreatId: string,
    templateSetId?: string,
  ): Promise<{ added: number; skipped: number; total: number }> {
    const r = await api.post(`/pre-retreat-tasks/retreats/${retreatId}/add-missing`, {
      ...(templateSetId ? { templateSetId } : {}),
    });
    return r.data;
  },
};

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error("FileReader error"));
    reader.readAsDataURL(file);
  });
}

// -- Preparaciones semanales pre-retiro --

export interface RetreatPreparationDocumentDTO {
  id: string;
  preparationId: string;
  kind: "file" | "markdown";
  /** Plantilla cruda, con los `{retreat.*}` / `{preparations.*}` sin resolver. */
  content?: string | null;
  /**
   * Solo lectura: `content` ya resuelto contra el retiro y su calendario. Es
   * lo que hay que mostrar e imprimir — el editor, en cambio, edita `content`.
   */
  renderedContent?: string | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  sortOrder: number;
  createdAt: string;
}

export interface RetreatPreparationDTO {
  id: string;
  retreatId: string;
  type: "session" | "break";
  weekNumber?: number | null;
  title: string;
  description?: string | null;
  date?: string | null; // YYYY-MM-DD
  time?: string | null; // HH:MM
  sortOrder: number;
  /** Reunión de comunidad que materializa esta sesión (read-only). */
  communityMeetingId?: string | null;
  /**
   * Asistencia de esa reunión. Ausente/null = no sincronizada; `pending` = la
   * reunión aún no se celebró y NO debe mostrarse como 0%.
   */
  attendance?: {
    meetingId: string;
    attended: number;
    eligible: number;
    ratePercent: number;
    pending: boolean;
  } | null;
  documents?: RetreatPreparationDocumentDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface PublicRetreatPreparationsDTO {
  retreat: {
    id: string;
    parish?: string | null;
    startDate?: string | null;
    endDate?: string | null;
  };
  preparations: RetreatPreparationDTO[];
}

export const retreatPreparationApi = {
  async list(retreatId: string): Promise<RetreatPreparationDTO[]> {
    const r = await api.get(`/retreat-preparations/retreats/${retreatId}`);
    return r.data;
  },
  async generate(
    retreatId: string,
    data: {
      weeks: number;
      firstDate: string;
      time: string;
      clearExisting?: boolean;
      includeDefaultDocs?: boolean;
      includeOriginalDocx?: boolean;
    },
  ): Promise<RetreatPreparationDTO[]> {
    const r = await api.post(`/retreat-preparations/retreats/${retreatId}/generate`, data);
    return r.data;
  },
  /**
   * Migra un retiro existente de los .docx de fábrica a las plantillas
   * markdown. Solo toca documentos con el nombre original exacto.
   */
  async resyncDefaultDocs(
    retreatId: string,
    data: { removeLegacy?: boolean } = {},
  ): Promise<{ added: number; removed: number; skipped: number }> {
    const r = await api.post(
      `/retreat-preparations/retreats/${retreatId}/resync-default-docs`,
      data,
    );
    return r.data;
  },
  async create(
    retreatId: string,
    data: {
      type?: "session" | "break";
      weekNumber?: number | null;
      title: string;
      description?: string | null;
      date?: string | null;
      time?: string | null;
    },
  ): Promise<RetreatPreparationDTO> {
    const r = await api.post(`/retreat-preparations/retreats/${retreatId}`, data);
    return r.data;
  },
  async update(
    id: string,
    data: Partial<{
      type: "session" | "break";
      weekNumber: number | null;
      title: string;
      description: string | null;
      date: string | null;
      time: string | null;
      sortOrder: number;
    }>,
  ): Promise<RetreatPreparationDTO> {
    const r = await api.patch(`/retreat-preparations/${id}`, data);
    return r.data;
  },
  async remove(id: string): Promise<void> {
    await api.delete(`/retreat-preparations/${id}`);
  },
  async skip(id: string, reason?: string): Promise<RetreatPreparationDTO[]> {
    const r = await api.post(`/retreat-preparations/${id}/skip`, {
      ...(reason ? { reason } : {}),
    });
    return r.data;
  },
  async uploadDocument(preparationId: string, file: File): Promise<RetreatPreparationDocumentDTO> {
    const dataUrl = await fileToDataUrl(file);
    const r = await api.post(`/retreat-preparations/${preparationId}/documents`, {
      fileName: file.name,
      mimeType: file.type || "application/octet-stream",
      dataUrl,
    });
    return r.data;
  },
  async createMarkdown(
    preparationId: string,
    data: { title: string; content: string },
  ): Promise<RetreatPreparationDocumentDTO> {
    const r = await api.post(`/retreat-preparations/${preparationId}/documents/markdown`, data);
    return r.data;
  },
  async updateMarkdown(
    docId: string,
    data: { title?: string; content?: string },
  ): Promise<RetreatPreparationDocumentDTO> {
    const r = await api.patch(`/retreat-preparations/documents/${docId}`, data);
    return r.data;
  },
  async removeDocument(docId: string): Promise<void> {
    await api.delete(`/retreat-preparations/documents/${docId}`);
  },
  async getPublic(slug: string): Promise<PublicRetreatPreparationsDTO> {
    const r = await api.get(`/retreat-preparations/public/${slug}`);
    return r.data;
  },
};

// Attachments vinculados a una Responsabilidad por nombre canónico.
// El nombre se URL-encode al consultar.
export const responsabilityAttachmentApi = {
  async list(responsabilityName: string): Promise<ResponsabilityAttachmentDTO[]> {
    const r = await api.get(
      `/responsability-attachments/by-name/${encodeURIComponent(responsabilityName)}/attachments`,
    );
    return r.data;
  },
  async upload(
    responsabilityName: string,
    file: File,
    description?: string | null,
  ): Promise<ResponsabilityAttachmentDTO> {
    if (file.size > 10 * 1024 * 1024) {
      throw new Error("El archivo excede 10MB.");
    }
    const dataUrl = await fileToDataUrl(file);
    const r = await api.post(
      `/responsability-attachments/by-name/${encodeURIComponent(responsabilityName)}/attachments`,
      {
        dataUrl,
        fileName: file.name,
        mimeType: file.type || "application/octet-stream",
        description: description ?? null,
      },
    );
    return r.data;
  },
  async createMarkdown(
    responsabilityName: string,
    payload: { title: string; content: string; description?: string | null },
  ): Promise<ResponsabilityAttachmentDTO> {
    const r = await api.post(
      `/responsability-attachments/by-name/${encodeURIComponent(responsabilityName)}/attachments/markdown`,
      payload,
    );
    return r.data;
  },
  async update(
    attachmentId: string,
    patch: { description?: string | null; sortOrder?: number },
  ): Promise<ResponsabilityAttachmentDTO> {
    const r = await api.patch(
      `/responsability-attachments/attachments/${attachmentId}`,
      patch,
    );
    return r.data;
  },
  async updateMarkdown(
    attachmentId: string,
    patch: { title?: string; content?: string; description?: string | null },
  ): Promise<ResponsabilityAttachmentDTO> {
    const r = await api.patch(
      `/responsability-attachments/attachments/${attachmentId}/markdown`,
      patch,
    );
    return r.data;
  },
  async remove(attachmentId: string): Promise<void> {
    await api.delete(`/responsability-attachments/attachments/${attachmentId}`);
  },
  async counts(): Promise<Record<string, number>> {
    const r = await api.get(`/responsability-attachments/counts`);
    return r.data;
  },
  async listHistory(
    attachmentId: string,
  ): Promise<
    Array<{
      id: string;
      attachmentId: string;
      title: string;
      preview: string;
      sizeBytes: number;
      description: string | null;
      savedAt: string;
      savedById: string | null;
    }>
  > {
    const r = await api.get(
      `/responsability-attachments/attachments/${attachmentId}/history`,
    );
    return r.data;
  },
  async restoreVersion(
    attachmentId: string,
    historyId: string,
  ): Promise<ResponsabilityAttachmentDTO> {
    const r = await api.post(
      `/responsability-attachments/attachments/${attachmentId}/restore/${historyId}`,
    );
    return r.data;
  },
  async getVersion(
    attachmentId: string,
    historyId: string,
  ): Promise<{
    id: string;
    attachmentId: string;
    title: string;
    content: string;
    sizeBytes: number;
    description: string | null;
    savedAt: string;
    savedById: string | null;
  }> {
    const r = await api.get(
      `/responsability-attachments/attachments/${attachmentId}/history/${historyId}`,
    );
    return r.data;
  },
};

export const retreatScheduleApi = {
  async list(retreatId: string): Promise<RetreatScheduleItemDTO[]> {
    const r = await api.get(`/schedule/retreats/${retreatId}/items`);
    return r.data;
  },
  // Momentos del Minuto a Minuto y documentos con link de cada servidor del
  // retiro, por participantId (briefing "Enviar tareas").
  async assignmentDocuments(retreatId: string): Promise<Record<string, AssignmentDocumentsData>> {
    const r = await api.get(`/schedule/retreats/${retreatId}/assignment-documents`);
    return r.data;
  },
  async create(
    retreatId: string,
    data: Partial<RetreatScheduleItemDTO> & { responsableParticipantIds?: string[] },
  ): Promise<RetreatScheduleItemDTO> {
    const r = await api.post(`/schedule/retreats/${retreatId}/items`, data);
    return r.data;
  },
  async update(
    id: string,
    data: Partial<RetreatScheduleItemDTO> & { responsableParticipantIds?: string[] },
  ): Promise<RetreatScheduleItemDTO> {
    const r = await api.patch(`/schedule/items/${id}`, data);
    return r.data;
  },
  async remove(id: string): Promise<void> {
    await api.delete(`/schedule/items/${id}`);
  },
  async start(id: string): Promise<RetreatScheduleItemDTO> {
    const r = await api.post(`/schedule/items/${id}/start`);
    return r.data;
  },
  async complete(id: string): Promise<RetreatScheduleItemDTO> {
    const r = await api.post(`/schedule/items/${id}/complete`);
    return r.data;
  },
  async shift(
    id: string,
    minutesDelta: number,
    propagate = true,
  ): Promise<RetreatScheduleItemDTO[]> {
    const r = await api.post(`/schedule/items/${id}/shift`, { minutesDelta, propagate });
    return r.data;
  },
  async shiftDay(
    retreatId: string,
    day: number,
    minutesDelta: number,
  ): Promise<RetreatScheduleItemDTO[]> {
    const r = await api.post(`/schedule/retreats/${retreatId}/days/${day}/shift`, {
      minutesDelta,
    });
    return r.data;
  },
  async reorderDay(
    retreatId: string,
    day: number,
    itemIds: string[],
  ): Promise<RetreatScheduleItemDTO[]> {
    const r = await api.post(`/schedule/retreats/${retreatId}/days/${day}/reorder`, {
      itemIds,
    });
    return r.data;
  },
  async publicGetMam(slug: string): Promise<{
    retreat: { id: string; parish: string; startDate: string; endDate: string };
    items: Array<{
      id: string;
      day: number;
      startTime: string;
      endTime: string;
      durationMinutes: number;
      name: string;
      type: string;
      status: 'pending' | 'active' | 'completed' | 'delayed' | 'skipped';
      location: string | null;
      responsabilityName: string | null;
    }>;
  }> {
    // Plain axios request without auth interceptors — this is the only
    // public endpoint in retreatScheduleApi. We still go through the shared
    // `api` instance to keep base URL handling consistent.
    const r = await api.get(`/schedule/public/mam/${encodeURIComponent(slug)}`);
    return r.data;
  },
  async materialize(
    retreatId: string,
    baseDate: string,
    templateSetId?: string,
    clearExisting = false,
  ): Promise<RetreatScheduleItemDTO[]> {
    const r = await api.post(`/schedule/retreats/${retreatId}/materialize`, {
      baseDate,
      templateSetId,
      clearExisting,
    });
    return r.data;
  },
  async resolveSantisimo(
    retreatId: string,
  ): Promise<{ mealSlots: number; angelitosAssigned: number; unresolvedSlots: string[] }> {
    const r = await api.post(`/schedule/retreats/${retreatId}/resolve-santisimo`);
    return r.data;
  },
  async ringBell(retreatId: string, message?: string): Promise<void> {
    await api.post(`/schedule/retreats/${retreatId}/bell`, { message });
  },
  async dashboardStats(retreatId: string): Promise<ScheduleDashboardStats> {
    const r = await api.get(`/schedule/retreats/${retreatId}/dashboard`);
    return r.data;
  },
  async suggestResponsables(retreatId: string): Promise<ResponsableSuggestion[]> {
    const r = await api.get(`/schedule/retreats/${retreatId}/suggest-responsables`);
    return r.data;
  },
  async bulkAssignResponsables(
    retreatId: string,
    assignments: BulkAssignment[],
  ): Promise<{ updated: number; skipped: number }> {
    const r = await api.post(
      `/schedule/retreats/${retreatId}/bulk-assign-responsables`,
      { assignments },
    );
    return r.data;
  },
  async relinkResponsibilities(
    retreatId: string,
    force = false,
  ): Promise<{ linked: number; alreadyLinked: number; noTemplate: number; noMatch: number }> {
    const r = await api.post(
      `/schedule/retreats/${retreatId}/relink-responsibilities${force ? '?force=true' : ''}`,
    );
    return r.data;
  },
  async canonicalResponsabilities(): Promise<{ fixed: string[]; charlas: string[] }> {
    const r = await api.get('/schedule/canonical-responsabilities');
    return r.data;
  },
};

export interface ResponsableSuggestion {
  itemId: string;
  responsabilityId: string | null;
  confidence: 'high' | 'medium' | 'low' | 'none';
  reason: string;
}

export interface BulkAssignment {
  itemId: string;
  responsabilityId?: string | null;
  responsableParticipantIds?: string[];
}

export interface ScheduleDashboardStats {
  currentItem: {
    id: string;
    name: string;
    type: string;
    startTime: string;
    endTime: string;
    actualStartTime: string | null;
    durationMinutes: number;
    responsabilityId: string | null;
    responsabilityName: string | null;
  } | null;
  nextItem: {
    id: string;
    name: string;
    type: string;
    startTime: string;
    minutesUntil: number;
    responsabilityName: string | null;
  } | null;
  today: { completed: number; total: number };
  items: {
    total: number;
    completed: number;
    active: number;
    pending: number;
    delayed: number;
    requiresResponsable: number;
    missingResponsable: number;
  };
  delayMinutes: number;
  santisimo: {
    totalSlots: number;
    coveredSlots: number;
    mealWindowSlots: number;
    unresolvedMealSlots: number;
  };
  angelitos: { total: number; available: number; inTable: number };
}

// --- Retreat Shirt Types ---
export type ShirtTypeDTO = {
  id: string;
  retreatId: string;
  name: string;
  color?: string | null;
  requiredForWalkers: boolean;
  optionalForServers: boolean;
  sortOrder: number;
  availableSizes?: string[] | null;
  /** Precio de la prenda. Se cobra solo a servidores/angelitos. Null/0 = sin cargo. */
  price?: number | null;
  /**
   * Overrides de precio por talla: solo filas para tallas que difieren del
   * base. Precio efectivo = COALESCE(override, price, 0). Array (no record)
   * para que tallas numéricas como '2' no sufran el reordenamiento de claves.
   */
  sizePrices?: { size: string; price: number }[] | null;
};

export const listShirtTypes = async (retreatId: string): Promise<ShirtTypeDTO[]> => {
  const r = await api.get(`/retreats/${retreatId}/shirt-types`);
  return r.data;
};

export const createShirtType = async (
  retreatId: string,
  data: Partial<ShirtTypeDTO>,
): Promise<ShirtTypeDTO> => {
  const r = await api.post(`/retreats/${retreatId}/shirt-types`, data);
  return r.data;
};

export const updateShirtType = async (
  id: string,
  data: Partial<ShirtTypeDTO>,
): Promise<ShirtTypeDTO> => {
  const r = await api.patch(`/shirt-types/${id}`, data);
  return r.data;
};

export const deleteShirtType = async (id: string): Promise<void> => {
  await api.delete(`/shirt-types/${id}`);
};

/**
 * Infiere la timezone IANA correspondiente a unas coordenadas (lat, lon).
 * El backend usa tz-lookup. Devuelve null si no se puede inferir
 * (coordenadas inválidas o mar abierto). El caller decide el fallback.
 */
export const getTimezoneFromCoords = async (
  lat: number,
  lon: number,
): Promise<string | null> => {
  const r = await api.get("/houses/timezone-from-coords", {
    params: { lat, lon },
  });
  return r.data?.timezone ?? null;
};

// ---------------------------------------------------------------------------
// Segmentos guardados (CRM): combinaciones de filtros con nombre, reutilizables
// para enviar mensajes (cola WhatsApp / bulk email) o como audiencia de una
// secuencia.
// ---------------------------------------------------------------------------

export const getRetreatSegments = async (
  retreatId: string,
): Promise<SavedSegment[]> => {
  const r = await api.get(`/saved-segments/retreat/${retreatId}`);
  return r.data;
};

export const getCommunitySegments = async (
  communityId: string,
): Promise<SavedSegment[]> => {
  const r = await api.get(`/saved-segments/community/${communityId}`);
  return r.data;
};

export const createSavedSegment = async (data: {
  name: string;
  scope: "retreat" | "community";
  retreatId?: string;
  communityId?: string;
  filters: SegmentFilters;
}): Promise<SavedSegment> => {
  const r = await api.post("/saved-segments", data);
  return r.data;
};

export const updateSavedSegment = async (
  id: string,
  data: { name?: string; filters?: SegmentFilters },
): Promise<SavedSegment> => {
  const r = await api.put(`/saved-segments/${id}`, data);
  return r.data;
};

export const deleteSavedSegment = async (id: string): Promise<void> => {
  await api.delete(`/saved-segments/${id}`);
};

// ---------------------------------------------------------------------------
// Secuencias de mensajes (drip CRM) y bandeja de pendientes de WhatsApp.
// ---------------------------------------------------------------------------

/** Ítem de la bandeja de pendientes: ScheduledMessage con participante y paso. */
export interface ScheduledMessageQueueItem {
  id: string;
  sequenceId: string;
  stepId: string;
  participantId: string;
  retreatId: string;
  channel: "email" | "whatsapp";
  templateType: string;
  // M3: nombre resuelto por el servidor (templateId del paso gana sobre el
  // tipo); el cliente usa este con fallback al label por tipo.
  templateName?: string | null;
  // v1.1 M6/M7: los DTO de Programadas/Problemas traen la plantilla del paso
  // como `templateId` plano (la bandeja la trae anidada en `step`).
  templateId?: string | null;
  recipientTarget?: "participant" | "emergencyContact1" | "emergencyContact2";
  scheduledFor: string;
  status: string;
  // Estado de seguimiento del participante (solo en la bandeja), para dar contexto.
  followUpStatus?: string | null;
  // Palanquero asignado al caminante (solo en la bandeja): nombre de la
  // responsabilidad ('Palanquero 1') y nombre de su titular ('Ana Rodríguez').
  palancasCoordinator?: string | null;
  palanqueroName?: string | null;
  error?: string | null;
  // Snapshot resuelto al encolar/procesar (la bandeja despacha sin recalcular).
  resolvedContent?: string | null;
  resolvedContact?: string | null;
  recipientName?: string | null;
  // Ownership/auditoría del despacho de WhatsApp. `assignedToName` es el display
  // name resuelto server-side (bulk) — la bandeja filtra y pinta por nombre.
  assignedTo?: string | null;
  assignedToName?: string | null;
  openedAt?: string | null;
  dispatchedBy?: string | null;
  participant?: {
    id: string;
    firstName: string;
    lastName: string;
    cellPhone?: string;
    emergencyContact1Name?: string;
    emergencyContact1CellPhone?: string;
    emergencyContact2Name?: string;
    emergencyContact2CellPhone?: string;
    /** v1.1: la proyección de Programadas/Problemas lo trae (link de WhatsApp). */
    country?: string | null;
  };
  step?: { id: string; templateType: string; templateId?: string | null; channel: string };
}

export interface SequenceStatsResponse {
  stats: Record<string, Record<string, number>>;
  /** Same counts per step: { [stepId]: { [status]: count } }. */
  stepStats?: Record<string, Record<string, number>>;
  issues: ScheduledMessageQueueItem[];
  /** Conteo real de problemas del retiro, sin el cap de paginación. */
  issuesTotal: number;
}

export const getSequenceStats = async (
  retreatId: string,
  opts: { issuesOffset?: number; issuesLimit?: number } = {},
): Promise<SequenceStatsResponse> => {
  const r = await api.get(`/message-sequences/retreat/${retreatId}/stats`, { params: opts });
  return r.data;
};

export const getRetreatSequences = async (
  retreatId: string,
): Promise<MessageSequence[]> => {
  const r = await api.get(`/message-sequences/retreat/${retreatId}`);
  return r.data;
};

export const createMessageSequence = async (
  data: Record<string, unknown>,
): Promise<MessageSequence> => {
  const r = await api.post("/message-sequences", data);
  return r.data;
};

export const updateMessageSequence = async (
  id: string,
  data: Record<string, unknown>,
): Promise<
  MessageSequence & {
    // M5: cuenta lo que el edit le hizo a las filas materializadas (ad-hoc en
    // el JSON del PUT, no en la entity) para que la UI pueda avisar.
    cancelledPendingCount?: number;
    archivedStepCount?: number;
    archivedPendingCount?: number;
  }
> => {
  const r = await api.put(`/message-sequences/${id}`, data);
  return r.data;
};

export const deleteMessageSequence = async (id: string): Promise<void> => {
  await api.delete(`/message-sequences/${id}`);
};

export const getSequenceQueue = async (
  retreatId: string,
): Promise<ScheduledMessageQueueItem[]> => {
  const r = await api.get(`/message-sequences/retreat/${retreatId}/queue`);
  return r.data;
};

/** Fila de la pestaña "Programados": DTO plano del servidor, sin PII. */
export interface ScheduledMessageListItem {
  id: string;
  sequenceId: string;
  stepId: string;
  participantId: string;
  participantName: string;
  templateType: string;
  /** M3: nombre de la plantilla resuelto por el servidor (id del paso gana). */
  templateName: string | null;
  /** M6: id de la plantilla del paso, cuando apunta a una concreta (clave compuesta D3). */
  templateId: string | null;
  channel: 'email' | 'whatsapp';
  recipientTarget: string;
  recipientName: string | null;
  status: string;
  scheduledFor: string;
  error: string | null;
  stepOrder: number | null;
  offsetDays: number | null;
  sendHour: number | null;
  updatedAt: string;
  /** M6: quién tomó la fila (id del usuario) y su display name. */
  assignedTo: string | null;
  assignedToName: string | null;
  /** M6: proyección mínima del participante (acciones de fila: conversación/ficha). */
  participant: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    cellPhone: string | null;
    emergencyContact1CellPhone: string | null;
    emergencyContact2CellPhone: string | null;
    country: string | null;
  } | null;
}

export interface ScheduledMessagesPage {
  items: ScheduledMessageListItem[];
  total: number;
  page: number;
  totalPages: number;
  timezone: string;
  /** Pending rows of inactive sequences matching the other filters (shown or not). */
  pausedCount?: number;
}

/** Query de la pestaña "Programados" — TODO server-side (filtros, orden, página). */
export interface FetchScheduledMessagesOptions {
  statuses?: string[];
  sequenceId?: string;
  participantId?: string;
  search?: string;
  page?: number;
  limit?: number;
  order?: 'scheduled' | 'recent' | 'name' | 'sequence';
  /** Pending rows of inactive sequences: hide (tab default), only, or include. */
  paused?: 'include' | 'hide' | 'only';
  /** M6 (D8): filtro plantilla por clave compuesta — id de plantilla y/o tipo crudo. */
  templateId?: string;
  templateType?: string;
  /** M6: user id, o 'unassigned' para las filas que nadie tomó. */
  assignedTo?: string;
  /** Canal de la fila; ausente = todos los canales. */
  channel?: 'whatsapp' | 'email';
}

export const fetchScheduledMessages = async (
  retreatId: string,
  opts: FetchScheduledMessagesOptions = {},
): Promise<ScheduledMessagesPage> => {
  const params = new URLSearchParams();
  if (opts.statuses?.length) params.set('status', opts.statuses.join(','));
  if (opts.sequenceId) params.set('sequenceId', opts.sequenceId);
  if (opts.participantId) params.set('participantId', opts.participantId);
  if (opts.search) params.set('search', opts.search);
  if (opts.page) params.set('page', String(opts.page));
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.order) params.set('order', opts.order);
  if (opts.paused) params.set('paused', opts.paused);
  if (opts.templateId) params.set('templateId', opts.templateId);
  if (opts.templateType) params.set('templateType', opts.templateType);
  if (opts.assignedTo) params.set('assignedTo', opts.assignedTo);
  if (opts.channel) params.set('channel', opts.channel);
  const qs = params.toString();
  const r = await api.get(`/message-sequences/retreat/${retreatId}/scheduled${qs ? `?${qs}` : ''}`);
  return r.data;
};

/**
 * Fechas TZ que tendrá cada paso para un participante real (timeline del
 * editor). El servidor loopéa computeScheduledFor — el cliente no duplica
 * triggers/TZ. `null` = falta el dato del disparador. `past` marca los pasos
 * cuya fecha ya pasó (guard anti-retroactivo: el motor no los materializa).
 */
export const previewSequenceSchedule = async (
  retreatId: string,
  participantId: string,
  trigger: string,
  steps: Array<{ offsetDays?: number; sendHour?: number }>,
): Promise<{ dates: Array<string | null>; past: boolean[]; timezone: string }> => {
  const r = await api.post('/message-sequences/schedule-preview', {
    retreatId,
    participantId,
    trigger,
    steps,
  });
  return r.data;
};

/**
 * Reprogramar/encolar-ya un paso ya materializado: mueve TODOS sus `pending`
 * a la fecha dada (interpretada en la TZ del retiro) o a ahora (`immediate`,
 * que además dispara el procesamiento del retiro en el servidor). Devuelve
 * cuántas filas se movieron y a qué fecha quedaron.
 */
export const rescheduleSequenceStep = async (
  stepId: string,
  payload: { immediate?: boolean; date?: string; hour?: number },
): Promise<{ affected: number; scheduledFor: string; processed?: number }> => {
  const r = await api.post(`/message-sequences/steps/${stepId}/reschedule`, payload);
  return r.data;
};

/** Detalle del participante de un pendiente (notas, cartas, seguimiento, historial). */
export interface ScheduledMessageDetail {
  message: {
    id: string;
    templateType: string;
    /** M3: nombre de la plantilla resuelto por el servidor (id del paso gana). */
    templateName: string | null;
    recipientTarget: string;
    recipientName: string | null;
    resolvedContent: string | null;
    scheduledFor: string;
    status: string;
    retreatId: string;
  };
  participant: {
    id: string;
    firstName: string;
    lastName: string;
    notes: string | null;
    doNotContact: boolean;
  };
  palancas: {
    requested: boolean | null;
    received: string | null;
    notes: string | null;
    coordinator: string | null;
  };
  followUp: { status: string; note: string | null } | null;
  communications: Array<{
    id: string;
    messageType: string;
    templateName: string | null;
    subject: string | null;
    recipientName: string | null;
    sentAt: string;
  }>;
}

export const getScheduledMessageDetail = async (
  id: string,
): Promise<ScheduledMessageDetail> => {
  const r = await api.get(`/message-sequences/scheduled/${id}/detail`);
  return r.data;
};

/**
 * "Ejecutar" of a retreat. `sendNowStepIds` = past-dated steps the coordinator
 * confirmed to send now; the response's `pastSteps` lists the ones still skipped.
 */
export const runSequences = async (
  retreatId: string,
  sendNowStepIds?: string[],
): Promise<SequenceRunResult> => {
  const r = await api.post(
    `/message-sequences/retreat/${retreatId}/run`,
    sendNowStepIds?.length ? { sendNowStepIds } : undefined,
  );
  return r.data;
};

/**
 * Past-dated steps the M2 guard is suppressing for this retreat (late
 * enrollments): feeds the "revisar" banner. Enrolls idempotently server-side
 * but never sends or queues anything.
 */
export const listPastDueSequenceSteps = async (
  retreatId: string,
): Promise<SequencePastStep[]> => {
  const r = await api.post(`/message-sequences/retreat/${retreatId}/past-due`);
  return r.data.pastSteps ?? [];
};

/** Refresca el snapshot de los pendientes de la bandeja con la plantilla vigente. */
export const regenerateSequenceQueue = async (
  retreatId: string,
): Promise<{ regenerated: number; skipped: number }> => {
  const r = await api.post(`/message-sequences/retreat/${retreatId}/regenerate-queue`);
  return r.data;
};

/**
 * Reenvía o descarta en masa los mensajes con problema (failed/skipped) del
 * retiro. `ids` opcional acota el bulk a las filas filtradas/visibles en la UI.
 */
export const bulkResolveSequenceIssues = async (
  retreatId: string,
  action: 'retry' | 'discard',
  ids?: string[],
): Promise<{ affected: number }> => {
  const r = await api.post(`/message-sequences/retreat/${retreatId}/issues/bulk`, {
    action,
    ...(ids?.length ? { ids } : {}),
  });
  return r.data;
};

export const dispatchScheduledMessage = async (id: string): Promise<void> => {
  await api.post(`/message-sequences/scheduled/${id}/dispatch`);
};

export const skipScheduledMessage = async (id: string): Promise<void> => {
  await api.post(`/message-sequences/scheduled/${id}/skip`);
};

/** Re-encola un mensaje fallido para que vuelva a intentarse. */
export const retryScheduledMessage = async (id: string): Promise<void> => {
  await api.post(`/message-sequences/scheduled/${id}/retry`);
};

/** Descarta un mensaje con problema (no se envía ni reaparece). */
export const discardScheduledMessage = async (id: string): Promise<void> => {
  await api.post(`/message-sequences/scheduled/${id}/discard`);
};

/** Registra que se abrió el deep-link (≠ enviado). */
export const openScheduledMessage = async (id: string): Promise<void> => {
  await api.post(`/message-sequences/scheduled/${id}/open`);
};

/** Asigna (o libera con null) el pendiente a un coordinador. */
export const assignScheduledMessage = async (
  id: string,
  userId: string | null,
): Promise<void> => {
  await api.post(`/message-sequences/scheduled/${id}/assign`, { userId });
};

/** Marca/desmarca a un participante como no-contactable (opt-out). */
export const setParticipantDoNotContact = async (
  retreatId: string,
  participantId: string,
  value: boolean,
): Promise<{ id: string; doNotContact: boolean }> => {
  const r = await api.post(
    `/crm/retreat/${retreatId}/participants/${participantId}/do-not-contact`,
    { value },
  );
  return r.data;
};

// ---------------------------------------------------------------------------
// Plantillas globales de secuencias (reutilizables en cualquier retiro).
// ---------------------------------------------------------------------------

export const getGlobalSequences = async (): Promise<GlobalMessageSequence[]> => {
  const r = await api.get("/global-message-sequences");
  return r.data;
};

export const getGlobalSequence = async (
  id: string,
): Promise<GlobalMessageSequence> => {
  const r = await api.get(`/global-message-sequences/${id}`);
  return r.data;
};

export const createGlobalSequence = async (
  data: Record<string, unknown>,
): Promise<GlobalMessageSequence> => {
  const r = await api.post("/global-message-sequences", data);
  return r.data;
};

export const updateGlobalSequence = async (
  id: string,
  data: Record<string, unknown>,
): Promise<GlobalMessageSequence> => {
  const r = await api.put(`/global-message-sequences/${id}`, data);
  return r.data;
};

export const deleteGlobalSequence = async (id: string): Promise<void> => {
  await api.delete(`/global-message-sequences/${id}`);
};

export const toggleGlobalSequenceActive = async (
  id: string,
): Promise<GlobalMessageSequence> => {
  const r = await api.post(`/global-message-sequences/${id}/toggle-active`);
  return r.data;
};

/** Importa una plantilla global a un retiro (crea una secuencia inactiva). */
export const copyGlobalSequenceToRetreat = async (
  id: string,
  retreatId: string,
): Promise<MessageSequence> => {
  const r = await api.post(`/global-message-sequences/${id}/copy-to-retreat`, {
    retreatId,
  });
  return r.data;
};

// ---------------------------------------------------------------------------
// CRM: pipeline de seguimiento + tareas/recordatorios del coordinador.
// ---------------------------------------------------------------------------

export const getFollowUps = async (
  retreatId: string,
): Promise<(ParticipantFollowUp & { participant?: any })[]> => {
  const r = await api.get(`/crm/retreat/${retreatId}/follow-ups`);
  return r.data;
};

export const upsertFollowUp = async (data: {
  retreatId: string;
  participantId: string;
  status: FollowUpStatus;
  note?: string | null;
}): Promise<ParticipantFollowUp> => {
  const r = await api.post("/crm/follow-ups", data);
  return r.data;
};

export const getCrmTasks = async (
  retreatId: string,
  status?: "open" | "done",
): Promise<(CrmTask & { participant?: any; assignee?: any })[]> => {
  const r = await api.get(`/crm/retreat/${retreatId}/tasks`, {
    params: status ? { status } : undefined,
  });
  return r.data;
};

export const createCrmTask = async (data: {
  retreatId: string;
  participantId?: string | null;
  title: string;
  description?: string | null;
  dueDate?: string | null;
}): Promise<CrmTask> => {
  const r = await api.post("/crm/tasks", data);
  return r.data;
};

export const updateCrmTask = async (
  id: string,
  data: { title?: string; description?: string | null; dueDate?: string | null; status?: "open" | "done" },
): Promise<CrmTask> => {
  const r = await api.put(`/crm/tasks/${id}`, data);
  return r.data;
};

export const deleteCrmTask = async (id: string): Promise<void> => {
  await api.delete(`/crm/tasks/${id}`);
};

// --- Hilo de notas y timeline por participante ---

export const previewSequenceStep = async (data: {
  retreatId: string;
  participantId: string;
  templateType: string;
  /** M3: plantilla concreta del paso — el preview la usa (id gana sobre el tipo). */
  templateId?: string | null;
  channel: "email" | "whatsapp";
  recipientTarget: string;
  recipientResponsibility?: string | null;
}): Promise<SequenceStepPreview> => {
  const r = await api.post("/message-sequences/preview", data);
  return r.data;
};

export const getParticipantNotes = async (
  retreatId: string,
  participantId: string,
): Promise<(ParticipantNote & { author?: any })[]> => {
  const r = await api.get(
    `/crm/retreat/${retreatId}/participants/${participantId}/notes`,
  );
  return r.data;
};

export const getParticipantTimeline = async (
  retreatId: string,
  participantId: string,
): Promise<TimelineEvent[]> => {
  const r = await api.get(
    `/crm/retreat/${retreatId}/participants/${participantId}/timeline`,
  );
  return r.data;
};

export const createParticipantNote = async (data: {
  retreatId: string;
  participantId: string;
  body: string;
}): Promise<ParticipantNote & { author?: any }> => {
  const r = await api.post("/crm/notes", data);
  return r.data;
};

export const updateParticipantNote = async (
  id: string,
  body: string,
): Promise<ParticipantNote & { author?: any }> => {
  const r = await api.put(`/crm/notes/${id}`, { body });
  return r.data;
};

export const deleteParticipantNote = async (id: string): Promise<void> => {
  await api.delete(`/crm/notes/${id}`);
};

// ── Read-only WhatsApp bridge (specs/whatsapp-inbox) ──

import type { WaLinkDto, WaConversationDto, WaInboxMessageDto, WaThreadMediaDto, WaRawMediaDto } from "@repo/types";

export const startWaLink = async (
  retreatId: string,
  consentAccepted: boolean,
): Promise<{ link: WaLinkDto }> => {
  const r = await api.post(`/wa-bridge/retreat/${retreatId}/link`, { consentAccepted });
  return r.data;
};

export const getWaLinks = async (
  retreatId: string,
): Promise<{ links: WaLinkDto[]; enabled: boolean }> => {
  const r = await api.get(`/wa-bridge/retreat/${retreatId}/links`);
  return r.data;
};

/** Per-retreat activation — superadmin ONLY (D13, specs/whatsapp-inbox v1.1). */
export const setWaBridgeEnabled = async (
  retreatId: string,
  enabled: boolean,
): Promise<{ ok: boolean; enabled: boolean }> => {
  const r = await api.patch(`/wa-bridge/retreat/${retreatId}/enabled`, { enabled });
  return r.data;
};

/** Terminate every bridge session of the retreat — superadmin ONLY (D14). */
export const terminateWaBridgeAll = async (
  retreatId: string,
  disable = true,
): Promise<{ ok: boolean; terminated: number; disabled: boolean }> => {
  const r = await api.post(`/wa-bridge/retreat/${retreatId}/terminate-all`, { disable });
  return r.data;
};

export interface WaLinkStatus {
  status: WaLinkDto["status"];
  qr: string | null;
  linkedPhone: string | null;
  linkedJid: string | null;
  lastError: string | null;
  lastSyncAt: string | Date | null;
}

export const getWaLinkStatus = async (linkId: string): Promise<WaLinkStatus> => {
  const r = await api.get(`/wa-bridge/link/${linkId}/status`);
  return r.data;
};

export const unlinkWaLink = async (linkId: string): Promise<{ ok: boolean }> => {
  const r = await api.delete(`/wa-bridge/link/${linkId}`);
  return r.data;
};

export const getWaConversations = async (
  retreatId: string,
): Promise<{ conversations: WaConversationDto[] }> => {
  const r = await api.get(`/wa-bridge/retreat/${retreatId}/conversations`);
  return r.data;
};

export const getWaMessages = async (
  retreatId: string,
  chatJid: string,
  before?: string,
): Promise<{ messages: WaInboxMessageDto[] }> => {
  const r = await api.get(`/wa-bridge/retreat/${retreatId}/messages`, {
    params: { chatJid, before, limit: 50 },
  });
  return r.data;
};

export const markWaChatSeen = async (
  retreatId: string,
  chatJid: string,
): Promise<{ ok: boolean; lastSeen: string | Date | null }> => {
  const r = await api.post(`/wa-bridge/retreat/${retreatId}/seen`, { chatJid });
  return r.data;
};

export interface WaReceiptDownload {
  receiptPhoto: string;
  participantId: string | null;
  participantFirstName: string;
  participantLastName: string;
  country: string | null;
}

/** FR14 (v1.1): ON-DEMAND download of the message image for `receiptPhoto`. */
export const getWaReceiptDataUrl = async (messageId: string): Promise<WaReceiptDownload> => {
  const r = await api.post(`/wa-bridge/messages/${messageId}/receipt`);
  return r.data;
};

/** v1.3: voice note or document of a message, on demand. */
export const getWaRawMedia = async (messageId: string): Promise<WaRawMediaDto> => {
  const r = await api.post(`/wa-bridge/messages/${messageId}/raw-media`);
  return r.data;
};

/** v1.3: link the payment just created from a message (duplicate-payment guard). */
export const linkWaMessagePayment = async (
  messageId: string,
  paymentId: string,
): Promise<{ ok: boolean; paymentId: string }> => {
  const r = await api.post(`/wa-bridge/messages/${messageId}/payment`, { paymentId });
  return r.data;
};

/** v1.3: "add as letter" — the message becomes a printable letter. */
export const addWaMessageAsLetter = async (
  messageId: string,
  payload: {
    participantId: string;
    bodyText: string;
    attachment?: { fileName: string; dataUrl: string } | null;
    /** v1.5: keep the original document; the server downloads and verifies it. */
    includeDocument?: boolean;
  },
): Promise<{ letterId: string; duplicate: boolean }> => {
  const r = await api.post(`/wa-bridge/messages/${messageId}/letter`, payload);
  return r.data;
};

/** Thread thumbnails in one batch (v1.2), cached server side. */
export const getWaThreadMedia = async (
  retreatId: string,
  messageIds: string[],
): Promise<WaThreadMediaDto> => {
  const r = await api.post(`/wa-bridge/retreat/${retreatId}/media`, { messageIds });
  return r.data;
};

/** Sidebar badge (v1.1): the retreat's total unread for the user. */
export const getWaUnreadCount = async (
  retreatId: string,
): Promise<{ total: number }> => {
  const r = await api.get(`/wa-bridge/retreat/${retreatId}/unread`);
  return r.data;
};

/** Marks EVERY chat as read for the user (v1.1). */
export const markWaAllSeen = async (
  retreatId: string,
): Promise<{ ok: boolean; marked: number }> => {
  const r = await api.post(`/wa-bridge/retreat/${retreatId}/seen-all`);
  return r.data;
};

export interface WaSearchResult {
  id: string;
  chatJid: string;
  chatPhone: string;
  timestamp: string | Date;
  body: string | null;
  messageType: string;
  /** v1.4: the walker of the chat (the one who listed the contact). */
  participantId?: string | null;
  participantFirstName: string;
  participantLastName: string;
  /** v1.4: written by the walker or by one of their emergency contacts. */
  senderKind?: 'walker' | 'emergency_contact';
  contactName?: string | null;
  contactRelation?: string | null;
}

/** Text search over the stored messages (v1.1). */
export const searchWaMessages = async (
  retreatId: string,
  q: string,
): Promise<{ results: WaSearchResult[] }> => {
  const r = await api.get(`/wa-bridge/retreat/${retreatId}/search`, { params: { q } });
  return r.data;
};

// ---------------------------------------------------------------------------
// Cartas de familias por email (specs/letters-email)
// ---------------------------------------------------------------------------

export type {
  Letter,
  LetterAttachment,
  LetterFolderRow,
  LetterMailboxRow,
  LetterPrintBatchEntry,
  LetterStatus,
};

export interface LettersInbox {
  letters: Letter[];
  counts: { pending: number; approved: number; hidden: number; attached: number };
}

// ---------------------------------------------------------------------------
// Comprobantes de pago enviados por las familias (link de capacidad)
// ---------------------------------------------------------------------------

/** Pago desde una CARTA del buzón: la foto va al formulario de pago y el pago se enlaza a la carta. */
export const letterPaymentsApi = {
  /** Foto del comprobante de una carta (data-URL) para prellenar el formulario de pago.
   *  Con varias fotos, `attachmentId` elige la que se está viendo. */
  getReceiptPhoto: async (
    letterId: string,
    attachmentId?: string,
  ): Promise<{ dataUrl: string; fileName: string; participantId: string }> => {
    const r = await api.get(`/payments/from-letter/${letterId}/photo`, {
      params: { attachmentId },
    });
    return r.data;
  },

  /** Enlaza el pago ya creado con la carta: la sella `attached` y crea el claim de «Comprobantes». */
  attach: async (letterId: string, paymentId: string): Promise<{ status: "attached" }> => {
    const r = await api.post(`/payments/from-letter/${letterId}/attach`, { paymentId });
    return r.data;
  },
};

export const receiptClaimsApi = {
  /** Contexto PÚBLICO del link (nombre del caminante + retiro) para el formulario. */
  getContext: async (token: string): Promise<{ participantName: string; retreatParish: string }> => {
    const r = await api.get(`/payments/public/receipt-link/${token}`);
    return r.data;
  },

  /** Envío PÚBLICO del comprobante (foto data-URL ≤2MB + datos opcionales). */
  submit: async (
    token: string,
    body: {
      photo: string;
      amountClaimed?: number;
      reference?: string;
      note?: string;
      senderContact?: string;
    },
  ): Promise<{ status: "received"; claimId: string }> => {
    const r = await api.post(`/payments/public/receipt-link/${token}`, body);
    return r.data;
  },

  /** Links de comprobante por participante (con nombre y marca de difusión). */
  getLinks: async (
    retreatId: string,
  ): Promise<{
    participantId: string;
    retreatParticipantId: string;
    participantName: string;
    link: string;
    cellPhone: string | null;
    sharedAt: string | null;
  }[]> => {
    const r = await api.get(`/payments/receipt-links`, { params: { retreatId } });
    return r.data.links;
  },

  /** Marca de difusión (mejora 9): el link ya se mandó a la familia. */
  markLinkShared: async (
    retreatId: string,
    retreatParticipantId: string,
  ): Promise<{ sharedAt: string }> => {
    // data undefined: axios no manda body (el parser JSON rechaza un body `null` literal).
    const r = await api.post(
      `/payments/receipt-links/${retreatParticipantId}/shared`,
      undefined,
      { params: { retreatId } },
    );
    return r.data;
  },

  /** Bandeja de comprobantes (opcionalmente filtrada por estado). */
  list: async (
    retreatId: string,
    status?: "pending" | "attached" | "dismissed",
  ): Promise<ReceiptClaim[]> => {
    const r = await api.get(`/payments/receipt-claims`, { params: { retreatId, status } });
    return r.data.claims;
  },

  /** Aplica el claim: crea el pago con la foto seteada. */
  apply: async (
    claimId: string,
    body: { amount: number; paymentMethod?: string; paymentDate?: string; reference?: string; notes?: string },
  ): Promise<{ status: string; paymentId: string }> => {
    const r = await api.post(`/payments/receipt-claims/${claimId}/apply`, body);
    return r.data;
  },

  /** Aparta el claim sin crear pago. */
  dismiss: async (claimId: string): Promise<void> => {
    await api.post(`/payments/receipt-claims/${claimId}/dismiss`);
  },
};

export interface ReceiptClaim {
  id: string;
  retreatId: string;
  participantId: string;
  participantName: string;
  participantBalance: number | null;
  status: "pending" | "attached" | "dismissed";
  amountClaimed: number | null;
  reference: string | null;
  note: string | null;
  senderContact: string | null;
  photoUrl: string;
  attachedPaymentId: string | null;
  attachedAt: string | null;
  createdAt: string;
}

export const lettersApi = {
  /** Activa los buzones del retiro (idempotente). */
  activateMailboxes: async (
    retreatId: string,
  ): Promise<{ activated: number; alreadyActive: number }> => {
    const r = await api.post(`/letters/retreats/${retreatId}/letters/mailbox/activate`);
    return r.data;
  },

  /** Buzones por participante con contadores de cartas. */
  getMailboxes: async (retreatId: string): Promise<LetterMailboxRow[]> => {
    const r = await api.get(`/letters/retreats/${retreatId}/letters/mailbox`);
    return r.data.mailboxes;
  },

  /** Toggle de un buzón individual. */
  toggleMailbox: async (
    retreatId: string,
    retreatParticipantId: string,
    mailboxEnabled: boolean,
  ): Promise<{
    mailboxCode: string | null;
    mailboxAddress: string | null;
    mailboxEnabled: boolean;
  }> => {
    const r = await api.patch(
      `/letters/retreats/${retreatId}/letters/mailbox/${retreatParticipantId}`,
      { mailboxEnabled },
    );
    return r.data;
  },

  /** Marca de difusión (mejora 9): la dirección ya se mandó a la familia. */
  markMailboxShared: async (
    retreatId: string,
    retreatParticipantId: string,
  ): Promise<{ mailboxSharedAt: string }> => {
    const r = await api.post(
      `/letters/retreats/${retreatId}/letters/mailbox/${retreatParticipantId}/shared`,
    );
    return r.data;
  },

  /** Bandeja de cartas con filtros. */
  listLetters: async (
    retreatId: string,
    filters: {
      participantId?: string;
      retreatParticipantId?: string;
      tableId?: string;
      status?: LetterStatus | "";
      q?: string;
      palanquero?: string;
    } = {},
  ): Promise<LettersInbox> => {
    const r = await api.get(`/letters/retreats/${retreatId}/letters`, { params: filters });
    return r.data;
  },

  /** Conteo por estado (badge del sidebar, sin bandeja). */
  getLetterCounts: async (
    retreatId: string,
  ): Promise<LettersInbox["counts"]> => {
    const r = await api.get(`/letters/retreats/${retreatId}/letters/counts`);
    return r.data.counts;
  },

  /** Detalle de carta con adjuntos presigned. */
  getLetter: async (
    id: string,
  ): Promise<{ letter: Letter; participant: { name: string } | null; tableName: string | null }> => {
    const r = await api.get(`/letters/${id}`);
    return r.data;
  },

  /** Revisión: approve / hide. */
  reviewLetter: async (id: string, status: "approved" | "hidden"): Promise<Letter> => {
    const r = await api.patch(`/letters/${id}/review`, { status });
    return r.data.letter;
  },

  /**
   * Marca impresas: con `batchId`, el lote de la vista previa; sin él, a mano
   * (solo las aprobadas que faltaban), por cartas o por carpeta.
   */
  markPrinted: async (
    retreatId: string,
    target: { letterIds?: string[]; participantIds?: string[] },
    batchId?: string,
  ): Promise<{ marked: number }> => {
    const r = await api.post(`/letters/retreats/${retreatId}/letters/print-mark`, {
      ...target,
      batchId,
    });
    return r.data;
  },

  /** Quita la marca de impresa: cartas sueltas o la carpeta entera de participantes. */
  unmarkPrinted: async (
    retreatId: string,
    target: { letterIds?: string[]; participantIds?: string[] },
  ): Promise<{ unmarked: number }> => {
    const r = await api.post(`/letters/retreats/${retreatId}/letters/print-unmark`, target);
    return r.data;
  },

  /** Datos ordenados para el documento imprimible (solo approved). */
  getPrintBatch: async (
    retreatId: string,
    scope: "participant" | "table" | "retreat",
    opts: { participantIds?: string[]; tableId?: string; onlyUnprinted?: boolean } = {},
  ): Promise<LetterPrintBatchEntry[]> => {
    const r = await api.get(`/letters/retreats/${retreatId}/letters/print-batch`, {
      params: {
        scope,
        participantIds: opts.participantIds?.join(",") || undefined,
        tableId: opts.tableId || undefined,
        onlyUnprinted: opts.onlyUnprinted ? "true" : undefined,
      },
    });
    return r.data.entries;
  },

  /** Estado del folder por participante (vista Carpetas). */
  getFolders: async (retreatId: string): Promise<LetterFolderRow[]> => {
    const r = await api.get(`/letters/retreats/${retreatId}/letters/folders`);
    return r.data.folders;
  },
};
