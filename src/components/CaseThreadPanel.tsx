import { useCallback, useEffect, useState } from 'react';
import { Loader2, MessageSquare, Send } from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { AppMessage } from '../types/avelon';
import { fetchCaseMessages, postCaseMessage } from '../utils/workflowApi';

interface CaseThreadPanelProps {
  applicationId: string;
  compact?: boolean;
  onMessageSent?: () => void;
}

export function CaseThreadPanel({
  applicationId,
  compact = false,
  onMessageSent,
}: CaseThreadPanelProps) {
  const { t } = useLanguage();
  const [messages, setMessages] = useState<AppMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchCaseMessages(applicationId);
    if (res.ok) {
      setMessages(res.data.messages);
    } else {
      setError(res.err.error);
    }
    setLoading(false);
  }, [applicationId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    const res = await postCaseMessage(applicationId, text);
    if (res.ok) {
      setMessages(res.data.messages);
      setDraft('');
      onMessageSent?.();
    } else {
      setError(res.err.error);
    }
    setSending(false);
  };

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-2.5">
      <div className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-100">
        <MessageSquare className="w-3.5 h-3.5 text-accent" />
        <span>{t.threadTitle}</span>
        <span className="font-mono text-[10px] font-semibold text-slate-400 ml-auto">
          {messages.length}
        </span>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-4 text-xs text-slate-500">
          <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
          Loading...
        </div>
      ) : messages.length === 0 ? (
        <p className="text-[11px] text-slate-500 dark:text-slate-400 py-2">
          {t.threadEmpty}
        </p>
      ) : (
        <div className={`${compact ? 'max-h-40' : 'max-h-56'} overflow-y-auto space-y-2 pr-1`}>
          {messages.map((msg) => {
            const isTeam = msg.senderRole === 'admin' || msg.senderRole === 'partner';
            return (
              <div
                key={msg.id}
                className={`rounded-lg px-2.5 py-2 text-xs border ${
                  isTeam
                    ? 'bg-accent-soft border-accent-soft text-slate-900 dark:text-slate-100'
                    : 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-0.5">
                  <span className="font-semibold text-[11px] truncate">
                    {msg.senderName}
                    {msg.senderRole !== 'customer' && (
                      <span className="ml-1.5 uppercase tracking-wider text-[9px] text-accent font-bold">
                        {msg.senderRole}
                      </span>
                    )}
                  </span>
                  <span className="font-mono text-[10px] text-slate-400 shrink-0 tabular-nums">
                    {msg.timestamp}
                  </span>
                </div>
                <p className="text-[11px] leading-relaxed whitespace-pre-wrap break-words">
                  {msg.body}
                </p>
              </div>
            );
          })}
        </div>
      )}

      {error && (
        <p className="text-[11px] text-red-600 dark:text-red-400" role="alert">
          {error}
        </p>
      )}

      <form onSubmit={(e) => void handleSend(e)} className="flex items-center gap-2">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={1000}
          placeholder={t.threadPlaceholder}
          aria-label={t.threadPlaceholder}
          className="flex-1 min-w-0 min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-accent"
        />
        <button
          type="submit"
          disabled={sending || !draft.trim()}
          className="min-h-[36px] px-3 rounded-lg bg-accent text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer shrink-0"
        >
          {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          <span className="hidden sm:inline">{t.threadSend}</span>
        </button>
      </form>
    </div>
  );
}
