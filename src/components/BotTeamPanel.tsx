import { useState, type FormEvent } from 'react';
import { Trash2, UserPlus, Users, ShieldCheck } from 'lucide-react';
import type { BotCollaboratorDoc, BotCollaboratorPermissions } from '../types/hosting';
import { isValidDiscordSnowflake } from '../utils/accessControl';
import {
  addBotCollaboratorApi,
  removeBotCollaboratorApi,
  updateBotCollaboratorApi,
} from '../services/apiClient';

interface PermDef {
  key: keyof BotCollaboratorPermissions;
  label: string;
  desc: string;
}

export const BOT_PERMISSION_DEFS: PermDef[] = [
  { key: 'canViewConsole', label: 'عرض الكونسول والسجلات', desc: 'مشاهدة سجل التشغيل والأخطاء' },
  { key: 'canSendCommands', label: 'إرسال أوامر ومسح السجل', desc: 'كتابة أوامر في الكونسول ومسح السجلات' },
  { key: 'canStart', label: 'تشغيل البوت', desc: 'الضغط على زر تشغيل' },
  { key: 'canStop', label: 'إيقاف البوت', desc: 'الضغط على زر إيقاف' },
  { key: 'canRestart', label: 'إعادة تشغيل البوت', desc: 'إعادة تشغيل العملية في أي وقت' },
  { key: 'canEditFiles', label: 'تعديل الأكواد والملفات', desc: 'إنشاء وتعديل ورفع وحفظ الملفات' },
  { key: 'canDeleteFiles', label: 'حذف الملفات', desc: 'حذف أي ملف من مشروع البوت' },
  { key: 'canManagePackages', label: 'إدارة وتثبيت الحزم', desc: 'تعديل package.json و requirements.txt' },
  { key: 'canManageDatabase', label: 'تعديل قاعدة البيانات', desc: 'إضافة وحذف سجلات database.json' },
  { key: 'canManageEnv', label: 'عرض وتعديل التوكن (.env)', desc: 'الوصول إلى DISCORD_TOKEN والمفاتيح السرية' },
  { key: 'canEditSettings', label: 'تعديل إعدادات اللوحة', desc: 'تغيير الاسم والوصف وأمر التشغيل' },
];

const DEFAULT_DEV_PERMS: BotCollaboratorPermissions = {
  canViewConsole: true,
  canSendCommands: true,
  canStart: true,
  canStop: false,
  canRestart: true,
  canEditFiles: true,
  canDeleteFiles: false,
  canManagePackages: true,
  canManageDatabase: true,
  canManageEnv: false,
  canEditSettings: false,
};

const PRESETS: Record<'coder' | 'operator' | 'viewer', { label: string; perms: BotCollaboratorPermissions }> = {
  coder: {
    label: 'مبرمج كامل (بدون التوكن)',
    perms: {
      canViewConsole: true,
      canSendCommands: true,
      canStart: true,
      canStop: true,
      canRestart: true,
      canEditFiles: true,
      canDeleteFiles: true,
      canManagePackages: true,
      canManageDatabase: true,
      canManageEnv: false,
      canEditSettings: false,
    },
  },
  operator: {
    label: 'مشرف تشغيل فقط',
    perms: {
      canViewConsole: true,
      canSendCommands: true,
      canStart: true,
      canStop: true,
      canRestart: true,
      canEditFiles: false,
      canDeleteFiles: false,
      canManagePackages: false,
      canManageDatabase: false,
      canManageEnv: false,
      canEditSettings: false,
    },
  },
  viewer: {
    label: 'مراقبة وقراءة فقط',
    perms: {
      canViewConsole: true,
      canSendCommands: false,
      canStart: false,
      canStop: false,
      canRestart: false,
      canEditFiles: false,
      canDeleteFiles: false,
      canManagePackages: false,
      canManageDatabase: false,
      canManageEnv: false,
      canEditSettings: false,
    },
  },
};

interface BotTeamPanelProps {
  botId: string;
  isBotOwnerOrAdmin: boolean;
  collaborators: BotCollaboratorDoc[];
  onCollaboratorsChange: (list: BotCollaboratorDoc[]) => void;
}

export function BotTeamPanel({
  botId,
  isBotOwnerOrAdmin,
  collaborators,
  onCollaboratorsChange,
}: BotTeamPanelProps) {
  const [devId, setDevId] = useState('');
  const [devLabel, setDevLabel] = useState('');
  const [newPerms, setNewPerms] = useState<BotCollaboratorPermissions>({ ...DEFAULT_DEV_PERMS });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  if (!isBotOwnerOrAdmin) {
    return (
      <div className="bg-[#11151E] border border-[#1E2534] rounded-xl p-6 space-y-2">
        <div className="flex items-center gap-2 text-blue-400">
          <ShieldCheck className="w-4 h-4" />
          <h3 className="text-sm font-bold text-white">عضوية مطور في هذا البوت</h3>
        </div>
        <p className="text-xs text-slate-400 leading-relaxed">
          أنت مضاف كمطور على هذه اللوحة. فقط مالك البوت أو إدارة المنصة يمكنهم تعديل أعضاء الفريق أو تغيير الصلاحيات.
        </p>
      </div>
    );
  }

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    const clean = devId.trim();
    if (!isValidDiscordSnowflake(clean)) {
      setNotice({ type: 'err', text: 'يرجى إدخال Discord ID صحيح (17 إلى 20 رقماً).' });
      return;
    }
    setBusy(true);
    try {
      const res = await addBotCollaboratorApi(botId, {
        discordId: clean,
        label: devLabel.trim() || 'مطور البوت',
        permissions: newPerms,
      });
      onCollaboratorsChange(res.collaborators);
      setDevId('');
      setDevLabel('');
      setNotice({ type: 'ok', text: `تمت إضافة المطور (${clean}) وحفظ صلاحياته المخصصة.` });
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : 'تعذر إضافة المطور.' });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleExisting = async (
    collab: BotCollaboratorDoc,
    key: keyof BotCollaboratorPermissions,
  ) => {
    setBusy(true);
    setNotice(null);
    const updatedPerms: BotCollaboratorPermissions = {
      ...collab.permissions,
      [key]: !collab.permissions[key],
    };
    try {
      const res = await updateBotCollaboratorApi(botId, collab.discordId, {
        permissions: updatedPerms,
      });
      onCollaboratorsChange(res.collaborators);
      setNotice({ type: 'ok', text: `تم تحديث صلاحيات ${collab.globalName || collab.discordId} فوراً.` });
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : 'تعذر تحديث الصلاحيات.' });
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (discordId: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await removeBotCollaboratorApi(botId, discordId);
      onCollaboratorsChange(res.collaborators);
      setNotice({ type: 'ok', text: `تمت إزالة المطور ${discordId} من فريق البوت.` });
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : 'تعذر إزالة المطور.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-[#11151E] border border-[#1E2534] rounded-xl p-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Users className="w-4 h-4 text-blue-400" />
            <span>فريق المطورين والصلاحيات</span>
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            أضف أي مطور عبر آيدي ديسكورد وتحكم حرفياً بكل صلاحية (تعديل الأكواد، الإيقاف، التشغيل، إعادة التشغيل، التوكن، وغيرها).
          </p>
        </div>
        <span className="text-xs font-mono text-slate-500">{collaborators.length} مطور</span>
      </div>

      {/* Add developer form */}
      <form onSubmit={handleAdd} className="space-y-4 bg-[#0B0F17] border border-[#1E2534] rounded-xl p-4">
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          <div className="sm:col-span-6">
            <label className="block text-xs text-slate-300 mb-1.5">Discord ID المطور</label>
            <input
              type="text"
              dir="ltr"
              value={devId}
              onChange={(e) => setDevId(e.target.value.replace(/[^\d]/g, '').slice(0, 20))}
              placeholder="مثال: 985585138463289344"
              className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white focus:outline-none focus:border-blue-500"
            />
          </div>
          <div className="sm:col-span-6">
            <label className="block text-xs text-slate-300 mb-1.5">اللقب أو الملاحظة (اختياري)</label>
            <input
              type="text"
              value={devLabel}
              onChange={(e) => setDevLabel(e.target.value)}
              placeholder="مثال: مطور أوامر الحماية"
              className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs text-white focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>

        {/* Quick presets */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] text-slate-500">تعبئة سريعة:</span>
          {(['coder', 'operator', 'viewer'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setNewPerms({ ...PRESETS[k].perms })}
              className="px-2.5 py-1 rounded bg-[#141B29] hover:bg-[#1B2436] border border-[#283246] text-[11px] text-slate-300 cursor-pointer"
            >
              {PRESETS[k].label}
            </button>
          ))}
        </div>

        {/* All 11 granular permission checkboxes */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {BOT_PERMISSION_DEFS.map((p) => (
            <label
              key={p.key}
              className={`flex items-start gap-2.5 p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                newPerms[p.key]
                  ? 'bg-blue-600/10 border-blue-500/40 text-white'
                  : 'bg-[#070A0F] border-[#1E2534] text-slate-400 hover:border-[#2B3750]'
              }`}
            >
              <input
                type="checkbox"
                checked={newPerms[p.key]}
                onChange={(e) =>
                  setNewPerms((prev) => ({ ...prev, [p.key]: e.target.checked }))
                }
                className="mt-0.5 accent-blue-600 shrink-0"
              />
              <span className="min-w-0">
                <span className="block font-medium">{p.label}</span>
                <span className="block text-[10px] text-slate-500 mt-0.5">{p.desc}</span>
              </span>
            </label>
          ))}
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>إضافة المطور وحفظ الصلاحيات</span>
          </button>
        </div>
      </form>

      {notice && (
        <p className={`text-xs ${notice.type === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>
          {notice.text}
        </p>
      )}

      {/* Existing collaborators list with live permission toggles */}
      <div className="space-y-3">
        {collaborators.length === 0 ? (
          <p className="text-xs text-slate-500 py-4 text-center border border-dashed border-[#1E2534] rounded-lg">
            لم يتم إضافة أي مطورين لهذا البوت بعد.
          </p>
        ) : (
          collaborators.map((c) => (
            <div
              key={c.discordId}
              className="bg-[#0B0F17] border border-[#1E2534] rounded-xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src={c.avatarUrl || 'https://cdn.discordapp.com/embed/avatars/0.png'}
                    alt={c.globalName || c.discordId}
                    className="w-9 h-9 rounded-full border border-[#283246] object-cover shrink-0"
                    referrerPolicy="no-referrer"
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-white truncate">
                      {c.globalName || c.label || `مطور (${c.discordId})`}
                      <span className="text-xs font-normal text-blue-400 mr-2">{c.label}</span>
                    </p>
                    <p className="text-[11px] font-mono text-slate-400 truncate" dir="ltr">
                      {c.username ? `@${c.username} · ` : ''}
                      {c.discordId}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleRemove(c.discordId)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-500/35 text-red-400 hover:bg-red-500/15 text-xs cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>إزالة</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-2 border-t border-[#1E2534]">
                {BOT_PERMISSION_DEFS.map((p) => {
                  const enabled = Boolean(c.permissions[p.key]);
                  return (
                    <label
                      key={p.key}
                      className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-[11px] cursor-pointer transition-colors ${
                        enabled
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                          : 'bg-[#070A0F] border-[#1E2534] text-slate-500'
                      }`}
                    >
                      <span className="truncate">{p.label}</span>
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={enabled}
                        onChange={() => void handleToggleExisting(c, p.key)}
                        className="accent-emerald-500 shrink-0"
                      />
                    </label>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
