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
  createNotificationInFirestore,
  loadAllTicketsFromFirestore,
  loadAllUsersForAdmin,
  updateTicketInFirestore,
} from '../services/firestoreSync';
import {
  fetchAdminTickets,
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
  'Resolved',
];

export function AdminSupportPanel({
  cardSurface,
  isFirebaseAdmin = false,
  hasServerAdminSession = false,
  onRefreshParent,
}: AdminSupportPanelProps) {
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [counts, setCounts] = useState({ open: 0, inProgress: 0, resolved: 0 });
  const [filter, setFilter] = useState<'All' | SupportTicketStatus>('All');
  const [loading, setLoading] = useState(true);
  const [busyTicketId, setBusyTicketId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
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

  const loadTickets = useCallback(async () => {
    setLoading(true);
    const mergedMap = new Map<string, SupportTicket>();
    let serverCounts: { open: number; inProgress: number; resolved: number } | null = null;
    if (hasServerAdminSession) {
      const res = await fetchAdminTickets();
      if (res.ok) {
        for (const item of res.data.tickets) mergedMap.set(item.id, item);
        if (res.data.counts) {
          serverCounts = {
            open: res.data.counts.open,
            inProgress: res.data.counts.inProgress,
            resolved: res.data.counts.resolved,
          };
        }
      }
    }
    if (isFirebaseAdmin) {
      try {
        const cloud = await loadAllTicketsFromFirestore();
        for (const item of cloud) {
          if (!mergedMap.has(item.id)) mergedMap.set(item.id, item);
        }
      } catch (err) {
        console.error(err);
      }
    }
    setLoading(false);
    const list = Array.from(mergedMap.values()).sort(
      (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
    );
    setTickets(list);
    setCounts(
      serverCounts && !isFirebaseAdmin
        ? serverCounts
        : {
            open: list.filter((i) => i.status === 'Open').length,
            inProgress: list.filter((i) => i.status === 'In Progress').length,
            resolved: list.filter((i) => i.status === 'Resolved').length,
          }
    );
    const nextStatuses: Record<string, SupportTicketStatus> = {};
    const nextReplies: Record<string, string> = {};
    for (const item of list) {
      nextStatuses[item.id] = item.status;
      nextReplies[item.id] = item.adminReply || '';
    }
    setStatusDrafts(nextStatuses);
    setReplyDrafts(nextReplies);
  }, [hasServerAdminSession, isFirebaseAdmin]);

  useEffect(() => {
    void loadTickets();
  }, [loadTickets]);

  const handleSaveTicket = async (ticket: SupportTicket) => {
    const nextStatus = statusDrafts[ticket.id] || ticket.status;
    const reply = (replyDrafts[ticket.id] || '').trim();
    setBusyTicketId(ticket.id);
    setTicketFeedback(null);
    let saved = false;
    if (hasServerAdminSession) {
      const res = await updateAdminTicketStatus(
        ticket.id,
        nextStatus,
        reply || undefined
      );
      if (res.ok) saved = true;
    }
    if (isFirebaseAdmin) {
      try {
        await updateTicketInFirestore(ticket.id, nextStatus, reply || undefined);
        if (ticket.ownerId) {
          void createNotificationInFirestore(ticket.ownerId, {
            kind: 'status',
            title: `Support Ticket ${ticket.id} Updated`,
            message: reply ? reply.slice(0, 200) : `Marked as ${nextStatus}.`,
            targetScreen: 'help',
          }).catch(() => undefined);
        }
        saved = true;
      } catch (err) {
        console.error(err);
      }
    }
    setBusyTicketId(null);
    if (!saved) {
      setTicketFeedback({ kind: 'err', text: 'Could not update ticket right now.' });
      return;
    }
    setTicketFeedback({
      kind: 'ok',
      text: `Ticket ${ticket.id} saved as ${nextStatus}${reply ? ' with reply sent to citizen.' : '.'}`,
    });
    await loadTickets();
    onRefreshParent?.();
  };

  const handleSendBroadcast = async (e: FormEvent) => {
    e.preventDefault();
    setBFeedback(null);
    setBSending(true);
    let sent = false;
    if (hasServerAdminSession) {
      const res = await sendAdminBroadcast({
        title: bTitle.trim(),
        message: bMessage.trim(),
        audience: bAudience,
        targetScreen: bTarget,
      });
      if (res.ok) sent = true;
    }
    if (isFirebaseAdmin) {
      try {
        const users = await loadAllUsersForAdmin();
        const targets = users.filter(
          (u) => bAudience === 'all' || u.role === bAudience
        );
        for (const u of targets.slice(0, 50)) {
          await createNotificationInFirestore(u.uid, {
            kind: 'status',
            title: bTitle.trim(),
            message: bMessage.trim(),
            targetScreen: bTarget,
          });
        }
        sent = true;
      } catch (err) {
        console.error(err);
      }
    }
    setBSending(false);
    if (!sent) {
      setBFeedback({ kind: 'err', text: 'Unable to publish broadcast right now.' });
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
      {/* KPI Counters */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className={`${cardSurface} rounded-2xl p-4`}>
          <p className="text-xs text-slate-500 dark:text-slate-400">Open Tickets</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-accent tabular-nums">
            {counts.open}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">Awaiting first response</p>
        </div>
        <div className={`${cardSurface} rounded-2xl p-4`}>
          <p className="text-xs text-slate-500 dark:text-slate-400">In Progress</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
            {counts.inProgress}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">Being investigated</p>
        </div>
        <div className={`${cardSurface} rounded-2xl p-4`}>
          <p className="text-xs text-slate-500 dark:text-slate-400">Resolved</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {counts.resolved}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">Closed with citizen alert</p>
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
            {(['All', 'Open', 'In Progress', 'Resolved'] as const).map((st) => (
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

                  <p className="text-slate-700 dark:text-slate-300 leading-relaxed bg-slate-50 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800 rounded-lg p-2.5">
                    {ticket.message}
                  </p>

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

                    <input
                      type="text"
                      maxLength={600}
                      value={replyDrafts[ticket.id] ?? ''}
                      onChange={(e) =>
                        setReplyDrafts((prev) => ({
                          ...prev,
                          [ticket.id]: e.target.value,
                        }))
                      }
                      placeholder="Optional admin reply (visible in Help Center)…"
                      className="sm:col-span-7 min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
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
      </section>
    </div>
  );
}
