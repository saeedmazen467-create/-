import { useEffect, useState } from 'react';
import { Activity, CheckCircle2, AlertTriangle, RefreshCw, Server, X } from 'lucide-react';
import type { PublicServerStatusResponse } from '../types/hosting';
import { fetchPublicServerStatusApi } from '../services/apiClient';

function formatUptime(sec: number): string {
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}ي ${hours}س ${mins}د`;
  if (hours > 0) return `${hours}س ${mins}د`;
  return `${mins}د`;
}

export function PublicStatusModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [data, setData] = useState<PublicServerStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await fetchPublicServerStatusApi();
      setData(res);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) void load();
  }, [open]);

  if (!open) return null;

  const ramPct =
    data && data.serverRamTotalMb > 0
      ? Math.min(100, Math.round((data.serverRamUsedMb / data.serverRamTotalMb) * 100))
      : 0;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-[#0E131D] border border-[#1E2534] rounded-2xl overflow-hidden shadow-2xl">
        <div className="px-6 py-4 border-b border-[#1E2534] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Activity className="w-5 h-5 text-emerald-400" />
            <h2 className="text-base font-bold text-white">حالة خوادم Q1 Host</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="p-1.5 rounded-lg border border-[#242E42] text-slate-300 hover:text-white cursor-pointer disabled:opacity-50"
              aria-label="تحديث"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg border border-[#242E42] text-slate-300 hover:text-white cursor-pointer"
              aria-label="إغلاق"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-6 space-y-5">
          {!data ? (
            <p className="text-center text-sm text-slate-400 py-8">
              {loading ? 'جاري فحص حالة الخوادم...' : 'تعذر قراءة حالة الخوادم حالياً.'}
            </p>
          ) : (
            <>
              <div
                className={`p-4 rounded-xl border flex items-center gap-3 ${
                  data.status === 'operational'
                    ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                    : 'bg-amber-500/10 border-amber-500/25 text-amber-300'
                }`}
              >
                {data.status === 'operational' ? (
                  <CheckCircle2 className="w-5 h-5 shrink-0" />
                ) : (
                  <AlertTriangle className="w-5 h-5 shrink-0" />
                )}
                <p className="text-sm font-semibold">
                  {data.status === 'operational'
                    ? 'جميع الأنظمة الأساسية تعمل بشكل ممتاز'
                    : 'ضغط مرتفع مؤقتاً أو خدمة قيد الإعداد'}
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-xl bg-[#090C12] border border-[#1E2534]">
                  <p className="text-[11px] text-slate-400">وقت التشغيل</p>
                  <p className="text-base font-bold text-white mt-1">{formatUptime(data.uptimeSeconds)}</p>
                </div>
                <div className="p-3.5 rounded-xl bg-[#090C12] border border-[#1E2534]">
                  <p className="text-[11px] text-slate-400">البوتات النشطة</p>
                  <p className="text-base font-bold text-emerald-400 font-mono mt-1" dir="ltr">
                    {data.onlineBots} / {data.totalBots}
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-[#090C12] border border-[#1E2534]">
                  <p className="text-[11px] text-slate-400">استهلاك الذاكرة</p>
                  <p className="text-base font-bold text-blue-400 font-mono mt-1">{ramPct}%</p>
                </div>
                <div className="p-3.5 rounded-xl bg-[#090C12] border border-[#1E2534]">
                  <p className="text-[11px] text-slate-400">العملاء المسجلون</p>
                  <p className="text-base font-bold text-white font-mono mt-1">{data.totalUsers}</p>
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                  <Server className="w-3.5 h-3.5 text-blue-400" />
                  <span>الخدمات</span>
                </p>
                <div className="divide-y divide-[#1E2534] border border-[#1E2534] rounded-xl bg-[#090C12]">
                  {data.services.map((s) => (
                    <div key={s.id} className="px-4 py-3 flex items-center justify-between text-xs">
                      <span className="text-slate-200 font-medium">{s.nameAr}</span>
                      <span
                        className={
                          s.state === 'operational'
                            ? 'text-emerald-400 font-semibold'
                            : s.state === 'degraded'
                              ? 'text-amber-400 font-semibold'
                              : 'text-red-400 font-semibold'
                        }
                      >
                        {s.state === 'operational' ? 'يعمل بكفاءة' : s.state === 'degraded' ? 'قيد التهيئة / ضغط' : 'متوقف'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
