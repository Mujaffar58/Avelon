import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  LifeBuoy,
  Loader2,
  Mail,
  MessageSquare,
  Phone,
  Search,
  Send,
} from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { useFirebase } from '../context/FirebaseProvider';
import {
  ApplicationRecord,
  SupportTicket,
  SupportTicketCategory,
} from '../types/avelon';
import { fetchPublicSupportConfig, type PublicSupportConfigResponse } from '../utils/authApi';
import {
  createSupportTicket,
  fetchTickets,
  postCustomerTicketMessage,
} from '../utils/workflowApi';

interface HelpCenterViewProps {
  applications: ApplicationRecord[];
  isSignedIn: boolean;
  cardStyle: 'flat' | 'elevated';
  onOpenLogin: () => void;
}

interface FaqItem {
  id: string;
  qEn: string;
  aEn: string;
  qHi: string;
  aHi: string;
}

const FAQ_ITEMS: FaqItem[] = [
  {
    id: 'faq-1',
    qEn: 'How long do PAN, Aadhaar, and RTO applications take?',
    aEn: 'Most Identity & Civic requests are reviewed within 24–48 hours. If an application crosses its target SLA, you can trigger a one-tap Escalate SLA request right from My Applications.',
    qHi: 'पैन, आधार और आरटीओ आवेदनों में कितना समय लगता है?',
    aHi: 'अधिकांश पहचान व नागरिक सेवाएं 24–48 घंटे में समीक्षित होती हैं। यदि कोई आवेदन SLA समय से अधिक ले, तो "मेरे आवेदन" से तुरंत एस्केलेट कर सकते हैं।',
  },
  {
    id: 'faq-2',
    qEn: 'How are government fees, service fees, and GST calculated?',
    aEn: 'Every fee breakdown is calculated authoritatively on the server from our upfront tariff table. GST (18%) applies strictly to the Avelon service fee—never to statutory government fees.',
    qHi: 'सरकारी शुल्क, सेवा शुल्क और जीएसटी की गणना कैसे होती है?',
    aHi: 'हर शुल्क सर्वर पर स्पष्ट दर तालिका से जोड़ा जाता है। 18% जीएसटी केवल एवलॉन सेवा शुल्क पर लागू होता है, सरकारी शुल्क पर नहीं।',
  },
  {
    id: 'faq-3',
    qEn: 'Are my Aadhaar, PAN, and Smart Vault files stored safely?',
    aEn: 'Smart Vault stores masked reference values and alerts you before expiry. When Google Cloud Sync is enabled, only masked metadata syncs under strict owner-only Firestore security rules.',
    qHi: 'क्या मेरे स्मार्ट वॉल्ट दस्तावेज़ सुरक्षित हैं?',
    aHi: 'स्मार्ट वॉल्ट केवल मास्क किए गए संदर्भ मान रखता है और समाप्ति से पहले अलर्ट देता है। गूगल क्लाउड सिंक केवल मालिक-नियंत्रित सुरक्षा नियमों के अंतर्गत मेटाडेटा सिंक करता है।',
  },
  {
    id: 'faq-4',
    qEn: 'How do Razorpay payments and UPI Ref ID fallback work?',
    aEn: 'When merchant keys are configured in server secrets, checkout creates a server-verified Razorpay order with HMAC-SHA256 signature verification. Otherwise, you can submit with an optional UPI reference ID for manual finance verification.',
    qHi: 'Razorpay भुगतान और UPI रेफ़रेंस विकल्प कैसे काम करते हैं?',
    aHi: 'मर्चेंट कुंजी सेट होने पर सुरक्षित Razorpay ऑर्डर व हस्ताक्षर सत्यापन सक्रिय रहता है। उसके बिना आप वैकल्पिक UPI रेफ़रेंस आईडी के साथ आवेदन जमा कर सकते हैं।',
  },
  {
    id: 'faq-5',
    qEn: 'How do I reply when a partner marks my case Action Required?',
    aEn: 'Open My Applications, expand your request, pick a replacement document from Smart Vault or upload a new scan, and send updates directly in the Case Messages thread.',
    qHi: 'जब आवेदन पर "कार्रवाई आवश्यक" आए तो क्या करें?',
    aHi: 'मेरे आवेदन खोलें, संबंधित कार्ड में स्मार्ट वॉल्ट या नई फ़ाइल अपलोड करें और आवेदन संदेश थ्रेड से तुरंत टीम को जवाब दें।',
  },
  {
    id: 'faq-6',
    qEn: 'Can I export or delete my account data under DPDP rights?',
    aEn: 'Yes. Go to Profile → Security & Preferences to export your personal data summary as JSON or submit a deletion request anytime.',
    qHi: 'क्या मैं अपना डेटा डाउनलोड या हटाने का अनुरोध कर सकता हूँ?',
    aHi: 'हाँ। प्रोफ़ाइल → सुरक्षा और प्राथमिकताएं में जाकर अपना डेटा JSON में डाउनलोड करें या खाता हटाने का अनुरोध सबमिट करें।',
  },
];

const TICKET_CATEGORIES: SupportTicketCategory[] = [
  'Application',
  'Payment',
  'Document Vault',
  'Account',
  'Other',
];

export function HelpCenterView({
  applications,
  isSignedIn,
  cardStyle,
  onOpenLogin,
}: HelpCenterViewProps) {
  const { lang, t } = useLanguage();
  const { firebaseUser } = useFirebase();
  const [queryText, setQueryText] = useState('');
  const [openFaqId, setOpenFaqId] = useState<string>('faq-1');
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [loadingTickets, setLoadingTickets] = useState(false);

  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState<SupportTicketCategory>('Application');
  const [relatedAppId, setRelatedAppId] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyBusyId, setReplyBusyId] = useState<string | null>(null);
  const [replyError, setReplyError] = useState<Record<string, string>>({});
  const [supportConfig, setSupportConfig] = useState<PublicSupportConfigResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchPublicSupportConfig().then((res) => {
      if (!cancelled && res.ok) {
        setSupportConfig(res.data);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCustomerReply = async (ticketId: string) => {
    const body = (replyDrafts[ticketId] || '').trim();
    if (body.length < 2) return;
    setReplyBusyId(ticketId);
    setReplyError((prev) => ({ ...prev, [ticketId]: '' }));
    const firebaseIdToken = firebaseUser ? await firebaseUser.getIdToken().catch(() => undefined) : undefined;
    const res = await postCustomerTicketMessage(
      ticketId,
      body,
      `cust-${ticketId}-${Date.now()}`,
      firebaseIdToken ? { firebaseIdToken } : undefined
    );
    setReplyBusyId(null);
    if (!res.ok) {
      setReplyError((prev) => ({ ...prev, [ticketId]: res.err.error }));
      return;
    }
    setTickets((prev) => prev.map((t) => (t.id === ticketId ? res.data.ticket : t)));
    setReplyDrafts((prev) => ({ ...prev, [ticketId]: '' }));
  };

  const cardClass =
    cardStyle === 'elevated'
      ? 'avelon-surface border avelon-border shadow-sm rounded-2xl'
      : 'avelon-surface border avelon-border rounded-2xl';

  const loadAllTickets = useCallback(async () => {
    if (!isSignedIn) {
      setTickets([]);
      setLoadingTickets(false);
      return;
    }
    setLoadingTickets(true);
    const firebaseIdToken = firebaseUser ? await firebaseUser.getIdToken().catch(() => undefined) : undefined;
    const res = await fetchTickets(firebaseIdToken ? { firebaseIdToken } : undefined);
    if (res.ok) {
      setTickets(res.data.tickets);
    } else {
      setTickets([]);
      setError(res.err.error || 'Unable to load support tickets right now.');
    }
    setLoadingTickets(false);
  }, [firebaseUser, isSignedIn]);

  useEffect(() => {
    void loadAllTickets();
  }, [loadAllTickets]);

  const filteredFaqs = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    if (!q) return FAQ_ITEMS;
    return FAQ_ITEMS.filter(
      (item) =>
        item.qEn.toLowerCase().includes(q) ||
        item.aEn.toLowerCase().includes(q) ||
        item.qHi.toLowerCase().includes(q) ||
        item.aHi.toLowerCase().includes(q)
    );
  }, [queryText]);

  const handleSubmitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setSubmitting(true);

    const firebaseIdToken = firebaseUser ? await firebaseUser.getIdToken().catch(() => undefined) : undefined;
    const res = await createSupportTicket(
      {
        subject: subject.trim(),
        category,
        relatedAppId: relatedAppId || undefined,
        message: message.trim(),
      },
      firebaseIdToken ? { firebaseIdToken } : undefined
    );

    if (res.ok) {
      setTickets((prev) => [res.data.ticket, ...prev]);
      setSubject('');
      setRelatedAppId('');
      setMessage('');
      setFeedback(t.ticketSubmittedMsg);
    } else {
      setError(res.err.error || 'Unable to save ticket. Please try again.');
    }
    setSubmitting(false);
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-accent">
          <LifeBuoy className="w-4 h-4" />
          <span>{t.helpNav}</span>
        </div>
        <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white">
          {t.helpTitle}
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
          {t.helpSubtitle}
        </p>
      </div>

      <section className={`${cardClass} p-4 sm:p-5 space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white inline-flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-accent" />
            How to Reach {supportConfig?.deskName || 'Avelon Services'}
          </h2>
          {supportConfig?.hours && (
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {supportConfig.hours}
            </span>
          )}
        </div>
        <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
          For your privacy, follow-ups happen only with your consent through our manual{' '}
          <strong>{supportConfig?.deskName || 'Avelon Services'}</strong> desk or through private in-app support tickets.
        </p>
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          {supportConfig?.email && (
            <a
              href={`mailto:${supportConfig.email}`}
              className="min-h-[38px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 inline-flex items-center gap-2 font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 break-all"
            >
              <Mail className="w-3.5 h-3.5 text-accent shrink-0" />
              {supportConfig.email}
            </a>
          )}
          {supportConfig?.phone && (
            <a
              href={`tel:${supportConfig.phone.replace(/\s+/g, '')}`}
              className="min-h-[38px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 inline-flex items-center gap-2 font-mono font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Phone className="w-3.5 h-3.5 text-accent shrink-0" />
              {supportConfig.phone}
            </a>
          )}
          {!supportConfig?.email && !supportConfig?.phone && !isSignedIn && (
            <button
              type="button"
              onClick={onOpenLogin}
              className="min-h-[38px] px-4 rounded-xl bg-accent-soft text-accent font-semibold cursor-pointer"
            >
              Sign in to message Support
            </button>
          )}
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* FAQ Column */}
        <section className="lg:col-span-7 space-y-3">
          <div className={`${cardClass} p-4 space-y-3`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-slate-900 dark:text-white inline-flex items-center gap-2">
                <HelpCircle className="w-4 h-4 text-accent" />
                {t.faqTitle}
              </h2>
              <div className="relative flex-1 min-w-[180px] max-w-xs">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={queryText}
                  onChange={(e) => setQueryText(e.target.value)}
                  placeholder={t.faqSearchPlaceholder}
                  aria-label={t.faqSearchPlaceholder}
                  className="w-full min-h-[36px] pl-8 pr-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-accent"
                />
              </div>
            </div>

            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {filteredFaqs.length === 0 ? (
                <div className="py-5 text-center space-y-2">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    No matching FAQ items found for &ldquo;{queryText.trim()}&rdquo;.
                  </p>
                  <button
                    type="button"
                    onClick={() => setQueryText('')}
                    className="min-h-[34px] px-3.5 rounded-full bg-accent-soft text-accent text-xs font-semibold cursor-pointer"
                  >
                    Clear search
                  </button>
                </div>
              ) : (
                filteredFaqs.map((faq) => {
                  const open = openFaqId === faq.id;
                  return (
                    <div key={faq.id} className="py-3">
                      <button
                        type="button"
                        onClick={() => setOpenFaqId(open ? '' : faq.id)}
                        aria-expanded={open}
                        className="w-full flex items-start justify-between gap-3 text-left cursor-pointer"
                      >
                        <span className="text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                          {lang === 'hi' ? faq.qHi : faq.qEn}
                        </span>
                        {open ? (
                          <ChevronUp className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                        ) : (
                          <ChevronDown className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                        )}
                      </button>
                      {open && (
                        <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400 pr-2 sm:pr-6">
                          {lang === 'hi' ? faq.aHi : faq.aEn}
                        </p>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className={`${cardClass} p-4 space-y-3`}>
            <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
              {t.recentTicketsTitle}
            </h3>
            {!isSignedIn ? (
              <div className="py-4 text-xs text-slate-600 dark:text-slate-400 flex flex-wrap items-center justify-between gap-3">
                <span>Sign in to view your submitted support tickets and admin replies.</span>
                <button
                  type="button"
                  onClick={onOpenLogin}
                  className="min-h-[34px] px-4 rounded-full bg-accent text-xs font-semibold cursor-pointer shrink-0"
                >
                  Sign In
                </button>
              </div>
            ) : loadingTickets ? (
              <div className="py-4 text-xs text-slate-500 flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Loading tickets...
              </div>
            ) : tickets.length === 0 ? (
              <p className="text-xs text-slate-500">No support tickets yet.</p>
            ) : (
              <div className="space-y-2.5">
                {tickets.map((ticket) => (
                  <div
                    key={ticket.id}
                    className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-bold text-accent">
                        {ticket.id}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          ticket.status === 'Resolved'
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                            : ticket.status === 'Closed'
                              ? 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                              : ticket.status === 'Waiting for Customer'
                                ? 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300'
                                : ticket.status === 'In Progress'
                                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                                  : 'bg-accent-soft text-accent'
                        }`}
                      >
                        {ticket.status}
                      </span>
                    </div>
                    <p className="text-xs font-semibold text-slate-900 dark:text-white">
                      {ticket.subject}
                    </p>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400">
                      {ticket.category}
                      {ticket.relatedAppId ? ` · ${ticket.relatedAppId}` : ''}
                    </p>

                    <div className="pt-1.5 space-y-1.5">
                      {Array.isArray(ticket.messages) && ticket.messages.length > 0 ? (
                        ticket.messages
                          .filter((m) => m.visibility !== 'internal')
                          .map((m) => (
                            <div
                              key={m.id}
                              className={`rounded-lg border px-2.5 py-2 text-[11px] ${
                                m.senderRole === 'admin' || m.senderRole === 'staff'
                                  ? 'border-emerald-200/70 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/35 text-emerald-900 dark:text-emerald-200'
                                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 text-[10px] opacity-80 mb-0.5">
                                <span className="font-bold">
                                  {m.senderRole === 'admin' || m.senderRole === 'staff'
                                    ? 'Avelon Support'
                                    : 'You'}
                                </span>
                                <span className="font-mono">{m.createdAt}</span>
                              </div>
                              <p className="leading-relaxed">{m.body}</p>
                            </div>
                          ))
                      ) : (
                        <>
                          <p className="text-[11px] text-slate-700 dark:text-slate-300">{ticket.message}</p>
                          {ticket.adminReply && (
                            <div className="rounded-lg border border-emerald-200/70 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/35 px-2.5 py-2 text-[11px] text-emerald-900 dark:text-emerald-200">
                              <span className="font-bold">Support Reply: </span>
                              <span>{ticket.adminReply}</span>
                            </div>
                          )}
                        </>
                      )}
                    </div>

                    {ticket.status === 'Closed' ? (
                      <p className="text-[10px] text-slate-500 pt-1 italic">
                        This ticket is closed. Open a new ticket if you need more help.
                      </p>
                    ) : (
                      <div className="pt-1.5 space-y-1">
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            type="text"
                            maxLength={1500}
                            value={replyDrafts[ticket.id] || ''}
                            onChange={(e) =>
                              setReplyDrafts((prev) => ({
                                ...prev,
                                [ticket.id]: e.target.value,
                              }))
                            }
                            placeholder="Write a reply…"
                            className="flex-1 min-w-0 min-h-[38px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px] text-slate-900 dark:text-white"
                          />
                          <button
                            type="button"
                            disabled={replyBusyId === ticket.id || (replyDrafts[ticket.id] || '').trim().length < 2}
                            onClick={() => void handleCustomerReply(ticket.id)}
                            className="min-h-[38px] px-4 rounded-lg bg-accent text-[11px] font-semibold cursor-pointer disabled:opacity-50 shrink-0"
                          >
                            {replyBusyId === ticket.id ? 'Sending…' : 'Reply'}
                          </button>
                        </div>
                        {replyError[ticket.id] && (
                          <p className="text-[10px] text-rose-600 dark:text-rose-400" role="alert">
                            {replyError[ticket.id]}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Submit Support Ticket */}
        <section className="lg:col-span-5">
          {!isSignedIn ? (
            <div className={`${cardClass} p-5 space-y-3 text-center`}>
              <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                {t.ticketFormTitle}
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Please sign in to submit a private support ticket linked to your account or application.
              </p>
              <button
                type="button"
                onClick={onOpenLogin}
                className="min-h-[40px] px-5 rounded-full bg-accent text-xs font-semibold cursor-pointer"
              >
                Sign In to Contact Support
              </button>
            </div>
          ) : (
          <form onSubmit={(e) => void handleSubmitTicket(e)} className={`${cardClass} p-4 sm:p-5 space-y-3.5`}>
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
              {t.ticketFormTitle}
            </h2>

            <div className="space-y-1">
              <label htmlFor="tkt-subject" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                {t.ticketSubject}
              </label>
              <input
                id="tkt-subject"
                type="text"
                required
                minLength={3}
                maxLength={140}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-accent"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="tkt-cat" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {t.ticketCategory}
                </label>
                <select
                  id="tkt-cat"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as SupportTicketCategory)}
                  className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-accent"
                >
                  {TICKET_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="tkt-app" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Application (optional)
                </label>
                <select
                  id="tkt-app"
                  value={relatedAppId}
                  onChange={(e) => setRelatedAppId(e.target.value)}
                  className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-accent"
                >
                  <option value="">None</option>
                  {applications.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.id}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="tkt-msg" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                {t.ticketMessage}
              </label>
              <textarea
                id="tkt-msg"
                rows={4}
                required
                minLength={5}
                maxLength={1500}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-accent"
              />
            </div>

            {feedback && (
              <p className="text-xs text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1.5" role="status">
                <CheckCircle2 className="w-4 h-4" />
                {feedback}
              </p>
            )}
            {error && (
              <p className="text-xs text-red-600 dark:text-red-400" role="alert">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full min-h-[42px] rounded-xl bg-accent text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {submitting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-4 h-4" />
              )}
              {t.ticketSubmit}
            </button>
          </form>
          )}
        </section>
      </div>
    </div>
  );
}
