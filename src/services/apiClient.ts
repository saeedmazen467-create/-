import type {
  AdminAuditLogDoc,
  AdminBotGuildsInfo,
  AdminBotInspectResponse,
  AdminOverviewResponse,
  AdminRevenueReport,
  AiChatMessage,
  AiDiagnosisResponse,
  AuthMeResponse,
  AutoRestartSchedule,
  BillingCycle,
  BillingInvoiceDoc,
  BillingStatusResponse,
  BotBackupDoc,
  BotCollaboratorDoc,
  BotCollaboratorPermissions,
  BotEnvVarDoc,
  BotFileDoc,
  BotLogDoc,
  BotMetricPoint,
  BotRuntime,
  BotStatus,
  BotTemplate,
  CollaboratorInviteDoc,
  DbBackupFileInfo,
  DetectedTokenLocation,
  DiscordBotDoc,
  FileLanguage,
  LogLevel,
  PendingBotAction,
  PlanId,
  PlanSpec,
  PublicServerStatusResponse,
  RequestType,
  SubscriptionDoc,
  SubscriptionRequestDoc,
  SupportTicketDoc,
  TicketStatus,
} from '../types/hosting';

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
    ...init,
  });

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `فشل الطلب (${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

// ---------- Auth ----------
export function fetchAuthMe(): Promise<AuthMeResponse> {
  return apiRequest<AuthMeResponse>('/api/auth/me');
}

export function fetchDiscordAuthUrl(): Promise<{ url: string }> {
  return apiRequest<{ url: string }>('/api/auth/url');
}

export function logoutDiscord(): Promise<{ ok: boolean }> {
  return apiRequest<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
}

// ---------- Plans ----------
export function fetchPublicPlans(): Promise<{ plans: PlanSpec[] }> {
  return apiRequest<{ plans: PlanSpec[] }>('/api/plans');
}

export function updateAdminPlan(
  planId: PlanId,
  payload: {
    nameAr: string;
    audienceAr: string;
    priceMonthlyUsd: number;
    priceYearlyUsd: number;
    priceMonthlySar?: number;
    priceYearlySar?: number;
    maxBots: number;
    backupFrequencyAr: string;
    supportLevelAr: string;
  },
): Promise<{ plan: PlanSpec; plans: PlanSpec[] }> {
  return apiRequest(`/api/admin/plans/${planId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

// ---------- Subscriptions & Requests ----------
export function redeemCodeApi(code: string): Promise<{
  planId: PlanId;
  durationDays: number;
  subscription: SubscriptionDoc;
}> {
  return apiRequest('/api/subscriptions/redeem', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export function submitSubscriptionRequestApi(payload: {
  planId: PlanId;
  billingCycle: BillingCycle;
  requestType: RequestType;
  note: string;
}): Promise<{ request: SubscriptionRequestDoc }> {
  return apiRequest('/api/requests', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// ---------- Client Bots Workspace ----------
export function fetchMyBots(): Promise<{ bots: DiscordBotDoc[] }> {
  return apiRequest<{ bots: DiscordBotDoc[] }>('/api/bots');
}

export function fetchBotWorkspace(botId: string): Promise<{
  bot: DiscordBotDoc;
  files: BotFileDoc[];
  envVars: BotEnvVarDoc[];
  logs: BotLogDoc[];
  collaborators: BotCollaboratorDoc[];
  myPermissions: BotCollaboratorPermissions;
  isBotOwnerOrAdmin: boolean;
  detectedTokens?: DetectedTokenLocation[];
  pendingAction?: PendingBotAction | null;
  botWorkDir?: string;
}> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}`);
}

export function createBotApi(payload: {
  name: string;
  description: string;
  runtime: BotRuntime;
  template: BotTemplate;
  clientId: string;
  startCommand: string;
  ramLimitMb: number;
  cpuLimitPct: number;
  autoRestart: boolean;
  initialFiles?: { id: string; path: string; language: FileLanguage; content: string }[];
}): Promise<{ bot: DiscordBotDoc }> {
  return apiRequest('/api/bots', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateBotSettingsApi(
  botId: string,
  payload: {
    name: string;
    description: string;
    runtime: BotRuntime;
    clientId: string;
    startCommand: string;
    autoRestart: boolean;
  },
): Promise<{ bot: DiscordBotDoc }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function deleteBotApi(botId: string): Promise<{ ok: boolean }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}`, { method: 'DELETE' });
}

export function transferBotOwnershipApi(
  botId: string,
  targetDiscordId: string,
): Promise<{
  ok: boolean;
  previousOwnerId: string;
  targetDiscordId: string;
  targetUser: { discordId: string; username: string; globalName: string; avatarUrl: string } | null;
}> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/transfer`, {
    method: 'POST',
    body: JSON.stringify({ targetDiscordId }),
  });
}

export function updateBotPowerApi(
  botId: string,
  status: BotStatus,
  logMessage?: string,
  action?: 'start' | 'stop' | 'restart',
): Promise<{
  bot: DiscordBotDoc;
  logs: BotLogDoc[];
  startupWarning?: string | null;
  pendingAction?: PendingBotAction | null;
  botWorkDir?: string;
}> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/power`, {
    method: 'POST',
    body: JSON.stringify({ status, logMessage, action }),
  });
}

export function addBotCollaboratorApi(
  botId: string,
  payload: { discordId: string; label: string; permissions: BotCollaboratorPermissions },
): Promise<{ collaborators: BotCollaboratorDoc[] }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/collaborators`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function updateBotCollaboratorApi(
  botId: string,
  discordId: string,
  payload: { label?: string; permissions: BotCollaboratorPermissions },
): Promise<{ collaborators: BotCollaboratorDoc[] }> {
  return apiRequest(
    `/api/bots/${encodeURIComponent(botId)}/collaborators/${encodeURIComponent(discordId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export function removeBotCollaboratorApi(
  botId: string,
  discordId: string,
): Promise<{ collaborators: BotCollaboratorDoc[] }> {
  return apiRequest(
    `/api/bots/${encodeURIComponent(botId)}/collaborators/${encodeURIComponent(discordId)}`,
    { method: 'DELETE' },
  );
}

export function scanBotTokensApi(
  botId: string,
  syncPrimaryToEnv = false,
): Promise<{
  detectedTokens: DetectedTokenLocation[];
  validFileTokenCount: number;
  hasToken: boolean;
  primarySource: 'env_panel' | 'file' | 'missing';
  primaryFilePath: string | null;
  primaryLabel: string | null;
  primaryJsonPath: string | null;
  syncedToEnv: boolean;
}> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/scan-tokens`, {
    method: 'POST',
    body: JSON.stringify({ syncPrimaryToEnv }),
  });
}

export function diagnoseBotAiApi(
  botId: string,
  userNote?: string,
): Promise<{ diagnosis: AiDiagnosisResponse; pendingAction?: PendingBotAction | null }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/ai-diagnose`, {
    method: 'POST',
    body: JSON.stringify({ userNote: userNote || '' }),
  });
}

export function fetchBotAiChatApi(botId: string): Promise<{
  messages: AiChatMessage[];
  pendingAction?: PendingBotAction | null;
  botWorkDir?: string;
}> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/ai-chat`);
}

export function sendBotAiChatApi(
  botId: string,
  message: string,
  images?: Array<{ dataUrl: string; name?: string }>,
): Promise<{
  messages: AiChatMessage[];
  pendingAction?: PendingBotAction | null;
  logs: BotLogDoc[];
}> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/ai-chat`, {
    method: 'POST',
    body: JSON.stringify({ message, images }),
  });
}

export function clearBotAiChatApi(botId: string): Promise<{ messages: AiChatMessage[] }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/ai-chat`, {
    method: 'DELETE',
  });
}

export function applyBotActionApi(
  botId: string,
  actionId: string,
): Promise<{
  ok: boolean;
  bot: DiscordBotDoc;
  files: BotFileDoc[];
  envVars?: BotEnvVarDoc[];
  logs: BotLogDoc[];
  pendingAction?: PendingBotAction | null;
  chatMessages?: AiChatMessage[];
  actionResult?: { exitCode: number | null; output: string };
}> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/apply-action`, {
    method: 'POST',
    body: JSON.stringify({ actionId }),
  });
}

export function rejectBotActionApi(
  botId: string,
): Promise<{
  ok: boolean;
  logs: BotLogDoc[];
  pendingAction?: PendingBotAction | null;
  chatMessages?: AiChatMessage[];
}> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/reject-action`, {
    method: 'POST',
  });
}

export function bulkBotsPowerApi(status: BotStatus): Promise<{ updated: number }> {
  return apiRequest('/api/bots/bulk-power', {
    method: 'POST',
    body: JSON.stringify({ status }),
  });
}

export function saveBotFileApi(
  botId: string,
  payload: { id: string; path: string; content: string; language: FileLanguage },
): Promise<{ file: BotFileDoc; files: BotFileDoc[] }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/files`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function deleteBotFileApi(botId: string, fileId: string): Promise<{ files: BotFileDoc[] }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
  });
}

export function saveBotEnvApi(
  botId: string,
  payload: { key: string; value: string; isSecret: boolean },
): Promise<{ envVars: BotEnvVarDoc[] }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/env`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function deleteBotEnvApi(botId: string, envId: string): Promise<{ envVars: BotEnvVarDoc[] }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/env/${encodeURIComponent(envId)}`, {
    method: 'DELETE',
  });
}

export function appendBotLogApi(
  botId: string,
  level: LogLevel,
  message: string,
): Promise<{ logs: BotLogDoc[] }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/logs`, {
    method: 'POST',
    body: JSON.stringify({ level, message }),
  });
}

export function clearBotLogsApi(botId: string): Promise<{ logs: BotLogDoc[] }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/logs`, { method: 'DELETE' });
}

// ---------- Admin / Staff Control Panel ----------
export function fetchAdminOverview(): Promise<AdminOverviewResponse> {
  return apiRequest<AdminOverviewResponse>('/api/admin/overview');
}

export function addAdminStaffApi(discordId: string, note: string): Promise<{ staff: unknown }> {
  return apiRequest('/api/admin/staff', {
    method: 'POST',
    body: JSON.stringify({ discordId, note }),
  });
}

export function removeAdminStaffApi(discordId: string): Promise<{ ok: boolean }> {
  return apiRequest(`/api/admin/staff/${encodeURIComponent(discordId)}`, { method: 'DELETE' });
}

export function adminActivateSubscriptionApi(payload: {
  discordId: string;
  planId: PlanId;
  durationDays: number;
  maxBots?: number;
  allowTemplates?: boolean;
  extend?: boolean;
}): Promise<{ subscription: SubscriptionDoc }> {
  return apiRequest('/api/admin/subscriptions', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function adminCancelSubscriptionApi(discordId: string): Promise<{ subscription: SubscriptionDoc }> {
  return apiRequest(`/api/admin/subscriptions/${encodeURIComponent(discordId)}/cancel`, {
    method: 'POST',
  });
}

export function adminBanUserApi(discordId: string, reason: string): Promise<{ ban: unknown }> {
  return apiRequest('/api/admin/bans', {
    method: 'POST',
    body: JSON.stringify({ discordId, reason }),
  });
}

export function adminUnbanUserApi(discordId: string): Promise<{ ok: boolean }> {
  return apiRequest(`/api/admin/bans/${encodeURIComponent(discordId)}`, { method: 'DELETE' });
}

export function adminInspectBotApi(botId: string): Promise<AdminBotInspectResponse> {
  return apiRequest<AdminBotInspectResponse>(`/api/admin/bots/${encodeURIComponent(botId)}/inspect`);
}

export function adminFetchAllBotsGuildsApi(force = false): Promise<{
  guildsByBotId: Record<string, AdminBotGuildsInfo>;
}> {
  return apiRequest(`/api/admin/bots/guilds${force ? '?force=1' : ''}`);
}

export function adminFetchBotGuildsApi(
  botId: string,
  force = false,
): Promise<{ info: AdminBotGuildsInfo }> {
  return apiRequest(
    `/api/admin/bots/${encodeURIComponent(botId)}/guilds${force ? '?force=1' : ''}`,
  );
}

export function adminBotPowerApi(
  botId: string,
  action: 'start' | 'stop' | 'restart',
): Promise<{ bot: unknown }> {
  return apiRequest(`/api/admin/bots/${encodeURIComponent(botId)}/power`, {
    method: 'POST',
    body: JSON.stringify({ action }),
  });
}

export function adminDeleteBotApi(botId: string): Promise<{ ok: boolean }> {
  return apiRequest(`/api/admin/bots/${encodeURIComponent(botId)}`, { method: 'DELETE' });
}

export function adminReviewRequestApi(
  requestId: string,
  decision: 'approved' | 'rejected',
  adminNote: string,
): Promise<{ request: SubscriptionRequestDoc }> {
  return apiRequest(`/api/admin/requests/${encodeURIComponent(requestId)}/review`, {
    method: 'POST',
    body: JSON.stringify({ decision, adminNote }),
  });
}

export function adminGenerateCodeApi(payload: {
  planId: PlanId;
  durationDays: number;
  maxBots: number;
  allowTemplates: boolean;
  quantity: number;
  note: string;
}): Promise<{ code: { code: string }; codes: Array<{ code: string }> }> {
  return apiRequest('/api/admin/codes', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function adminDeleteCodeApi(code: string): Promise<{ ok: boolean }> {
  return apiRequest(`/api/admin/codes/${encodeURIComponent(code)}`, { method: 'DELETE' });
}

export function fetchBillingStatusApi(): Promise<BillingStatusResponse> {
  return apiRequest('/api/billing/me');
}

export function createBillingCheckoutApi(payload: {
  planId: PlanId;
  billingCycle: BillingCycle;
  type: 'new' | 'renew' | 'upgrade';
}): Promise<{
  invoice: BillingInvoiceDoc;
  checkoutUrl: string | null;
  invoiceUrl: string;
  gatewayConfigured: boolean;
}> {
  return apiRequest('/api/billing/checkout', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function verifyMyInvoiceApi(invoiceId: string): Promise<{
  paid: boolean;
  invoice: BillingInvoiceDoc;
  walletBalanceSar: number;
}> {
  return apiRequest(`/api/billing/invoices/${encodeURIComponent(invoiceId)}/verify`, {
    method: 'POST',
  });
}

export function adminFetchInvoicesApi(): Promise<{ invoices: BillingInvoiceDoc[] }> {
  return apiRequest('/api/admin/invoices');
}

export function adminMarkInvoicePaidApi(
  invoiceId: string,
): Promise<{ ok: boolean; invoice: BillingInvoiceDoc; subscription: SubscriptionDoc }> {
  return apiRequest(`/api/admin/invoices/${encodeURIComponent(invoiceId)}/mark-paid`, {
    method: 'POST',
  });
}

export function adminRequestPaymentDmApi(discordId: string): Promise<{
  ok: boolean;
  dmSent: boolean;
  dmReason?: string;
  invoice: BillingInvoiceDoc;
  checkoutUrl: string | null;
  invoiceUrl: string;
}> {
  return apiRequest(`/api/admin/subscriptions/${encodeURIComponent(discordId)}/request-payment`, {
    method: 'POST',
  });
}

export function adminSendInvoiceReminderApi(invoiceId: string): Promise<{
  ok: boolean;
  dmSent: boolean;
  dmReason?: string;
  checkoutUrl: string | null;
  invoiceUrl: string;
}> {
  return apiRequest(`/api/admin/invoices/${encodeURIComponent(invoiceId)}/send-reminder`, {
    method: 'POST',
  });
}

// ---------- Wallet, Referrals, Public Status ----------
export function fetchPublicServerStatusApi(): Promise<PublicServerStatusResponse> {
  return apiRequest('/api/public/status');
}

export function captureReferralCodeApi(code: string): Promise<{ captured: boolean }> {
  return apiRequest('/api/referrals/capture', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export function topupWalletApi(amountSar: number): Promise<{
  invoice: BillingInvoiceDoc;
  checkoutUrl: string | null;
  invoiceUrl: string;
  gatewayConfigured: boolean;
}> {
  return apiRequest('/api/wallet/topup', {
    method: 'POST',
    body: JSON.stringify({ amountSar }),
  });
}

export function payWithWalletApi(payload: {
  planId: PlanId;
  billingCycle: BillingCycle;
  type: 'new' | 'renew' | 'upgrade';
}): Promise<{
  ok: boolean;
  subscription: SubscriptionDoc;
  walletBalanceSar: number;
  invoice: BillingInvoiceDoc;
}> {
  return apiRequest('/api/billing/pay-with-wallet', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// ---------- Bot Backups, Metrics, GitHub Pull, Invites, AI Command Gen ----------
export function fetchBotBackupsApi(botId: string): Promise<{ backups: BotBackupDoc[] }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/backups`);
}

export function createBotBackupApi(botId: string, label?: string): Promise<{ backup: BotBackupDoc; backups: BotBackupDoc[] }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/backups`, {
    method: 'POST',
    body: JSON.stringify({ label }),
  });
}

export function restoreBotBackupApi(botId: string, backupId: string): Promise<{ ok: boolean; files: BotFileDoc[] }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/backups/${encodeURIComponent(backupId)}/restore`, {
    method: 'POST',
  });
}

export function fetchBotMetricsApi(botId: string): Promise<{ currentRamMb: number; online: boolean; points: BotMetricPoint[] }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/metrics`);
}

export function updateBotScheduleApi(botId: string, payload: {
  autoRestartSchedule?: AutoRestartSchedule;
  githubRepoUrl?: string;
  githubBranch?: string;
}): Promise<{ bot: DiscordBotDoc }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function pullBotGithubApi(botId: string, repoUrl?: string, branch?: string): Promise<{
  ok: boolean;
  fileCount: number;
  files: BotFileDoc[];
  bot: DiscordBotDoc;
}> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/github-pull`, {
    method: 'POST',
    body: JSON.stringify({ repoUrl, branch }),
  });
}

export function fetchCollabInvitesApi(botId: string): Promise<{ invites: CollaboratorInviteDoc[] }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/collaborator-invites`);
}

export function createCollabInviteApi(botId: string, payload: {
  label: string;
  expiresHours: number;
  permissions: BotCollaboratorPermissions;
}): Promise<{ invite: CollaboratorInviteDoc; inviteUrl: string }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/collaborator-invites`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function deleteCollabInviteApi(botId: string, token: string): Promise<{ ok: boolean }> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/collaborator-invites/${encodeURIComponent(token)}`, {
    method: 'DELETE',
  });
}

export function acceptCollabInviteApi(token: string): Promise<{ ok: boolean; botId: string; botName: string }> {
  return apiRequest('/api/collaborator-invites/accept', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
}

export function aiGenerateCommandApi(botId: string, description: string): Promise<{
  filePath: string;
  explanationAr: string;
  code: string;
}> {
  return apiRequest(`/api/bots/${encodeURIComponent(botId)}/ai-generate-command`, {
    method: 'POST',
    body: JSON.stringify({ description }),
  });
}

// ---------- Support Tickets ----------
export function fetchMyTicketsApi(): Promise<{ tickets: SupportTicketDoc[] }> {
  return apiRequest('/api/tickets');
}

export function createTicketApi(payload: {
  subject: string;
  category: 'technical' | 'billing' | 'general';
  body: string;
}): Promise<{ ticket: SupportTicketDoc }> {
  return apiRequest('/api/tickets', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function replyTicketApi(ticketId: string, body: string): Promise<{ ticket: SupportTicketDoc }> {
  return apiRequest(`/api/tickets/${encodeURIComponent(ticketId)}/messages`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  });
}

export function adminFetchTicketsApi(): Promise<{ tickets: SupportTicketDoc[] }> {
  return apiRequest('/api/admin/tickets');
}

export function adminUpdateTicketStatusApi(ticketId: string, status: TicketStatus): Promise<{ ticket: SupportTicketDoc }> {
  return apiRequest(`/api/admin/tickets/${encodeURIComponent(ticketId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

// ---------- Admin Revenue, Audit Log, DB Backups ----------
export function adminFetchRevenueApi(): Promise<{ report: AdminRevenueReport }> {
  return apiRequest('/api/admin/revenue');
}

export function adminFetchAuditLogsApi(): Promise<{ logs: AdminAuditLogDoc[] }> {
  return apiRequest('/api/admin/audit-logs');
}

export function adminFetchDbBackupsApi(): Promise<{ backups: DbBackupFileInfo[] }> {
  return apiRequest('/api/admin/db-backups');
}

export function adminCreateDbBackupApi(): Promise<{ ok: boolean; backup: { fileName: string; sizeBytes: number }; backups: DbBackupFileInfo[] }> {
  return apiRequest('/api/admin/db-backups', { method: 'POST' });
}


