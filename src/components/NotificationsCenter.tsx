import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  Bell,
  CheckCheck,
  CheckCircle2,
  CreditCard,
  UserCheck,
  Wallet,
  X,
} from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { useFirebase } from '../context/FirebaseProvider';
import {
  loadNotificationsFromFirestore,
  markNotificationReadInFirestore,
} from '../services/firestoreSync';
import { AppScreen, NotificationItem, NotificationKind } from '../types/avelon';
import {
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../utils/workflowApi';
import { AVELON_EASE } from './motion/AvelonMotion';

interface NotificationsCenterProps {
  refreshSignal: number;
  isSignedIn: boolean;
  hasServerSession?: boolean;
  contained?: boolean;
  onNavigate: (screen: AppScreen) => void;
}

function relativeTime(iso: string, justNowLabel: string): string {
  const diffMs = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diffMs) || diffMs < 60000) return justNowLabel;
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function iconForKind(kind: NotificationKind) {
  switch (kind) {
    case 'action_required':
      return AlertTriangle;
    case 'payment':
      return CreditCard;
    case 'assignment':
      return UserCheck;
    case 'payout':
      return Wallet;
    default:
      return CheckCircle2;
  }
}

export function NotificationsCenter({
  refreshSignal,
  isSignedIn,
  hasServerSession = false,
  contained = false,
  onNavigate,
}: NotificationsCenterProps) {
  const { t } = useLanguage();
  const { firebaseUser } = useFirebase();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    if (!isSignedIn || (!hasServerSession && !firebaseUser)) {
      setItems([]);
      setUnreadCount(0);
      return;
    }
    const mergedMap = new Map<string, NotificationItem>();
    if (hasServerSession) {
      const res = await fetchNotifications();
      if (res.ok) {
        for (const n of res.data.notifications) mergedMap.set(n.id, n);
      }
    }
    if (firebaseUser) {
      try {
        const cloud = await loadNotificationsFromFirestore();
        for (const n of cloud) {
          if (!mergedMap.has(n.id)) mergedMap.set(n.id, n);
        }
      } catch {
        // Ignore cloud fetch errors silently
      }
    }
    const merged = Array.from(mergedMap.values()).sort(
      (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)
    );
    setItems(merged);
    setUnreadCount(merged.filter((n) => !n.read).length);
  }, [isSignedIn, hasServerSession, firebaseUser]);

  useEffect(() => {
    void load();
  }, [load, refreshSignal]);

  useEffect(() => {
    if (!isSignedIn || (!hasServerSession && !firebaseUser)) {
      setItems([]);
      setUnreadCount(0);
      if (!isSignedIn) setOpen(false);
    }
  }, [isSignedIn, hasServerSession, firebaseUser]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  const handleToggle = () => {
    const next = !open;
    setOpen(next);
    if (next && isSignedIn && (hasServerSession || firebaseUser)) void load();
  };

  const handleMarkAll = async () => {
    const unreadIds = items.filter((n) => !n.read).map((n) => n.id);
    setItems((prev) => prev.map((n) => ({ ...n, read: true })));
    setUnreadCount(0);
    if (hasServerSession) {
      await markAllNotificationsRead();
    }
    if (firebaseUser?.emailVerified) {
      for (const id of unreadIds.slice(0, 20)) {
        try {
          await markNotificationReadInFirestore(id);
        } catch {
          // ignore
        }
      }
    }
  };

  const handleItemClick = async (item: NotificationItem) => {
    if (!item.read) {
      setItems((prev) =>
        prev.map((n) => (n.id === item.id ? { ...n, read: true } : n))
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      if (hasServerSession) {
        void markNotificationRead(item.id);
      }
      if (firebaseUser?.emailVerified) {
        void markNotificationReadInFirestore(item.id).catch(() => undefined);
      }
    }
    setOpen(false);
    onNavigate(item.targetScreen);
  };

  const visible = tab === 'unread' ? items.filter((n) => !n.read) : items;

  return (
    <div ref={containerRef} className={contained ? 'static' : 'static sm:relative'}>
      <motion.button
        type="button"
        whileTap={{ scale: 0.92 }}
        onClick={handleToggle}
        aria-label={t.notificationsTitle}
        aria-expanded={open}
        className="relative w-9 h-9 rounded-full avelon-surface border avelon-border flex items-center justify-center text-slate-700 dark:text-slate-200 hover:border-accent hover:text-accent transition-colors cursor-pointer shrink-0"
      >
        <Bell className="w-4 h-4" strokeWidth={2} />
        {isSignedIn && unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-accent text-[10px] font-bold flex items-center justify-center leading-none shadow-xs">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </motion.button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 8, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.97 }}
            transition={{ duration: 0.2, ease: AVELON_EASE }}
            role="region"
            aria-label={t.notificationsTitle}
            className={
              contained
                ? 'absolute left-3 right-3 top-[calc(100%+8px)] max-h-[68vh] rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden z-50'
                : 'absolute left-3 right-3 top-[calc(100%+8px)] sm:left-auto sm:right-0 sm:top-11 sm:w-[360px] sm:max-w-[calc(100vw-2rem)] max-h-[72vh] rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden z-50'
            }
          >
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white truncate">
                  {t.notificationsTitle}
                </h3>
                {unreadCount > 0 && (
                  <span className="text-[11px] font-semibold text-accent font-mono tabular-nums">
                    ({unreadCount})
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleMarkAll()}
                    className="text-[11px] font-semibold text-accent inline-flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-accent-soft cursor-pointer"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    {t.markAllRead}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close notifications"
                  className="w-7 h-7 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {isSignedIn && (
              <div className="px-4 py-2 border-b border-slate-100 dark:border-slate-800 flex items-center gap-2">
                {(['all', 'unread'] as const).map((key) => {
                  const active = tab === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setTab(key)}
                      className={`min-h-[28px] px-3 rounded-full text-[11px] font-semibold cursor-pointer transition-colors ${
                        active
                          ? 'bg-accent text-white'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {key === 'all' ? t.allTab : t.unreadTab}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {!isSignedIn ? (
                <div className="py-8 px-5 text-center space-y-3">
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Sign in to view your application alerts and updates.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onNavigate('login');
                    }}
                    className="min-h-[36px] px-4 rounded-full bg-accent text-xs font-semibold cursor-pointer"
                  >
                    Sign In
                  </button>
                </div>
              ) : visible.length === 0 ? (
                <div className="py-10 px-4 text-center text-xs text-slate-500 dark:text-slate-400">
                  {t.noNotifications}
                </div>
              ) : (
                visible.map((item) => {
                  const Icon = iconForKind(item.kind);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => void handleItemClick(item)}
                      className={`w-full px-4 py-3.5 text-left flex items-start gap-3 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer ${
                        !item.read ? 'bg-accent-soft' : ''
                      }`}
                    >
                      <span
                        className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                          item.kind === 'action_required'
                            ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                            : 'bg-accent-soft text-accent'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <p className="text-xs font-semibold text-slate-900 dark:text-white leading-snug">
                            {item.title}
                          </p>
                          {!item.read && (
                            <span className="w-2 h-2 rounded-full bg-accent shrink-0 mt-1" />
                          )}
                        </div>
                        <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 leading-relaxed">
                          {item.message}
                        </p>
                        <p className="font-mono text-[10px] text-slate-400 mt-1 tabular-nums">
                          {relativeTime(item.timestamp, t.justNow)}
                        </p>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
