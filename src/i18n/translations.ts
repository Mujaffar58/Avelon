export type LanguageCode = 'en' | 'hi';

export interface TranslationDict {
  // Header & Navigation
  navHome: string;
  navServices: string;
  navApplications: string;
  navProfile: string;
  applyService: string;
  applyShort: string;
  languageLabel: string;
  languageSublabel: string;

  // Express Home
  namaste: string;
  heroTitle: string;
  vaultButton: string;
  searchPlaceholder: string;
  allServicesCount: string;
  instantLauncher: string;
  oneTapApply: string;
  liveRequest: string;
  trackLive: string;
  seeAll: string;

  // Services Catalog
  catalogTitle: string;
  catalogSubtitle: string;
  filterServicesPlaceholder: string;
  noServicesFound: string;
  resetFilters: string;
  catAll: string;
  catIdentity: string;
  catRto: string;
  catBusiness: string;
  catBanking: string;
  catSchemes: string;
  catVillage: string;
  catJobs: string;

  // Applications
  appsTitle: string;
  appsSubtitle: string;
  newApplication: string;
  noAppsInStatus: string;
  downloadPdf: string;
  printReceipt: string;
  reuploadDocument: string;
  attachFromVault: string;

  // Status labels
  statusAll: string;
  statusSubmitted: string;
  statusAdminVerified: string;
  statusAssigned: string;
  statusInReview: string;
  statusActionRequired: string;
  statusCompleted: string;

  // Profile & Vault
  profileTitle: string;
  profileSubtitle: string;
  securityPrefs: string;
  darkAppearance: string;
  androidFrame: string;
  twoFactor: string;
  replayOnboarding: string;
  signOut: string;
  smartVaultTitle: string;
  smartVaultSubtitle: string;
  addDocument: string;

  // Notifications
  notificationsTitle: string;
  markAllRead: string;
  allTab: string;
  unreadTab: string;
  noNotifications: string;
  justNow: string;

  // Admin & Partner
  adminDeskTitle: string;
  adminDeskSubtitle: string;
  adminTabQueue: string;
  adminTabAnalytics: string;
  adminTabPartners: string;
  adminTabAudit: string;
  partnerDeskTitle: string;
  partnerDeskSubtitle: string;
  partnerTabTasks: string;
  partnerTabPayouts: string;
  exportCsv: string;

  // Messaging & Escalation
  threadTitle: string;
  threadPlaceholder: string;
  threadSend: string;
  threadEmpty: string;
  escalateButton: string;
  escalatedBadge: string;
  escalateSuccess: string;

  // Help & Support
  helpNav: string;
  helpTitle: string;
  helpSubtitle: string;
  faqSearchPlaceholder: string;
  faqTitle: string;
  ticketFormTitle: string;
  ticketSubject: string;
  ticketCategory: string;
  ticketMessage: string;
  ticketSubmit: string;
  ticketSubmittedMsg: string;
  recentTicketsTitle: string;

  // Cloud Sync & Payment Gateway
  cloudSyncTitle: string;
  cloudSyncSubtitle: string;
  googleSignInBtn: string;
  cloudSyncedBadge: string;
  syncNowBtn: string;
  gatewayReadyTitle: string;
  gatewayUnconfiguredNote: string;
  payWithRazorpay: string;
}

export const TRANSLATIONS: Record<LanguageCode, TranslationDict> = {
  en: {
    navHome: 'Home',
    navServices: 'Services',
    navApplications: 'Applications',
    navProfile: 'Profile',
    applyService: 'Apply Service',
    applyShort: 'Apply',
    languageLabel: 'App Language',
    languageSublabel: 'Switch between English & Hindi',

    namaste: 'Namaste',
    heroTitle: 'Fast-track any service',
    vaultButton: 'Vault',
    searchPlaceholder: 'Tap to search PAN, Aadhaar, Licence, GST, PM-Kisan...',
    allServicesCount: 'All 17',
    instantLauncher: 'Instant Launcher',
    oneTapApply: 'One-tap apply',
    liveRequest: 'Live Request',
    trackLive: 'Track Live',
    seeAll: 'See all',

    catalogTitle: 'All Digital Services',
    catalogSubtitle: 'Browse every service available in Avelon with upfront government and service fees.',
    filterServicesPlaceholder: 'Filter services...',
    noServicesFound: 'No matching services found.',
    resetFilters: 'Reset filters',
    catAll: 'All Services',
    catIdentity: 'Identity & Civic',
    catRto: 'RTO & Transport',
    catBusiness: 'GST & Tax',
    catBanking: 'Banking & Loans',
    catSchemes: 'Govt Schemes',
    catVillage: 'Village & Land',
    catJobs: 'Govt Jobs',

    appsTitle: 'My Applications',
    appsSubtitle: 'Track status remarks, download PDF acknowledgements, print itemized receipts, and re-upload requested documents.',
    newApplication: 'New Application',
    noAppsInStatus: 'No applications in this status.',
    downloadPdf: 'Download Acknowledgement PDF',
    printReceipt: 'Print Fee Receipt',
    reuploadDocument: 'Re-upload Document',
    attachFromVault: 'Attach from Vault',

    statusAll: 'All',
    statusSubmitted: 'Submitted',
    statusAdminVerified: 'Admin Verified',
    statusAssigned: 'Assigned',
    statusInReview: 'In Review',
    statusActionRequired: 'Action Required',
    statusCompleted: 'Completed',

    profileTitle: 'Profile & Document Vault',
    profileSubtitle: 'Manage identity details, smart vault documents, expiry alerts, and device security.',
    securityPrefs: 'Security & Preferences',
    darkAppearance: 'Dark Appearance',
    androidFrame: 'Android Frame',
    twoFactor: 'Two-Factor Login',
    replayOnboarding: 'Replay Onboarding',
    signOut: 'Sign Out',
    smartVaultTitle: 'Smart Document Vault',
    smartVaultSubtitle: 'Store masked IDs, tag categories, track expiry dates, and attach in one tap.',
    addDocument: 'Add Document',

    notificationsTitle: 'Notifications',
    markAllRead: 'Mark all read',
    allTab: 'All',
    unreadTab: 'Unread',
    noNotifications: 'You are all caught up.',
    justNow: 'Just now',

    adminDeskTitle: 'Intake, Analytics & Governance',
    adminDeskSubtitle: 'Assign requests, track SLAs, settle partner payouts, and inspect security events.',
    adminTabQueue: 'Queue',
    adminTabAnalytics: 'Analytics & Payouts',
    adminTabPartners: 'Partner Requests',
    adminTabAudit: 'Security Audit',
    partnerDeskTitle: 'Assigned Cases & Payout Ledger',
    partnerDeskSubtitle: 'Review tasks, request missing documents, post notes, and track earnings.',
    partnerTabTasks: 'Assigned Tasks',
    partnerTabPayouts: 'Payout Ledger',
    exportCsv: 'Export CSV',

    threadTitle: 'Case Messages',
    threadPlaceholder: 'Write a message to support or assignee...',
    threadSend: 'Send',
    threadEmpty: 'No messages yet. Start a conversation about this case.',
    escalateButton: 'Escalate SLA',
    escalatedBadge: 'Escalated',
    escalateSuccess: 'Priority SLA escalation flagged for Admin review.',

    helpNav: 'Help',
    helpTitle: 'Help & Support Center',
    helpSubtitle: 'Find quick answers about citizen services, payments, Smart Vault privacy, or raise a support ticket.',
    faqSearchPlaceholder: 'Search FAQs...',
    faqTitle: 'Frequently Asked Questions',
    ticketFormTitle: 'Raise a Support Ticket',
    ticketSubject: 'Subject',
    ticketCategory: 'Category',
    ticketMessage: 'Describe your issue',
    ticketSubmit: 'Submit Ticket',
    ticketSubmittedMsg: 'Support ticket created. Our team will respond shortly.',
    recentTicketsTitle: 'Recent Tickets',

    cloudSyncTitle: 'Google Cloud Sync (Firestore)',
    cloudSyncSubtitle: 'Back up your profile, Smart Vault metadata, applications, and tickets across devices.',
    googleSignInBtn: 'Continue with Google',
    cloudSyncedBadge: 'Cloud Sync Active',
    syncNowBtn: 'Sync Now',
    gatewayReadyTitle: 'Online Payment Gateway (Razorpay)',
    gatewayUnconfiguredNote: 'Live gateway keys are not yet configured in Secrets. You can submit with optional UPI Ref ID verification below.',
    payWithRazorpay: 'Pay Securely with Razorpay',
  },
  hi: {
    navHome: 'होम',
    navServices: 'सेवाएं',
    navApplications: 'आवेदन',
    navProfile: 'प्रोफ़ाइल',
    applyService: 'सेवा आवेदन',
    applyShort: 'आवेदन',
    languageLabel: 'ऐप भाषा',
    languageSublabel: 'अंग्रेज़ी और हिंदी में बदलें',

    namaste: 'नमस्ते',
    heroTitle: 'हर सेवा अब तेज़ और सरल',
    vaultButton: 'वॉल्ट',
    searchPlaceholder: 'पैन, आधार, लाइसेंस, जीएसटी, पीएम-किसान खोजें...',
    allServicesCount: 'सभी 17',
    instantLauncher: 'त्वरित सेवाएं',
    oneTapApply: 'एक टैप में आवेदन',
    liveRequest: 'सक्रिय आवेदन',
    trackLive: 'स्थिति देखें',
    seeAll: 'सभी देखें',

    catalogTitle: 'सभी डिजिटल सेवाएं',
    catalogSubtitle: 'सरकारी और सेवा शुल्क की स्पष्ट जानकारी के साथ एवलॉन की सभी सेवाएं देखें।',
    filterServicesPlaceholder: 'सेवाएं खोजें...',
    noServicesFound: 'कोई मिलती-जुलती सेवा नहीं मिली।',
    resetFilters: 'फ़िल्टर रीसेट करें',
    catAll: 'सभी सेवाएं',
    catIdentity: 'पहचान और नागरिक',
    catRto: 'आरटीओ और परिवहन',
    catBusiness: 'जीएसटी और टैक्स',
    catBanking: 'बैंकिंग और लोन',
    catSchemes: 'सरकारी योजनाएं',
    catVillage: 'ग्राम और भूमि',
    catJobs: 'सरकारी नौकरियां',

    appsTitle: 'मेरे आवेदन',
    appsSubtitle: 'स्थिति अपडेट देखें, पीडीएफ पावती डाउनलोड करें, रसीद प्रिंट करें और दस्तावेज़ फिर से अपलोड करें।',
    newApplication: 'नया आवेदन',
    noAppsInStatus: 'इस स्थिति में कोई आवेदन नहीं है।',
    downloadPdf: 'पीडीएफ पावती डाउनलोड करें',
    printReceipt: 'शुल्क रसीद प्रिंट करें',
    reuploadDocument: 'दस्तावेज़ फिर से अपलोड करें',
    attachFromVault: 'वॉल्ट से चुनें',

    statusAll: 'सभी',
    statusSubmitted: 'जमा किया गया',
    statusAdminVerified: 'एडमिन सत्यापित',
    statusAssigned: 'सौंपा गया',
    statusInReview: 'समीक्षा में',
    statusActionRequired: 'कार्रवाई आवश्यक',
    statusCompleted: 'पूर्ण',

    profileTitle: 'प्रोफ़ाइल और दस्तावेज़ वॉल्ट',
    profileSubtitle: 'पहचान विवरण, स्मार्ट वॉल्ट दस्तावेज़, समाप्ति अलर्ट और सुरक्षा सेटिंग्स प्रबंधित करें।',
    securityPrefs: 'सुरक्षा और प्राथमिकताएं',
    darkAppearance: 'डार्क मोड',
    androidFrame: 'एंड्रॉइड फ़्रेम',
    twoFactor: 'टू-फ़ैक्टर लॉगिन',
    replayOnboarding: 'ऑनबोर्डिंग दोबारा देखें',
    signOut: 'साइन आउट',
    smartVaultTitle: 'स्मार्ट दस्तावेज़ वॉल्ट',
    smartVaultSubtitle: 'मास्क किए गए आईडी सुरक्षित रखें, समाप्ति तारीख ट्रैक करें और तुरंत जोड़ें।',
    addDocument: 'दस्तावेज़ जोड़ें',

    notificationsTitle: 'सूचनाएं',
    markAllRead: 'सभी पढ़ा हुआ चिह्नित करें',
    allTab: 'सभी',
    unreadTab: 'अपठित',
    noNotifications: 'सभी सूचनाएं पढ़ी जा चुकी हैं।',
    justNow: 'अभी',

    adminDeskTitle: 'इनटेक, विश्लेषण और संचालन',
    adminDeskSubtitle: 'आवेदन सौंपें, एसएलए ट्रैक करें, पार्टनर भुगतान निपटाएं और सुरक्षा लॉग देखें।',
    adminTabQueue: 'कतार',
    adminTabAnalytics: 'विश्लेषण और भुगतान',
    adminTabPartners: 'पार्टनर अनुरोध',
    adminTabAudit: 'सुरक्षा ऑडिट',
    partnerDeskTitle: 'सौंपे गए मामले और भुगतान खाता',
    partnerDeskSubtitle: 'कार्य जांचें, दस्तावेज़ मांगें, नोट्स साझा करें और कमाई ट्रैक करें।',
    partnerTabTasks: 'सौंपे गए कार्य',
    partnerTabPayouts: 'भुगतान खाता',
    exportCsv: 'CSV निर्यात',

    threadTitle: 'आवेदन संदेश',
    threadPlaceholder: 'सहायता टीम या पार्टनर को संदेश लिखें...',
    threadSend: 'भेजें',
    threadEmpty: 'अभी कोई संदेश नहीं है। इस आवेदन पर बातचीत शुरू करें।',
    escalateButton: 'SLA एस्केलेट करें',
    escalatedBadge: 'एस्केलेटेड',
    escalateSuccess: 'प्राथमिकता समीक्षा के लिए एडमिन को सूचना भेजी गई।',

    helpNav: 'सहायता',
    helpTitle: 'सहायता और सपोर्ट केंद्र',
    helpSubtitle: 'सेवाओं, शुल्क भुगतान, स्मार्ट वॉल्ट सुरक्षा से जुड़े प्रश्न देखें या नया टिकट बनाएं।',
    faqSearchPlaceholder: 'सवाल खोजें...',
    faqTitle: 'अक्सर पूछे जाने वाले प्रश्न',
    ticketFormTitle: 'सपोर्ट टिकट बनाएं',
    ticketSubject: 'विषय',
    ticketCategory: 'श्रेणी',
    ticketMessage: 'अपनी समस्या लिखें',
    ticketSubmit: 'टिकट सबमिट करें',
    ticketSubmittedMsg: 'सपोर्ट टिकट बन गया है। हमारी टीम जल्द जवाब देगी।',
    recentTicketsTitle: 'हाल के टिकट',

    cloudSyncTitle: 'गूगल क्लाउड सिंक (Firestore)',
    cloudSyncSubtitle: 'प्रोफ़ाइल, स्मार्ट वॉल्ट मेटाडेटा, आवेदन और टिकट सभी डिवाइस पर सुरक्षित रखें।',
    googleSignInBtn: 'Google से साइन इन करें',
    cloudSyncedBadge: 'क्लाउड सिंक सक्रिय',
    syncNowBtn: 'अभी सिंक करें',
    gatewayReadyTitle: 'ऑनलाइन भुगतान गेटवे (Razorpay)',
    gatewayUnconfiguredNote: 'लाइव मर्चेंट कुंजी अभी सेट नहीं हैं। नीचे वैकल्पिक UPI रेफ़रेंस आईडी से आवेदन जारी रखें।',
    payWithRazorpay: 'Razorpay से सुरक्षित भुगतान करें',
  },
};

export function translateCategoryLabel(
  categoryId: string,
  fallback: string,
  t: TranslationDict
): string {
  switch (categoryId) {
    case 'all':
      return t.catAll;
    case 'identity':
      return t.catIdentity;
    case 'rto':
      return t.catRto;
    case 'business':
      return t.catBusiness;
    case 'banking':
      return t.catBanking;
    case 'schemes':
      return t.catSchemes;
    case 'village':
      return t.catVillage;
    case 'jobs':
      return t.catJobs;
    default:
      return fallback;
  }
}

export function translateStatusLabel(status: string, t: TranslationDict): string {
  switch (status) {
    case 'All':
      return t.statusAll;
    case 'Submitted':
      return t.statusSubmitted;
    case 'Admin Verified':
      return t.statusAdminVerified;
    case 'Assigned':
      return t.statusAssigned;
    case 'In Review':
      return t.statusInReview;
    case 'Action Required':
      return t.statusActionRequired;
    case 'Completed':
      return t.statusCompleted;
    case 'Under Review':
    case 'Documents Required':
    case 'Correction Required':
    case 'Approved for Processing':
    case 'Processing':
    case 'Submitted to Protean / Authorized Provider':
    case 'PAN Allotted':
    case 'Rejected':
    case 'Cancelled':
      return status;
    default:
      return status;
  }
}
