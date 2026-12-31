import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import JSZip from 'jszip';
import {
  Archive,
  ArrowLeftRight,
  Check,
  Code2,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  FileJson,
  FilePlus2,
  FolderPlus,
  History,
  ImagePlus,
  KeyRound,
  Lock,
  MessageSquare,
  Package,
  Play,
  Plus,
  RotateCw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Upload,
  AlertTriangle,
  X,
} from 'lucide-react';
import type {
  AiChatAttachment,
  AiChatMessage,
  AiDiagnosisResponse,
  BotCollaboratorDoc,
  BotCollaboratorPermissions,
  BotEnvVarDoc,
  BotFileDoc,
  BotLogDoc,
  BotRuntime,
  DetectedTokenLocation,
  DiscordBotDoc,
  FileLanguage,
  LogLevel,
  PendingBotAction,
} from '../types/hosting';
import {
  detectLanguageFromPath,
  buildDiscordInviteUrl,
  formatRamMb,
  formatUptime,
  processConsoleCommand,
  RUNTIME_LABELS,
  sanitizeIdSegment,
  validateBotName,
  validateEnvKey,
  validateFilePath,
} from '../utils/hostingLogic';
import {
  addRequirement,
  checkCodeSyntax,
  CODE_SNIPPETS,
  parsePackageJsonDeps,
  parseRequirementsTxt,
  POPULAR_NODE_PACKAGES,
  POPULAR_PYTHON_PACKAGES,
  removePackageJsonDep,
  removeRequirement,
  setPackageJsonDep,
  type CodeDiagnostic,
} from '../utils/codeTools';
import {
  appendBotLogApi,
  applyBotActionApi,
  clearBotAiChatApi,
  clearBotLogsApi,
  deleteBotApi,
  deleteBotEnvApi,
  deleteBotFileApi,
  diagnoseBotAiApi,
  fetchBotAiChatApi,
  fetchBotWorkspace,
  rejectBotActionApi,
  saveBotEnvApi,
  saveBotFileApi,
  scanBotTokensApi,
  sendBotAiChatApi,
  transferBotOwnershipApi,
  updateBotPowerApi,
  updateBotSettingsApi,
} from '../services/apiClient';
import { isValidDiscordSnowflake } from '../utils/accessControl';
import { CodeEditor } from './CodeEditor';
import { BotTeamPanel } from './BotTeamPanel';
import { BotBackupsAndSyncPanel, BotMetricsSparkline } from './BotAdvancedPanels';

const FULL_PERMS: BotCollaboratorPermissions = {
  canViewConsole: true,
  canSendCommands: true,
  canStart: true,
  canStop: true,
  canRestart: true,
  canEditFiles: true,
  canDeleteFiles: true,
  canManagePackages: true,
  canManageDatabase: true,
  canManageEnv: true,
  canEditSettings: true,
};

type IdeTab = 'console' | 'ai_chat' | 'files' | 'database' | 'backups' | 'packages' | 'security' | 'settings';

interface BotDetailConsoleProps {
  bot: DiscordBotDoc;
  onBack: () => void;
  onDeleted: () => void;
  onTransferred?: (botName: string, targetDiscordId: string) => void;
  onBotUpdated?: (bot: DiscordBotDoc) => void;
}

export function BotDetailConsole({ bot, onBack, onDeleted, onTransferred, onBotUpdated }: BotDetailConsoleProps) {
  const [activeTab, setActiveTab] = useState<IdeTab>('files');
  const [files, setFiles] = useState<BotFileDoc[]>([]);
  const [envVars, setEnvVars] = useState<BotEnvVarDoc[]>([]);
  const [logs, setLogs] = useState<BotLogDoc[]>([]);
  const [busyAction, setBusyAction] = useState(false);

  // Console state
  const [commandInput, setCommandInput] = useState('');
  const [logFilter, setLogFilter] = useState<'all' | LogLevel>('all');
  const consoleEndRef = useRef<HTMLDivElement | null>(null);

  // File manager & editor state
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [envSelected, setEnvSelected] = useState(false);
  const [fileDraft, setFileDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [fileSearch, setFileSearch] = useState('');
  const [showFileSearch, setShowFileSearch] = useState(false);
  const [createMode, setCreateMode] = useState<'file' | 'folder' | null>(null);
  const [createPathInput, setCreatePathInput] = useState('');
  const [diagnostics, setDiagnostics] = useState<CodeDiagnostic[] | null>(null);
  const [showSnippets, setShowSnippets] = useState(false);
  const [editorNotice, setEditorNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);

  // Env vars / .env state
  const [tokenDraft, setTokenDraft] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [newEnvKey, setNewEnvKey] = useState('');
  const [newEnvVal, setNewEnvVal] = useState('');
  const [newEnvSecret, setNewEnvSecret] = useState(true);
  const [revealedEnvIds, setRevealedEnvIds] = useState<Record<string, boolean>>({});
  const [envError, setEnvError] = useState<string | null>(null);

  // Database KV state
  const [dbKey, setDbKey] = useState('');
  const [dbValue, setDbValue] = useState('');
  const [dbNotice, setDbNotice] = useState<string | null>(null);

  // Packages state
  const [pkgName, setPkgName] = useState('');
  const [pkgVer, setPkgVer] = useState('');
  const [pkgNotice, setPkgNotice] = useState<string | null>(null);

  // Settings state
  const [sName, setSName] = useState(bot.name);
  const [sDesc, setSDesc] = useState(bot.description);
  const [sRuntime, setSRuntime] = useState<BotRuntime>(bot.runtime);
  const [sClientId, setSClientId] = useState(bot.clientId);
  const [sStartCmd, setSStartCmd] = useState(bot.startCommand);
  const [sAutoRestart, setSAutoRestart] = useState(bot.autoRestart);
  const [settingsMsg, setSettingsMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Ownership transfer state
  const [transferId, setTransferId] = useState('');
  const [confirmTransfer, setConfirmTransfer] = useState(false);
  const [transferErr, setTransferErr] = useState<string | null>(null);

  // Team & granular permissions state
  const [collaborators, setCollaborators] = useState<BotCollaboratorDoc[]>([]);
  const [perms, setPerms] = useState<BotCollaboratorPermissions>(bot.myPermissions || FULL_PERMS);
  const [isBotOwnerOrAdmin, setIsBotOwnerOrAdmin] = useState(!bot.isShared);

  // AI startup error diagnosis state
  const [startupWarning, setStartupWarning] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiDiagnosis, setAiDiagnosis] = useState<AiDiagnosisResponse | null>(null);
  const [aiAppliedMsg, setAiAppliedMsg] = useState<string | null>(null);
  const [detectedTokens, setDetectedTokens] = useState<DetectedTokenLocation[]>([]);
  const [scanLoading, setScanLoading] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingBotAction | null>(null);
  const [botWorkDir, setBotWorkDir] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  // Interactive AI Chat Engineer state
  const [chatMessages, setChatMessages] = useState<AiChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatImages, setChatImages] = useState<AiChatAttachment[]>([]);
  const [chatDragOver, setChatDragOver] = useState(false);
  const [zoomedChatImage, setZoomedChatImage] = useState<string | null>(null);
  const [chatSending, setChatSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const chatImageInputRef = useRef<HTMLInputElement | null>(null);

  const isPython = bot.runtime === 'python312';

  useEffect(() => {
    setSName(bot.name);
    setSDesc(bot.description);
    setSRuntime(bot.runtime);
    setSClientId(bot.clientId);
    setSStartCmd(bot.startCommand);
    setSAutoRestart(bot.autoRestart);
  }, [bot.id, bot.name, bot.description, bot.runtime, bot.clientId, bot.startCommand, bot.autoRestart]);

  useEffect(() => {
    let active = true;
    const loadWorkspace = async () => {
      try {
        const ws = await fetchBotWorkspace(bot.id);
        if (!active) return;
        setFiles(ws.files);
        setSelectedFileId((prev) => {
          if (prev && ws.files.some((f) => f.id === prev)) return prev;
          const preferred =
            ws.files.find((f) => /^(bot|index|main)\.(js|ts|py)$/.test(f.path)) || ws.files[0];
          if (preferred) {
            setFileDraft(preferred.content);
            setDirty(false);
            return preferred.id;
          }
          return null;
        });
        setEnvVars(ws.envVars);
        const tokenVar = ws.envVars.find((v) => v.key === 'DISCORD_TOKEN');
        setTokenDraft(tokenVar?.value || '');
        setLogs(ws.logs);
        setCollaborators(ws.collaborators || []);
        setPerms(ws.myPermissions || FULL_PERMS);
        setIsBotOwnerOrAdmin(Boolean(ws.isBotOwnerOrAdmin));
        setDetectedTokens(ws.detectedTokens || []);
        setPendingAction(ws.pendingAction || null);
        if (ws.botWorkDir) setBotWorkDir(ws.botWorkDir);
        void fetchBotAiChatApi(bot.id)
          .then((chatRes) => {
            if (!active) return;
            setChatMessages(chatRes.messages || []);
            if (chatRes.botWorkDir) setBotWorkDir(chatRes.botWorkDir);
          })
          .catch(() => {});
      } catch (err) {
        if (active) {
          setEditorNotice({
            type: 'err',
            text: err instanceof Error ? err.message : 'تعذر تحميل ملفات البوت.',
          });
        }
      }
    };
    void loadWorkspace();
    return () => {
      active = false;
    };
  }, [bot.id]);

  useEffect(() => {
    if (activeTab === 'console') {
      consoleEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
    if (activeTab === 'ai_chat') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs.length, chatMessages.length, activeTab]);

  // Poll live stdout/stderr logs, pending approvals, and real uptime while active or after crash
  useEffect(() => {
    const shouldPoll =
      bot.status === 'online' ||
      bot.status === 'starting' ||
      (bot.status === 'error' && !pendingAction);
    if (!shouldPoll) return;
    let cancelled = false;
    const intervalMs = bot.status === 'error' ? 4000 : 3000;
    const timer = setInterval(async () => {
      try {
        const ws = await fetchBotWorkspace(bot.id);
        if (cancelled) return;
        setLogs(ws.logs);
        setPendingAction(ws.pendingAction || null);
        if (ws.botWorkDir) setBotWorkDir(ws.botWorkDir);
        if (
          ws.bot.status !== bot.status ||
          ws.bot.uptimeSeconds !== bot.uptimeSeconds
        ) {
          onBotUpdated?.(ws.bot);
        }
      } catch {
        // ignore transient polling failures
      }
    }, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [bot.id, bot.status, bot.uptimeSeconds, pendingAction, onBotUpdated]);

  const selectedFile = files.find((f) => f.id === selectedFileId) || null;
  const inviteUrl = buildDiscordInviteUrl(sClientId);

  const filteredFiles = useMemo(() => {
    const q = fileSearch.trim().toLowerCase();
    return q ? files.filter((f) => f.path.toLowerCase().includes(q)) : files;
  }, [files, fileSearch]);

  const dbFile = useMemo(
    () => files.find((f) => f.path === 'database.json') || null,
    [files],
  );

  const dbEntries = useMemo(() => {
    if (!dbFile) return [] as [string, unknown][];
    try {
      const parsed = JSON.parse(dbFile.content) as Record<string, unknown>;
      return Object.entries(parsed);
    } catch {
      return [];
    }
  }, [dbFile]);

  const manifestFile = useMemo(
    () =>
      files.find((f) => f.path === (isPython ? 'requirements.txt' : 'package.json')) || null,
    [files, isPython],
  );

  const installedPackages = useMemo(() => {
    if (!manifestFile) return [];
    return isPython
      ? parseRequirementsTxt(manifestFile.content)
      : parsePackageJsonDeps(manifestFile.content);
  }, [manifestFile, isPython]);

  const hasEnvToken = Boolean(envVars.find((v) => v.key === 'DISCORD_TOKEN')?.value.trim());
  const validFileTokens = useMemo(
    () => detectedTokens.filter((t) => t.hasValue && !t.isPlaceholder),
    [detectedTokens],
  );
  const hasToken = hasEnvToken || validFileTokens.length > 0;

  const handlePower = async (action: 'start' | 'restart' | 'stop') => {
    setBusyAction(true);
    setAiAppliedMsg(null);
    try {
      if (action === 'start') {
        const msg = hasToken
          ? `[STARTING] جاري تشغيل ${bot.startCommand} فعلياً على السيرفر...`
          : `[WAITING] ${bot.startCommand} — لم يتم العثور على توكن في .env أو داخل ملفات البوت.`;
        const res = await updateBotPowerApi(bot.id, 'online', msg, 'start');
        setLogs(res.logs);
        setPendingAction(res.pendingAction || null);
        if (res.botWorkDir) setBotWorkDir(res.botWorkDir);
        onBotUpdated?.(res.bot);
        setStartupWarning(res.startupWarning || null);
      } else if (action === 'restart') {
        const res = await updateBotPowerApi(
          bot.id,
          'online',
          `[RESTARTED] تم إعادة تشغيل ${bot.name} وإعادة تحميل الملفات.`,
          'restart',
        );
        setLogs(res.logs);
        setPendingAction(res.pendingAction || null);
        if (res.botWorkDir) setBotWorkDir(res.botWorkDir);
        onBotUpdated?.(res.bot);
        setStartupWarning(res.startupWarning || null);
      } else {
        const res = await updateBotPowerApi(bot.id, 'offline', '[STOPPED] تم إيقاف اللوحة بأمان (SIGTERM).', 'stop');
        setLogs(res.logs);
        setPendingAction(null);
        onBotUpdated?.(res.bot);
        setStartupWarning(null);
      }
    } catch (err) {
      setEditorNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'لا تملك صلاحية تنفيذ هذا الإجراء.',
      });
    } finally {
      setBusyAction(false);
    }
  };

  const handleRunAiDiagnosis = async (note?: string) => {
    setAiLoading(true);
    setAiError(null);
    setAiAppliedMsg(null);
    setActiveTab('console');
    try {
      const res = await diagnoseBotAiApi(bot.id, note || startupWarning || '');
      setAiDiagnosis(res.diagnosis);
      if (res.pendingAction !== undefined) {
        setPendingAction(res.pendingAction || null);
      }
      if (res.diagnosis.detectedTokens) {
        setDetectedTokens(res.diagnosis.detectedTokens);
      }
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'تعذر تحليل المشكلة بالذكاء الاصطناعي.');
    } finally {
      setAiLoading(false);
    }
  };

  const handleApprovePendingAction = async () => {
    if (!pendingAction) return;
    setActionBusy(true);
    setAiError(null);
    setChatError(null);
    setAiAppliedMsg(null);
    try {
      const res = await applyBotActionApi(bot.id, pendingAction.id);
      setFiles(res.files);
      if (res.envVars) setEnvVars(res.envVars);
      setLogs(res.logs);
      if (res.chatMessages) setChatMessages(res.chatMessages);
      setPendingAction(res.pendingAction || null);
      setAiDiagnosis(null);
      setStartupWarning(null);
      onBotUpdated?.(res.bot);
      setAiAppliedMsg(`تمت الموافقة وتنفيذ الإجراء: ${pendingAction.titleAr}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر تنفيذ الإجراء الموافق عليه.';
      setAiError(msg);
      setChatError(msg);
    } finally {
      setActionBusy(false);
    }
  };

  const handleRejectPendingAction = async () => {
    setActionBusy(true);
    setAiError(null);
    setChatError(null);
    try {
      const res = await rejectBotActionApi(bot.id);
      setLogs(res.logs);
      if (res.chatMessages) setChatMessages(res.chatMessages);
      setPendingAction(null);
      setAiAppliedMsg('تم رفض الإجراء المقترح — لم يتم تعديل أو تشغيل أي أمر.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر رفض الإجراء.';
      setAiError(msg);
      setChatError(msg);
    } finally {
      setActionBusy(false);
    }
  };

  const compressImageToAttachment = (file: File): Promise<AiChatAttachment> =>
    new Promise((resolve, reject) => {
      const allowed: Array<AiChatAttachment['mimeType']> = [
        'image/png',
        'image/jpeg',
        'image/webp',
        'image/gif',
      ];
      if (!allowed.includes(file.type as AiChatAttachment['mimeType'])) {
        reject(new Error('الصيغ المدعومة للصور هي PNG و JPG و WEBP و GIF فقط.'));
        return;
      }
      if (file.size > 15 * 1024 * 1024) {
        reject(new Error('حجم الصورة كبير جداً (الحد الأقصى 15MB قبل الضغط).'));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة.'));
      reader.onload = () => {
        const rawDataUrl = typeof reader.result === 'string' ? reader.result : '';
        if (!rawDataUrl) {
          reject(new Error('تعذر قراءة محتوى الصورة.'));
          return;
        }
        // Keep animated/small GIFs and compact PNGs as-is
        if (file.type === 'image/gif' || file.size <= 350 * 1024) {
          resolve({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            mimeType: file.type as AiChatAttachment['mimeType'],
            dataUrl: rawDataUrl,
            name: file.name.slice(0, 80),
          });
          return;
        }
        const img = new Image();
        img.onerror = () => reject(new Error('تعذر معالجة الصورة المرفوعة.'));
        img.onload = () => {
          const maxDim = 1600;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            const scale = Math.min(maxDim / width, maxDim / height);
            width = Math.max(1, Math.round(width * scale));
            height = Math.max(1, Math.round(height * scale));
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx2d = canvas.getContext('2d');
          if (!ctx2d) {
            resolve({
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              mimeType: file.type as AiChatAttachment['mimeType'],
              dataUrl: rawDataUrl,
              name: file.name.slice(0, 80),
            });
            return;
          }
          ctx2d.drawImage(img, 0, 0, width, height);
          const outUrl = canvas.toDataURL('image/jpeg', 0.84);
          resolve({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            mimeType: 'image/jpeg',
            dataUrl: outUrl,
            name: file.name.slice(0, 80),
          });
        };
        img.src = rawDataUrl;
      };
      reader.readAsDataURL(file);
    });

  const handleAddChatImages = async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
    if (incoming.length === 0) return;
    const remaining = 4 - chatImages.length;
    if (remaining <= 0) {
      setChatError('يمكنك إرفاق 4 صور كحد أقصى في الرسالة الواحدة.');
      return;
    }
    setChatError(null);
    const added: AiChatAttachment[] = [];
    for (const file of incoming.slice(0, remaining)) {
      try {
        added.push(await compressImageToAttachment(file));
      } catch (err) {
        setChatError(err instanceof Error ? err.message : 'تعذر إضافة الصورة.');
      }
    }
    if (added.length > 0) {
      setChatImages((prev) => [...prev, ...added].slice(0, 4));
    }
  };

  const handleSendChatMessage = async (presetText?: string) => {
    const rawText = (presetText ?? chatInput).trim();
    const pendingImages = presetText ? [] : chatImages;
    if ((!rawText && pendingImages.length === 0) || chatSending) return;
    const text =
      rawText || 'افحص الصورة المرفقة وحدد سبب المشكلة بدقة واقترح الحل المناسب.';
    setChatSending(true);
    setChatError(null);
    if (!presetText) {
      setChatInput('');
      setChatImages([]);
    }
    setActiveTab('ai_chat');
    // Optimistically show user message with attached image thumbnails
    const optimisticId = `tmp-${Date.now()}`;
    setChatMessages((prev) => [
      ...prev,
      {
        id: optimisticId,
        role: 'user',
        content: text,
        timestampMs: Date.now(),
        attachments: pendingImages.length > 0 ? pendingImages : undefined,
      },
    ]);
    try {
      const res = await sendBotAiChatApi(
        bot.id,
        text,
        pendingImages.length > 0
          ? pendingImages.map((img) => ({ dataUrl: img.dataUrl, name: img.name }))
          : undefined,
      );
      setChatMessages(res.messages);
      setPendingAction(res.pendingAction || null);
      if (res.logs?.length) setLogs(res.logs);
    } catch (err) {
      setChatMessages((prev) => prev.filter((m) => m.id !== optimisticId));
      if (!presetText && pendingImages.length > 0) {
        setChatImages(pendingImages);
        if (rawText) setChatInput(rawText);
      }
      setChatError(err instanceof Error ? err.message : 'تعذر إرسال الرسالة للذكاء الاصطناعي.');
    } finally {
      setChatSending(false);
    }
  };

  const handleScanTokens = async (syncPrimaryToEnv = false) => {
    setScanLoading(true);
    setAiError(null);
    setAiAppliedMsg(null);
    try {
      const res = await scanBotTokensApi(bot.id, syncPrimaryToEnv);
      setDetectedTokens(res.detectedTokens);
      if (res.syncedToEnv) {
        const ws = await fetchBotWorkspace(bot.id);
        setEnvVars(ws.envVars);
        setLogs(ws.logs);
        setAiAppliedMsg(
          `تم ربط التوكن الأساسي تلقائياً من ${res.primaryFilePath || 'الملفات'}${res.primaryLabel ? ` (${res.primaryLabel})` : ''} في .env.`,
        );
      } else if (res.validFileTokenCount > 0) {
        const summaryNames = res.detectedTokens
          .filter((t) => t.hasValue && !t.isPlaceholder)
          .map((t) => t.label || t.jsonPath || t.keyName)
          .slice(0, 6)
          .join('، ');
        const firstFile = res.primaryFilePath || 'الملفات';
        setAiAppliedMsg(
          `تم اكتشاف ${res.validFileTokenCount} توكن داخل الملفات (${firstFile}: ${summaryNames}) — جاهز للتشغيل بدون الحاجة لإضافتها في .env.`,
        );
        setStartupWarning(null);
      } else {
        setAiAppliedMsg('لم يتم العثور على توكن صالح داخل الملفات حالياً.');
      }
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'تعذر فحص الملفات لاكتشاف التوكنات.');
    } finally {
      setScanLoading(false);
    }
  };

  const handleApplyAiFix = async (andRestart: boolean) => {
    if (!aiDiagnosis || !aiDiagnosis.suggestedFix.hasCodeFix) return;
    if (!perms.canEditFiles) {
      setAiError('لا تملك صلاحية تعديل الملفات لتطبيق الحل المقترح.');
      return;
    }
    setBusyAction(true);
    setAiError(null);
    try {
      const targetPath = aiDiagnosis.suggestedFix.targetFilePath;
      const existing = files.find((f) => f.path === targetPath);
      const res = await saveBotFileApi(bot.id, {
        id: existing?.id || sanitizeIdSegment(targetPath),
        path: targetPath,
        content: aiDiagnosis.suggestedFix.fixedContent,
        language: existing?.language || detectLanguageFromPath(targetPath),
      });
      setFiles(res.files);
      if (selectedFileId === (existing?.id || sanitizeIdSegment(targetPath))) {
        setFileDraft(aiDiagnosis.suggestedFix.fixedContent);
        setDirty(false);
      }
      if (andRestart && (perms.canRestart || perms.canStart)) {
        const power = await updateBotPowerApi(
          bot.id,
          'online',
          `[AI FIX APPLIED] تم تطبيق حل الذكاء الاصطناعي على ${targetPath} وإعادة تشغيل البوت.`,
          'restart',
        );
        setLogs(power.logs);
        onBotUpdated?.(power.bot);
        setStartupWarning(power.startupWarning || null);
      }
      setAiAppliedMsg(`تم تطبيق الإصلاح المقترح على ${targetPath}${andRestart ? ' وإعادة تشغيل البوت' : ''}.`);
      setAiDiagnosis(null);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'تعذر تطبيق الحل المقترح.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleSelectFile = (file: BotFileDoc) => {
    setEnvSelected(false);
    setSelectedFileId(file.id);
    setFileDraft(file.content);
    setDirty(false);
    setDiagnostics(null);
    setEditorNotice(null);
  };

  const handleSaveFile = async (andRun = false) => {
    if (envSelected) {
      const res = await saveBotEnvApi(bot.id, {
        key: 'DISCORD_TOKEN',
        value: tokenDraft.trim(),
        isSecret: true,
      });
      setEnvVars(res.envVars);
      setEditorNotice({ type: 'ok', text: 'تم حفظ التوكن في .env بنجاح.' });
      if (andRun) {
        await handlePower('restart');
        setActiveTab('console');
      }
      return;
    }
    if (!selectedFile) return;
    const res = await saveBotFileApi(bot.id, {
      id: selectedFile.id,
      path: selectedFile.path,
      content: fileDraft,
      language: selectedFile.language,
    });
    setFiles(res.files);
    setDirty(false);
    setEditorNotice({ type: 'ok', text: `تم حفظ ${selectedFile.path}` });
    void scanBotTokensApi(bot.id, false)
      .then((scan) => {
        setDetectedTokens(scan.detectedTokens);
        if (scan.hasToken) setStartupWarning(null);
      })
      .catch(() => {});
    if (andRun) {
      const power = await updateBotPowerApi(
        bot.id,
        'online',
        `[SAVE & RUN] تم حفظ ${selectedFile.path} وإعادة تشغيل ${bot.startCommand}`,
      );
      setLogs(power.logs);
      onBotUpdated?.(power.bot);
      setStartupWarning(power.startupWarning || null);
      setActiveTab('console');
    }
  };

  const handleCreateEntry = async (e: FormEvent) => {
    e.preventDefault();
    const raw = createPathInput.trim();
    const targetPath = createMode === 'folder' && raw ? `${raw.replace(/\/+$/, '')}/index.js` : raw;
    const err = validateFilePath(targetPath);
    if (err) {
      setEditorNotice({ type: 'err', text: err });
      return;
    }
    const id = sanitizeIdSegment(targetPath);
    const lang = detectLanguageFromPath(targetPath);
    const seed = lang === 'json' ? '{\n  \n}\n' : lang === 'python' ? '# ملف جديد\n' : '// ملف جديد\n';
    const res = await saveBotFileApi(bot.id, {
      id,
      path: targetPath,
      content: seed,
      language: lang,
    });
    setFiles(res.files);
    setCreateMode(null);
    setCreatePathInput('');
    setEnvSelected(false);
    setSelectedFileId(id);
    setFileDraft(seed);
    setDirty(false);
    setEditorNotice({ type: 'ok', text: `تم إنشاء ${targetPath}` });
  };

  const handleUploadFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    let count = 0;
    let latestFiles = files;
    for (const f of Array.from(fileList)) {
      if (f.size > 60000) continue;
      const text = await f.text();
      const id = sanitizeIdSegment(f.name);
      const res = await saveBotFileApi(bot.id, {
        id,
        path: f.name,
        content: text,
        language: detectLanguageFromPath(f.name),
      });
      latestFiles = res.files;
      count += 1;
    }
    setFiles(latestFiles);
    e.target.value = '';
    setEditorNotice({
      type: count > 0 ? 'ok' : 'err',
      text: count > 0 ? `تم رفع ${count} ملف إلى اللوحة.` : 'الملفات المختارة أكبر من الحد المسموح (60KB).',
    });
  };

  const handleImportZip = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const zip = await JSZip.loadAsync(file);
      let imported = 0;
      let latestFiles = files;
      const entries = Object.values(zip.files).filter(
        (z) => !z.dir && !z.name.includes('node_modules/') && !z.name.includes('.git/') && !z.name.startsWith('__MACOSX'),
      );
      for (const entry of entries.slice(0, 25)) {
        const text = await entry.async('string');
        if (text.length > 60000) continue;
        const cleanPath = entry.name.replace(/^\/+/, '').slice(0, 120);
        if (!cleanPath || validateFilePath(cleanPath)) continue;
        const res = await saveBotFileApi(bot.id, {
          id: sanitizeIdSegment(cleanPath),
          path: cleanPath,
          content: text,
          language: detectLanguageFromPath(cleanPath),
        });
        latestFiles = res.files;
        imported += 1;
      }
      setFiles(latestFiles);
      setEditorNotice({
        type: 'ok',
        text: `تم استيراد ${imported} ملف من الأرشيف بنجاح.`,
      });
    } catch {
      setEditorNotice({ type: 'err', text: 'تعذر قراءة ملف ZIP. تأكد أنه أرشيف صالح.' });
    } finally {
      e.target.value = '';
    }
  };

  const handleExportZip = async () => {
    const zip = new JSZip();
    for (const f of files) {
      zip.file(f.path, f.content);
    }
    const blob = await zip.generateAsync({ type: 'blob' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${bot.name.replace(/\s+/g, '-')}-backup.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setEditorNotice({ type: 'ok', text: 'تم تحميل نسخة ZIP الاحتياطية لجميع ملفات البوت.' });
  };

  const handleRunDiagnostics = () => {
    if (!selectedFile) return;
    setDiagnostics(checkCodeSyntax(fileDraft, selectedFile.language, selectedFile.path));
  };

  const handleInsertSnippet = (code: string) => {
    setFileDraft((prev) => `${prev}\n${code}`);
    setDirty(true);
    setShowSnippets(false);
    setEditorNotice({ type: 'ok', text: 'تم إدراج المقتطف داخل المحرر. لا تنسَ الضغط على حفظ.' });
  };

  const handleDeleteFile = async (file: BotFileDoc) => {
    const res = await deleteBotFileApi(bot.id, file.id);
    setFiles(res.files);
    if (selectedFileId === file.id) {
      const next = res.files[0] || null;
      setSelectedFileId(next?.id || null);
      setFileDraft(next?.content || '');
      setDirty(false);
    }
  };

  const handleCommandSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const raw = commandInput.trim();
    if (!raw) return;
    setCommandInput('');
    const result = processConsoleCommand(raw, bot);
    if (result.shouldClear) {
      await clearBotLogsApi(bot.id);
      const added = await appendBotLogApi(bot.id, 'system', result.reply);
      setLogs(added.logs);
      return;
    }
    await appendBotLogApi(bot.id, 'cmd', `> ${raw}`);
    if (result.nextStatus) {
      const power = await updateBotPowerApi(bot.id, result.nextStatus, result.reply);
      setLogs(power.logs);
      onBotUpdated?.(power.bot);
    } else {
      const added = await appendBotLogApi(bot.id, result.level, result.reply);
      setLogs(added.logs);
    }
  };

  const handleAddEnv = async (e: FormEvent) => {
    e.preventDefault();
    setEnvError(null);
    const keyUpper = newEnvKey.trim().toUpperCase();
    const err = validateEnvKey(keyUpper);
    if (err) {
      setEnvError(err);
      return;
    }
    const res = await saveBotEnvApi(bot.id, { key: keyUpper, value: newEnvVal, isSecret: newEnvSecret });
    setEnvVars(res.envVars);
    setNewEnvKey('');
    setNewEnvVal('');
  };

  const handleSaveDbEntry = async (e: FormEvent) => {
    e.preventDefault();
    setDbNotice(null);
    if (!dbKey.trim()) return;
    let parsed: Record<string, unknown> = {};
    if (dbFile) {
      try {
        parsed = JSON.parse(dbFile.content) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
    }
    let finalVal: unknown = dbValue;
    try {
      finalVal = JSON.parse(dbValue);
    } catch {
      finalVal = dbValue;
    }
    parsed[dbKey.trim()] = finalVal;
    const nextContent = JSON.stringify(parsed, null, 2);
    const res = await saveBotFileApi(bot.id, {
      id: dbFile?.id || 'database_json',
      path: 'database.json',
      content: nextContent,
      language: 'json',
    });
    setFiles(res.files);
    setDbKey('');
    setDbValue('');
    setDbNotice('تم حفظ السجل في database.json.');
  };

  const handleDeleteDbKey = async (key: string) => {
    if (!dbFile) return;
    try {
      const parsed = JSON.parse(dbFile.content) as Record<string, unknown>;
      delete parsed[key];
      const res = await saveBotFileApi(bot.id, {
        id: dbFile.id,
        path: 'database.json',
        content: JSON.stringify(parsed, null, 2),
        language: 'json',
      });
      setFiles(res.files);
    } catch {
      // ignore invalid JSON
    }
  };

  const handleAddPackage = async (name: string, version: string) => {
    const clean = name.trim();
    if (!clean) return;
    const targetPath = isPython ? 'requirements.txt' : 'package.json';
    const targetId = isPython ? 'requirements_txt' : 'package_json';
    const current = manifestFile?.content || (isPython ? '' : '{"dependencies":{}}');
    const next = isPython
      ? addRequirement(current, clean, version)
      : setPackageJsonDep(current, clean, version || 'latest');
    const res = await saveBotFileApi(bot.id, {
      id: targetId,
      path: targetPath,
      content: next,
      language: isPython ? 'text' : 'json',
    });
    setFiles(res.files);
    const added = await appendBotLogApi(
      bot.id,
      'system',
      `[PKG] تم إضافة الحزمة ${clean} ${version} إلى ${targetPath}`,
    );
    setLogs(added.logs);
    setPkgName('');
    setPkgVer('');
    setPkgNotice(`تمت إضافة الحزمة ${clean} وتحديث ${targetPath}.`);
  };

  const handleRemovePackage = async (name: string) => {
    if (!manifestFile) return;
    const next = isPython
      ? removeRequirement(manifestFile.content, name)
      : removePackageJsonDep(manifestFile.content, name);
    const res = await saveBotFileApi(bot.id, {
      id: manifestFile.id,
      path: manifestFile.path,
      content: next,
      language: manifestFile.language,
    });
    setFiles(res.files);
    setPkgNotice(`تمت إزالة الحزمة ${name}.`);
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSettingsMsg(null);
    const nameErr = validateBotName(sName);
    if (nameErr) {
      setSettingsMsg({ type: 'err', text: nameErr });
      return;
    }
    const res = await updateBotSettingsApi(bot.id, {
      name: sName,
      description: sDesc,
      runtime: sRuntime,
      clientId: sClientId,
      startCommand: sStartCmd,
      autoRestart: sAutoRestart,
    });
    onBotUpdated?.(res.bot);
    setSettingsMsg({ type: 'ok', text: 'تم حفظ إعدادات اللوحة بنجاح.' });
  };

  const handleCopy = async (id: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  const getFileBadge = (path: string) => {
    const lower = path.toLowerCase();
    if (lower.endsWith('.json')) return <FileJson className="w-3.5 h-3.5 text-amber-400 shrink-0" />;
    if (lower.endsWith('.py')) return <FileCode2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
    if (lower.endsWith('.ts') || lower.endsWith('.js')) return <FileCode2 className="w-3.5 h-3.5 text-blue-400 shrink-0" />;
    return <FileCode2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />;
  };

  const visibleLogs = logFilter === 'all' ? logs : logs.filter((l) => l.level === logFilter);

  const tabs: { id: IdeTab; label: string; icon: typeof Terminal }[] = [
    { id: 'console', label: 'الكونسول والمراقبة', icon: Terminal },
    { id: 'ai_chat', label: 'شات الذكاء الاصطناعي', icon: MessageSquare },
    { id: 'files', label: 'مدير الملفات والمحرر', icon: FileCode2 },
    { id: 'database', label: 'قاعدة البيانات', icon: Database },
    { id: 'backups', label: 'النسخ والتراجع', icon: History },
    { id: 'packages', label: isPython ? 'حزم Python' : 'حزم Node.js', icon: Package },
    { id: 'security', label: 'الأتمتة والأمان', icon: ShieldCheck },
    { id: 'settings', label: 'الإعدادات والفريق', icon: Settings },
  ];

  return (
    <div className="flex flex-col -m-5 lg:-m-8">
      {/* Top Workspace Header matching reference Screenshot 1 */}
      <div className="bg-[#0E121A] border-b border-[#1D2433] px-4 lg:px-6 h-14 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2 text-xs sm:text-sm min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="text-slate-400 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            اللوحات
          </button>
          <span className="text-slate-600">/</span>
          <span className="font-semibold text-white truncate">{bot.name}</span>
          <span className="hidden sm:inline text-slate-600">·</span>
          <span className="hidden sm:inline text-xs font-mono text-slate-400" dir="ltr">
            {isPython ? 'Python' : bot.runtime === 'bun1' ? 'Bun' : 'Node.js'}
          </span>
          <span className="hidden sm:inline text-slate-600">·</span>
          <span
            className={`text-xs font-medium whitespace-nowrap shrink-0 ${
              bot.status === 'online'
                ? 'text-emerald-400'
                : bot.status === 'error'
                  ? 'text-red-400'
                  : 'text-slate-400'
            }`}
          >
            {bot.status === 'online' ? 'يعمل الآن' : bot.status === 'error' ? 'خطأ' : 'متوقف'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={busyAction || bot.status === 'online' || !perms.canStart}
            title={!perms.canStart ? 'لا تملك صلاحية تشغيل البوت' : 'تشغيل البوت'}
            onClick={() => handlePower('start')}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>تشغيل</span>
          </button>
          <button
            type="button"
            disabled={busyAction || !perms.canRestart}
            title={!perms.canRestart ? 'لا تملك صلاحية إعادة التشغيل' : 'إعادة تشغيل البوت'}
            onClick={() => handlePower('restart')}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#181E2B] hover:bg-[#222B3C] border border-[#2A3447] disabled:opacity-40 disabled:cursor-not-allowed text-slate-100 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
          >
            <RotateCw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">إعادة تشغيل</span>
          </button>
          <button
            type="button"
            disabled={busyAction || bot.status === 'offline' || !perms.canStop}
            title={!perms.canStop ? 'لا تملك صلاحية إيقاف البوت' : 'إيقاف البوت'}
            onClick={() => handlePower('stop')}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#2B141A] hover:bg-[#3A1B23] border border-red-500/40 disabled:opacity-40 disabled:cursor-not-allowed text-red-300 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
          >
            <Square className="w-3 h-3" />
            <span>إيقاف</span>
          </button>
        </div>
      </div>

      {/* Horizontal Underline Sub-Navigation matching reference Screenshot 1 */}
      <div className="bg-[#0B0E14] border-b border-[#1D2433] px-3 lg:px-6 overflow-x-auto">
        <div className="flex items-center gap-1 min-w-max">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`relative inline-flex items-center gap-2 px-4 py-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active ? 'text-blue-400' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
                {active && (
                  <span className="absolute inset-x-2 bottom-0 h-[2px] bg-blue-500 rounded-t" />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Tab Body */}
      <div className="p-4 lg:p-6 space-y-4">
        {/* Global Pending Approval Card (visible from any tab so user never misses it!) */}
        {pendingAction && (
          <div className="bg-[#0E172A] border border-blue-500/45 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <ShieldCheck className="w-5 h-5 text-blue-400 shrink-0 mt-0.5" />
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold text-white">
                      بانتظار موافقتك قبل تنفيذ أي إجراء: {pendingAction.titleAr}
                    </span>
                    <span
                      className={`text-[10px] font-medium px-2 py-0.5 rounded border ${
                        pendingAction.riskLevel === 'medium'
                          ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                          : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      }`}
                    >
                      {pendingAction.riskLevel === 'medium' ? 'خطورة متوسطة' : 'خطورة منخفضة'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300">{pendingAction.problemAr}</p>
                </div>
              </div>
              <span className="text-[11px] text-blue-300 shrink-0">
                {pendingAction.source === 'ai_gemini' ? 'تشخيص الذكاء الاصطناعي' : 'رصد تلقائي للأخطاء'}
              </span>
            </div>

            <div className="bg-[#070A0F] border border-[#1E2534] rounded-lg p-3 space-y-2 text-xs">
              <div>
                <p className="text-[11px] text-slate-400 mb-1">الإجراء / الأمر الذي سيتم تنفيذه:</p>
                <pre
                  dir="ltr"
                  className="font-mono text-[11px] text-emerald-300 bg-[#0B1019] border border-[#1D2636] rounded px-2.5 py-2 overflow-x-auto text-left whitespace-pre-wrap break-all"
                >
                  {pendingAction.commandPreview}
                </pre>
              </div>
              <p className="text-slate-300">
                <span className="text-slate-500">سبب الاقتراح: </span>
                {pendingAction.reasonAr}
              </p>
              {pendingAction.whatWillHappenAr.length > 0 && (
                <div className="pt-1 space-y-1">
                  <p className="text-[11px] font-semibold text-blue-300">ماذا سيحدث عند الموافقة؟</p>
                  <ul className="list-disc list-inside space-y-0.5 text-slate-200 text-[11px]">
                    {pendingAction.whatWillHappenAr.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </div>
              )}
              {pendingAction.riskNoteAr && (
                <p className="text-[11px] text-amber-200/90 pt-1">
                  <span className="font-semibold">ملاحظة: </span>
                  {pendingAction.riskNoteAr}
                </p>
              )}
              {botWorkDir && pendingAction.type !== 'update_start_command' && pendingAction.type !== 'apply_code_fix' && (
                <p className="text-[11px] text-slate-400 pt-1 border-t border-[#1D2636]">
                  ملاحظة: مجلد تشغيل البوت على الخادم هو{' '}
                  <span dir="ltr" className="font-mono text-slate-300 break-all">
                    {botWorkDir}
                  </span>
                  {' '}— إذا كان لديك مجلد <span dir="ltr" className="font-mono">node_modules</span> جاهز على السيرفر يمكنك ربطه أو نسخه هناك لتخطي التثبيت.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleRejectPendingAction()}
                className="px-4 py-2 rounded-lg border border-[#2A3447] hover:bg-[#1A2233] text-slate-300 hover:text-white text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                رفض وعدم التنفيذ
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleApprovePendingAction()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#16A34A] hover:bg-[#15803D] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{actionBusy ? 'جاري التنفيذ...' : 'موافقة وتنفيذ'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Global Crash / Startup Warning Banner with one-click AI Fix */}
        {!pendingAction && (startupWarning || bot.status === 'error') && (
          <div className="bg-amber-500/10 border border-amber-500/35 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-amber-200">
                    تم اكتشاف مشكلة أثناء تشغيل البوت
                    {typeof bot.lastCrashExitCode === 'number' && (
                      <span className="font-mono text-red-300 mr-2" dir="ltr">
                        (exit {bot.lastCrashExitCode})
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-amber-100/80 mt-0.5">
                    {startupWarning || 'تحقق من سجل الكونسول أو اضغط حل المشكلة الآن بالذكاء الاصطناعي.'}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={chatSending}
                  onClick={() => {
                    const snippet = bot.lastCrashSnippet
                      ? `\n\nتفاصيل آخر عطل (exit ${bot.lastCrashExitCode ?? '?'}):\n\`\`\`\n${bot.lastCrashSnippet.slice(0, 1800)}\n\`\`\``
                      : '';
                    void handleSendChatMessage(
                      `توقف البوت فجأة بسبب خطأ. افحص الكود واللوق واقترح التعديل الصحيح لحل المشكلة فوراً.${snippet}`,
                    );
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>حل المشكلة الآن بالذكاء الاصطناعي</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('ai_chat')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#171D2A] hover:bg-[#1F283A] border border-[#283246] text-blue-300 text-xs font-medium cursor-pointer"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>فتح شات الذكاء</span>
                </button>
                <button
                  type="button"
                  disabled={aiLoading}
                  onClick={() => void handleRunAiDiagnosis()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                >
                  <span>{aiLoading ? 'جاري التحليل...' : 'تشخيص سريع'}</span>
                </button>
              </div>
            </div>
            {bot.lastCrashSnippet && (
              <pre
                dir="ltr"
                className="text-[11px] font-mono text-red-200/90 bg-[#0A0D12] border border-red-500/25 rounded-lg p-3 overflow-x-auto max-h-32 whitespace-pre-wrap"
              >
                {bot.lastCrashSnippet}
              </pre>
            )}
          </div>
        )}

        {/* ================= TAB: INTERACTIVE AI ENGINEER CHAT ================= */}
        {activeTab === 'ai_chat' && (
          <div
            onDragOver={(e) => {
              if (Array.from(e.dataTransfer.types).includes('Files')) {
                e.preventDefault();
                setChatDragOver(true);
              }
            }}
            onDragLeave={() => setChatDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setChatDragOver(false);
              if (e.dataTransfer.files?.length) {
                void handleAddChatImages(e.dataTransfer.files);
              }
            }}
            className={`bg-[#11151E] border rounded-xl overflow-hidden flex flex-col transition-colors ${
              chatDragOver ? 'border-blue-400 ring-2 ring-blue-500/30' : 'border-[#1E2534]'
            }`}
          >
            <div className="px-4 py-3 border-b border-[#1E2534] flex flex-wrap items-center justify-between gap-2 bg-[#0D121D]">
              <div className="flex items-center gap-2.5">
                <Sparkles className="w-4 h-4 text-blue-400" />
                <div>
                  <h2 className="text-sm font-bold text-white">مهندس الذكاء الاصطناعي (شات مباشر مع صلاحيات كاملة بموافقتك)</h2>
                  <p className="text-[11px] text-slate-400">
                    يقرأ جميع السجلات والملفات والصور التي ترفعها (سكرين شوت للأخطاء)، ويقترح أوامر وتعديلات وتثبيت مكتبات — ولا ينفذ شيئاً قبل موافقتك.
                  </p>
                </div>
              </div>
              {chatMessages.length > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await clearBotAiChatApi(bot.id);
                    setChatMessages(res.messages);
                  }}
                  className="text-xs text-slate-400 hover:text-red-400 cursor-pointer"
                >
                  محادثة جديدة
                </button>
              )}
            </div>

            {/* Quick Prompt Buttons */}
            <div className="px-4 py-2.5 border-b border-[#1E2534] bg-[#0B0F17] flex flex-wrap gap-2">
              {[
                'ليش البوت ما يشتغل؟ افحص السجلات وملفات المشروع واقترح الحل',
                'ثبت المكتبات الناقصة مع تخطي السكربتات المتعطلة',
                'افحص محتوى مجلد البوت وحالة node_modules على السيرفر',
                'شغّل البوت وتابع الأخطاء إن وجدت',
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={chatSending}
                  onClick={() => void handleSendChatMessage(preset)}
                  className="px-2.5 py-1 rounded-lg bg-[#141C2B] hover:bg-[#1D2840] border border-[#253149] text-[11px] text-slate-200 cursor-pointer disabled:opacity-50"
                >
                  {preset}
                </button>
              ))}
            </div>

            {chatError && (
              <div className="mx-4 mt-3 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300 flex items-center justify-between">
                <span>{chatError}</span>
                <button type="button" onClick={() => setChatError(null)} className="cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Chat Messages Stream */}
            <div className="p-4 space-y-3 h-[430px] overflow-y-auto bg-[#070A0F]">
              {chatMessages.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center space-y-2 px-4">
                  <MessageSquare className="w-8 h-8 text-blue-400/70" />
                  <p className="text-sm font-semibold text-slate-200">تواصل مع الذكاء الاصطناعي لحل أي مشكلة في بوتك</p>
                  <p className="text-xs text-slate-400 max-w-md">
                    اسأله أو اطلب منه تثبيت مكتبات، فحص الملفات، تشغيل أوامر داخل مجلد البوت، تعديل الكود، أو تشغيل البوت — وكل إجراء سيظهر لك مع شرح ما سيحدث قبل التنفيذ.
                  </p>
                </div>
              ) : (
                chatMessages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${
                      msg.role === 'user' ? 'items-start' : msg.role === 'system' ? 'items-center' : 'items-end'
                    }`}
                  >
                    {msg.role === 'system' ? (
                      <div className="w-full max-w-2xl bg-[#0D131F] border border-[#223047] rounded-xl p-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-emerald-300">{msg.content}</span>
                          {msg.exitCode !== undefined && msg.exitCode !== null && (
                            <span
                              dir="ltr"
                              className={`text-[10px] font-mono px-2 py-0.5 rounded ${
                                msg.exitCode === 0
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : 'bg-red-500/15 text-red-300'
                              }`}
                            >
                              exit {msg.exitCode}
                            </span>
                          )}
                        </div>
                        {msg.commandOutput && (
                          <pre
                            dir="ltr"
                            className="bg-[#05080D] border border-[#1B2434] rounded-lg p-2.5 text-[11px] font-mono text-slate-200 max-h-44 overflow-auto text-left whitespace-pre-wrap break-all"
                          >
                            {msg.commandOutput}
                          </pre>
                        )}
                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={chatSending}
                            onClick={() =>
                              void handleSendChatMessage(
                                'اطّلعت على نتيجة التنفيذ السابقة؟ افحص السجلات الآن وقولي وش الخطوة الجاية عشان يشتغل البوت.',
                              )
                            }
                            className="text-[11px] text-blue-300 hover:text-blue-200 cursor-pointer disabled:opacity-50"
                          >
                            أرسل النتيجة للذكاء ليكمل ←
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div
                        className={`max-w-[88%] rounded-xl px-4 py-3 text-xs leading-relaxed space-y-2.5 ${
                          msg.role === 'user'
                            ? 'bg-blue-600 text-white'
                            : 'bg-[#121927] border border-[#223047] text-slate-100'
                        }`}
                      >
                        {msg.attachments && msg.attachments.length > 0 && (
                          <div className="flex flex-wrap gap-2">
                            {msg.attachments.map((att) => (
                              <button
                                key={att.id}
                                type="button"
                                onClick={() => setZoomedChatImage(att.dataUrl)}
                                className="group relative rounded-lg overflow-hidden border border-white/20 hover:border-white/50 bg-black/30 cursor-pointer"
                                title="اضغط لتكبير الصورة"
                              >
                                <img
                                  src={att.dataUrl}
                                  alt={att.name || 'صورة مرفقة'}
                                  className="w-24 h-24 sm:w-28 sm:h-28 object-cover block"
                                />
                              </button>
                            ))}
                          </div>
                        )}
                        <p className="whitespace-pre-wrap">{msg.content}</p>

                        {msg.proposedAction && (
                          <div className="bg-[#070A0F] border border-blue-500/35 rounded-lg p-3 space-y-2 text-[11px]">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-bold text-blue-200">{msg.proposedAction.titleAr}</span>
                              <span
                                className={`px-1.5 py-0.5 rounded border text-[10px] ${
                                  msg.actionStatus === 'succeeded'
                                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                    : msg.actionStatus === 'failed'
                                      ? 'bg-red-500/15 border-red-500/40 text-red-300'
                                      : msg.actionStatus === 'rejected'
                                        ? 'bg-slate-600/20 border-slate-500/40 text-slate-300'
                                        : 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                                }`}
                              >
                                {msg.actionStatus === 'succeeded'
                                  ? 'تم التنفيذ'
                                  : msg.actionStatus === 'failed'
                                    ? 'فشل التنفيذ'
                                    : msg.actionStatus === 'rejected'
                                      ? 'مرفوض'
                                      : 'بانتظار موافقتك'}
                              </span>
                            </div>
                            <pre
                              dir="ltr"
                              className="font-mono text-[11px] text-emerald-300 bg-[#0B1019] border border-[#1D2636] rounded px-2 py-1.5 overflow-x-auto text-left whitespace-pre-wrap break-all"
                            >
                              {msg.proposedAction.commandPreview}
                            </pre>
                            {msg.proposedAction.payload.fixedContent && (
                              <pre
                                dir="ltr"
                                className="font-mono text-[10px] text-slate-300 bg-[#0B1019] border border-[#1D2636] rounded p-2 max-h-36 overflow-auto text-left whitespace-pre-wrap"
                              >
                                {msg.proposedAction.payload.fixedContent.slice(0, 2000)}
                              </pre>
                            )}
                            {msg.proposedAction.whatWillHappenAr.length > 0 && (
                              <ul className="list-disc list-inside space-y-0.5 text-slate-300">
                                {msg.proposedAction.whatWillHappenAr.map((w, i) => (
                                  <li key={i}>{w}</li>
                                ))}
                              </ul>
                            )}
                            {pendingAction?.id === msg.proposedAction.id && (
                              <div className="flex flex-wrap justify-end gap-2 pt-1">
                                <button
                                  type="button"
                                  disabled={actionBusy}
                                  onClick={() => void handleRejectPendingAction()}
                                  className="px-3 py-1.5 rounded-lg border border-[#2A3447] text-slate-300 hover:text-white cursor-pointer disabled:opacity-50"
                                >
                                  رفض
                                </button>
                                <button
                                  type="button"
                                  disabled={actionBusy}
                                  onClick={() => void handleApprovePendingAction()}
                                  className="px-3 py-1.5 rounded-lg bg-[#16A34A] hover:bg-[#15803D] text-white font-semibold cursor-pointer disabled:opacity-50"
                                >
                                  {actionBusy ? 'جاري التنفيذ...' : 'موافقة وتنفيذ'}
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
              {chatSending && (
                <div className="flex justify-end">
                  <div className="bg-[#121927] border border-[#223047] rounded-xl px-4 py-2.5 text-xs text-blue-300 flex items-center gap-2">
                    <Sparkles className="w-3.5 h-3.5 animate-pulse" />
                    <span>يفحص ملفات البوت وسجلاته ويفكر في أفضل حل...</span>
                  </div>
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            {/* Attached Image Previews */}
            {chatImages.length > 0 && (
              <div className="px-3 pt-2.5 pb-1 bg-[#0B0F17] border-t border-[#1E2534] flex flex-wrap gap-2 items-center">
                {chatImages.map((img) => (
                  <div
                    key={img.id}
                    className="relative w-16 h-16 rounded-lg overflow-hidden border border-blue-500/40 bg-[#111724] shrink-0"
                  >
                    <img
                      src={img.dataUrl}
                      alt={img.name || 'صورة مرفقة'}
                      className="w-full h-full object-cover"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setChatImages((prev) => prev.filter((item) => item.id !== img.id))
                      }
                      aria-label="إزالة الصورة"
                      className="absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-black/80 hover:bg-red-600 text-white flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
                <span className="text-[10px] text-slate-400">
                  {chatImages.length}/4 صور مرفقة
                </span>
              </div>
            )}

            {/* Chat Input */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSendChatMessage();
              }}
              className={`p-3 bg-[#0B0F17] flex items-center gap-2 ${
                chatImages.length === 0 ? 'border-t border-[#1E2534]' : ''
              }`}
            >
              <input
                ref={chatImageInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    void handleAddChatImages(e.target.files);
                  }
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={chatSending || chatImages.length >= 4}
                onClick={() => chatImageInputRef.current?.click()}
                title="إرفاق صورة أو سكرين شوت (حتى 4 صور)"
                aria-label="إرفاق صورة"
                className="inline-flex items-center justify-center w-10 h-10 rounded-lg bg-[#141C2B] hover:bg-[#1E2A42] border border-[#243047] text-blue-300 disabled:opacity-40 cursor-pointer shrink-0 transition-colors"
              >
                <ImagePlus className="w-4 h-4" />
              </button>
              <input
                type="text"
                disabled={chatSending}
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onPaste={(e) => {
                  const files = Array.from(e.clipboardData?.files || []).filter((f) =>
                    f.type.startsWith('image/'),
                  );
                  if (files.length > 0) {
                    e.preventDefault();
                    void handleAddChatImages(files);
                  }
                }}
                placeholder="اكتب مشكلتك أو الصق/ارفع صورة الخطأ..."
                className="flex-1 bg-[#111724] border border-[#243047] rounded-lg px-3.5 py-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500 disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={chatSending || (!chatInput.trim() && chatImages.length === 0)}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                <span>إرسال</span>
              </button>
            </form>

            {zoomedChatImage && (
              <div
                onClick={() => setZoomedChatImage(null)}
                className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
              >
                <button
                  type="button"
                  onClick={() => setZoomedChatImage(null)}
                  aria-label="إغلاق"
                  className="fixed top-4 left-4 w-9 h-9 rounded-full bg-[#111724] border border-[#2A3447] text-white flex items-center justify-center cursor-pointer hover:bg-red-600/80"
                >
                  <X className="w-5 h-5" />
                </button>
                <img
                  src={zoomedChatImage}
                  alt="معاينة الصورة"
                  onClick={(e) => e.stopPropagation()}
                  className="max-w-full max-h-[90vh] rounded-xl border border-[#2A3447] shadow-2xl"
                />
              </div>
            )}
          </div>
        )}
        {/* ================= TAB: FILE MANAGER & IDE EDITOR ================= */}
        {activeTab === 'files' && (
          <div className="space-y-3">
            {/* Hidden file inputs */}
            <input
              ref={uploadInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={handleUploadFiles}
            />
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip"
              className="hidden"
              onChange={handleImportZip}
            />

            {/* IDE Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 bg-[#11151E] border border-[#1E2534] rounded-xl p-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!perms.canEditFiles}
                  onClick={() => {
                    setCreateMode(createMode === 'file' ? null : 'file');
                    setCreatePathInput('');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#171D2A] hover:bg-[#1F283A] border border-[#283246] disabled:opacity-40 disabled:cursor-not-allowed text-xs text-slate-200 cursor-pointer"
                >
                  <FilePlus2 className="w-3.5 h-3.5" />
                  <span>ملف</span>
                </button>
                <button
                  type="button"
                  disabled={!perms.canEditFiles}
                  onClick={() => {
                    setCreateMode(createMode === 'folder' ? null : 'folder');
                    setCreatePathInput('');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#171D2A] hover:bg-[#1F283A] border border-[#283246] disabled:opacity-40 disabled:cursor-not-allowed text-xs text-amber-300 cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>مجلد</span>
                </button>
                <button
                  type="button"
                  disabled={!perms.canEditFiles}
                  onClick={() => uploadInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#171D2A] hover:bg-[#1F283A] border border-[#283246] disabled:opacity-40 disabled:cursor-not-allowed text-xs text-slate-200 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>رفع ملفات</span>
                </button>
                <button
                  type="button"
                  disabled={!perms.canEditFiles}
                  onClick={() => zipInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#171D2A] hover:bg-[#1F283A] border border-[#283246] disabled:opacity-40 disabled:cursor-not-allowed text-xs text-purple-300 cursor-pointer"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>استيراد ZIP</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportZip}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#171D2A] hover:bg-[#1F283A] border border-[#283246] text-xs text-slate-300 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>تحميل ZIP</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleRunDiagnostics}
                  disabled={!selectedFile || envSelected}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#171D2A] hover:bg-[#1F283A] border border-[#283246] disabled:opacity-45 text-xs text-emerald-300 cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>فحص الكود</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowSnippets((v) => !v)}
                  disabled={!selectedFile || envSelected}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#171D2A] hover:bg-[#1F283A] border border-[#283246] disabled:opacity-45 text-xs text-slate-200 cursor-pointer"
                >
                  <Code2 className="w-3.5 h-3.5" />
                  <span>مقتطفات</span>
                </button>
                <button
                  type="button"
                  aria-label="بحث في الملفات"
                  onClick={() => setShowFileSearch((v) => !v)}
                  className="p-1.5 rounded-lg bg-[#171D2A] hover:bg-[#1F283A] border border-[#283246] text-slate-300 cursor-pointer"
                >
                  <Search className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="نسخ محتوى الملف"
                  onClick={() => handleCopy('file', envSelected ? tokenDraft : fileDraft)}
                  className="p-1.5 rounded-lg bg-[#171D2A] hover:bg-[#1F283A] border border-[#283246] text-slate-300 cursor-pointer"
                >
                  {copiedId === 'file' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  disabled={!perms.canEditFiles}
                  onClick={() => handleSaveFile(false)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-medium cursor-pointer"
                >
                  <span>حفظ</span>
                </button>
                <button
                  type="button"
                  disabled={!perms.canEditFiles || (!perms.canRestart && !perms.canStart)}
                  onClick={() => handleSaveFile(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-medium cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>حفظ وتشغيل</span>
                </button>
              </div>
            </div>

            {/* Inline Create File/Folder bar */}
            {createMode && (
              <form
                onSubmit={handleCreateEntry}
                className="flex flex-wrap items-center gap-2 bg-[#11151E] border border-blue-500/40 rounded-lg p-3"
              >
                <span className="text-xs text-slate-300">
                  {createMode === 'folder' ? 'اسم المجلد الجديد:' : 'مسار الملف الجديد:'}
                </span>
                <input
                  type="text"
                  dir="ltr"
                  autoFocus
                  value={createPathInput}
                  onChange={(e) => setCreatePathInput(e.target.value)}
                  placeholder={createMode === 'folder' ? 'commands' : 'commands/ban.js'}
                  className="flex-1 min-w-[200px] px-3 py-1.5 rounded bg-[#070A0F] border border-[#283246] text-xs font-mono text-white focus:outline-none focus:border-blue-500"
                />
                <button type="submit" className="px-3.5 py-1.5 rounded bg-blue-600 text-white text-xs font-medium cursor-pointer">
                  إنشاء
                </button>
                <button
                  type="button"
                  onClick={() => setCreateMode(null)}
                  className="px-3 py-1.5 rounded text-slate-400 hover:text-white text-xs cursor-pointer"
                >
                  إلغاء
                </button>
              </form>
            )}

            {/* Notices & Diagnostics */}
            {editorNotice && (
              <div
                className={`px-3.5 py-2 rounded-lg text-xs border flex items-center justify-between ${
                  editorNotice.type === 'ok'
                    ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                    : 'bg-red-500/10 border-red-500/25 text-red-300'
                }`}
              >
                <span>{editorNotice.text}</span>
                <button type="button" onClick={() => setEditorNotice(null)} className="cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {diagnostics && (
              <div className="bg-[#11151E] border border-[#1E2534] rounded-lg p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">نتائج فحص الكود</span>
                  <button type="button" onClick={() => setDiagnostics(null)} className="text-slate-400 hover:text-white cursor-pointer">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                {diagnostics.map((d, i) => (
                  <p
                    key={i}
                    className={`text-xs ${
                      d.level === 'error'
                        ? 'text-red-400'
                        : d.level === 'warn'
                          ? 'text-amber-300'
                          : 'text-emerald-400'
                    }`}
                  >
                    • {d.message}
                  </p>
                ))}
              </div>
            )}

            {/* Snippets Drawer */}
            {showSnippets && (
              <div className="bg-[#11151E] border border-[#1E2534] rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-white">مقتطفات جاهزة لبوتات ديسكورد</h3>
                  <button type="button" onClick={() => setShowSnippets(false)} className="text-slate-400 hover:text-white cursor-pointer">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {CODE_SNIPPETS.filter((s) => (isPython ? s.runtime === 'python' : s.runtime === 'node')).map((sn) => (
                    <button
                      key={sn.id}
                      type="button"
                      onClick={() => handleInsertSnippet(sn.code)}
                      className="text-right p-3 rounded-lg bg-[#0A0E16] border border-[#1E2534] hover:border-blue-500/50 transition-colors cursor-pointer"
                    >
                      <p className="text-xs font-semibold text-white mb-1">{sn.titleAr}</p>
                      <p className="text-[11px] text-slate-400 leading-relaxed">{sn.descAr}</p>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Split IDE: File Explorer (right) + Syntax Editor (left) */}
            <div className="grid grid-cols-1 lg:grid-cols-12 border border-[#1E2534] rounded-xl overflow-hidden bg-[#0B0E14]">
              {/* File Tree Explorer */}
              <aside className="lg:col-span-3 border-b lg:border-b-0 lg:border-l border-[#1E2534] bg-[#0D1119] flex flex-col">
                {showFileSearch && (
                  <div className="p-2.5 border-b border-[#1E2534]">
                    <input
                      type="search"
                      dir="ltr"
                      value={fileSearch}
                      onChange={(e) => setFileSearch(e.target.value)}
                      placeholder="Filter files..."
                      className="w-full px-2.5 py-1.5 rounded bg-[#070A0F] border border-[#283246] text-xs font-mono text-white focus:outline-none focus:border-blue-500"
                    />
                  </div>
                )}

                <div className="p-2 space-y-0.5 max-h-[540px] overflow-y-auto">
                  {/* Pinned .env entry */}
                  <button
                    type="button"
                    onClick={() => {
                      setEnvSelected(true);
                      setDiagnostics(null);
                      setEditorNotice(null);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-mono transition-colors cursor-pointer ${
                      envSelected
                        ? 'bg-[#192338] text-white'
                        : 'text-slate-300 hover:bg-[#141A26]'
                    }`}
                  >
                    <span className="truncate flex items-center gap-2" dir="ltr">
                      <Lock className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                      <span>.env</span>
                    </span>
                    <span className={`text-[10px] font-sans ${hasToken ? 'text-emerald-400' : 'text-amber-400'}`}>
                      {hasEnvToken ? 'مضاف' : validFileTokens.length > 0 ? `ملفات (${validFileTokens.length})` : 'فارغ'}
                    </span>
                  </button>

                  {filteredFiles.map((file) => {
                    const active = !envSelected && file.id === selectedFileId;
                    return (
                      <div
                        key={file.id}
                        className={`group flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs transition-colors ${
                          active ? 'bg-[#192338] text-white' : 'text-slate-300 hover:bg-[#141A26]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleSelectFile(file)}
                          className="flex-1 flex items-center gap-2 min-w-0 font-mono text-left cursor-pointer"
                          dir="ltr"
                        >
                          {getFileBadge(file.path)}
                          <span className="truncate">{file.path}</span>
                        </button>
                        {perms.canDeleteFiles && (
                          <button
                            type="button"
                            aria-label={`حذف ${file.path}`}
                            onClick={() => handleDeleteFile(file)}
                            className="opacity-60 lg:opacity-0 lg:group-hover:opacity-100 p-0.5 text-slate-500 hover:text-red-400 transition-opacity cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </aside>

              {/* Editor Pane */}
              <div className="lg:col-span-9 flex flex-col min-w-0">
                {/* Active File Tab Bar */}
                <div className="h-10 bg-[#0A0D14] border-b border-[#1E2534] flex items-center px-3 justify-between">
                  <div className="flex items-center gap-2 bg-[#131926] border-t-2 border-blue-500 px-3 h-full text-xs font-mono text-white" dir="ltr">
                    {envSelected ? (
                      <>
                        <Lock className="w-3.5 h-3.5 text-rose-400" />
                        <span>.env</span>
                      </>
                    ) : (
                      <>
                        {selectedFile && getFileBadge(selectedFile.path)}
                        <span>{selectedFile?.path || 'لا يوجد ملف مفتوح'}</span>
                        {dirty && <span className="text-amber-400">*</span>}
                      </>
                    )}
                  </div>
                  <span className="text-[11px] text-slate-500 font-mono" dir="ltr">
                    {envSelected ? 'SECRETS' : selectedFile?.language.toUpperCase() || ''}
                  </span>
                </div>

                {envSelected ? (
                  !perms.canManageEnv ? (
                    <div className="p-8 bg-[#070A0F] flex-1 min-h-[440px] flex items-center justify-center">
                      <div className="text-center space-y-2 max-w-sm">
                        <Lock className="w-8 h-8 text-amber-400 mx-auto" />
                        <h3 className="text-sm font-bold text-white">صلاحية التوكن ومتغيرات البيئة مقيدة</h3>
                        <p className="text-xs text-slate-400 leading-relaxed">
                          لم يمنحك مالك البوت صلاحية عرض أو تعديل ملف <span className="font-mono">.env</span> والتوكنات السرية.
                        </p>
                      </div>
                    </div>
                  ) : (
                  <div className="p-6 lg:p-8 bg-[#070A0F] flex-1 min-h-[440px] space-y-6">
                    <div>
                      <h2 className="text-base font-bold text-white mb-1">إعداد توكن بوت ديسكورد (.env)</h2>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        الصق قيمة <span className="font-mono text-slate-200">DISCORD_TOKEN</span> هنا — أو اتركه فارغاً إذا كان التوكن موجوداً داخل ملفات مشروعك (مثل <span className="font-mono text-slate-200">config.json</span>) وسيتعرف عليه النظام تلقائياً.
                      </p>
                    </div>

                    <div className="max-w-2xl rounded-xl border border-[#1E2534] bg-[#0B101A] p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs text-slate-200 font-medium flex items-center gap-2">
                          <Sparkles className="w-4 h-4 text-blue-400" />
                          <span>
                            {validFileTokens.length > 0
                              ? `تم اكتشاف ${validFileTokens.length} توكن داخل الملفات تلقائياً`
                              : 'الكشف التلقائي عن التوكنات في الملفات'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={scanLoading}
                            onClick={() => void handleScanTokens(false)}
                            className="px-3 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-blue-200 text-xs cursor-pointer"
                          >
                            {scanLoading ? 'جاري الفحص...' : 'فحص الملفات'}
                          </button>
                          {validFileTokens.length > 0 && !hasEnvToken && perms.canManageEnv && (
                            <button
                              type="button"
                              disabled={scanLoading}
                              onClick={() => void handleScanTokens(true)}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-200 text-xs cursor-pointer"
                            >
                              ربط الأساسي بـ .env
                            </button>
                          )}
                        </div>
                      </div>
                      {detectedTokens.length > 0 && (
                        <div className="space-y-1.5 max-h-40 overflow-y-auto pt-1">
                          {detectedTokens.map((tok, i) => (
                            <div
                              key={`${tok.filePath}-${tok.lineNumber}-${i}`}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-[#070A0F] border border-[#1E2534] text-[11px]"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tok.hasValue && !tok.isPlaceholder ? 'bg-emerald-400' : tok.sourceType === 'code_env_ref' ? 'bg-blue-400' : 'bg-amber-400'}`} />
                                <span className="font-mono text-slate-200 truncate" dir="ltr">
                                  {tok.filePath}:{tok.lineNumber}
                                </span>
                                {tok.label && <span className="text-blue-300 font-medium">{tok.label}</span>}
                                {tok.jsonPath && (
                                  <span className="font-mono text-slate-500" dir="ltr">
                                    ({tok.jsonPath})
                                  </span>
                                )}
                              </div>
                              <span className="font-mono text-slate-400" dir="ltr">
                                {tok.previewMasked}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="max-w-xl space-y-3">
                      <label htmlFor="quick-token" className="block text-xs font-mono text-amber-300" dir="ltr">
                        DISCORD_TOKEN=
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          id="quick-token"
                          type={showToken ? 'text' : 'password'}
                          dir="ltr"
                          value={tokenDraft}
                          onChange={(e) => setTokenDraft(e.target.value)}
                          placeholder="MTIxNDk...ضع التوكن هنا..."
                          className="flex-1 px-3.5 py-2.5 rounded-lg bg-[#0D1119] border border-[#283246] focus:border-blue-500 focus:outline-none text-xs font-mono text-white"
                        />
                        <button
                          type="button"
                          aria-label={showToken ? 'إخفاء التوكن' : 'إظهار التوكن'}
                          onClick={() => setShowToken((v) => !v)}
                          className="p-2.5 rounded-lg bg-[#141A26] border border-[#283246] text-slate-300 hover:text-white cursor-pointer"
                        >
                          {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => handleSaveFile(false)}
                          className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
                        >
                          حفظ التوكن
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveFile(true)}
                          className="px-4 py-2 rounded-lg bg-[#16A34A] hover:bg-[#15803D] text-white text-xs font-medium cursor-pointer"
                        >
                          حفظ وتشغيل البوت
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveTab('security')}
                          className="px-3 py-2 text-xs text-slate-400 hover:text-white cursor-pointer"
                        >
                          إدارة باقي المتغيرات
                        </button>
                      </div>
                    </div>

                    <div className="pt-4 border-t border-[#1E2534] max-w-xl">
                      <p className="text-xs font-medium text-slate-300 mb-2">المتغيرات الحالية ({envVars.length}):</p>
                      <div className="space-y-1.5 font-mono text-xs" dir="ltr">
                        {envVars.map((v) => (
                          <div key={v.id} className="flex items-center justify-between py-1.5 px-3 rounded bg-[#0D1119] border border-[#1E2534]">
                            <span className="text-amber-300">{v.key}</span>
                            <span className="text-slate-400">
                              {v.value ? (v.isSecret ? '••••••••••••' : v.value) : '(empty)'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                  )
                ) : selectedFile ? (
                  <CodeEditor
                    value={fileDraft}
                    language={selectedFile.language}
                    onChange={(next) => {
                      setFileDraft(next);
                      setDirty(true);
                    }}
                    onSaveShortcut={() => void handleSaveFile(false)}
                  />
                ) : (
                  <div className="min-h-[440px] flex items-center justify-center text-xs text-slate-500">
                    اختر ملفاً من القائمة أو ارفع ملفات بوتك للبدء.
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ================= TAB: CONSOLE & MONITORING ================= */}
        {activeTab === 'console' && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 border border-[#1E2534] rounded-xl bg-[#11151E] divide-x divide-x-reverse divide-[#1E2534]">
              <div className="p-4">
                <p className="text-xs text-slate-400 mb-1">الذاكرة المخصصة</p>
                <p className="text-lg font-bold text-white font-mono tabular-nums" dir="ltr">
                  {formatRamMb(bot.ramLimitMb)}
                </p>
              </div>
              <div className="p-4">
                <p className="text-xs text-slate-400 mb-1">زمن الاستجابة</p>
                <p className="text-lg font-bold text-emerald-400 font-mono tabular-nums" dir="ltr">
                  {bot.pingMs > 0 ? `${bot.pingMs} ms` : '—'}
                </p>
              </div>
              <div className="p-4">
                <p className="text-xs text-slate-400 mb-1">مدة التشغيل</p>
                <p className="text-lg font-bold text-white font-mono tabular-nums">
                  {formatUptime(bot.uptimeSeconds)}
                </p>
              </div>
              <div className="p-4">
                <p className="text-xs text-slate-400 mb-1">حالة التوكن (.env)</p>
                <p className={`text-sm font-semibold ${hasToken ? 'text-emerald-400' : 'text-amber-400'}`}>
                  {hasToken ? 'جاهز ومضاف' : 'غير مضاف بعد'}
                </p>
              </div>
            </div>

            <BotMetricsSparkline botId={bot.id} />

            <div className="bg-[#11151E] border border-[#1E2534] rounded-xl overflow-hidden flex flex-col">
              <div className="px-4 py-2.5 border-b border-[#1E2534] flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  {(['all', 'info', 'warn', 'error', 'system'] as const).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setLogFilter(lvl)}
                      className={`px-2.5 py-1 rounded text-xs font-mono cursor-pointer ${
                        logFilter === lvl ? 'bg-[#1F293B] text-white' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {lvl === 'all' ? 'الكل' : lvl.toUpperCase()}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <button
                    type="button"
                    disabled={scanLoading}
                    onClick={() => void handleScanTokens(false)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-600/15 hover:bg-emerald-600/25 border border-emerald-500/35 text-emerald-300 font-medium cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>{scanLoading ? 'يفحص...' : validFileTokens.length > 0 ? `توكنات الملفات (${validFileTokens.length})` : 'فحص التوكنات'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={aiLoading}
                    onClick={() => void handleRunAiDiagnosis()}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-blue-300 font-medium cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{aiLoading ? 'جاري التحليل...' : 'تشخيص بالذكاء الاصطناعي'}</span>
                  </button>
                  {perms.canSendCommands && (
                    <button
                      type="button"
                      onClick={async () => {
                        await clearBotLogsApi(bot.id);
                        setLogs([]);
                      }}
                      className="text-slate-400 hover:text-red-400 cursor-pointer"
                    >
                      مسح السجل
                    </button>
                  )}
                </div>
              </div>

              {/* AI Diagnosis Proposal Panel (Accept / Reject) */}
              {(aiLoading || aiError || aiAppliedMsg || aiDiagnosis) && (
                <div className="border-b border-[#1E2534] bg-[#0C1220] p-4 space-y-3">
                  {aiLoading && (
                    <p className="text-xs text-blue-300 flex items-center gap-2">
                      <Sparkles className="w-4 h-4 animate-pulse" />
                      <span>يقوم الذكاء الاصطناعي الآن بفحص السجلات وملفات البوت لاقتراح أفضل حل...</span>
                    </p>
                  )}
                  {aiError && (
                    <div className="flex items-center justify-between gap-2 text-xs text-red-300 bg-red-500/10 border border-red-500/25 rounded-lg px-3 py-2">
                      <span>{aiError}</span>
                      <button type="button" onClick={() => setAiError(null)} className="cursor-pointer">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                  {aiAppliedMsg && (
                    <div className="flex items-center justify-between gap-2 text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-lg px-3 py-2">
                      <span>{aiAppliedMsg}</span>
                      <button type="button" onClick={() => setAiAppliedMsg(null)} className="cursor-pointer">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                  {aiDiagnosis && (
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h3 className="text-sm font-bold text-white flex items-center gap-2">
                            <Sparkles className="w-4 h-4 text-blue-400" />
                            <span>الحل المقترح من الذكاء الاصطناعي</span>
                          </h3>
                          <p className="text-xs text-slate-200 mt-1">{aiDiagnosis.summary}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setAiDiagnosis(null)}
                          className="p-1 text-slate-400 hover:text-white cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="bg-[#070A0F] border border-[#1E2534] rounded-lg p-3 space-y-2 text-xs">
                        <p className="text-slate-300">
                          <span className="text-slate-500">السبب الجذري: </span>
                          {aiDiagnosis.rootCause}
                        </p>
                        {aiDiagnosis.steps.length > 0 && (
                          <ol className="list-decimal list-inside space-y-1 text-slate-300 pt-1">
                            {aiDiagnosis.steps.map((s, idx) => (
                              <li key={idx}>{s}</li>
                            ))}
                          </ol>
                        )}
                        {aiDiagnosis.whatWillHappenAr && aiDiagnosis.whatWillHappenAr.length > 0 && (
                          <div className="pt-2 border-t border-[#1E2534] space-y-1">
                            <p className="text-[11px] font-semibold text-blue-300">ماذا سيحدث عند الموافقة على الحل؟</p>
                            <ul className="list-disc list-inside space-y-0.5 text-slate-200 text-[11px]">
                              {aiDiagnosis.whatWillHappenAr.map((w, idx) => (
                                <li key={idx}>{w}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>

                      {aiDiagnosis.detectedTokens && aiDiagnosis.detectedTokens.length > 0 && (
                        <div className="bg-[#070A0F] border border-emerald-500/25 rounded-lg p-3 space-y-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-emerald-300 font-medium flex items-center gap-1.5">
                              <KeyRound className="w-3.5 h-3.5" />
                              <span>أماكن التوكن المكتشفة في الملفات ({aiDiagnosis.detectedTokens.length})</span>
                            </span>
                            {perms.canManageEnv && !hasEnvToken && validFileTokens.length > 0 && (
                              <button
                                type="button"
                                disabled={scanLoading}
                                onClick={() => void handleScanTokens(true)}
                                className="px-2.5 py-1 rounded bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-200 text-[11px] cursor-pointer"
                              >
                                ربط الأساسي بـ .env
                              </button>
                            )}
                          </div>
                          <div className="space-y-1 max-h-40 overflow-y-auto">
                            {aiDiagnosis.detectedTokens.map((tok, idx) => (
                              <div
                                key={`${tok.filePath}-${tok.lineNumber}-${idx}`}
                                className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#0C1220] border border-[#1E2534] text-[11px]"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tok.hasValue && !tok.isPlaceholder ? 'bg-emerald-400' : tok.sourceType === 'code_env_ref' ? 'bg-blue-400' : 'bg-amber-400'}`} />
                                  <span className="font-mono text-slate-200 truncate" dir="ltr">
                                    {tok.filePath}:{tok.lineNumber}
                                  </span>
                                  {tok.label && <span className="text-blue-300 font-medium">{tok.label}</span>}
                                  {tok.jsonPath && (
                                    <span className="font-mono text-slate-500" dir="ltr">
                                      {tok.jsonPath}
                                    </span>
                                  )}
                                </div>
                                <span className="font-mono text-slate-400" dir="ltr">
                                  {tok.previewMasked}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {aiDiagnosis.suggestedFix.hasCodeFix && (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-blue-300 font-medium">
                              معاينة الكود المقترح لملف{' '}
                              <span className="font-mono" dir="ltr">
                                {aiDiagnosis.suggestedFix.targetFilePath}
                              </span>
                            </span>
                          </div>
                          {aiDiagnosis.suggestedFix.explanation && (
                            <p className="text-[11px] text-slate-400">
                              {aiDiagnosis.suggestedFix.explanation}
                            </p>
                          )}
                          <pre
                            dir="ltr"
                            className="bg-[#070A0F] border border-blue-500/30 rounded-lg p-3 text-[11px] font-mono text-emerald-200 max-h-56 overflow-auto text-left whitespace-pre-wrap"
                          >
                            {aiDiagnosis.suggestedFix.fixedContent}
                          </pre>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setAiDiagnosis(null)}
                          className="px-4 py-2 rounded-lg border border-[#283246] text-slate-300 hover:text-white text-xs cursor-pointer"
                        >
                          رفض الحل
                        </button>
                        {aiDiagnosis.suggestedFix.hasCodeFix && perms.canEditFiles && (
                          <>
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={() => void handleApplyAiFix(false)}
                              className="px-4 py-2 rounded-lg bg-blue-600/25 hover:bg-blue-600/35 border border-blue-500/40 text-blue-200 text-xs font-medium cursor-pointer"
                            >
                              تطبيق الكود فقط
                            </button>
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={() => void handleApplyAiFix(true)}
                              className="px-4 py-2 rounded-lg bg-[#16A34A] hover:bg-[#15803D] text-white text-xs font-medium cursor-pointer"
                            >
                              تطبيق الحل وإعادة التشغيل
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div
                dir="ltr"
                className="bg-[#070A0F] p-4 h-[400px] overflow-y-auto font-mono text-xs leading-6 space-y-1 text-left"
              >
                {visibleLogs.length === 0 ? (
                  <p className="text-slate-500 py-8 text-center">No logs recorded yet.</p>
                ) : (
                  visibleLogs.map((entry) => {
                    const timeStr = new Date(entry.timestampMs).toLocaleTimeString('en-GB', { hour12: false });
                    const color =
                      entry.level === 'error'
                        ? 'text-red-400'
                        : entry.level === 'warn'
                          ? 'text-amber-400'
                          : entry.level === 'cmd'
                            ? 'text-blue-400'
                            : entry.level === 'system'
                              ? 'text-emerald-400'
                              : 'text-slate-300';
                    return (
                      <div key={entry.id} className="flex items-start gap-2.5 break-all">
                        <span className="text-slate-600 shrink-0 tabular-nums">{timeStr}</span>
                        <span className={`uppercase min-w-[68px] whitespace-nowrap shrink-0 ${color}`}>[{entry.level}]</span>
                        <span className="text-slate-200">{entry.message}</span>
                      </div>
                    );
                  })
                )}
                <div ref={consoleEndRef} />
              </div>

              <form
                onSubmit={handleCommandSubmit}
                className="p-3 border-t border-[#1E2534] bg-[#0B0F17] flex items-center gap-2"
                dir="ltr"
              >
                <span className="text-blue-400 font-mono text-xs px-2">$</span>
                <input
                  type="text"
                  disabled={!perms.canSendCommands}
                  value={commandInput}
                  onChange={(e) => setCommandInput(e.target.value)}
                  placeholder={
                    perms.canSendCommands
                      ? 'help · status · ping · start · restart · stop · clear'
                      : 'Read-only console (no command permission)'
                  }
                  className="flex-1 bg-transparent text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none py-1.5 disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={!perms.canSendCommands}
                  className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-medium cursor-pointer"
                >
                  إرسال
                </button>
              </form>
            </div>
          </div>
        )}

        {/* ================= TAB: DATABASE (database.json KV Store) ================= */}
        {activeTab === 'database' && (
          <div className="bg-[#11151E] border border-[#1E2534] rounded-xl p-6 space-y-5">
            <div>
              <h2 className="text-base font-bold text-white mb-1">قاعدة بيانات البوت (database.json)</h2>
              <p className="text-xs text-slate-400">
                أضف وعدّل السجلات مباشرة، وسيتم حفظها في ملف <span className="font-mono text-slate-200">database.json</span> داخل مجلد البوت.
              </p>
            </div>

            <form onSubmit={handleSaveDbEntry} className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <input
                type="text"
                dir="ltr"
                value={dbKey}
                onChange={(e) => setDbKey(e.target.value)}
                placeholder="Key (e.g. welcomeChannel)"
                className="md:col-span-4 px-3.5 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white focus:outline-none focus:border-blue-500"
              />
              <input
                type="text"
                dir="ltr"
                value={dbValue}
                onChange={(e) => setDbValue(e.target.value)}
                placeholder='Value (text or JSON e.g. {"enabled":true})'
                className="md:col-span-6 px-3.5 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white focus:outline-none focus:border-blue-500"
              />
              <button
                type="submit"
                className="md:col-span-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
              >
                حفظ السجل
              </button>
            </form>

            {dbNotice && <p className="text-xs text-emerald-400">{dbNotice}</p>}

            <div className="border border-[#1E2534] rounded-lg overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-[#0B0E14] border-b border-[#1E2534] text-slate-400">
                  <tr>
                    <th className="text-right font-medium px-4 py-3">المفتاح</th>
                    <th className="text-right font-medium px-4 py-3">القيمة</th>
                    <th className="text-left font-medium px-4 py-3">حذف</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2534]">
                  {dbEntries.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="py-6 text-center text-slate-500">
                        لا توجد سجلات بعد في database.json.
                      </td>
                    </tr>
                  ) : (
                    dbEntries.map(([k, v]) => (
                      <tr key={k}>
                        <td className="px-4 py-2.5 font-mono text-amber-300" dir="ltr">{k}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-200 max-w-md truncate" dir="ltr">
                          {typeof v === 'string' ? v : JSON.stringify(v)}
                        </td>
                        <td className="px-4 py-2.5 text-left">
                          <button
                            type="button"
                            onClick={() => handleDeleteDbKey(k)}
                            aria-label={`حذف السجل ${k}`}
                            className="p-1 text-slate-500 hover:text-red-400 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ================= TAB: BACKUPS & ROLLBACK ================= */}
        {activeTab === 'backups' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="bg-[#11151E] border border-[#1E2534] rounded-xl p-6 space-y-4">
                <div className="flex items-center gap-2">
                  <Download className="w-5 h-5 text-blue-400" />
                  <h2 className="text-base font-bold text-white">تصدير نسخة احتياطية كاملة (ZIP)</h2>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  حمّل جميع ملفات اللوحة الحالية ({files.length} ملف) في أرشيف ZIP مضغوط على جهازك لحفظه أو نقله إلى أي خادم آخر.
                </p>
                <button
                  type="button"
                  onClick={handleExportZip}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>تحميل أرشيف ZIP الآن</span>
                </button>
              </div>

              <div className="bg-[#11151E] border border-[#1E2534] rounded-xl p-6 space-y-4">
                <div className="flex items-center gap-2">
                  <Archive className="w-5 h-5 text-purple-400" />
                  <h2 className="text-base font-bold text-white">استعادة من ملف ZIP</h2>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  ارفع ملف ZIP يحتوي على ملفات البوت ليتم استخراجها وحفظها داخل محرر الملفات تلقائياً (مع تجاهل مجلد node_modules).
                </p>
                <button
                  type="button"
                  onClick={() => zipInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#171D2A] hover:bg-[#1F283A] border border-[#283246] text-slate-100 text-xs font-medium cursor-pointer"
                >
                  <Upload className="w-4 h-4" />
                  <span>اختيار أرشيف ZIP للاستيراد</span>
                </button>
              </div>
            </div>

            <BotBackupsAndSyncPanel
              bot={bot}
              canEditFiles={perms.canEditFiles}
              canEditSettings={perms.canEditSettings}
              isOwnerOrAdmin={isBotOwnerOrAdmin}
              onFilesChanged={(nextFiles) => setFiles(nextFiles)}
              onBotUpdated={(updated) => onBotUpdated?.(updated)}
            />
          </div>
        )}

        {/* ================= TAB: PACKAGES (Node.js / Python) ================= */}
        {activeTab === 'packages' && (
          <div className="space-y-5">
            <div className="bg-[#11151E] border border-[#1E2534] rounded-xl p-6 space-y-4">
              <div>
                <h2 className="text-base font-bold text-white">
                  مدير {isPython ? 'حزم Python (requirements.txt)' : 'حزم Node.js (package.json)'}
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  أضف المكتبات التي يحتاجها بوتك ليتم تسجيلها مباشرة في ملف الاعتماديات.
                </p>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleAddPackage(pkgName, pkgVer);
                }}
                className="flex flex-wrap gap-3"
              >
                <input
                  type="text"
                  dir="ltr"
                  value={pkgName}
                  onChange={(e) => setPkgName(e.target.value)}
                  placeholder={isPython ? 'discord.py' : 'discord.js'}
                  className="flex-1 min-w-[180px] px-3.5 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white focus:outline-none focus:border-blue-500"
                />
                <input
                  type="text"
                  dir="ltr"
                  value={pkgVer}
                  onChange={(e) => setPkgVer(e.target.value)}
                  placeholder={isPython ? '>=2.4.0' : '^14.16.3'}
                  className="w-36 px-3.5 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white focus:outline-none focus:border-blue-500"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>تثبيت الحزمة</span>
                </button>
              </form>

              {pkgNotice && <p className="text-xs text-emerald-400">{pkgNotice}</p>}

              <div className="pt-2">
                <p className="text-xs text-slate-400 mb-2.5">حزم شائعة (تثبيت بنقرة):</p>
                <div className="flex flex-wrap gap-2">
                  {(isPython ? POPULAR_PYTHON_PACKAGES : POPULAR_NODE_PACKAGES).map((pkg) => (
                    <button
                      key={pkg.name}
                      type="button"
                      onClick={() => handleAddPackage(pkg.name, pkg.version)}
                      className="px-3 py-1.5 rounded-lg bg-[#0B0E14] border border-[#283246] hover:border-blue-500 text-xs font-mono text-slate-200 cursor-pointer"
                      dir="ltr"
                    >
                      + {pkg.name}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="bg-[#11151E] border border-[#1E2534] rounded-xl overflow-hidden">
              <div className="px-5 py-3 border-b border-[#1E2534] text-xs font-semibold text-white">
                الحزم المثبتة ({installedPackages.length})
              </div>
              <div className="divide-y divide-[#1E2534]">
                {installedPackages.length === 0 ? (
                  <p className="p-6 text-center text-xs text-slate-500">لا توجد حزم مضافة بعد.</p>
                ) : (
                  installedPackages.map((p) => (
                    <div key={p.name} className="px-5 py-3 flex items-center justify-between">
                      <div className="flex items-center gap-3 font-mono text-xs" dir="ltr">
                        <span className="text-white font-semibold">{p.name}</span>
                        <span className="text-slate-400">{p.version}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemovePackage(p.name)}
                        aria-label={`إزالة ${p.name}`}
                        className="p-1.5 text-slate-500 hover:text-red-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* ================= TAB: SECURITY & ENV VARS ================= */}
        {activeTab === 'security' && (
          <div className="bg-[#11151E] border border-[#1E2534] rounded-xl p-6 space-y-6">
            <div>
              <h2 className="text-base font-bold text-white mb-1">متغيرات البيئة والتوكنات السرية</h2>
              <p className="text-xs text-slate-400">
                أضف <span className="font-mono text-slate-200">DISCORD_TOKEN</span> وأي مفاتيح API أخرى بأمان.
              </p>
            </div>

            <form onSubmit={handleAddEnv} className="grid grid-cols-1 md:grid-cols-12 gap-3 pb-5 border-b border-[#1E2534]">
              <input
                type="text"
                dir="ltr"
                value={newEnvKey}
                onChange={(e) => setNewEnvKey(e.target.value.toUpperCase())}
                placeholder="DISCORD_TOKEN"
                className="md:col-span-3 px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white focus:outline-none focus:border-blue-500"
              />
              <input
                type={newEnvSecret ? 'password' : 'text'}
                dir="ltr"
                value={newEnvVal}
                onChange={(e) => setNewEnvVal(e.target.value)}
                placeholder="القيمة..."
                className="md:col-span-5 px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white focus:outline-none focus:border-blue-500"
              />
              <label className="md:col-span-2 flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newEnvSecret}
                  onChange={(e) => setNewEnvSecret(e.target.checked)}
                  className="accent-blue-600"
                />
                <span>متغير سري</span>
              </label>
              <button
                type="submit"
                className="md:col-span-2 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>حفظ</span>
              </button>
            </form>

            {envError && <p className="text-xs text-red-400">{envError}</p>}

            <div className="divide-y divide-[#1E2534]">
              {envVars.map((item) => {
                const isShown = !item.isSecret || Boolean(revealedEnvIds[item.id]);
                return (
                  <div key={item.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-xs font-semibold text-amber-300" dir="ltr">
                        {item.key}
                      </p>
                      <p className="font-mono text-xs text-slate-400 truncate mt-0.5" dir="ltr">
                        {item.value ? (isShown ? item.value : '••••••••••••••••••••••') : '(فارغ)'}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {item.isSecret && (
                        <button
                          type="button"
                          onClick={() =>
                            setRevealedEnvIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                          }
                          aria-label={isShown ? `إخفاء ${item.key}` : `إظهار ${item.key}`}
                          className="p-2 rounded-lg border border-[#283246] text-slate-300 hover:text-white cursor-pointer"
                        >
                          {isShown ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleCopy(item.id, item.value)}
                        aria-label={`نسخ ${item.key}`}
                        className="p-2 rounded-lg border border-[#283246] text-slate-300 hover:text-white cursor-pointer"
                      >
                        {copiedId === item.id ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await deleteBotEnvApi(bot.id, item.id);
                          setEnvVars(res.envVars);
                        }}
                        aria-label={`حذف ${item.key}`}
                        className="p-2 rounded-lg border border-[#283246] text-slate-400 hover:text-red-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ================= TAB: SETTINGS & TEAM ================= */}
        {activeTab === 'settings' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <form
              onSubmit={handleSaveSettings}
              className="lg:col-span-8 bg-[#11151E] border border-[#1E2534] rounded-xl p-6 space-y-4"
            >
              <h2 className="text-base font-bold text-white">إعدادات اللوحة والتشغيل</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="s-name" className="block text-xs text-slate-300 mb-1.5">اسم اللوحة</label>
                  <input
                    id="s-name"
                    type="text"
                    value={sName}
                    onChange={(e) => setSName(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A0F] border border-[#283246] text-sm text-white focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label htmlFor="s-runtime" className="block text-xs text-slate-300 mb-1.5">بيئة التشغيل</label>
                  <select
                    id="s-runtime"
                    value={sRuntime}
                    onChange={(e) => setSRuntime(e.target.value as BotRuntime)}
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A0F] border border-[#283246] text-sm text-white"
                  >
                    {(Object.keys(RUNTIME_LABELS) as BotRuntime[]).map((rt) => (
                      <option key={rt} value={rt}>{RUNTIME_LABELS[rt]}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="s-desc" className="block text-xs text-slate-300 mb-1.5">الوصف</label>
                <input
                  id="s-desc"
                  type="text"
                  value={sDesc}
                  onChange={(e) => setSDesc(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A0F] border border-[#283246] text-sm text-white focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="s-client" className="block text-xs text-slate-300 mb-1.5">Discord Client ID</label>
                  <input
                    id="s-client"
                    type="text"
                    dir="ltr"
                    value={sClientId}
                    onChange={(e) => setSClientId(e.target.value.replace(/[^\d]/g, ''))}
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A0F] border border-[#283246] text-sm font-mono text-white"
                  />
                </div>
                <div>
                  <label htmlFor="s-cmd" className="block text-xs text-slate-300 mb-1.5">أمر التشغيل</label>
                  <input
                    id="s-cmd"
                    type="text"
                    dir="ltr"
                    value={sStartCmd}
                    onChange={(e) => setSStartCmd(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A0F] border border-[#283246] text-sm font-mono text-white"
                  />
                </div>
              </div>
              <label className="flex items-center gap-2.5 text-sm text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sAutoRestart}
                  onChange={(e) => setSAutoRestart(e.target.checked)}
                  className="w-4 h-4 accent-blue-600"
                />
                <span>إعادة التشغيل التلقائي عند توقف العملية</span>
              </label>
              {settingsMsg && (
                <p className={`text-xs ${settingsMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>
                  {settingsMsg.text}
                </p>
              )}
              <button
                type="submit"
                disabled={!perms.canEditSettings}
                className="px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-medium cursor-pointer"
              >
                حفظ الإعدادات
              </button>
            </form>

            <div className="lg:col-span-4 space-y-5">
              <div className="bg-[#11151E] border border-[#1E2534] rounded-xl p-5 space-y-3">
                <h3 className="text-sm font-semibold text-white">رابط دعوة البوت</h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  أضف Client ID لإنتاج رابط دعوة مباشر لإدخال البوت إلى سيرفرك.
                </p>
                {inviteUrl ? (
                  <a
                    href={inviteUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#171D2A] border border-[#283246] text-xs text-white hover:bg-[#1F283A]"
                  >
                    <span>فتح رابط الدعوة</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                ) : (
                  <p className="text-xs text-slate-500">أدخل Client ID صحيح (15–22 رقماً).</p>
                )}
              </div>

              {isBotOwnerOrAdmin && (
                <>
                  <div className="bg-[#11151E] border border-amber-500/30 rounded-xl p-5 space-y-3">
                    <div className="flex items-center gap-2 text-amber-300">
                      <ArrowLeftRight className="w-4 h-4 shrink-0" />
                      <h3 className="text-sm font-semibold">نقل ملكية البوت</h3>
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      أدخل آيدي ديسكورد المستلم لنقل البوت إليه فوراً. سيختفي البوت من حسابك مباشرة بمجرد التأكيد.
                    </p>
                    <input
                      type="text"
                      dir="ltr"
                      value={transferId}
                      onChange={(e) => {
                        setTransferId(e.target.value.replace(/[^\d]/g, '').slice(0, 20));
                        setConfirmTransfer(false);
                        setTransferErr(null);
                      }}
                      placeholder="Discord ID المستلم (مثال: 985585138463289344)"
                      className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white focus:outline-none focus:border-amber-500"
                    />
                    {transferErr && <p className="text-xs text-red-400">{transferErr}</p>}
                    {!confirmTransfer ? (
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => {
                          const clean = transferId.trim();
                          if (!isValidDiscordSnowflake(clean)) {
                            setTransferErr('آيدي ديسكورد غير صحيح (يجب أن يكون 17-20 رقماً).');
                            return;
                          }
                          setTransferErr(null);
                          setConfirmTransfer(true);
                        }}
                        className="w-full px-4 py-2 rounded-lg border border-amber-500/40 text-amber-300 hover:bg-amber-500/15 text-xs font-medium cursor-pointer"
                      >
                        نقل الملكية
                      </button>
                    ) : (
                      <div className="space-y-2">
                        <p className="text-[11px] text-amber-200/90">
                          هل أنت متأكد من نقل "{bot.name}" إلى <span className="font-mono" dir="ltr">{transferId.trim()}</span>؟
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={async () => {
                              setBusyAction(true);
                              setTransferErr(null);
                              try {
                                const clean = transferId.trim();
                                await transferBotOwnershipApi(bot.id, clean);
                                if (onTransferred) {
                                  onTransferred(bot.name, clean);
                                } else {
                                  onDeleted();
                                }
                              } catch (err) {
                                setTransferErr(err instanceof Error ? err.message : 'تعذر نقل الملكية.');
                                setConfirmTransfer(false);
                              } finally {
                                setBusyAction(false);
                              }
                            }}
                            className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium cursor-pointer"
                          >
                            تأكيد النقل فوراً
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmTransfer(false)}
                            className="px-4 py-2 rounded-lg border border-[#283246] text-slate-300 text-xs cursor-pointer"
                          >
                            إلغاء
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="bg-[#11151E] border border-red-500/25 rounded-xl p-5 space-y-3">
                    <h3 className="text-sm font-semibold text-red-400">حذف اللوحة</h3>
                    <p className="text-xs text-slate-400">إزالة لوحة البوت وملفاتها نهائياً من حسابك.</p>
                    {!confirmDelete ? (
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(true)}
                        className="px-4 py-2 rounded-lg border border-red-500/40 text-red-300 hover:bg-red-500/15 text-xs font-medium cursor-pointer"
                      >
                        حذف لوحة البوت
                      </button>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={async () => {
                            setBusyAction(true);
                            await deleteBotApi(bot.id);
                            onDeleted();
                          }}
                          className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-medium cursor-pointer"
                        >
                          تأكيد الحذف
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDelete(false)}
                          className="px-4 py-2 rounded-lg border border-[#283246] text-slate-300 text-xs cursor-pointer"
                        >
                          إلغاء
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            <div className="lg:col-span-12">
              <BotTeamPanel
                botId={bot.id}
                isBotOwnerOrAdmin={isBotOwnerOrAdmin}
                collaborators={collaborators}
                onCollaboratorsChange={setCollaborators}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
