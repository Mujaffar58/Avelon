import { ChangeEvent, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Camera,
  Eye,
  EyeOff,
  FileKey2,
  Globe,
  LifeBuoy,
  LogOut,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import {
  ApplicationRecord,
  AuthUser,
  AutoLockMinutes,
  CardStyle,
  DesignPresetId,
  DevConfig,
  UserProfile,
  VaultDocument,
} from '../types/avelon';
import {
  ProfileSyncState,
  sanitizeMaskedPhone,
  UserPreferencesCache,
  validateAvatarUrl,
} from '../utils/profileState';
import { GoogleCloudSyncCard } from './GoogleCloudSyncCard';
import { AVELON_EASE, AVELON_SPRING } from './motion/AvelonMotion';
import { PWAInstallButton } from './PWAInstallButton';
import { SafeImage } from './SafeImage';
import { SecurityCenterCard } from './SecurityCenterCard';
import { SmartVaultManager } from './SmartVaultManager';

interface ProfileViewProps {
  profile: UserProfile;
  vaultDocs: VaultDocument[];
  applications?: ApplicationRecord[];
  devConfig: DevConfig;
  authUser: AuthUser | null;
  googlePhotoUrl?: string;
  isGoogleUser?: boolean;
  cloudHasPassword?: boolean;
  cloudHasMpin?: boolean;
  autoLockMinutes: AutoLockMinutes;
  cardStyle: CardStyle;
  designPreset: DesignPresetId;
  onSaveProfile: (input: {
    fullName: string;
    city: string;
    state: string;
    language: 'en' | 'hi';
  }) => Promise<{ ok: boolean; error?: string }>;
  onUpdatePreferences: (patch: Partial<UserPreferencesCache>) => void;
  profileSyncState?: ProfileSyncState;
  profileSyncError?: string;
  onRetryProfileSync?: () => void;
  onUpdateVaultDocs: (next: VaultDocument[]) => void;
  onUpdateDevConfig: (patch: Partial<DevConfig>) => void;
  onChangeAutoLock: (mins: AutoLockMinutes) => void;
  onOpenMpinSetup: () => void;
  onOpenPasswordSetup?: () => void;
  onLockNow: () => void;
  onOpenLogin: () => void;
  onUpdateAuthUser: (user: AuthUser) => void;
  onReplayOnboarding: () => void;
  onOpenHelp?: () => void;
  onSignOut: () => void;
}

export function ProfileView({
  profile,
  vaultDocs,
  applications = [],
  devConfig,
  authUser,
  googlePhotoUrl = '',
  isGoogleUser = false,
  cloudHasPassword = false,
  cloudHasMpin = false,
  autoLockMinutes,
  cardStyle,
  designPreset,
  onSaveProfile,
  onUpdatePreferences,
  profileSyncState = 'idle',
  profileSyncError = '',
  onRetryProfileSync,
  onUpdateVaultDocs,
  onUpdateDevConfig,
  onChangeAutoLock,
  onOpenMpinSetup,
  onOpenPasswordSetup,
  onLockNow,
  onOpenLogin,
  onUpdateAuthUser,
  onReplayOnboarding,
  onOpenHelp,
  onSignOut,
}: ProfileViewProps) {
  const { lang, setLang, t } = useLanguage();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(profile);
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [savedNotice, setSavedNotice] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [photoError, setPhotoError] = useState('');
  const [photoBusy, setPhotoBusy] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const viewAccountKey = authUser?.id || profile.email || '';
  const viewAccountKeyRef = useRef(viewAccountKey);
  viewAccountKeyRef.current = viewAccountKey;
  const prevAccountKeyRef = useRef(viewAccountKey);

  // Reset edit mode, unsaved draft, errors, notices, and revealed ID masks on account switch
  useEffect(() => {
    if (prevAccountKeyRef.current !== viewAccountKey) {
      prevAccountKeyRef.current = viewAccountKey;
      setEditing(false);
      setDraft(profile);
      setRevealedIds({});
      setSavedNotice(false);
      setSavingProfile(false);
      setSaveError('');
      setPhotoError('');
      setPhotoBusy(false);
      return;
    }
    if (!editing) {
      setDraft(profile);
    }
  }, [viewAccountKey, profile, editing]);

  const cardSurface =
    cardStyle === 'elevated'
      ? 'avelon-surface shadow-sm border'
      : 'avelon-surface border';

  const handleSave = async () => {
    setSaveError('');
    setSavedNotice(false);
    const trimmedName = draft.fullName.trim();
    if (trimmedName.length < 2) {
      setSaveError('Please enter your full name (at least 2 characters).');
      return;
    }

    const requestAccountKey = viewAccountKeyRef.current;
    setSavingProfile(true);
    const res = await onSaveProfile({
      fullName: trimmedName,
      city: draft.city.trim(),
      state: draft.state.trim(),
      language: lang,
    });
    // Ignore stale completion if the user switched accounts or signed out while saving
    if (viewAccountKeyRef.current !== requestAccountKey) {
      return;
    }
    setSavingProfile(false);
    if (!res.ok) {
      setSaveError(res.error || 'Could not save your profile right now. Please try again.');
      return;
    }
    setEditing(false);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2600);
  };

  const toggleReveal = (id: string) =>
    setRevealedIds((prev) => ({ ...prev, [id]: !prev[id] }));

  const safeGooglePhotoUrl = validateAvatarUrl(googlePhotoUrl);
  const effectiveAvatarUrl = validateAvatarUrl(profile.avatarUrl) || safeGooglePhotoUrl;
  const maskedPhoneDisplay = sanitizeMaskedPhone(profile.phone);
  const locationText = [profile.city, profile.state].filter(Boolean).join(', ');
  const identityMeta = [profile.email, locationText].filter(Boolean).join(' · ');

  const handlePhotoSelected = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setPhotoError('');

    const allowed = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
    if (!allowed.has(file.type.toLowerCase())) {
      setPhotoError('Please choose a PNG, JPG, or WebP image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setPhotoError('Image must be 5 MB or smaller.');
      return;
    }

    setPhotoBusy(true);
    const reader = new FileReader();
    reader.onerror = () => {
      setPhotoBusy(false);
      setPhotoError('Could not read the selected image.');
    };
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => {
        setPhotoBusy(false);
        setPhotoError('Selected file is not a valid image.');
      };
      img.onload = () => {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          setPhotoBusy(false);
          setPhotoError('Unable to process image in this browser.');
          return;
        }
        const scale = Math.max(size / img.width, size / img.height);
        const drawW = img.width * scale;
        const drawH = img.height * scale;
        const dx = (size - drawW) / 2;
        const dy = (size - drawH) / 2;
        ctx.drawImage(img, dx, dy, drawW, drawH);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        const safeDataUrl = validateAvatarUrl(dataUrl);
        if (!safeDataUrl) {
          setPhotoBusy(false);
          setPhotoError('Processed image is too large or invalid. Please pick a smaller image.');
          return;
        }
        onUpdatePreferences({ avatarUrl: safeDataUrl });
        setDraft((prev) => ({ ...prev, avatarUrl: safeDataUrl }));
        setPhotoBusy(false);
        setSavedNotice(true);
        setTimeout(() => setSavedNotice(false), 2200);
      };
      img.src = typeof reader.result === 'string' ? reader.result : '';
    };
    reader.readAsDataURL(file);
  };

  const handleUseGooglePhoto = () => {
    if (!safeGooglePhotoUrl) return;
    setPhotoError('');
    onUpdatePreferences({ avatarUrl: safeGooglePhotoUrl });
    setDraft((prev) => ({ ...prev, avatarUrl: safeGooglePhotoUrl }));
  };

  const handleRemovePhoto = () => {
    setPhotoError('');
    onUpdatePreferences({ avatarUrl: '' });
    setDraft((prev) => ({ ...prev, avatarUrl: '' }));
  };

  const identityBlock = (
    <section className={`${cardSurface} p-5 sm:p-6`}>
      <input
        ref={photoInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={handlePhotoSelected}
      />
      <div className={`flex ${designPreset === 'vault' ? 'flex-col items-start' : 'flex-col sm:flex-row sm:items-center justify-between'} gap-4`}>
        <div className={`flex ${designPreset === 'vault' ? 'flex-col items-start' : 'items-center'} gap-4 min-w-0`}>
          <div className="relative shrink-0">
            <div className={`${designPreset === 'vault' ? 'w-20 h-20' : 'w-16 h-16'} rounded-2xl overflow-hidden border avelon-border bg-slate-100 dark:bg-slate-800`}>
              <SafeImage
                src={effectiveAvatarUrl}
                alt={profile.fullName || 'Citizen'}
                fallbackTitle="User"
                className="w-full h-full object-cover"
              />
            </div>
            <button
              type="button"
              disabled={photoBusy}
              onClick={() => photoInputRef.current?.click()}
              aria-label="Change profile photo"
              title="Change profile photo"
              className="absolute -bottom-1.5 -right-1.5 w-7 h-7 rounded-full bg-accent text-white shadow-md border-2 border-white dark:border-slate-900 flex items-center justify-center cursor-pointer disabled:opacity-60"
            >
              <Camera className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="min-w-0">
            <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white truncate">
              {profile.fullName || 'Citizen'}
            </h2>
            {maskedPhoneDisplay && (
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                {maskedPhoneDisplay}
              </p>
            )}
            {identityMeta && (
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                {identityMeta}
              </p>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={photoBusy}
                onClick={() => photoInputRef.current?.click()}
                className="text-[11px] font-semibold text-accent hover:underline cursor-pointer disabled:opacity-60"
              >
                {photoBusy ? 'Updating photo...' : 'Change photo'}
              </button>
              {safeGooglePhotoUrl && profile.avatarUrl !== safeGooglePhotoUrl && (
                <button
                  type="button"
                  onClick={handleUseGooglePhoto}
                  className="text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                >
                  Use Google photo
                </button>
              )}
              {profile.avatarUrl && (
                <button
                  type="button"
                  onClick={handleRemovePhoto}
                  className="text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  Remove
                </button>
              )}
            </div>
            {photoError && (
              <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400" role="alert">
                {photoError}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {editing ? (
            <>
              <button
                type="button"
                disabled={savingProfile}
                onClick={() => {
                  setDraft(profile);
                  setSaveError('');
                  setEditing(false);
                }}
                className="min-h-[38px] px-3.5 rounded-xl border avelon-border text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingProfile}
                onClick={() => void handleSave()}
                className="min-h-[38px] px-3.5 rounded-xl bg-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <Save className="w-3.5 h-3.5" />
                {savingProfile ? 'Saving...' : 'Save'}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => {
                setDraft(profile);
                setSaveError('');
                setEditing(true);
              }}
              className="min-h-[38px] px-4 rounded-xl border avelon-border text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-black/[0.03] dark:hover:bg-white/[0.04] cursor-pointer"
            >
              Edit Profile
            </button>
          )}
        </div>
      </div>

      {editing && (
        <div className="mt-5 pt-5 border-t avelon-border space-y-3.5">
          {saveError && (
            <p
              role="alert"
              className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
            >
              {saveError}
            </p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1">
              <label htmlFor="profile-fullname" className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Full Name
              </label>
              <input
                id="profile-fullname"
                type="text"
                maxLength={100}
                placeholder="Enter your full name"
                value={draft.fullName}
                onChange={(e) => setDraft({ ...draft, fullName: e.target.value })}
                className="w-full min-h-[40px] px-3 rounded-xl border avelon-border bg-transparent text-sm text-slate-900 dark:text-white placeholder:text-slate-400"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="profile-email" className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Email Address (protected)
              </label>
              <input
                id="profile-email"
                type="email"
                readOnly
                value={draft.email}
                className="w-full min-h-[40px] px-3 rounded-xl border avelon-border bg-slate-100/70 dark:bg-slate-800/50 text-sm text-slate-600 dark:text-slate-300 cursor-not-allowed"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="profile-city" className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                City
              </label>
              <input
                id="profile-city"
                type="text"
                maxLength={80}
                placeholder="Enter your city (e.g. Ahmedabad)"
                value={draft.city}
                onChange={(e) => setDraft({ ...draft, city: e.target.value })}
                className="w-full min-h-[40px] px-3 rounded-xl border avelon-border bg-transparent text-sm text-slate-900 dark:text-white placeholder:text-slate-400"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="profile-state" className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                State
              </label>
              <input
                id="profile-state"
                type="text"
                maxLength={80}
                placeholder="Enter your state (e.g. Gujarat)"
                value={draft.state}
                onChange={(e) => setDraft({ ...draft, state: e.target.value })}
                className="w-full min-h-[40px] px-3 rounded-xl border avelon-border bg-transparent text-sm text-slate-900 dark:text-white placeholder:text-slate-400"
              />
            </div>
          </div>
        </div>
      )}
    </section>
  );

  const securityBlock = (
    <section className={`${cardSurface} p-5 sm:p-6 space-y-4`}>
      <h2 className="font-display text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
        <ShieldCheck className="w-4 h-4 text-accent" />
        {t.securityPrefs}
      </h2>

      <div className="divide-y divide-slate-200/70 dark:divide-slate-800 text-sm">
        <div className="py-3 flex items-center justify-between gap-4">
          <div>
            <p className="font-medium text-slate-900 dark:text-white flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5 text-slate-400" />
              {t.languageLabel}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">{t.languageSublabel}</p>
          </div>
          <div className="inline-flex items-center p-0.5 rounded-full border avelon-border shrink-0">
            {(['en', 'hi'] as const).map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => setLang(code)}
                className={`min-h-[30px] px-3 rounded-full text-xs font-semibold cursor-pointer transition-colors ${
                  lang === code
                    ? 'bg-accent text-white'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                {code === 'en' ? 'EN' : 'हिंदी'}
              </button>
            ))}
          </div>
        </div>

        <div className="py-3 flex items-center justify-between gap-4">
          <div>
            <p className="font-medium text-slate-900 dark:text-white">{t.twoFactor}</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">Preview secondary check</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={profile.twoFactorPreview}
            onClick={() => onUpdatePreferences({ twoFactorPreview: !profile.twoFactorPreview })}
            className={`w-11 h-6 rounded-full transition-colors p-0.5 shrink-0 cursor-pointer ${
              profile.twoFactorPreview ? 'bg-accent' : 'bg-slate-300 dark:bg-slate-700'
            }`}
          >
            <span className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${profile.twoFactorPreview ? 'translate-x-5' : 'translate-x-0'}`} />
          </button>
        </div>

        <div className="py-3 flex items-center justify-between gap-4">
          <div>
            <p className="font-medium text-slate-900 dark:text-white">{t.darkAppearance}</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">Switch canvas tone</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={devConfig.darkMode}
            onClick={() => onUpdateDevConfig({ darkMode: !devConfig.darkMode })}
            className={`w-11 h-6 rounded-full transition-colors p-0.5 shrink-0 cursor-pointer ${
              devConfig.darkMode ? 'bg-accent' : 'bg-slate-300 dark:bg-slate-700'
            }`}
          >
            <span className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${devConfig.darkMode ? 'translate-x-5' : 'translate-x-0'}`} />
          </button>
        </div>

        <div className="py-3 flex items-center justify-between gap-4">
          <div>
            <p className="font-medium text-slate-900 dark:text-white flex items-center gap-1.5">
              <Smartphone className="w-3.5 h-3.5 text-slate-400" />
              {t.androidFrame}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">Mobile preview on desktop</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={devConfig.viewportMode === 'mobile-preview'}
            onClick={() =>
              onUpdateDevConfig({
                viewportMode: devConfig.viewportMode === 'mobile-preview' ? 'responsive' : 'mobile-preview',
              })
            }
            className={`w-11 h-6 rounded-full transition-colors p-0.5 shrink-0 cursor-pointer ${
              devConfig.viewportMode === 'mobile-preview' ? 'bg-accent' : 'bg-slate-300 dark:bg-slate-700'
            }`}
          >
            <span className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${devConfig.viewportMode === 'mobile-preview' ? 'translate-x-5' : 'translate-x-0'}`} />
          </button>
        </div>
      </div>

      <div className="pt-3 border-t avelon-border flex flex-wrap gap-2.5">
        {onOpenHelp && (
          <button
            type="button"
            onClick={onOpenHelp}
            className="min-h-[40px] px-4 rounded-xl bg-accent-soft text-accent text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LifeBuoy className="w-3.5 h-3.5" />
            {t.helpTitle}
          </button>
        )}
        <button
          type="button"
          onClick={onReplayOnboarding}
          className="min-h-[40px] px-4 rounded-xl border avelon-border text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          {t.replayOnboarding}
        </button>
        <button
          type="button"
          onClick={onSignOut}
          className="min-h-[40px] px-4 rounded-xl border border-rose-200 dark:border-rose-900/60 text-xs font-medium text-rose-700 dark:text-rose-400 inline-flex items-center gap-1.5 cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          {t.signOut}
        </button>
      </div>
    </section>
  );

  const walletCardsGrid = (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      {vaultDocs.map((doc, idx) => {
        const showRaw = !!revealedIds[doc.id];
        return (
          <motion.div
            key={doc.id}
            initial={{ opacity: 0, y: 12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ ...AVELON_SPRING, delay: idx * 0.055 }}
            whileHover={{ y: -3, scale: 1.01 }}
            className={`p-4 avelon-radius flex flex-col justify-between min-h-[122px] shadow-xs hover:shadow-md transition-shadow ${
              designPreset === 'obsidian'
                ? 'bg-gradient-to-br from-slate-800 to-slate-950 border border-slate-700/80 text-white'
                : idx === 0
                  ? 'avelon-banner-sheen bg-accent text-white'
                  : 'avelon-surface border text-slate-900 dark:text-white'
            }`}
          >
            <div className="relative z-10 flex items-start justify-between gap-2">
              <div>
                <p className={`text-[11px] ${idx === 0 || designPreset === 'obsidian' ? 'opacity-75' : 'text-slate-500 dark:text-slate-400'}`}>
                  {doc.issuer}
                </p>
                <p className="font-display text-sm font-bold mt-0.5">{doc.title}</p>
              </div>
              <motion.button
                type="button"
                whileTap={{ scale: 0.86 }}
                onClick={() => toggleReveal(doc.id)}
                aria-label="Toggle mask"
                className="p-1.5 rounded-lg bg-black/10 hover:bg-black/20 cursor-pointer"
              >
                {showRaw ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </motion.button>
            </div>
            <div className="relative z-10 mt-4 overflow-hidden min-h-[22px]">
              <AnimatePresence mode="wait" initial={false}>
                <motion.p
                  key={showRaw ? 'raw' : 'masked'}
                  initial={{ opacity: 0, y: 5 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -5 }}
                  transition={{ duration: 0.18, ease: AVELON_EASE }}
                  className="font-mono text-sm tracking-wider tabular-nums"
                >
                  {showRaw ? doc.rawPreviewValue : doc.maskedValue}
                </motion.p>
              </AnimatePresence>
            </div>
          </motion.div>
        );
      })}
    </div>
  );

  const listVaultBlock = (
    <section className={`${cardSurface} p-5 sm:p-6`}>
      <h2 className="font-display text-base font-bold text-slate-900 dark:text-white flex items-center gap-2 mb-4">
        <FileKey2 className="w-4 h-4 text-accent" />
        Document Register (Masked Preview)
      </h2>
      <div className="divide-y divide-slate-200/70 dark:divide-slate-800">
        {vaultDocs.map((doc) => {
          const showRaw = !!revealedIds[doc.id];
          return (
            <div key={doc.id} className="py-3.5 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-900 dark:text-white">{doc.title}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {doc.issuer} · {doc.status}
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="font-mono text-xs text-slate-800 dark:text-slate-200 tabular-nums hidden sm:inline">
                  {showRaw ? doc.rawPreviewValue : doc.maskedValue}
                </span>
                <button
                  type="button"
                  onClick={() => toggleReveal(doc.id)}
                  aria-label="Toggle mask"
                  className="min-h-[36px] min-w-[36px] rounded-lg border avelon-border inline-flex items-center justify-center text-slate-600 dark:text-slate-300 cursor-pointer"
                >
                  {showRaw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );

  return (
    <div className="avelon-enter space-y-6 pb-10">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            {designPreset === 'vault'
              ? 'Citizen Dossier & Document Register'
              : designPreset === 'obsidian'
                ? 'Security Vault & Account'
                : t.profileTitle}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t.profileSubtitle}
          </p>
        </div>
        {savedNotice && (
          <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400" role="status">
            Saved
          </span>
        )}
      </div>

      {profileSyncState === 'loading' && (
        <div
          role="status"
          className="rounded-xl border avelon-border bg-slate-50 dark:bg-slate-900/50 px-3.5 py-2.5 text-xs text-slate-600 dark:text-slate-300 flex items-center gap-2"
        >
          <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
          Syncing your profile with Avelon...
        </div>
      )}

      {profileSyncState === 'offline_cached' && (
        <div
          role="status"
          className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300 flex items-center justify-between gap-3"
        >
          <span>{profileSyncError || 'Offline: showing your last confirmed profile.'}</span>
          {onRetryProfileSync && (
            <button
              type="button"
              onClick={onRetryProfileSync}
              className="font-semibold underline shrink-0 cursor-pointer"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {profileSyncState === 'error' && profileSyncError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-3"
        >
          <span>{profileSyncError}</span>
          {onRetryProfileSync && (
            <button
              type="button"
              onClick={onRetryProfileSync}
              className="font-semibold underline shrink-0 cursor-pointer"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {/* Distinct structural layout per theme */}
      {designPreset === 'express' ? (
        /* 02. EXPRESS — Profile Info on Top + Smart Document Vault + Cloud Sync + Security Center + Preferences */
        <div className="space-y-5">
          {identityBlock}
          <SmartVaultManager
            docs={vaultDocs}
            cardSurface={cardSurface}
            onChangeDocs={onUpdateVaultDocs}
          />
          <GoogleCloudSyncCard
            vaultDocs={vaultDocs}
            applications={applications}
            expectedEmail={authUser?.email || profile.email}
            onMergeVaultDocs={onUpdateVaultDocs}
          />
          <SecurityCenterCard
            authUser={authUser}
            isGoogleUser={isGoogleUser}
            cloudHasPassword={cloudHasPassword}
            cloudHasMpin={cloudHasMpin}
            autoLockMinutes={autoLockMinutes}
            cardSurface={cardSurface}
            onChangeAutoLock={onChangeAutoLock}
            onOpenMpinSetup={onOpenMpinSetup}
            onOpenPasswordSetup={onOpenPasswordSetup}
            onLockNow={onLockNow}
            onOpenLogin={onOpenLogin}
            onUpdateAuthUser={onUpdateAuthUser}
            onForceLogout={onSignOut}
          />
          <PWAInstallButton
            variant="banner"
            alwaysShow
            label="Install Avelon App"
          />
          {securityBlock}
        </div>
      ) : designPreset === 'vault' ? (
        /* 03. VAULT — 2-Column Editorial Dossier Split */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-4 space-y-5">{identityBlock}</div>
          <div className="lg:col-span-8 space-y-5">
            {listVaultBlock}
            {securityBlock}
          </div>
        </div>
      ) : designPreset === 'obsidian' ? (
        /* 04. OBSIDIAN — Metallic Vault Key Cards Left + Console Controls Right */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-7 space-y-5">
            {walletCardsGrid}
            {identityBlock}
          </div>
          <div className="lg:col-span-5">{securityBlock}</div>
        </div>
      ) : designPreset === 'bento' ? (
        /* 05. BENTO — Modular Asymmetric Bento Profile Grid */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-7">{identityBlock}</div>
          <div className="lg:col-span-5">{securityBlock}</div>
          <div className="lg:col-span-12">{walletCardsGrid}</div>
        </div>
      ) : (
        /* 01. CIVIC — Classic Vertical Stack */
        <div className="space-y-6">
          {identityBlock}
          {listVaultBlock}
          {securityBlock}
        </div>
      )}
    </div>
  );
}
