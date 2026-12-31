import { useEffect, useState } from 'react';
import {
  ArchiveRestore,
  Clock,
  Copy,
  GitBranch,
  Link2,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AutoRestartSchedule,
  BotBackupDoc,
  BotCollaboratorPermissions,
  BotFileDoc,
  BotMetricPoint,
  CollaboratorInviteDoc,
  DiscordBotDoc,
} from '../types/hosting';
import {
  aiGenerateCommandApi,
  createBotBackupApi,
  createCollabInviteApi,
  deleteCollabInviteApi,
  fetchBotBackupsApi,
  fetchBotMetricsApi,
  fetchCollabInvitesApi,
  pullBotGithubApi,
  restoreBotBackupApi,
  saveBotFileApi,
  updateBotScheduleApi,
} from '../services/apiClient';

export function BotMetricsSparkline({ botId }: { botId: string }) {
  const [points, setPoints] = useState<BotMetricPoint[]>([]);
  const [currentRam, setCurrentRam] = useState(0);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await fetchBotMetricsApi(botId);
        if (!active) return;
        setPoints(res.points);
        setCurrentRam(res.currentRamMb);
      } catch {
        // ignore
      }
    };
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [botId]);

  const maxRam = Math.max(10, ...points.map((p) => p.ramMb));
  const poly =
    points.length > 1
      ? points
          .map((p, idx) => {
            const x = (idx / (points.length - 1)) * 220;
            const y = 44 - (p.ramMb / maxRam) * 38;
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(' ')
      : `0,44 220,44`;

  return (
    <div className="bg-[#0B0F17] border border-[#1E2534] rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
      <div>
        <p className="text-[11px] text-slate-400">استهلاك الذاكرة الفعلي (RAM)</p>
        <p className="text-lg font-bold text-blue-400 font-mono mt-0.5">{currentRam.toFixed(1)} MB</p>
      </div>
      <svg viewBox="0 0 220 48" className="w-56 h-12 overflow-visible">
        <polyline fill="none" stroke="#3B82F6" strokeWidth="2" points={poly} />
      </svg>
    </div>
  );
}

export function BotBackupsAndSyncPanel({
  bot,
  canEditFiles,
  canEditSettings,
  isOwnerOrAdmin,
  onFilesChanged,
  onBotUpdated,
}: {
  bot: DiscordBotDoc;
  canEditFiles: boolean;
  canEditSettings: boolean;
  isOwnerOrAdmin: boolean;
  onFilesChanged: (files: BotFileDoc[]) => void;
  onBotUpdated: (bot: DiscordBotDoc) => void;
}) {
  const [backups, setBackups] = useState<BotBackupDoc[]>([]);
  const [schedule, setSchedule] = useState<AutoRestartSchedule>(bot.autoRestartSchedule || 'off');
  const [repoUrl, setRepoUrl] = useState(bot.githubRepoUrl || '');
  const [branch, setBranch] = useState(bot.githubBranch || 'main');
  const [invites, setInvites] = useState<CollaboratorInviteDoc[]>([]);
  const [inviteLabel, setInviteLabel] = useState('');
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
  const [cmdPrompt, setCmdPrompt] = useState('');
  const [generatedCmd, setGeneratedCmd] = useState<{ filePath: string; explanationAr: string; code: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    void fetchBotBackupsApi(bot.id).then((r) => setBackups(r.backups)).catch(() => {});
    if (isOwnerOrAdmin) {
      void fetchCollabInvitesApi(bot.id).then((r) => setInvites(r.invites)).catch(() => {});
    }
  }, [bot.id, isOwnerOrAdmin]);

  const defaultInvitePerms: BotCollaboratorPermissions = {
    canViewConsole: true,
    canSendCommands: true,
    canStart: true,
    canStop: false,
    canRestart: true,
    canEditFiles: true,
    canDeleteFiles: false,
    canManagePackages: true,
    canManageDatabase: false,
    canManageEnv: false,
    canEditSettings: false,
  };

  return (
    <div className="space-y-4">
      {notice && (
        <div className="p-3 rounded-lg bg-blue-500/10 border border-blue-500/25 text-xs text-blue-200">{notice}</div>
      )}

      {/* #9 Backups & Restore */}
      <div className="bg-[#0E131D] border border-[#1E2534] rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <ArchiveRestore className="w-4 h-4 text-emerald-400" />
            <span>النسخ الاحتياطية اليومية والاستعادة</span>
          </div>
          {canEditFiles && (
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await createBotBackupApi(bot.id);
                  setBackups(res.backups);
                  setNotice('تم إنشاء نسخة احتياطية جديدة بنجاح.');
                } catch (err) {
                  setNotice(err instanceof Error ? err.message : 'تعذر إنشاء النسخة.');
                } finally {
                  setBusy(false);
                }
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>نسخة الآن</span>
            </button>
          )}
        </div>
        {backups.length === 0 ? (
          <p className="text-xs text-slate-500">لا توجد نسخ احتياطية بعد (تُؤخذ نسخة تلقائية يومياً).</p>
        ) : (
          <div className="divide-y divide-[#1E2534] border border-[#1E2534] rounded-lg">
            {backups.map((b) => (
              <div key={b.id} className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <p className="text-slate-200 font-medium">{b.label}</p>
                  <p className="text-[11px] text-slate-500">
                    {b.fileCount} ملف · {(b.totalBytes / 1024).toFixed(1)} KB · {new Date(b.createdAtMs).toLocaleString('ar-SA')}
                  </p>
                </div>
                {canEditFiles && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        const res = await restoreBotBackupApi(bot.id, b.id);
                        onFilesChanged(res.files);
                        setNotice(`تمت استعادة ${res.files.length} ملف بنجاح.`);
                      } catch (err) {
                        setNotice(err instanceof Error ? err.message : 'تعذرت الاستعادة.');
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="px-2.5 py-1 rounded border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/15 cursor-pointer"
                  >
                    استعادة
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* #10 Scheduled Auto-Restart & #13 GitHub Sync */}
      {canEditSettings && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="bg-[#0E131D] border border-[#1E2534] rounded-xl p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Clock className="w-4 h-4 text-amber-400" />
              <span>جدولة إعادة التشغيل التلقائي</span>
            </div>
            <select
              value={schedule}
              onChange={(e) => setSchedule(e.target.value as AutoRestartSchedule)}
              className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#242E42] text-xs text-white"
            >
              <option value="off">متوقف</option>
              <option value="daily_4am">يومياً الساعة 4:00 فجراً (الرياض)</option>
              <option value="every_12h">كل 12 ساعة</option>
              <option value="every_6h">كل 6 ساعات</option>
            </select>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await updateBotScheduleApi(bot.id, { autoRestartSchedule: schedule });
                  onBotUpdated(res.bot);
                  setNotice('تم حفظ جدولة إعادة التشغيل.');
                } catch (err) {
                  setNotice(err instanceof Error ? err.message : 'تعذر الحفظ.');
                } finally {
                  setBusy(false);
                }
              }}
              className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white cursor-pointer"
            >
              حفظ الجدولة
            </button>
          </div>

          <div className="bg-[#0E131D] border border-[#1E2534] rounded-xl p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <GitBranch className="w-4 h-4 text-sky-400" />
              <span>ربط مستودع GitHub وسحب التحديثات</span>
            </div>
            <input
              type="url"
              dir="ltr"
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              placeholder="https://github.com/user/repo"
              className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#242E42] text-xs font-mono text-white"
            />
            <div className="flex gap-2">
              <input
                type="text"
                dir="ltr"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                placeholder="main"
                className="w-28 px-3 py-1.5 rounded-lg bg-[#070A0F] border border-[#242E42] text-xs font-mono text-white"
              />
              <button
                type="button"
                disabled={busy || !repoUrl.trim()}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const res = await pullBotGithubApi(bot.id, repoUrl.trim(), branch.trim() || 'main');
                    onFilesChanged(res.files);
                    onBotUpdated(res.bot);
                    setNotice(`تم سحب ${res.fileCount} ملف من GitHub وحفظ نسخة احتياطية قبل التحديث.`);
                  } catch (err) {
                    setNotice(err instanceof Error ? err.message : 'تعذر السحب من GitHub.');
                  } finally {
                    setBusy(false);
                  }
                }}
                className="flex-1 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-medium text-white cursor-pointer disabled:opacity-50"
              >
                سحب التحديثات
              </button>
            </div>
          </div>
        </div>
      )}

      {/* #25 AI Command Generator */}
      {canEditFiles && (
        <div className="bg-[#0E131D] border border-[#1E2534] rounded-xl p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Sparkles className="w-4 h-4 text-violet-400" />
            <span>توليد أمر ديسكورد جديد بالذكاء الاصطناعي</span>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={cmdPrompt}
              onChange={(e) => setCmdPrompt(e.target.value)}
              placeholder="مثال: أمر ترحيب بالصور أو أمر تذاكر دعم فني..."
              className="flex-1 px-3 py-2 rounded-lg bg-[#070A0F] border border-[#242E42] text-xs text-white"
            />
            <button
              type="button"
              disabled={busy || cmdPrompt.trim().length < 4}
              onClick={async () => {
                setBusy(true);
                setGeneratedCmd(null);
                try {
                  const res = await aiGenerateCommandApi(bot.id, cmdPrompt.trim());
                  setGeneratedCmd(res);
                } catch (err) {
                  setNotice(err instanceof Error ? err.message : 'تعذر توليد الأمر.');
                } finally {
                  setBusy(false);
                }
              }}
              className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
            >
              توليد
            </button>
          </div>
          {generatedCmd && (
            <div className="p-3 rounded-lg bg-[#070A0F] border border-[#242E42] space-y-2">
              <p className="text-xs text-violet-300">{generatedCmd.explanationAr}</p>
              <p className="text-[11px] font-mono text-slate-400" dir="ltr">{generatedCmd.filePath}</p>
              <pre className="text-[11px] font-mono text-slate-200 max-h-48 overflow-auto p-2 bg-[#0C1018] rounded" dir="ltr">
                {generatedCmd.code}
              </pre>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const lang = generatedCmd.filePath.endsWith('.py')
                      ? 'python'
                      : generatedCmd.filePath.endsWith('.ts')
                        ? 'typescript'
                        : 'javascript';
                    const res = await saveBotFileApi(bot.id, {
                      id: generatedCmd.filePath.replace(/[^a-zA-Z0-9_-]/g, '_'),
                      path: generatedCmd.filePath,
                      content: generatedCmd.code,
                      language: lang,
                    });
                    onFilesChanged(res.files);
                    setGeneratedCmd(null);
                    setCmdPrompt('');
                    setNotice(`تم حفظ الأمر الجديد في ${generatedCmd.filePath}.`);
                  } catch (err) {
                    setNotice(err instanceof Error ? err.message : 'تعذر حفظ الملف.');
                  } finally {
                    setBusy(false);
                  }
                }}
                className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
              >
                إضافة الأمر إلى ملفات البوت
              </button>
            </div>
          )}
        </div>
      )}

      {/* #18 Expiring Developer Invite Link */}
      {isOwnerOrAdmin && (
        <div className="bg-[#0E131D] border border-[#1E2534] rounded-xl p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Link2 className="w-4 h-4 text-blue-400" />
            <span>دعوة مطور برابط مؤقت (24 ساعة، استخدام واحد)</span>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={inviteLabel}
              onChange={(e) => setInviteLabel(e.target.value)}
              placeholder="وصف الدور (مثال: مطور أوامر)"
              className="flex-1 px-3 py-2 rounded-lg bg-[#070A0F] border border-[#242E42] text-xs text-white"
            />
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await createCollabInviteApi(bot.id, {
                    label: inviteLabel.trim() || 'مطور مدعو',
                    expiresHours: 24,
                    permissions: defaultInvitePerms,
                  });
                  setInvites((prev) => [res.invite, ...prev]);
                  setGeneratedUrl(res.inviteUrl);
                  setInviteLabel('');
                } catch (err) {
                  setNotice(err instanceof Error ? err.message : 'تعذر إنشاء الرابط.');
                } finally {
                  setBusy(false);
                }
              }}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white cursor-pointer"
            >
              إنشاء رابط
            </button>
          </div>
          {generatedUrl && (
            <div className="p-2.5 rounded-lg bg-[#070A0F] border border-blue-500/35 flex items-center justify-between gap-2 text-xs">
              <span className="font-mono text-blue-300 truncate" dir="ltr">{generatedUrl}</span>
              <button
                type="button"
                onClick={() => void navigator.clipboard?.writeText(generatedUrl)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 text-white shrink-0 cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                <span>نسخ</span>
              </button>
            </div>
          )}
          {invites.length > 0 && (
            <div className="space-y-1.5">
              {invites.map((inv) => (
                <div key={inv.token} className="px-3 py-2 rounded-lg bg-[#090C12] border border-[#1E2534] flex items-center justify-between text-xs">
                  <span className="text-slate-300">{inv.label}</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await deleteCollabInviteApi(bot.id, inv.token);
                      setInvites((prev) => prev.filter((i) => i.token !== inv.token));
                    }}
                    className="text-red-400 hover:text-red-300 cursor-pointer"
                    aria-label="حذف الدعوة"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
