import { useEffect, useState, type FormEvent } from 'react';
import { LifeBuoy, Plus, Send } from 'lucide-react';
import type { SupportTicketDoc } from '../types/hosting';
import { createTicketApi, fetchMyTicketsApi, replyTicketApi } from '../services/apiClient';

export function SupportTicketsView({ liveSyncTick = 0 }: { liveSyncTick?: number }) {
  const [tickets, setTickets] = useState<SupportTicketDoc[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState<'technical' | 'billing' | 'general'>('technical');
  const [body, setBody] = useState('');
  const [replyText, setReplyText] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await fetchMyTicketsApi();
      setTickets(res.tickets);
      if (!selectedId && res.tickets[0]) setSelectedId(res.tickets[0].id);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void load();
  }, [liveSyncTick]);

  const selected = tickets.find((t) => t.id === selectedId) || null;

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setBusy(true);
    try {
      const res = await createTicketApi({ subject, category, body });
      setTickets((prev) => [res.ticket, ...prev]);
      setSelectedId(res.ticket.id);
      setSubject('');
      setBody('');
      setNotice(`تم فتح التذكرة ${res.ticket.ticketNumber} بنجاح.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'تعذر فتح التذكرة.');
    } finally {
      setBusy(false);
    }
  };

  const handleReply = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected || !replyText.trim()) return;
    setBusy(true);
    try {
      const res = await replyTicketApi(selected.id, replyText.trim());
      setTickets((prev) => prev.map((t) => (t.id === res.ticket.id ? res.ticket : t)));
      setReplyText('');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'تعذر إرسال الرد.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white tracking-tight flex items-center gap-2.5">
          <LifeBuoy className="w-6 h-6 text-blue-400" />
          <span>تذاكر الدعم الفني</span>
        </h1>
        <p className="text-sm text-slate-400 mt-1">افتح تذكرة مباشرة لفريق الدعم لمتابعة مشاكلك التقنية أو استفسارات الفوترة.</p>
      </div>

      {notice && (
        <div className="p-3 rounded-lg bg-blue-500/10 border border-blue-500/25 text-xs text-blue-200">{notice}</div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form onSubmit={handleCreate} className="lg:col-span-5 bg-[#11151E] border border-[#1E2534] rounded-xl p-5 space-y-3.5 h-fit">
          <h2 className="text-sm font-semibold text-white flex items-center gap-1.5">
            <Plus className="w-4 h-4 text-blue-400" />
            <span>فتح تذكرة جديدة</span>
          </h2>
          <input
            type="text"
            required
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="عنوان المشكلة أو الاستفسار"
            className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#242E42] text-xs text-white focus:outline-none focus:border-blue-500"
          />
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as 'technical' | 'billing' | 'general')}
            className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#242E42] text-xs text-white focus:outline-none focus:border-blue-500"
          >
            <option value="technical">دعم تقني وتشغيل البوتات</option>
            <option value="billing">المدفوعات والاشتراكات</option>
            <option value="general">استفسار عام</option>
          </select>
          <textarea
            required
            rows={4}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="اشرح المشكلة بالتفصيل..."
            className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#242E42] text-xs text-white focus:outline-none focus:border-blue-500"
          />
          <button
            type="submit"
            disabled={busy}
            className="w-full py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            إرسال التذكرة
          </button>
        </form>

        <div className="lg:col-span-7 bg-[#11151E] border border-[#1E2534] rounded-xl overflow-hidden flex flex-col">
          <div className="p-4 border-b border-[#1E2534] flex gap-2 overflow-x-auto">
            {tickets.length === 0 ? (
              <p className="text-xs text-slate-500">لا توجد تذاكر سابقة.</p>
            ) : (
              tickets.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSelectedId(t.id)}
                  className={`px-3 py-1.5 rounded-lg border text-xs whitespace-nowrap shrink-0 cursor-pointer ${
                    selectedId === t.id
                      ? 'bg-blue-600/20 border-blue-500 text-white'
                      : 'bg-[#090C12] border-[#1E2534] text-slate-400 hover:text-white'
                  }`}
                >
                  <span className="font-mono">{t.ticketNumber}</span> · {t.subject.slice(0, 18)}
                </button>
              ))
            )}
          </div>

          {selected ? (
            <div className="p-5 flex-1 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#1E2534]">
                <div>
                  <p className="text-sm font-bold text-white">{selected.subject}</p>
                  <p className="text-[11px] text-slate-500 font-mono mt-0.5">{selected.ticketNumber}</p>
                </div>
                <span
                  className={`text-xs font-semibold ${
                    selected.status === 'answered'
                      ? 'text-emerald-400'
                      : selected.status === 'closed'
                        ? 'text-slate-400'
                        : 'text-amber-400'
                  }`}
                >
                  {selected.status === 'answered' ? 'تم الرد' : selected.status === 'closed' ? 'مغلقة' : 'مفتوحة'}
                </span>
              </div>

              <div className="space-y-3 max-h-[320px] overflow-y-auto">
                {selected.messages.map((m) => (
                  <div
                    key={m.id}
                    className={`p-3 rounded-xl text-xs leading-relaxed border ${
                      m.isStaff
                        ? 'bg-blue-600/10 border-blue-500/30 text-blue-100'
                        : 'bg-[#090C12] border-[#1E2534] text-slate-200'
                    }`}
                  >
                    <p className="text-[11px] font-semibold mb-1 text-slate-400">
                      {m.senderName} {m.isStaff ? '· فريق الدعم' : ''}
                    </p>
                    <p className="whitespace-pre-wrap">{m.body}</p>
                  </div>
                ))}
              </div>

              {selected.status !== 'closed' && (
                <form onSubmit={handleReply} className="flex gap-2 pt-2 border-t border-[#1E2534]">
                  <input
                    type="text"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder="اكتب ردك هنا..."
                    className="flex-1 px-3 py-2 rounded-lg bg-[#070A0F] border border-[#242E42] text-xs text-white focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>إرسال</span>
                  </button>
                </form>
              )}
            </div>
          ) : (
            <div className="p-10 text-center text-xs text-slate-500">اختر تذكرة لعرض المحادثة أو افتح تذكرة جديدة.</div>
          )}
        </div>
      </div>
    </div>
  );
}
