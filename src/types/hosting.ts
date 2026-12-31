export type PlanId = 'starter' | 'pro' | 'enterprise';
export type SubscriptionStatus = 'active' | 'suspended' | 'expired';
export type RequestStatus = 'pending' | 'approved' | 'rejected';
export type BillingCycle = 'monthly' | 'quarterly' | 'yearly';
export type RequestType = 'new' | 'upgrade' | 'renew';
export type BotRuntime = 'nodejs20' | 'python312' | 'bun1';
export type BotTemplate = 'moderation' | 'music' | 'tickets' | 'welcome' | 'custom';
export type BotStatus = 'online' | 'offline' | 'starting' | 'error';
export type FileLanguage = 'javascript' | 'typescript' | 'python' | 'json' | 'text' | 'env';
export type LogLevel = 'info' | 'warn' | 'error' | 'cmd' | 'system';

export interface PlanSpec {
  id: PlanId;
  nameAr: string;
  audienceAr: string;
  priceMonthlyUsd: number;
  priceYearlyUsd: number;
  priceMonthlySar?: number;
  priceYearlySar?: number;
  maxBots: number;
  maxRamMb: number;
  maxStorageMb: number;
  cpuLimitPct: number;
  supportLevelAr: string;
  backupFrequencyAr: string;
}

export interface DiscordUserProfile {
  discordId: string;
  username: string;
  globalName: string;
  discriminator: string;
  avatarHash: string | null;
  avatarUrl: string;
  bannerHash: string | null;
  bannerUrl: string | null;
  bannerColor: string | null;
  accentColor: number | null;
  email: string;
  verified: boolean;
  locale: string;
  mfaEnabled: boolean;
  flags: number;
  publicFlags: number;
  premiumType: number;
  createdAtMs: number;
  accountCreatedAtMs: number | null;
  firstLoginAtMs: number;
  lastLoginAtMs: number;
  loginCount: number;
}

export interface StaffAdminDoc {
  discordId: string;
  note: string;
  addedBy: string;
  addedAtMs: number;
  username?: string;
  globalName?: string;
  avatarUrl?: string;
}

export interface BanRecordDoc {
  discordId: string;
  reason: string;
  bannedBy: string;
  bannedAtMs: number;
  active: boolean;
  username?: string;
  globalName?: string;
  avatarUrl?: string;
  /** Server-only SHA-256 hashes (stripped from API responses). */
  deviceHashes?: string[];
  ipHashes?: string[];
  bannedDeviceCount?: number;
  bannedIpCount?: number;
}

export interface SubscriptionDoc {
  userId: string;
  userEmail: string;
  displayName: string;
  planId: PlanId;
  status: SubscriptionStatus;
  maxBots: number;
  maxRamMb: number;
  maxStorageMb: number;
  allowTemplates?: boolean;
  activatedByCode: string;
  startsAt?: number | { toMillis: () => number; seconds: number } | Date | null;
  expiresAt?: number | { toMillis: () => number; seconds: number } | Date | null;
  lastOrderNumber?: string;
  lastInvoiceId?: string;
  reminder3dSentForExpiresAt?: number;
  expiredDmSentForExpiresAt?: number;
  createdAt?: number | unknown;
  updatedAt?: number | unknown;
}

export type PaymentProviderName = 'zero' | 'moyasar' | 'stripe';
export type InvoiceType = 'new' | 'renew' | 'upgrade' | 'wallet_topup';
export type InvoiceStatus = 'pending' | 'paid' | 'failed' | 'expired';

export interface BillingInvoiceDoc {
  id: string;
  orderNumber: string;
  userId: string;
  userDisplayName: string;
  userUsername: string;
  planId: PlanId;
  previousPlanId?: PlanId;
  billingCycle: BillingCycle;
  durationDays: number;
  type: InvoiceType;
  currency: 'USD' | 'SAR';
  amountCents: number;
  displayAmount: number;
  creditApplied: number;
  status: InvoiceStatus;
  provider: PaymentProviderName | 'manual';
  providerPaymentId?: string;
  checkoutUrl?: string;
  invoiceUrl: string;
  dmSentAtMs?: number;
  createdAtMs: number;
  paidAtMs?: number;
  targetExpiresAtMs?: number;
}

export interface UpgradeOption {
  planId: PlanId;
  nameAr: string;
  fullPrice: number;
  creditApplied: number;
  payAmount: number;
  currency: 'USD' | 'SAR';
  maxBots: number;
  maxRamMb: number;
}

export interface BillingStatusResponse {
  gatewayConfigured: boolean;
  gatewayProvider: PaymentProviderName | null;
  currency: 'USD' | 'SAR';
  dmConfigured: boolean;
  subscription: SubscriptionDoc | null;
  remainingDays: number;
  upgradeOptions: UpgradeOption[];
  invoices: BillingInvoiceDoc[];
  walletBalanceSar?: number;
  walletTransactions?: WalletTransactionDoc[];
  referralCode?: string;
  referralStats?: ReferralStatsResponse;
}

export interface WalletTransactionDoc {
  id: string;
  userId: string;
  type: 'topup' | 'purchase' | 'referral_reward' | 'admin_adjust';
  amountSar: number;
  balanceAfterSar: number;
  noteAr: string;
  referenceOrderNumber?: string;
  createdAtMs: number;
}

export interface ReferralStatsResponse {
  code: string;
  referredCount: number;
  earnedSar: number;
  rewardPercent: number;
  inviteLink: string;
}

export interface SubscriptionRequestDoc {
  id: string;
  userId: string;
  userEmail: string;
  displayName: string;
  discordUsername: string;
  planId: PlanId;
  billingCycle: BillingCycle;
  requestType: RequestType;
  note: string;
  status: RequestStatus;
  adminNote: string;
  createdAt?: number | { toMillis: () => number } | null;
  updatedAt?: number | { toMillis: () => number } | null;
}

export interface ActivationCodeDoc {
  code: string;
  planId: PlanId;
  durationDays: number;
  maxBots?: number;
  allowTemplates?: boolean;
  isUsed: boolean;
  usedBy: string;
  usedByEmail: string;
  createdBy: string;
  note: string;
  createdAt?: number | { toMillis: () => number } | null;
  updatedAt?: number | { toMillis: () => number } | null;
}

export interface BotCollaboratorPermissions {
  canViewConsole: boolean;
  canSendCommands: boolean;
  canStart: boolean;
  canStop: boolean;
  canRestart: boolean;
  canEditFiles: boolean;
  canDeleteFiles: boolean;
  canManagePackages: boolean;
  canManageDatabase: boolean;
  canManageEnv: boolean;
  canEditSettings: boolean;
}

export interface BotCollaboratorDoc {
  discordId: string;
  label: string;
  addedBy: string;
  addedAtMs: number;
  permissions: BotCollaboratorPermissions;
  username?: string;
  globalName?: string;
  avatarUrl?: string;
}

export interface DetectedTokenLocation {
  filePath: string;
  lineNumber: number;
  sourceType: 'env_file' | 'json_key' | 'code_literal' | 'code_env_ref';
  keyName: string;
  jsonPath?: string;
  label?: string;
  hasValue: boolean;
  isPlaceholder: boolean;
  previewMasked: string;
  envVarRef?: string;
}

export type BotRecoveryActionType =
  | 'npm_install_ignore_scripts'
  | 'npm_install_force'
  | 'install_missing_package'
  | 'run_shell_command'
  | 'update_start_command'
  | 'apply_code_fix'
  | 'delete_file'
  | 'set_env_var'
  | 'start_bot'
  | 'restart_bot'
  | 'stop_bot'
  | 'none';

export interface PendingBotAction {
  id: string;
  type: Exclude<BotRecoveryActionType, 'none'>;
  source: 'auto_detector' | 'ai_gemini';
  titleAr: string;
  problemAr: string;
  reasonAr: string;
  commandPreview: string;
  whatWillHappenAr: string[];
  riskLevel: 'low' | 'medium';
  riskNoteAr: string;
  payload: {
    targetPackage?: string;
    shellCommand?: string;
    suggestedStartCommand?: string;
    targetFilePath?: string;
    fixedContent?: string;
    envKey?: string;
    envValue?: string;
    envIsSecret?: boolean;
  };
  botWorkDir?: string;
  createdAtMs: number;
}

export interface AiChatAttachment {
  id: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  dataUrl: string;
  name?: string;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestampMs: number;
  attachments?: AiChatAttachment[];
  proposedAction?: PendingBotAction | null;
  actionStatus?: 'pending' | 'approved' | 'rejected' | 'succeeded' | 'failed';
  commandOutput?: string;
  exitCode?: number | null;
}

export interface AiDiagnosisResponse {
  summary: string;
  rootCause: string;
  steps: string[];
  whatWillHappenAr?: string[];
  suggestedFix: {
    hasCodeFix: boolean;
    targetFilePath: string;
    explanation: string;
    fixedContent: string;
    suggestedStartCommand?: string;
  };
  proposedAction?: PendingBotAction | null;
  detectedTokens?: DetectedTokenLocation[];
  analyzedAtMs: number;
}

export type AutoRestartSchedule = 'off' | 'daily_4am' | 'every_12h' | 'every_6h';

export interface DiscordBotDoc {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  runtime: BotRuntime;
  template: BotTemplate;
  status: BotStatus;
  clientId: string;
  startCommand: string;
  ramLimitMb: number;
  cpuLimitPct: number;
  autoRestart: boolean;
  autoRestartSchedule?: AutoRestartSchedule;
  lastScheduledRestartAtMs?: number;
  githubRepoUrl?: string;
  githubBranch?: string;
  lastGithubSyncAtMs?: number;
  lastCrashExitCode?: number | null;
  lastCrashSnippet?: string;
  lastCrashAtMs?: number;
  lastBackupAtMs?: number;
  guildCount: number;
  pingMs: number;
  uptimeSeconds: number;
  lastStartedAtMs: number;
  collaborators?: BotCollaboratorDoc[];
  isShared?: boolean;
  ownerDisplayName?: string;
  myPermissions?: BotCollaboratorPermissions;
  createdAt?: number | unknown;
  updatedAt?: number | unknown;
}

export interface BotBackupDoc {
  id: string;
  botId: string;
  label: string;
  reason: 'manual' | 'daily_auto' | 'pre_restore' | 'pre_github';
  fileCount: number;
  totalBytes: number;
  createdBy: string;
  createdAtMs: number;
}

export interface BotMetricPoint {
  ts: number;
  ramMb: number;
  cpuPct: number;
  online: boolean;
}

export interface CollaboratorInviteDoc {
  token: string;
  botId: string;
  botName: string;
  createdBy: string;
  label: string;
  permissions: BotCollaboratorPermissions;
  expiresAtMs: number;
  usedBy?: string;
  usedAtMs?: number;
  createdAtMs: number;
}

export type TicketStatus = 'open' | 'answered' | 'closed';

export interface SupportTicketMessageDoc {
  id: string;
  senderId: string;
  senderName: string;
  isStaff: boolean;
  body: string;
  createdAtMs: number;
}

export interface SupportTicketDoc {
  id: string;
  ticketNumber: string;
  userId: string;
  userDisplayName: string;
  subject: string;
  category: 'technical' | 'billing' | 'general';
  status: TicketStatus;
  messages: SupportTicketMessageDoc[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface AdminAuditLogDoc {
  id: string;
  actorId: string;
  actorName: string;
  action: string;
  targetType: 'user' | 'bot' | 'subscription' | 'invoice' | 'code' | 'plan' | 'staff' | 'ban' | 'ticket' | 'backup';
  targetId: string;
  summaryAr: string;
  createdAtMs: number;
}

export interface AdminRevenueDayPoint {
  date: string;
  revenueSar: number;
  orders: number;
}

export interface AdminRevenueReport {
  todaySar: number;
  monthSar: number;
  totalSar: number;
  paidCount: number;
  renewCount: number;
  topPlanId: PlanId | null;
  topPlanNameAr: string;
  dailySeries: AdminRevenueDayPoint[];
}

export interface DbBackupFileInfo {
  fileName: string;
  sizeBytes: number;
  createdAtMs: number;
}

export interface PublicServerStatusResponse {
  status: 'operational' | 'degraded';
  uptimeSeconds: number;
  serverRamUsedMb: number;
  serverRamTotalMb: number;
  totalBots: number;
  onlineBots: number;
  totalUsers: number;
  services: Array<{
    id: string;
    nameAr: string;
    state: 'operational' | 'degraded' | 'offline';
  }>;
  checkedAtMs: number;
}

export interface BotFileDoc {
  id: string;
  path: string;
  language: FileLanguage;
  content: string;
  sizeBytes: number;
  updatedAt?: number | { toMillis: () => number } | null;
}

export interface BotEnvVarDoc {
  id: string;
  key: string;
  value: string;
  isSecret: boolean;
  updatedAt?: number | { toMillis: () => number } | null;
}

export interface BotLogDoc {
  id: string;
  level: LogLevel;
  message: string;
  timestampMs: number;
  createdAt?: number | unknown;
}

export interface AuthMeResponse {
  authenticated: boolean;
  oauthConfigured: boolean;
  ownerDiscordId: string;
  user: DiscordUserProfile | null;
  isOwner: boolean;
  isAdmin: boolean;
  isBanned: boolean;
  banReason: string | null;
  subscription: SubscriptionDoc | null;
  requests: SubscriptionRequestDoc[];
  hasSharedBots?: boolean;
  walletBalanceSar?: number;
  referralCode?: string;
}

export interface AdminUserSummary {
  profile: DiscordUserProfile;
  subscription: SubscriptionDoc | null;
  isOwner: boolean;
  isAdmin: boolean;
  isBanned: boolean;
  banReason: string | null;
  botCount: number;
  onlineBotCount: number;
}

export interface AdminBotWithOwner extends DiscordBotDoc {
  owner: DiscordUserProfile | null;
  ownerSubscription: SubscriptionDoc | null;
  ownerBanned: boolean;
  fileCount: number;
  hasToken: boolean;
}

export interface AdminOverviewResponse {
  users: AdminUserSummary[];
  bots: AdminBotWithOwner[];
  staff: StaffAdminDoc[];
  bans: BanRecordDoc[];
  requests: SubscriptionRequestDoc[];
  codes: ActivationCodeDoc[];
  plans: PlanSpec[];
  stats: {
    totalUsers: number;
    activeSubs: number;
    totalBots: number;
    onlineBots: number;
    bannedUsers: number;
    staffCount: number;
    pendingRequests: number;
    unusedCodes: number;
  };
}

export interface BotGuildSummary {
  id: string;
  name: string;
  iconUrl: string | null;
  isOwner: boolean;
  channelUrl: string;
  inviteUrl: string | null;
}

export interface AdminBotGuildsInfo {
  botId: string;
  status: 'ok' | 'no_token' | 'error';
  message?: string;
  botAvatarUrl?: string | null;
  botTag?: string | null;
  botInviteUrl?: string | null;
  guildCount: number;
  guilds: BotGuildSummary[];
  fetchedAtMs: number;
}

export interface AdminBotInspectResponse {
  bot: AdminBotWithOwner;
  files: BotFileDoc[];
  envVars: Array<{
    id: string;
    key: string;
    maskedValue: string;
    isSecret: boolean;
    hasValue: boolean;
  }>;
  logs: BotLogDoc[];
}
