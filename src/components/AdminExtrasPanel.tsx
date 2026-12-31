import { useEffect, useState } from 'react';
import { BarChart3, DatabaseBackup, Download, History, LifeBuoy, Send } from 'lucide-react';
import type { AdminAuditLogDoc, AdminRevenueReport, DbBackupFileInfo, SupportTicketDoc } from '../types/hosting';
import {
  adminCreateDbBackupApi,
  adminFetchAuditLogsApi,
  adminFetchDbBackupsApi,
  adminFetchRevenueApi,
  adminFetchTicketsApi,
  adminUpdateTicketStatusApi,
  replyTicketApi,
} from '../services/apiClient';

export function AdminExtrasPanel({ liveSyncTick = 0 }: { liveSyncTick?: number }) {
  const [revenue, setRevenue] = useState<AdminRevenueReport | null>(null);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogDoc[]>([]);
  const [dbBackups, setDbBackups] = useState<DbBackupFileInfo[]>([]);
  const [tickets, setTickets] = useState<SupportTicketDoc[]>([]);
  const [replyByTicket, setReplyByTicket] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAll = async () => {
    try {
      const [rev, aud, bks, tks] = await Promise.all([
        adminFetchRevenueApi(),
        adminFetchAuditLogsApi(),
        adminFetchDbBackupsApi(),
        adminFetchTicketsApi(),
      ]);
      setRevenue(rev.report);
      setAuditLogs(aud.logs);
      setDbBackups(bks.backups);
      setTickets(tks.tickets);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadAll();
  }, [liveSyncTick]);

  const maxDayRev = Math.max(1, ...(revenue?.dailySeries.map((d) => d.revenueSar) || [1]));

  return (
    <div className="space-y-6">
      {notice && (
        <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-300">{notice}</div>
      )}

      {/* #8 Revenue & Sales Report */}
      {revenue && (
        <section className="bg-[#11151E] border border-[#1E2534] rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <BarChart3 className="w-4 h-4 text-emerald-400" />
            <span>تقارير الأرباح والمبيعات (ريال سعودي)</span>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
            <div className="p-3.5 rounded-xl bg-[#090C12] border border-[#1E2534]">
              <p className="text-slate-400">اليوم</p>
              <p className="text-lg font-bold text-emerald-400 font-mono mt-1">{revenue.todaySar.toFixed(2)} ر.س</p>
            </div>
            <div className="p-3.5 rounded-xl bg-[#090C12] border border-[#1E2534]">
              <p className="text-slate-400">هذا الشهر</p>
              <p className="text-lg font-bold text-blue-400 font-mono mt-1">{revenue.monthSar.toFixed(2)} ر.س</p>
            </div>
            <div className="p-3.5 rounded-xl bg-[#090C12] border border-[#1E2534]">
              <p className="text-slate-400">الإجمالي</p>
              <p className="text-lg font-bold text-white font-mono mt-1">{revenue.totalSar.toFixed(2)} ر.س</p>
            </div>
            <div className="p-3.5 rounded-xl bg-[#090C12] border border-[#1E2534]">
              <p className="text-slate-400">الطلبات / التجديدات</p>
              <p className="text-lg font-bold text-white font-mono mt-1" dir="ltr">
                {revenue.paidCount} / {revenue.renewCount}
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-[#090C12] border border-[#1E2534]">
              <p className="text-slate-400">الأكثر مبيعاً</p>
              <p className="text-sm font-bold text-amber-300 mt-1.5">{revenue.topPlanNameAr}</p>
            </div>
          </div>
          <div className="flex items-end gap-1.5 h-20 pt-2">
            {revenue.dailySeries.map((d) => {
              const h = Math.max(4, Math.round((d.revenueSar / maxDayRev) * 100));
              return (
                <div key={d.date} className="flex-1 flex flex-col items-center gap-1" title={`${d.date}: ${d.revenueSar} ر.س`}>
                  <div className="w-full bg-blue-600/70 hover:bg-blue-500 rounded-t" style={{ height: `${h}%` }} />
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* #19 Admin Tickets */}
      <section className="bg-[#11151E] border border-[#1E2534] rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <LifeBuoy className="w-4 h-4 text-blue-400" />
          <span>تذاكر الدعم الفني ({tickets.length})</span>
        </div>
        {tickets.length === 0 ? (
          <p className="text-xs text-slate-500">لا توجد تذاكر دعم حالياً.</p>
        ) : (
          <div className="space-y-3 max-h-96 overflow-y-auto">
            {tickets.map((t) => (
              <div key={t.id} className="p-3.5 rounded-xl bg-[#090C12] border border-[#1E2534] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-white">
                    <span className="font-mono text-blue-400">{t.ticketNumber}</span> · {t.subject} ({t.userDisplayName})
                  </span>
                  <div className="flex items-center gap-2">
                    <span className={t.status === 'closed' ? 'text-slate-400' : t.status === 'answered' ? 'text-emerald-400' : 'text-amber-400'}>
                      {t.status === 'closed' ? 'مغلقة' : t.status === 'answered' ? 'تم الرد' : 'مفتوحة'}
                    </span>
                    {t.status !== 'closed' && (
                      <button
                        type="button"
                        onClick={async () => {
                          await adminUpdateTicketStatusApi(t.id, 'closed');
                          await loadAll();
                        }}
                        className="px-2 py-0.5 rounded border border-[#2A3548] text-slate-300 cursor-pointer"
                      >
                        إغلاق
                      </button>
                    )}
                  </div>
                </div>
                <p className="text-xs text-slate-300 whitespace-pre-wrap">{t.messages[t.messages.length - 1]?.body}</p>
                {t.status !== 'closed' && (
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={replyByTicket[t.id] || ''}
                      onChange={(e) => setReplyByTicket((prev) => ({ ...prev, [t.id]: e.target.value }))}
                      placeholder="رد الإدارة..."
                      className="flex-1 px-2.5 py-1.5 rounded bg-[#070A0F] border border-[#242E42] text-xs text-white"
                    />
                    <button
                      type="button"
                      disabled={busy || !(replyByTicket[t.id] || '').trim()}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await replyTicketApi(t.id, replyByTicket[t.id].trim());
                          setReplyByTicket((prev) => ({ ...prev, [t.id]: '' }));
                          await loadAll();
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-blue-600 text-white text-xs cursor-pointer disabled:opacity-50"
                    >
                      <Send className="w-3 h-3" />
                      <span>رد</span>
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* #29 Full DB Backups & #27 Audit Log */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-[#11151E] border border-[#1E2534] rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <DatabaseBackup className="w-4 h-4 text-emerald-400" />
              <span>نسخ قاعدة البيانات اليومية</span>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await adminCreateDbBackupApi();
                  setDbBackups(res.backups);
                  setNotice(`تم إنشاء النسخة ${res.backup.fileName}`);
                } finally {
                  setBusy(false);
                }
              }}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs text-white font-medium cursor-pointer"
            >
              نسخ الآن
            </button>
          </div>
          <div className="divide-y divide-[#1E2534] border border-[#1E2534] rounded-lg max-h-64 overflow-y-auto">
            {dbBackups.length === 0 ? (
              <p className="p-4 text-xs text-slate-500 text-center">لا توجد نسخ احتياطية بعد.</p>
            ) : (
              dbBackups.map((bk) => (
                <div key={bk.fileName} className="px-3 py-2 flex items-center justify-between text-xs">
                  <span className="font-mono text-slate-200">{bk.fileName} ({(bk.sizeBytes / 1024).toFixed(1)} KB)</span>
                  <a
                    href={`/api/admin/db-backups/${encodeURIComponent(bk.fileName)}`}
                    className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>تحميل</span>
                  </a>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="bg-[#11151E] border border-[#1E2534] rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <History className="w-4 h-4 text-amber-400" />
            <span>سجل عمليات الإدارة ({auditLogs.length})</span>
          </div>
          <div className="divide-y divide-[#1E2534] border border-[#1E2534] rounded-lg max-h-64 overflow-y-auto">
            {auditLogs.length === 0 ? (
              <p className="p-4 text-xs text-slate-500 text-center">لا توجد عمليات مسجلة بعد.</p>
            ) : (
              auditLogs.map((l) => (
                <div key={l.id} className="px-3 py-2 text-xs">
                  <p className="text-slate-200">{l.summaryAr}</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {l.actorName} · {new Date(l.createdAtMs).toLocaleString('ar-SA')}
                  </p>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
