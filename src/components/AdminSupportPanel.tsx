import { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  LifeBuoy,
  Loader2,
  Megaphone,
  RefreshCw,
  Send,
} from 'lucide-react';
import { SupportTicket, SupportTicketStatus } from '../types/avelon';
import {
  fetchAdminTickets,
  postAdminTicketMessage,
  sendAdminBroadcast,
  updateAdminTicketStatus,
} from '../utils/workflowApi';

interface AdminSupportPanelProps {
  cardSurface: string;
  isFirebaseAdmin?: boolean;
  hasServerAdminSession?: boolean;
  onRefreshParent?: () => void;
}

const TICKET_STATUS_OPTIONS: SupportTicketStatus[] = [
  'Open',
  'In Progress',
  'Waiting for Customer',
  'Resolved',
  'Closed',
];

export function AdminSupportPanel({
  cardSurface,
  isFirebaseAdmin: _isFirebaseAdmin = false,
  hasServerAdminSession = false,
  onRefreshParent,
}: AdminSupportPanelProps) {
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [counts, setCounts] = useState({
    open: 0,
    inProgress: 0,
    waitingForCustomer: 0,
    resolved: 0,
    closed: 0,
  });
  const [filter, setFilter] = useState<'All' | SupportTicketStatus>('All');
  const [loading, setLoading] = useState(true);
  const [busyTicketId, setBusyTicketId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [visibilityDrafts, setVisibilityDrafts] = useState<Record<string, 'public' | 'internal'>>({});
  const [statusDrafts, setStatusDrafts] = useState<Record<string, SupportTicketStatus>>({});
  const [ticketFeedback, setTicketFeedback] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);

  // Broadcast form
  const [bTitle, setBTitle] = useState('');
  const [bMessage, setBMessage] = useState('');
  const [bAudience, setBAudience] = useState<'all' | 'customer' | 'partner'>('all');
  const [bTarget, setBTarget] = useState<'applications' | 'help' | 'profile' | 'partner'>('help');
  const [bSending, setBSending] = useState(false);
  const [bFeedback, setBFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(
    null
  );

  const TICKET_PAGE_LIMIT = 20;
  const [ticketOffset, setTicketOffset] = useState(0);
  const [ticketTotal, setTicketTotal] = useState(0);
  const [ticketHasMore, setTicketHasMore] = useState(false);

  const loadTickets = useCallback(
    async (targetOffset = ticketOffset) => {
      if (!hasServerAdminSession) {
        setTickets([]);
        setCounts({
          open: 0,
          inProgress: 0,
          waitingForCustomer: 0,
          resolved: 0,
          closed: 0,
        });
        setTicketTotal(0);
        setTicketHasMore(false);
        setTicketFeedback({
          kind: 'err',
          text: 'Server Admin session required to view or manage support tickets.',
        });
        setLoading(false);
        return;
      }
      setLoading(true);
      const res = await fetchAdminTickets({
        limit: TICKET_PAGE_LIMIT,
        offset: targetOffset,
        status: filter !== 'All' ? filter : undefined,
      });
      setLoading(false);
      if (!res.ok) {
        setTickets([]);
        setTicketFeedback({
          kind: 'err',
          text: res.err.error || 'Unable to load support tickets from the server.',
        });
        return;
      }
      const list = [...res.data.tickets].sort(
        (a, b) =>
          (b.updatedAtMs ?? Date.parse(b.updatedAt)) -
          (a.updatedAtMs ?? Date.parse(a.updatedAt))
      );
      setTickets(list);
      setTicketTotal(res.data.total ?? res.data.counts?.total ?? list.length);
      setTicketHasMore(Boolean(res.data.hasMore));
      setTicketOffset(targetOffset);
      setCounts(
        res.data.counts
          ? {
              open: res.data.counts.open,
              inProgress: res.data.counts.inProgress,
              waitingForCustomer: res.data.counts.waitingForCustomer ?? 0,
              resolved: res.data.counts.resolved,
              closed: res.data.counts.closed ?? 0,
            }
          : {
              open: list.filter((i) => i.status === 'Open').length,
              inProgress: list.filter((i) => i.status === 'In Progress').length,
              waitingForCustomer: list.filter((i) => i.status === 'Waiting for Customer').length,
              resolved: list.filter((i) => i.status === 'Resolved').length,
              closed: list.filter((i) => i.status === 'Closed').length,
            }
      );
      const nextStatuses: Record<string, SupportTicketStatus> = {};
      for (const item of list) {
        nextStatuses[item.id] = item.status;
      }
      setStatusDrafts(nextStatuses);
    },
    [hasServerAdminSession, filter, ticketOffset]
  );

  useEffect(() => {
    void loadTickets(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasServerAdminSession, filter]);

  const handleSaveTicket = async (ticket: SupportTicket) => {
    if (!hasServerAdminSession) {
      setTicketFeedback({
        kind: 'err',
        text: 'Server Admin session required to update support tickets.',
      });
      return;
    }
    const nextStatus = statusDrafts[ticket.id] || ticket.status;
    const reply = (replyDrafts[ticket.id] || '').trim();
    const visibility = visibilityDrafts[ticket.id] || 'public';
    setBusyTicketId(ticket.id);
    setTicketFeedback(null);
    let saved = false;
    let errText = '';
    let notificationWarning = false;

    if (reply) {
      const msgRes = await postAdminTicketMessage(ticket.id, {
        body: reply,
        visibility,
        status: nextStatus,
        idempotencyKey: `adm-${ticket.id}-${Date.now()}`,
      });
      if (msgRes.ok) {
        saved = true;
        if (visibility === 'public' && msgRes.data.notificationSent === false) {
          notificationWarning = true;
        }
      } else {
        errText = msgRes.err.error;
      }
    } else {
      const res = await updateAdminTicketStatus(ticket.id, nextStatus);
      if (res.ok) {
        saved = true;
        if (res.data.notificationSent === false) notificationWarning = true;
      } else {
        errText = res.err.error;
      }
    }
    setBusyTicketId(null);
    if (!saved) {
      setTicketFeedback({ kind: 'err', text: errText || 'Could not update ticket right now.' });
      return;
    }
    setReplyDrafts((prev) => ({ ...prev, [ticket.id]: '' }));
    setTicketFeedback({
      kind: 'ok',
      text: `Ticket ${ticket.id} updated (${nextStatus})${
        reply
          ? visibility === 'internal'
            ? ' · internal admin note saved (hidden from customer).'
            : ' · reply sent to customer.'
          : '.'
      }${notificationWarning ? ' (Notification alert delayed.)' : ''}`,
    });
    await loadTickets();
    onRefreshParent?.();
  };

  const handleSendBroadcast = async (e: FormEvent) => {
    e.preventDefault();
    setBFeedback(null);
    if (!hasServerAdminSession) {
      setBFeedback({
        kind: 'err',
        text: 'Server Admin session required to publish broadcasts.',
      });
      return;
    }
    setBSending(true);
    const res = await sendAdminBroadcast({
      title: bTitle.trim(),
      message: bMessage.trim(),
      audience: bAudience,
      targetScreen: bTarget,
    });
    setBSending(false);
    if (!res.ok) {
      setBFeedback({ kind: 'err', text: res.err.error || 'Unable to publish broadcast right now.' });
      return;
    }
    setBTitle('');
    setBMessage('');
    setBFeedback({
      kind: 'ok',
      text: `Broadcast pushed to ${bAudience === 'all' ? 'all users' : `${bAudience}s`} in Notifications Center.`,
    });
    onRefreshParent?.();
  };

  const visibleTickets =
    filter === 'All' ? tickets : tickets.filter((item) => item.status === filter);

  return (
    <div className="space-y-5">
      {!hasServerAdminSession && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-300 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/30 p-4 text-xs text-amber-900 dark:text-amber-200"
        >
          Server Admin session is required to read support tickets, manage internal notes, or send broadcasts. Direct Firestore ticket access is disabled to protect internal notes.
        </div>
      )}
      {/* KPI Counters */}
      <section className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className={`${cardSurface} rounded-2xl p-4`}>
          <p className="text-xs text-slate-500 dark:text-slate-400">Open</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-accent tabular-nums">
            {counts.open}
          </p>
        </div>
        <div className={`${cardSurface} rounded-2xl p-4`}>
          <p className="text-xs text-slate-500 dark:text-slate-400">In Progress</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
            {counts.inProgress}
          </p>
        </div>
        <div className={`${cardSurface} rounded-2xl p-4`}>
          <p className="text-xs text-slate-500 dark:text-slate-400">Waiting</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-sky-700 dark:text-sky-400 tabular-nums">
            {counts.waitingForCustomer}
          </p>
        </div>
        <div className={`${cardSurface} rounded-2xl p-4`}>
          <p className="text-xs text-slate-500 dark:text-slate-400">Resolved</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {counts.resolved}
          </p>
        </div>
        <div className={`${cardSurface} rounded-2xl p-4`}>
          <p className="text-xs text-slate-500 dark:text-slate-400">Closed</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
            {counts.closed}
          </p>
        </div>
      </section>

      {/* Broadcast Announcement Composer */}
      <section className={`${cardSurface} p-5 space-y-3.5`}>
        <div>
          <h2 className="font-display text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Megaphone className="w-4 h-4 text-accent" />
            Platform Broadcast Alert
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Publish scheme launches, maintenance windows, or holiday SLA notices directly into the Notifications Center.
          </p>
        </div>

        <form onSubmit={(e) => void handleSendBroadcast(e)} className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label
                htmlFor="broadcast-title"
                className="font-semibold text-slate-700 dark:text-slate-300"
              >
                Headline
              </label>
              <input
                id="broadcast-title"
                type="text"
                required
                minLength={3}
                maxLength={100}
                value={bTitle}
                onChange={(e) => setBTitle(e.target.value)}
                placeholder="e.g. Extended SLA for Republic Day Holiday"
                className="w-full min-h-[38px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-accent"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label
                  htmlFor="broadcast-audience"
                  className="font-semibold text-slate-700 dark:text-slate-300"
                >
                  Audience
                </label>
                <select
                  id="broadcast-audience"
                  value={bAudience}
                  onChange={(e) =>
                    setBAudience(e.target.value as 'all' | 'customer' | 'partner')
                  }
                  className="w-full min-h-[38px] px-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                >
                  <option value="all">All Users</option>
                  <option value="customer">Citizens Only</option>
                  <option value="partner">Partners Only</option>
                </select>
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="broadcast-target"
                  className="font-semibold text-slate-700 dark:text-slate-300"
                >
                  Deep Link
                </label>
                <select
                  id="broadcast-target"
                  value={bTarget}
                  onChange={(e) =>
                    setBTarget(
                      e.target.value as 'applications' | 'help' | 'profile' | 'partner'
                    )
                  }
                  className="w-full min-h-[38px] px-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                >
                  <option value="help">Help Center</option>
                  <option value="applications">My Applications</option>
                  <option value="profile">Profile &amp; Vault</option>
                  <option value="partner">Partner Desk</option>
                </select>
              </div>
            </div>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="broadcast-message"
              className="font-semibold text-slate-700 dark:text-slate-300"
            >
              Announcement Message
            </label>
            <textarea
              id="broadcast-message"
              rows={2}
              required
              minLength={5}
              maxLength={500}
              value={bMessage}
              onChange={(e) => setBMessage(e.target.value)}
              placeholder="Write a concise update shown inside the bell notifications feed…"
              className="w-full p-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-accent"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              {bFeedback && (
                <p
                  role="status"
                  className={`text-xs font-medium inline-flex items-center gap-1.5 ${
                    bFeedback.kind === 'ok'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {bFeedback.kind === 'ok' && <CheckCircle2 className="w-3.5 h-3.5" />}
                  {bFeedback.text}
                </p>
              )}
            </div>
            <button
              type="submit"
              disabled={bSending}
              className="min-h-[38px] px-4 rounded-full bg-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {bSending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              Send Broadcast
            </button>
          </div>
        </form>
      </section>

      {/* Support Ticket Queue */}
      <section className={`${cardSurface} p-5 space-y-4`}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="font-display text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <LifeBuoy className="w-4 h-4 text-accent" />
            Support Ticket Queue ({tickets.length})
          </h2>

          <div className="flex flex-wrap items-center gap-1.5">
            {(['All', ...TICKET_STATUS_OPTIONS] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setFilter(st)}
                className={`min-h-[30px] px-3 rounded-full text-[11px] font-semibold cursor-pointer ${
                  filter === st
                    ? 'bg-accent text-white'
                    : 'border avelon-border text-slate-600 dark:text-slate-400'
                }`}
              >
                {st}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void loadTickets()}
              aria-label="Refresh support tickets"
              className="min-h-[30px] px-2.5 rounded-full border avelon-border text-slate-500 hover:text-accent cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {ticketFeedback && (
          <p
            role="status"
            className={`text-xs font-medium rounded-xl px-3 py-2 ${
              ticketFeedback.kind === 'ok'
                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                : 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
            }`}
          >
            {ticketFeedback.text}
          </p>
        )}

        {loading && tickets.length === 0 ? (
          <div className="py-6 text-xs text-slate-500 flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading support queue…
          </div>
        ) : visibleTickets.length === 0 ? (
          <p className="text-xs text-slate-500 py-6 text-center">
            No support tickets match the selected status filter.
          </p>
        ) : (
          <div className="space-y-3">
            {visibleTickets.map((ticket) => {
              const busy = busyTicketId === ticket.id;
              return (
                <article
                  key={ticket.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-accent">{ticket.id}</span>
                        <span className="text-slate-400">·</span>
                        <span className="font-medium text-slate-600 dark:text-slate-300">
                          {ticket.category}
                        </span>
                        {ticket.relatedAppId && (
                          <span className="font-mono text-[11px] text-slate-500">
                            · {ticket.relatedAppId}
                          </span>
                        )}
                      </div>
                      <h3 className="font-semibold text-sm text-slate-900 dark:text-white mt-0.5">
                        {ticket.subject}
                      </h3>
                    </div>
                    <span className="font-mono text-[10px] text-slate-400 shrink-0">
                      {new Date(ticket.updatedAt).toLocaleString()}
                    </span>
                  </div>

                  <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                    {Array.isArray(ticket.messages) && ticket.messages.length > 0 ? (
                      ticket.messages.map((msg) => (
                        <div
                          key={msg.id}
                          className={`rounded-lg border p-2.5 space-y-1 ${
                            msg.visibility === 'internal'
                              ? 'bg-amber-50/70 dark:bg-amber-950/40 border-amber-300/70 dark:border-amber-800 text-amber-950 dark:text-amber-100'
                              : msg.senderRole === 'admin' || msg.senderRole === 'staff'
                                ? 'bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/60 text-slate-800 dark:text-slate-100'
                                : 'bg-slate-50 dark:bg-slate-950/60 border-slate-200/70 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-[10px]">
                            <span className="font-semibold">
                              {msg.senderName} · {msg.senderRole}
                              {msg.visibility === 'internal' ? ' (Internal Note — hidden from customer)' : ''}
                            </span>
                            <span className="font-mono text-slate-400">{msg.createdAt}</span>
                          </div>
                          <p className="leading-relaxed">{msg.body}</p>
                        </div>
                      ))
                    ) : (
                      <p className="text-slate-700 dark:text-slate-300 leading-relaxed bg-slate-50 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800 rounded-lg p-2.5">
                        {ticket.message}
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-1">
                    <select
                      aria-label={`Status for ${ticket.id}`}
                      value={statusDrafts[ticket.id] || ticket.status}
                      onChange={(e) =>
                        setStatusDrafts((prev) => ({
                          ...prev,
                          [ticket.id]: e.target.value as SupportTicketStatus,
                        }))
                      }
                      className="sm:col-span-3 min-h-[36px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-white"
                    >
                      {TICKET_STATUS_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>

                    <select
                      aria-label={`Message visibility for ${ticket.id}`}
                      value={visibilityDrafts[ticket.id] || 'public'}
                      onChange={(e) =>
                        setVisibilityDrafts((prev) => ({
                          ...prev,
                          [ticket.id]: e.target.value as 'public' | 'internal',
                        }))
                      }
                      className="sm:col-span-2 min-h-[36px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-white"
                    >
                      <option value="public">Public</option>
                      <option value="internal">Internal</option>
                    </select>

                    <input
                      type="text"
                      maxLength={1500}
                      value={replyDrafts[ticket.id] ?? ''}
                      onChange={(e) =>
                        setReplyDrafts((prev) => ({
                          ...prev,
                          [ticket.id]: e.target.value,
                        }))
                      }
                      placeholder={
                        (visibilityDrafts[ticket.id] || 'public') === 'internal'
                          ? 'Add private internal admin note…'
                          : 'Reply to customer (visible in Help Center)…'
                      }
                      className="sm:col-span-5 min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                    />

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSaveTicket(ticket)}
                      className="sm:col-span-2 min-h-[36px] px-3 rounded-lg bg-accent text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer disabled:opacity-60"
                    >
                      {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      Save
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
        {hasServerAdminSession && (
          <div className="flex items-center justify-between gap-3 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
            <p className="text-slate-500">
              Showing{' '}
              <span className="font-semibold text-slate-900 dark:text-white">
                {ticketTotal === 0 ? 0 : ticketOffset + 1}–{Math.min(ticketTotal, ticketOffset + tickets.length)}
              </span>{' '}
              of <span className="font-semibold text-slate-900 dark:text-white">{ticketTotal}</span>
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={ticketOffset === 0 || loading}
                onClick={() => void loadTickets(Math.max(0, ticketOffset - TICKET_PAGE_LIMIT))}
                className="min-h-[32px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold disabled:opacity-40 cursor-pointer"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={!ticketHasMore || loading}
                onClick={() => void loadTickets(ticketOffset + TICKET_PAGE_LIMIT)}
                className="min-h-[32px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold disabled:opacity-40 cursor-pointer"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
