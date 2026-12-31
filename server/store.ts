import fs from 'node:fs';
import path from 'node:path';
import type {
  ActivationCodeDoc,
  AdminAuditLogDoc,
  BanRecordDoc,
  BillingInvoiceDoc,
  BotBackupDoc,
  BotEnvVarDoc,
  BotFileDoc,
  BotLogDoc,
  CollaboratorInviteDoc,
  DiscordBotDoc,
  DiscordUserProfile,
  PlanId,
  PlanSpec,
  StaffAdminDoc,
  SubscriptionDoc,
  SubscriptionRequestDoc,
  SupportTicketDoc,
  WalletTransactionDoc,
} from '../src/types/hosting.ts';
import { PLAN_CATALOG } from '../src/utils/hostingLogic.ts';
import type { SessionEntry } from './oauthHelpers.ts';

export interface ReferralAccountDoc {
  code: string;
  referredBy?: string;
  referredCount: number;
  earnedSar: number;
  rewardedOrders: string[];
}

export interface ServerDatabase {
  users: Record<string, DiscordUserProfile>;
  staff: StaffAdminDoc[];
  bans: BanRecordDoc[];
  plans: Record<PlanId, PlanSpec>;
  subscriptions: Record<string, SubscriptionDoc>;
  requests: SubscriptionRequestDoc[];
  codes: Record<string, ActivationCodeDoc>;
  bots: Record<string, DiscordBotDoc>;
  botFiles: Record<string, BotFileDoc[]>;
  botEnvVars: Record<string, BotEnvVarDoc[]>;
  botLogs: Record<string, BotLogDoc[]>;
  sessions?: Record<string, SessionEntry>;
  userDevices?: Record<string, { deviceHashes: string[]; ipHashes: string[] }>;
  invoices?: Record<string, BillingInvoiceDoc>;
  wallets?: Record<string, number>;
  walletTransactions?: WalletTransactionDoc[];
  referrals?: Record<string, ReferralAccountDoc>;
  botBackups?: Record<string, BotBackupDoc[]>;
  collaboratorInvites?: Record<string, CollaboratorInviteDoc>;
  tickets?: SupportTicketDoc[];
  adminAuditLogs?: AdminAuditLogDoc[];
}

const DATA_DIR = path.resolve('data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

function cloneDefaultPlans(): Record<PlanId, PlanSpec> {
  return {
    starter: { ...PLAN_CATALOG.starter },
    pro: { ...PLAN_CATALOG.pro },
    enterprise: { ...PLAN_CATALOG.enterprise },
  };
}

function createEmptyDb(): ServerDatabase {
  return {
    users: {},
    staff: [],
    bans: [],
    plans: cloneDefaultPlans(),
    subscriptions: {},
    requests: [],
    codes: {},
    bots: {},
    botFiles: {},
    botEnvVars: {},
    botLogs: {},
    sessions: {},
    userDevices: {},
    invoices: {},
    wallets: {},
    walletTransactions: [],
    referrals: {},
    botBackups: {},
    collaboratorInvites: {},
    tickets: [],
    adminAuditLogs: [],
  };
}

let cachedDb: ServerDatabase | null = null;

export function loadDb(): ServerDatabase {
  if (cachedDb) return cachedDb;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ServerDatabase>;
      const defaults = cloneDefaultPlans();
      cachedDb = {
        ...createEmptyDb(),
        ...parsed,
        plans: {
          starter: { ...defaults.starter, ...(parsed.plans?.starter || {}) },
          pro: { ...defaults.pro, ...(parsed.plans?.pro || {}) },
          enterprise: { ...defaults.enterprise, ...(parsed.plans?.enterprise || {}) },
        },
      };
      return cachedDb;
    }
  } catch (err) {
    console.error('Failed to read store.json, starting fresh:', err);
  }
  cachedDb = createEmptyDb();
  persistDb(cachedDb);
  return cachedDb;
}

export function persistDb(db: ServerDatabase): void {
  cachedDb = db;
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpPath = `${STORE_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, STORE_PATH);
}
