import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  FileCheck2,
  FolderOpen,
  Info,
  Layers,
  LifeBuoy,
  PhoneCall,
  Receipt,
  Search,
  ShieldCheck,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { useFirebase } from '../context/FirebaseProvider';
import {
  createNotificationInFirestore,
  syncApplicationToFirestore,
} from '../services/firestoreSync';
import {
  ApplicationRecord,
  CardStyle,
  UploadedDocMeta,
  UserProfile,
  VaultDocument,
} from '../types/avelon';
import {
  CatalogueCategory,
  CatalogueService,
  DELIVERY_MODE_META,
  FIELD_TYPE_META,
  FieldValueMap,
  getNormalizedWorkflow,
  getServiceButtonConfig,
  getServiceExtraChargesTotal,
  getServiceFeeRange,
  isDocVisible,
  isFieldRequired,
  isFieldVisible,
  SimpleDocConfig,
  SimpleFieldConfig,
  WorkflowStepConfig,
} from '../types/catalogue';
import {
  createRazorpayOrder,
  fetchPaymentConfig,
  submitServerApplication,
  uploadEncryptedVaultFile,
  verifyRazorpayPayment,
} from '../utils/workflowApi';
import { classifySubmissionOutcome } from '../utils/applicationMerge';
import {
  applyInputFormat,
  buildAcceptAttr,
  validateStudioFieldValue,
  validateUploadedFileForRule,
} from '../utils/studioValidation';
import { AVELON_EASE } from './motion/AvelonMotion';
import { getCatalogueIcon } from './ServiceIcon';

interface ServiceRequestPageProps {
  service: CatalogueService;
  category?: CatalogueCategory;
  profile: UserProfile;
  vaultDocs: VaultDocument[];
  cardStyle: CardStyle;
  isMobilePreview: boolean;
  previewMode?: boolean;
  onBack: () => void;
  onSubmitted: (record: ApplicationRecord) => void;
  onViewRequests: () => void;
  onOpenReceipt: (record: ApplicationRecord) => void;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve(result.includes(',') ? result.split(',')[1] : result);
    };
    reader.onerror = () => reject(new Error('Could not read file.'));
    reader.readAsDataURL(file);
  });
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function makePreviewRequestId(serviceId: string): string {
  const tag =
    serviceId
      .replace(/[^a-zA-Z0-9]/g, '')
      .toUpperCase()
      .slice(0, 4) || 'SRV';
  const rand = Math.floor(100000 + Math.random() * 899999);
  return `PREVIEW-${tag}-${rand}`;
}

interface RazorpayCheckoutResponse {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

type RazorpayConstructor = new (options: Record<string, unknown>) => {
  open: () => void;
  on: (event: string, cb: (resp?: unknown) => void) => void;
};

let razorpayScriptPromise: Promise<boolean> | null = null;
function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if ((window as unknown as { Razorpay?: RazorpayConstructor }).Razorpay) {
    return Promise.resolve(true);
  }
  if (!razorpayScriptPromise) {
    razorpayScriptPromise = new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.async = true;
      script.onload = () =>
        resolve(Boolean((window as unknown as { Razorpay?: RazorpayConstructor }).Razorpay));
      script.onerror = () => {
        razorpayScriptPromise = null;
        resolve(false);
      };
      document.body.appendChild(script);
    });
  }
  return razorpayScriptPromise;
}

function formatFeeRangeLabel(min: number, max: number): string {
  if (min === 0 && max === 0) return '₹0 / Free inquiry';
  if (min === max) return `₹${min}`;
  return `₹${min} – ₹${max}`;
}

function buildInitialFieldValues(fields: SimpleFieldConfig[]): FieldValueMap {
  const initial: FieldValueMap = {};
  for (const f of fields) {
    if (f.defaultValue !== undefined && f.defaultValue !== '') {
      if (f.type === 'checkbox') {
        initial[f.id] = f.defaultValue === 'true';
      } else if (f.type === 'multi_select') {
        initial[f.id] = f.defaultValue
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);
      } else {
        initial[f.id] = f.defaultValue;
      }
    }
  }
  return initial;
}

export const ServiceRequestPage: React.FC<ServiceRequestPageProps> = ({
  service,
  category,
  profile,
  vaultDocs,
  cardStyle,
  isMobilePreview,
  previewMode = false,
  onBack,
  onSubmitted,
  onViewRequests,
  onOpenReceipt,
}) => {
  const { firebaseUser } = useFirebase();
  const topRef = useRef<HTMLDivElement>(null);

  const activeOptions = useMemo(
    () => service.options.filter((o) => o.active),
    [service.options]
  );

  const workflow = useMemo(() => getNormalizedWorkflow(service), [service]);
  const showOverviewStep = workflow.showOverviewBeforeApply !== false &&
    workflow.steps.some((s) => s.kind === 'overview' && s.enabled);

  const flowSteps = useMemo<WorkflowStepConfig[]>(
    () => workflow.steps.filter((s) => s.enabled && s.kind !== 'overview'),
    [workflow.steps]
  );

  // stepIndex: -1 = Service Overview, 0..flowSteps.length-1 = configured workflow steps, flowSteps.length = Confirmation
  const [stepIndex, setStepIndex] = useState<number>(showOverviewStep ? -1 : 0);
  const [fullName, setFullName] = useState(profile.fullName || '');
  const [mobile, setMobile] = useState((profile.phone || '').replace(/\D/g, '').slice(-10));
  const [email, setEmail] = useState(profile.email || '');
  const [selectedOptionId, setSelectedOptionId] = useState(activeOptions[0]?.id || '');
  const [fieldValues, setFieldValues] = useState<FieldValueMap>(() =>
    buildInitialFieldValues(service.fields)
  );
  const [fieldSearchQueries, setFieldSearchQueries] = useState<Record<string, string>>({});
  const [docChoice, setDocChoice] = useState<'now' | 'later' | ''>('');
  const [docs, setDocs] = useState<UploadedDocMeta[]>([]);
  const [uploadingDocId, setUploadingDocId] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [vaultPickerFor, setVaultPickerFor] = useState<string | null>(null);
  const [proceedMode, setProceedMode] = useState<'pay_now' | 'consult_first'>(
    service.payNowEnabled ? 'pay_now' : 'consult_first'
  );
  const [extraNote, setExtraNote] = useState('');
  const [contactFollowUpConsent, setContactFollowUpConsent] = useState(false);
  const [contactFollowUpChannel, setContactFollowUpChannel] = useState<
    'whatsapp_manual' | 'phone_manual'
  >('whatsapp_manual');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [paymentNotice, setPaymentNotice] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [submittedRecord, setSubmittedRecord] = useState<ApplicationRecord | null>(null);
  const [showAssistTip, setShowAssistTip] = useState(false);

  const isConfirmed = stepIndex >= flowSteps.length;
  const currentStep = stepIndex >= 0 && stepIndex < flowSteps.length ? flowSteps[stepIndex] : null;

  const modeMeta = DELIVERY_MODE_META[service.deliveryMode];
  const CategoryIcon = getCatalogueIcon(category?.icon);

  const applyBtn = getServiceButtonConfig(service, 'applyService');
  const submitBtn = getServiceButtonConfig(service, 'submitRequest');
  const payNowBtn = getServiceButtonConfig(service, 'payNow');
  const consultBtn = getServiceButtonConfig(service, 'consultFirst');
  const uploadNowBtn = getServiceButtonConfig(service, 'uploadDocuments');
  const continueBtn = getServiceButtonConfig(service, 'saveContinue');
  const backBtn = getServiceButtonConfig(service, 'back');
  const cancelBtn = getServiceButtonConfig(service, 'cancelRequest');
  const assistBtn = getServiceButtonConfig(service, 'getAssistance');

  const selectedOption = useMemo(
    () => activeOptions.find((o) => o.id === selectedOptionId) || activeOptions[0],
    [activeOptions, selectedOptionId]
  );

  const visibleFields = useMemo(
    () => service.fields.filter((f) => isFieldVisible(f, selectedOptionId, fieldValues)),
    [service.fields, selectedOptionId, fieldValues]
  );

  const stepFields = useMemo(() => {
    if (!currentStep) return [];
    if (currentStep.kind === 'custom') {
      if (currentStep.collectFieldIds && currentStep.collectFieldIds.length > 0) {
        return visibleFields.filter((f) => currentStep.collectFieldIds!.includes(f.id));
      }
      return visibleFields.filter((f) => f.stepKey === currentStep.key);
    }
    if (currentStep.kind === 'basic_info') {
      // Exclude fields explicitly routed to a custom step
      const customKeys = new Set(flowSteps.filter((s) => s.kind === 'custom').map((s) => s.key));
      const customFieldIds = new Set(
        flowSteps
          .filter((s) => s.kind === 'custom')
          .flatMap((s) => s.collectFieldIds || [])
      );
      return visibleFields.filter(
        (f) => !customFieldIds.has(f.id) && (!f.stepKey || !customKeys.has(f.stepKey))
      );
    }
    return [];
  }, [currentStep, flowSteps, visibleFields]);

  const visibleDocs = useMemo(
    () => service.documents.filter((d) => isDocVisible(d, selectedOptionId)),
    [service.documents, selectedOptionId]
  );

  const feeRange = useMemo(() => getServiceFeeRange(service), [service]);
  const extraCharges = useMemo(() => getServiceExtraChargesTotal(service), [service]);
  const activeExtraChargesList = useMemo(
    () => (service.extraCharges || []).filter((c) => c.active !== false && (Number(c.amount) || 0) > 0),
    [service.extraCharges]
  );

  const activeServiceFee = selectedOption ? selectedOption.feeAmount : service.baseAssistanceFee;
  const basePayNowFee = Math.max(0, Number(activeServiceFee) || 0);
  const payNowFee = basePayNowFee + extraCharges.taxable + extraCharges.nonTaxable;
  const payNowGst = Math.round((basePayNowFee + extraCharges.taxable) * 0.18);
  const payNowTotal = payNowFee + payNowGst;

  const consultFee = Math.max(0, Number(service.consultationFee) || 0);
  const consultGst = Math.round(consultFee * 0.18);
  const consultTotal = consultFee + consultGst;

  const typicalTurnaround = useMemo(() => {
    const unique = Array.from(
      new Set(activeOptions.map((o) => o.turnaround?.trim()).filter(Boolean))
    ) as string[];
    if (unique.length === 0) return 'Varies by request';
    if (unique.length === 1) return unique[0];
    return `${unique[0]} (up to ${unique[unique.length - 1]})`;
  }, [activeOptions]);

  const overviewPoints = useMemo(() => {
    if (service.overviewHighlights && service.overviewHighlights.length > 0) {
      return service.overviewHighlights.map((x) => x.trim()).filter(Boolean).slice(0, 5);
    }
    const points: string[] = [];
    if (service.tagline) points.push(service.tagline);
    if (activeOptions.length > 0) {
      const sampleLabels = activeOptions.slice(0, 3).map((o) => o.label).join(', ');
      points.push(
        `Covers: ${sampleLabels}${activeOptions.length > 3 ? ` +${activeOptions.length - 3} more` : ''}`
      );
    }
    if (service.consultFirstEnabled) {
      points.push(
        consultFee === 0
          ? 'Free callback option available before paying.'
          : 'Option to consult our desk before full filing.'
      );
    }
    points.push(
      service.documents.length > 0
        ? 'Upload documents now or share them later with our team.'
        : 'Minimal details needed — upload supporting files only if applicable.'
    );
    return points.slice(0, 4);
  }, [service, activeOptions, consultFee]);

  const surfaceCls = `avelon-surface border avelon-border rounded-2xl ${
    cardStyle === 'elevated' ? 'shadow-sm' : ''
  }`;

  const scrollTop = () => {
    const run = () => {
      try {
        window.scrollTo(0, 0);
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
        const mainEl = topRef.current?.closest('main');
        if (mainEl) mainEl.scrollTo({ top: 0, behavior: 'auto' });
        topRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' });
      } catch {
        // ignore scroll errors
      }
    };
    run();
    window.requestAnimationFrame(run);
  };

  useEffect(() => {
    scrollTop();
  }, [stepIndex]);

  const clearErr = (key: string) => {
    setErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const buttonClass = (
    variant: string | undefined,
    fallback: 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger'
  ) => {
    const v = variant || fallback;
    if (v === 'danger') {
      return 'inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 text-xs font-semibold cursor-pointer hover:opacity-90';
    }
    if (v === 'outline') {
      return 'inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border avelon-border text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer hover:border-accent';
    }
    if (v === 'secondary') {
      return 'inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-accent-soft text-accent text-xs font-semibold cursor-pointer hover:opacity-90';
    }
    if (v === 'ghost') {
      return 'inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-accent hover:bg-accent-soft/60 cursor-pointer';
    }
    return 'inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl bg-accent text-white text-xs sm:text-sm font-semibold cursor-pointer hover:opacity-95 disabled:opacity-60';
  };

  const validateFieldsList = (fields: SimpleFieldConfig[], targetErrors: Record<string, string>) => {
    for (const f of fields) {
      const uploadedForField = docs.filter((d) => d.label === f.label).length;
      const err = validateStudioFieldValue(f, fieldValues, uploadedForField);
      if (err) targetErrors[f.id] = err;
    }
  };

  const validateCurrentStep = (): boolean => {
    const nextErrors: Record<string, string> = {};
    if (!currentStep) return true;

    if (currentStep.kind === 'options') {
      if (!selectedOptionId && activeOptions.length > 0) {
        nextErrors.option = 'Please choose a sub-service to continue.';
      }
    } else if (currentStep.kind === 'basic_info') {
      if (fullName.trim().length < 2) nextErrors.fullName = 'Please enter your full name.';
      const digits = mobile.replace(/\D/g, '');
      if (digits.length !== 10) nextErrors.mobile = 'Please enter a valid 10-digit mobile number.';
      if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        nextErrors.email = 'Please enter a valid email address or leave it blank.';
      }
      validateFieldsList(stepFields, nextErrors);
    } else if (currentStep.kind === 'custom') {
      validateFieldsList(stepFields, nextErrors);
    } else if (currentStep.kind === 'documents') {
      const mustUploadNow = currentStep.requireDocs === true || currentStep.allowUploadLater === false;
      const effectiveChoice = mustUploadNow ? 'now' : docChoice;
      if (!effectiveChoice) {
        nextErrors.docChoice = 'Please choose Upload Now or Upload Later.';
      } else if (effectiveChoice === 'now') {
        for (const d of visibleDocs) {
          if (d.required && !docs.some((item) => item.label === d.label)) {
            nextErrors[`doc_${d.id}`] = `Please upload ${d.label}${mustUploadNow ? '' : ', or select Upload Later'}.`;
          }
        }
      }
    } else if (currentStep.kind === 'payment') {
      if (proceedMode === 'pay_now' && !service.payNowEnabled) {
        nextErrors.proceed = 'Please select consultation / assistance to continue.';
      }
      if (
        proceedMode === 'consult_first' &&
        (!service.consultFirstEnabled || currentStep.allowConsultFirst === false || currentStep.requirePayment === true)
      ) {
        nextErrors.proceed = 'Payment is required for this service step.';
      }
    }

    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handleStartApply = () => {
    setErrors({});
    setStepIndex(0);
    scrollTop();
  };

  const handleNext = () => {
    if (!validateCurrentStep()) return;
    setStepIndex((s) => Math.min(s + 1, flowSteps.length - 1));
  };

  const handleBackStep = () => {
    if (isConfirmed) {
      onBack();
      return;
    }
    if (stepIndex === -1) {
      onBack();
      return;
    }
    if (stepIndex === 0) {
      if (showOverviewStep) {
        setStepIndex(-1);
        return;
      }
      onBack();
      return;
    }
    setStepIndex((s) => Math.max(0, s - 1));
  };

  const handleUploadFile = async (
    docLabel: string,
    docKey: string,
    required: boolean,
    file: File | null,
    rules?: { acceptedFileTypes?: string[]; maxFileSizeMb?: number; fieldType?: SimpleFieldConfig['type'] }
  ) => {
    if (!file) return;
    setUploadError(null);
    const ruleErr = validateUploadedFileForRule(file, rules);
    if (ruleErr) {
      setUploadError(ruleErr);
      setErrors((prev) => ({ ...prev, [docKey]: ruleErr }));
      return;
    }

    setUploadingDocId(docKey);
    try {
      const meta: UploadedDocMeta = {
        id: `DOC-${Date.now().toString(36).toUpperCase()}`,
        label: docLabel,
        fileName: file.name,
        fileSizeBytes: file.size,
        mimeType: file.type || 'application/octet-stream',
        verifiedLocal: true,
        uploadedAt: new Date().toLocaleDateString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        }),
        status: 'Submitted',
        required,
      };

      if (!previewMode) {
        try {
          const idToken = firebaseUser ? await firebaseUser.getIdToken() : undefined;
          const base64 = await fileToBase64(file);
          const upRes = await uploadEncryptedVaultFile(
            {
              title: docLabel,
              fileName: file.name,
              mimeType: file.type,
              dataBase64: base64,
            },
            idToken ? { firebaseIdToken: idToken } : undefined
          );
          if (!upRes.ok) {
            const msg = upRes.err.error || 'Encrypted upload failed. Please try again.';
            setUploadError(msg);
            setErrors((prev) => ({ ...prev, [docKey]: msg }));
            return;
          }
          meta.vaultFileId = upRes.data.fileId;
          meta.encrypted = true;
          meta.sha256Short = upRes.data.sha256Short;
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Encrypted upload failed. Please try again.';
          setUploadError(msg);
          setErrors((prev) => ({ ...prev, [docKey]: msg }));
          return;
        }
      }

      setDocs((prev) => [...prev.filter((d) => d.label !== docLabel), meta]);
      clearErr(docKey);
      clearErr(`doc_${docKey}`);
    } catch {
      setUploadError('Could not process selected file.');
    } finally {
      setUploadingDocId(null);
    }
  };

  const handleAttachFromVault = (doc: SimpleDocConfig, vDoc: VaultDocument) => {
    const meta: UploadedDocMeta = {
      id: `DOC-${Date.now().toString(36).toUpperCase()}`,
      label: doc.label,
      fileName: vDoc.fileName || `${vDoc.title}.pdf`,
      fileSizeBytes: vDoc.fileSizeBytes || 20480,
      mimeType: vDoc.mimeType || 'application/pdf',
      verifiedLocal: true,
      uploadedAt: new Date().toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      }),
      status: 'Submitted',
      required: doc.required,
      ...(vDoc.vaultFileId
        ? { vaultFileId: vDoc.vaultFileId, encrypted: true, sha256Short: vDoc.sha256Short }
        : {}),
    };
    setDocs((prev) => [...prev.filter((d) => d.label !== doc.label), meta]);
    setVaultPickerFor(null);
    clearErr(`doc_${doc.id}`);
  };

  const handleSubmit = async (chosenMode: 'pay_now' | 'consult_first') => {
    setProceedMode(chosenMode);
    setSubmitError(null);
    setPaymentNotice(null);
    setSyncNotice(null);
    setSubmitting(true);

    const mobileDigits = mobile.replace(/\D/g, '').slice(-10);
    const mobileMasked =
      mobileDigits.length >= 4 ? `+91 •••••• ${mobileDigits.slice(-4)}` : 'Not provided';
    const isConsult = chosenMode === 'consult_first';
    const feeBase = isConsult ? consultFee : payNowFee;
    const feeGst = isConsult ? consultGst : payNowGst;
    const feeTotal = isConsult ? consultTotal : payNowTotal;

    const optionLabel = selectedOption?.label || service.name;
    const today = new Date().toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });

    const sanitizedFields: Record<string, string | boolean | string[]> = {};
    for (const f of visibleFields) {
      if (FIELD_TYPE_META[f.type]?.isLayoutOnly) continue;
      const val = fieldValues[f.id];
      if (val !== undefined && val !== '' && (!Array.isArray(val) || val.length > 0)) {
        sanitizedFields[f.label] = val;
      }
    }

    const serviceDetails: Record<string, unknown> = {
      catalogueVersion: 2,
      studioVersion: service.publishedVersion ?? 1,
      requestMode: chosenMode,
      optionId: selectedOption?.id || 'default',
      optionLabel,
      deliveryMode: service.deliveryMode,
      documentChoice: docChoice || 'later',
      basicInfo: sanitizedFields,
      studioSnapshot: {
        serviceName: service.name,
        optionLabel,
        baseFee: isConsult ? consultFee : basePayNowFee,
        standardBaseFee: basePayNowFee,
        extraChargesTotal: extraCharges.total,
        fieldLabels: visibleFields
          .filter((f) => !FIELD_TYPE_META[f.type]?.isLayoutOnly)
          .map((f) => f.label)
          .slice(0, 20),
      },
      ...(extraNote.trim() ? { customerNote: extraNote.trim().slice(0, 400) } : {}),
    };

    const previewRecord: ApplicationRecord = {
      id: makePreviewRequestId(service.id),
      ownerId: firebaseUser?.uid,
      serviceId: service.id,
      serviceTitle: `${service.shortName} · ${optionLabel}`,
      categoryLabel: category?.name || 'Citizen Service',
      applicantName: fullName.trim() || 'Applicant',
      mobileMasked,
      email: email.trim(),
      stateCity: [profile.city, profile.state].filter(Boolean).join(', ') || 'India',
      idReferenceMasked:
        String(
          fieldValues.existing_pan ||
            fieldValues.pan_number ||
            fieldValues.existing_gstin ||
            fieldValues.existing_passport ||
            fieldValues.existing_dl ||
            fieldValues.vehicle_number ||
            '—'
        ).slice(0, 24) || '—',
      govtFee: 0,
      serviceFee: feeBase,
      gstAmount: feeGst,
      totalAmount: feeTotal,
      status: (service.customerStatuses?.[0] as ApplicationRecord['status']) || 'Submitted',
      paymentStatus: feeTotal === 0 ? 'verified' : 'pending',
      paymentMode: isConsult
        ? feeTotal === 0
          ? 'Get Help (Free Callback)'
          : 'Get Help to Complete (Payment Pending)'
        : feeTotal === 0
          ? 'Pay Now (₹0 Assistance)'
          : 'Pay Now · Payment Pending',
      assignedTo: 'Unassigned',
      assignedTeamType: `Recommended: ${service.assignedTeam}`,
      submittedAt: today,
      updatedAt: today,
      createdAtIso: new Date().toISOString(),
      documents: docs,
      notes: `${isConsult ? consultBtn.label : payNowBtn.label} · ${optionLabel} · Docs: ${docChoice === 'now' ? `${docs.length} uploaded` : docs.length > 0 ? `${docs.length} inline` : 'Upload later'}${extraNote.trim() ? ` · ${extraNote.trim().slice(0, 200)}` : ''}`,
      escalated: false,
      serviceModule: service.id,
      serviceOption: selectedOption?.id || 'default',
      serviceRoute: modeMeta.routeId,
      serviceDetails,
    };

    if (previewMode) {
      await new Promise((r) => window.setTimeout(r, 250));
      setSubmittedRecord(previewRecord);
      setStepIndex(flowSteps.length);
      setSubmitting(false);
      return;
    }

    try {
      const idToken = firebaseUser ? await firebaseUser.getIdToken() : undefined;

      // Authoritative server submission FIRST (mints CSPRNG AVL-YYYY-XXXXXXXX ID & computes fees)
      const serverRes = await submitServerApplication(
        {
          serviceId: previewRecord.serviceId,
          serviceTitle: previewRecord.serviceTitle,
          applicantName: previewRecord.applicantName,
          phone: mobileDigits || '0000000000',
          email: previewRecord.email,
          stateCity: previewRecord.stateCity,
          idRef: previewRecord.idReferenceMasked,
          notes: previewRecord.notes,
          consentAccepted: true,
          documents: previewRecord.documents,
          serviceModule: service.id,
          serviceOption: selectedOption?.id || 'default',
          serviceRoute: modeMeta.routeId,
          requestMode: chosenMode,
          contactFollowUpConsent,
          contactFollowUpChannel,
          serviceDetails,
        },
        idToken ? { firebaseIdToken: idToken } : undefined
      );
      if (!serverRes.ok) {
        setSubmitError(serverRes.err.error);
        setSubmitting(false);
        return;
      }

      // Backend record is canonical and authoritative for ID, mode, fees, snapshot, status, paymentStatus
      let persisted: ApplicationRecord = {
        ...serverRes.data.application,
      };

      // Online payment flow (Razorpay TEST mode only)
      if (!isConsult && persisted.totalAmount > 0) {
        const cfgRes = await fetchPaymentConfig();
        if (
          cfgRes.ok &&
          cfgRes.data.configured &&
          cfgRes.data.mode === 'test' &&
          !cfgRes.data.liveBlocked
        ) {
          const orderRes = await createRazorpayOrder(
            {
              serviceId: persisted.serviceId,
              serviceOption: persisted.serviceOption || selectedOption?.id || 'default',
              applicationId: persisted.id,
              requestMode: persisted.requestMode || chosenMode,
            },
            idToken ? { firebaseIdToken: idToken } : undefined
          );
          if (orderRes.ok) {
            const loaded = await loadRazorpayCheckoutScript();
            const RzpCtor = (window as unknown as { Razorpay?: RazorpayConstructor }).Razorpay;
            if (loaded && RzpCtor) {
              const payOutcome = await new Promise<'paid' | 'cancelled' | 'failed'>((resolve) => {
                const rzp = new RzpCtor({
                  key: orderRes.data.keyId,
                  amount: orderRes.data.amountPaise,
                  currency: orderRes.data.currency,
                  name: 'AVELON',
                  description: `${service.shortName} · ${optionLabel}`,
                  order_id: orderRes.data.orderId,
                  prefill: {
                    name: persisted.applicantName,
                    email: persisted.email,
                    contact: mobileDigits,
                  },
                  theme: { color: '#2563eb' },
                  modal: {
                    ondismiss: () => resolve('cancelled'),
                  },
                  handler: async (resp: RazorpayCheckoutResponse) => {
                    const verifyRes = await verifyRazorpayPayment(
                      {
                        razorpay_order_id: resp.razorpay_order_id,
                        razorpay_payment_id: resp.razorpay_payment_id,
                        razorpay_signature: resp.razorpay_signature,
                        applicationId: persisted.id,
                      },
                      idToken ? { firebaseIdToken: idToken } : undefined
                    );
                    if (verifyRes.ok && verifyRes.data.verified) {
                      persisted = {
                        ...persisted,
                        paymentStatus: 'verified',
                        paymentMode: 'Razorpay Verified (TEST)',
                        status:
                          persisted.status === 'Submitted' ||
                          persisted.status === 'Payment Pending'
                            ? 'Admin Verified'
                            : persisted.status,
                      };
                      resolve('paid');
                    } else {
                      resolve('failed');
                    }
                  },
                });
                rzp.on('payment.failed', () => resolve('failed'));
                rzp.open();
              });
              if (payOutcome === 'cancelled') {
                setPaymentNotice(
                  'Request saved with payment pending. You can complete payment from My Requests later.'
                );
              } else if (payOutcome === 'failed') {
                setPaymentNotice(
                  'Payment could not be verified. Your request is saved with payment pending.'
                );
              }
            } else {
              setPaymentNotice(
                'Payment checkout could not load right now. Request saved with payment pending.'
              );
            }
          } else {
            setPaymentNotice(orderRes.err.error || 'Request saved with payment pending.');
          }
        } else {
          setPaymentNotice(
            cfgRes.ok && cfgRes.data.liveBlocked
              ? 'Live payments are disabled during testing. Request saved with payment pending.'
              : 'Online payment gateway (test mode) is not configured yet. Request saved with payment pending.'
          );
        }
      }

      // Secondary non-blocking Firestore mirror for Firebase-authenticated users.
      // Failure MUST NOT silently vanish or invalidate the already-persisted backend application.
      if (firebaseUser) {
        const safeMirror: ApplicationRecord = {
          ...persisted,
          paymentStatus: persisted.paymentStatus === 'verified' ? 'pending' : (persisted.paymentStatus ?? 'pending'),
        };
        let mirrorOk = false;
        try {
          await syncApplicationToFirestore(safeMirror);
          mirrorOk = true;
        } catch (mirrorErr) {
          console.warn(
            'Secondary Firestore mirror failed for application',
            persisted.id,
            mirrorErr instanceof Error ? mirrorErr.message : 'sync_error'
          );
        }
        const outcome = classifySubmissionOutcome({
          backendOk: true,
          mirrorAttempted: true,
          mirrorOk,
          requestId: persisted.id,
        });
        if (outcome.syncNotice) {
          setSyncNotice(outcome.syncNotice);
        }
        void createNotificationInFirestore(firebaseUser.uid, {
          kind: 'status',
          title: isConsult
            ? `Consultation requested · ${service.shortName}`
            : `Request submitted · ${service.shortName}`,
          message: `Request ${persisted.id} (${optionLabel}) received. Our team will reach out shortly.`,
          targetScreen: 'applications',
        }).catch(() => undefined);
      }

      setSubmittedRecord(persisted);
      onSubmitted(persisted);
      setStepIndex(flowSteps.length);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Unable to submit request. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const renderFieldBlock = (field: SimpleFieldConfig) => {
    if (field.type === 'section_heading') {
      return (
        <div key={field.id} className="pt-3 pb-1 border-b avelon-border">
          <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
            {field.label}
          </h3>
          {(field.description || field.helper) && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {field.description || field.helper}
            </p>
          )}
        </div>
      );
    }

    if (field.type === 'info') {
      const toneCls =
        field.noticeTone === 'warning'
          ? 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
          : field.noticeTone === 'success'
            ? 'bg-emerald-50/80 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
            : 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-200 dark:border-blue-800 text-blue-900 dark:text-blue-200';
      return (
        <div
          key={field.id}
          className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${toneCls}`}
        >
          <Info className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">{field.label}</p>
            {(field.description || field.helper) && (
              <p className="mt-0.5 opacity-90">{field.description || field.helper}</p>
            )}
          </div>
        </div>
      );
    }

    const req = isFieldRequired(field, fieldValues);
    const val = fieldValues[field.id];
    const hasErr = Boolean(errors[field.id]);
    const inputCls = `w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent ${
      hasErr ? 'border-rose-400' : 'avelon-border'
    }`;

    const setVal = (next: string | boolean | string[]) => {
      setFieldValues((p) => ({ ...p, [field.id]: next }));
      clearErr(field.id);
    };

    const renderControl = () => {
      if (field.type === 'checkbox') {
        return (
          <label className="flex items-start gap-2.5 p-3 rounded-xl border avelon-border bg-slate-50/70 dark:bg-slate-900/50 cursor-pointer">
            <input
              type="checkbox"
              checked={val === true}
              onChange={(e) => setVal(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-emerald-600"
            />
            <span className="text-xs text-slate-700 dark:text-slate-300">
              {field.description || field.helper || field.label}
            </span>
          </label>
        );
      }

      if (field.type === 'yes_no') {
        return (
          <div className="grid grid-cols-2 gap-2">
            {['Yes', 'No'].map((opt) => {
              const active = val === opt;
              return (
                <button
                  key={opt}
                  type="button"
                  onClick={() => setVal(opt)}
                  className={`min-h-[42px] px-4 rounded-xl border text-xs font-semibold cursor-pointer transition-colors ${
                    active
                      ? 'border-accent bg-accent text-white'
                      : 'avelon-border text-slate-700 dark:text-slate-200 hover:border-accent'
                  }`}
                >
                  {opt}
                </button>
              );
            })}
          </div>
        );
      }

      if (field.type === 'select') {
        return (
          <select value={String(val ?? '')} onChange={(e) => setVal(e.target.value)} className={inputCls}>
            <option value="">Select {field.label}</option>
            {(field.options || []).map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        );
      }

      if (field.type === 'searchable_select') {
        const q = (fieldSearchQueries[field.id] || '').trim().toLowerCase();
        const opts = (field.options || []).filter((o) =>
          !q ? true : o.label.toLowerCase().includes(q)
        );
        return (
          <div className="space-y-2 rounded-xl border avelon-border p-2.5 bg-white dark:bg-slate-900">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={fieldSearchQueries[field.id] || ''}
                onChange={(e) =>
                  setFieldSearchQueries((p) => ({ ...p, [field.id]: e.target.value }))
                }
                placeholder={`Search ${field.label}...`}
                className="w-full pl-8 pr-3 py-1.5 rounded-lg border avelon-border text-xs bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>
            <div className="max-h-36 overflow-y-auto space-y-1">
              {opts.length === 0 ? (
                <p className="text-[11px] text-slate-500 px-2 py-1.5">No matching options.</p>
              ) : (
                opts.map((opt) => {
                  const active = val === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setVal(opt.value)}
                      className={`w-full px-3 py-2 rounded-lg text-left text-xs flex items-center justify-between cursor-pointer ${
                        active
                          ? 'bg-accent-soft text-accent font-semibold'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      <span>{opt.label}</span>
                      {active && <Check className="w-3.5 h-3.5" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        );
      }

      if (field.type === 'multi_select') {
        const selectedArr = Array.isArray(val) ? val : [];
        return (
          <div className="flex flex-wrap gap-2">
            {(field.options || []).map((opt) => {
              const active = selectedArr.includes(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    const next = active
                      ? selectedArr.filter((x) => x !== opt.value)
                      : [...selectedArr, opt.value];
                    setVal(next);
                  }}
                  className={`min-h-[36px] px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    active
                      ? 'border-accent bg-accent text-white'
                      : 'avelon-border text-slate-700 dark:text-slate-200 hover:border-accent'
                  }`}
                >
                  {active && <Check className="w-3.5 h-3.5" />}
                  {opt.label}
                </button>
              );
            })}
          </div>
        );
      }

      if (field.type === 'radio' && field.options) {
        return (
          <div className="space-y-2">
            {field.options.map((opt) => {
              const active = val === opt.value;
              return (
                <label
                  key={opt.value}
                  className={`flex items-center gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors ${
                    active ? 'border-accent bg-accent-soft/60' : 'avelon-border'
                  }`}
                >
                  <input
                    type="radio"
                    name={`f-${field.id}`}
                    checked={active}
                    onChange={() => setVal(opt.value)}
                  />
                  <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
                    {opt.label}
                  </span>
                </label>
              );
            })}
          </div>
        );
      }

      if (field.type === 'address') {
        const parts = String(val ?? '').split(' | ');
        const line1 = parts[0] || '';
        const city = parts[1] || '';
        const state = parts[2] || '';
        const pin = parts[3] || '';
        const updatePart = (idx: number, nextPart: string) => {
          const next = [line1, city, state, pin];
          next[idx] = nextPart;
          setVal(next.every((x) => !x.trim()) ? '' : next.join(' | '));
        };
        return (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              value={line1}
              onChange={(e) => updatePart(0, e.target.value)}
              placeholder={field.placeholder || 'House / Street / Area'}
              className={`${inputCls} sm:col-span-2`}
            />
            <input
              type="text"
              value={city}
              onChange={(e) => updatePart(1, e.target.value)}
              placeholder="City / Town"
              className={inputCls}
            />
            <input
              type="text"
              value={state}
              onChange={(e) => updatePart(2, e.target.value)}
              placeholder="State"
              className={inputCls}
            />
            <input
              type="tel"
              inputMode="numeric"
              maxLength={6}
              value={pin}
              onChange={(e) => updatePart(3, e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="6-digit PIN Code"
              className={inputCls}
            />
          </div>
        );
      }

      if (field.type === 'file' || field.type === 'image' || field.type === 'document') {
        const attached = docs.find((d) => d.label === field.label);
        const busy = uploadingDocId === field.id;
        return attached ? (
          <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-300 dark:border-emerald-800 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200 truncate">
              <FileCheck2 className="w-4 h-4 text-emerald-600 shrink-0" />
              {attached.fileName} ({formatFileSize(attached.fileSizeBytes)})
            </span>
            <button
              type="button"
              onClick={() => setDocs((prev) => prev.filter((d) => d.label !== field.label))}
              className="text-xs font-semibold text-rose-600 cursor-pointer shrink-0"
            >
              Remove
            </button>
          </div>
        ) : (
          <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-dashed avelon-border hover:border-accent bg-slate-50/70 dark:bg-slate-900/50 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
            <Upload className="w-4 h-4 text-accent" />
            {busy ? 'Uploading...' : `Upload ${field.type === 'image' ? 'Image' : field.type === 'document' ? 'Document' : 'File'}`}
            <input
              type="file"
              accept={buildAcceptAttr(field.acceptedFileTypes, field.type)}
              className="hidden"
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                void handleUploadFile(field.label, field.id, req, f, {
                  acceptedFileTypes: field.acceptedFileTypes,
                  maxFileSizeMb: field.maxFileSizeMb,
                  fieldType: field.type,
                });
                e.target.value = '';
              }}
            />
          </label>
        );
      }

      if (field.type === 'textarea') {
        return (
          <textarea
            rows={3}
            value={String(val ?? '')}
            onChange={(e) => setVal(applyInputFormat(e.target.value, field.inputFormat))}
            placeholder={field.placeholder}
            maxLength={field.maxLength || 500}
            className={inputCls}
          />
        );
      }

      return (
        <input
          type={field.type}
          inputMode={field.type === 'tel' || field.inputFormat === 'digits' ? 'numeric' : field.type === 'number' ? 'decimal' : undefined}
          min={field.type === 'number' ? field.minValue : undefined}
          max={field.type === 'number' ? field.maxValue : undefined}
          value={String(val ?? '')}
          onChange={(e) => setVal(applyInputFormat(e.target.value, field.inputFormat))}
          placeholder={field.placeholder}
          maxLength={field.maxLength}
          className={inputCls}
        />
      );
    };

    return (
      <div key={field.id} className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            {field.label}
            {req && <span className="text-rose-600 ml-0.5">*</span>}
          </label>
          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            {req ? 'Required' : 'Optional'}
          </span>
        </div>
        {field.description && field.type !== 'checkbox' && (
          <p className="text-[11px] text-slate-500 dark:text-slate-400">{field.description}</p>
        )}
        {renderControl()}
        {field.helper && field.type !== 'checkbox' && (
          <p className="text-[11px] text-slate-500 dark:text-slate-400">{field.helper}</p>
        )}
        {errors[field.id] && (
          <p className="text-xs text-rose-600 flex items-center gap-1">
            <AlertCircle className="w-3.5 h-3.5" />
            {errors[field.id]}
          </p>
        )}
      </div>
    );
  };

  if (service.visibility === 'coming_soon' && !previewMode) {
    return (
      <div ref={topRef} className={`space-y-5 pb-12 ${isMobilePreview ? 'max-w-md mx-auto' : 'max-w-2xl mx-auto'}`}>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-accent cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Services
        </button>
        <section className={`${surfaceCls} p-6 text-center space-y-3`}>
          <div className="w-12 h-12 rounded-2xl bg-accent-soft text-accent flex items-center justify-center mx-auto">
            <CategoryIcon className="w-6 h-6" />
          </div>
          <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
            {service.name}
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
            {service.availabilityNote || 'This service is opening soon on AVELON. Check back shortly or explore other live services.'}
          </p>
          <button
            type="button"
            onClick={onBack}
            className="min-h-[42px] px-5 rounded-xl bg-accent text-white text-xs font-semibold cursor-pointer"
          >
            Browse Live Services
          </button>
        </section>
      </div>
    );
  }

  return (
    <div ref={topRef} className={`space-y-5 pb-12 ${isMobilePreview ? 'max-w-md mx-auto' : 'max-w-3xl mx-auto'}`}>
      {previewMode && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2 text-[11px] font-semibold text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
          <span>Live Preview Mode — Submissions are simulated and never saved to live queues.</span>
          <button
            type="button"
            onClick={() => {
              setStepIndex(showOverviewStep ? -1 : 0);
              setErrors({});
              setSubmittedRecord(null);
            }}
            className="underline shrink-0 cursor-pointer"
          >
            Restart
          </button>
        </div>
      )}

      {/* Individual Service Page Header */}
      <div className="flex items-start gap-3">
        <button
          type="button"
          onClick={handleBackStep}
          className="w-10 h-10 rounded-xl border avelon-border flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0 transition-colors"
          aria-label="Go back"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              {service.name}
            </h1>
            <span className={`text-[10px] font-semibold px-2.5 py-0.5 rounded-full border ${modeMeta.badgeClass}`}>
              {modeMeta.shortLabel}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="inline-flex items-center gap-1">
              <Building2 className="w-3.5 h-3.5 shrink-0" />
              {service.authorityName}
            </span>
            {category && <span>· {category.name}</span>}
          </p>
        </div>
      </div>

      {/* SERVICE OVERVIEW (shown first before sub-service selection!) */}
      {stepIndex === -1 && (
        <motion.section
          key="service-overview"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, ease: AVELON_EASE }}
          className={`${surfaceCls} p-5 sm:p-6 space-y-5`}
        >
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-2xl bg-accent-soft text-accent flex items-center justify-center shrink-0">
              <CategoryIcon className="w-5 h-5" />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-[11px] font-semibold text-accent uppercase tracking-wide">
                Service Overview
              </p>
              <p className="text-sm text-slate-800 dark:text-slate-100 leading-relaxed">
                {service.description || service.tagline}
              </p>
            </div>
          </div>

          {/* Concise Service Snapshot Grid */}
          <div className={`grid gap-2.5 ${isMobilePreview ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4'}`}>
            <div className="rounded-xl border avelon-border bg-slate-50/70 dark:bg-slate-900/50 p-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 flex items-center gap-1">
                <Receipt className="w-3 h-3 text-accent" />
                Assistance Fee
              </p>
              <p className="text-sm font-bold text-slate-900 dark:text-white mt-1">
                {formatFeeRangeLabel(feeRange.min, feeRange.max)}
              </p>
              {extraCharges.total > 0 && (
                <p className="text-[10px] text-slate-500 mt-0.5">+₹{extraCharges.total} add-ons</p>
              )}
            </div>
            <div className="rounded-xl border avelon-border bg-slate-50/70 dark:bg-slate-900/50 p-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 flex items-center gap-1">
                <Clock className="w-3 h-3 text-accent" />
                Turnaround
              </p>
              <p className="text-xs font-bold text-slate-900 dark:text-white mt-1 leading-snug">
                {typicalTurnaround}
              </p>
            </div>
            <div className="rounded-xl border avelon-border bg-slate-50/70 dark:bg-slate-900/50 p-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 flex items-center gap-1">
                <Layers className="w-3 h-3 text-accent" />
                Sub-Services
              </p>
              <p className="text-sm font-bold text-slate-900 dark:text-white mt-1">
                {activeOptions.length} option{activeOptions.length === 1 ? '' : 's'}
              </p>
            </div>
            <div className="rounded-xl border avelon-border bg-slate-50/70 dark:bg-slate-900/50 p-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 flex items-center gap-1">
                <Users className="w-3 h-3 text-accent" />
                Handled By
              </p>
              <p className="text-xs font-bold text-slate-900 dark:text-white mt-1 truncate">
                {service.assignedTeam}
              </p>
            </div>
          </div>

          {/* Short useful highlights */}
          {overviewPoints.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-bold text-slate-900 dark:text-white">
                Key Highlights
              </p>
              <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                {overviewPoints.map((pt, i) => (
                  <li key={`${pt}-${i}`} className="flex items-start gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                    <span>{pt}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Documents Snapshot */}
          {service.documents.length > 0 && (
            <div className="rounded-xl border avelon-border bg-slate-50/60 dark:bg-slate-900/40 p-3.5 space-y-2">
              <p className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <FileCheck2 className="w-4 h-4 text-accent" />
                Documents Typically Needed ({service.documents.length})
              </p>
              <div className="flex flex-wrap gap-1.5">
                {service.documents.slice(0, 6).map((d) => (
                  <span
                    key={d.id}
                    className="px-2.5 py-1 rounded-lg border avelon-border bg-white dark:bg-slate-900 text-[11px] font-medium text-slate-700 dark:text-slate-200"
                  >
                    {d.label}
                  </span>
                ))}
                {service.documents.length > 6 && (
                  <span className="px-2.5 py-1 rounded-lg text-[11px] text-slate-500">
                    +{service.documents.length - 6} more
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Visit / Partner Note */}
          {(service.visitNote || service.partnerNote) && (
            <div className="p-3 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-800/60 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
              <Info className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{service.visitNote || service.partnerNote}</span>
            </div>
          )}

          {service.customerInstructions && (
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {service.customerInstructions}
            </p>
          )}

          {service.disclaimer && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-start gap-1.5 pt-1 border-t avelon-border">
              <ShieldCheck className="w-3.5 h-3.5 text-accent shrink-0 mt-0.5" />
              <span>{service.disclaimer}</span>
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            {backBtn.visible && (
              <button
                type="button"
                onClick={onBack}
                className={buttonClass(backBtn.variant, 'outline')}
              >
                <ArrowLeft className="w-4 h-4" />
                {backBtn.label === 'Back' ? 'All Services' : backBtn.label}
              </button>
            )}
            <div className="flex items-center gap-2 ml-auto">
              {assistBtn.visible && (
                <button
                  type="button"
                  onClick={() => setShowAssistTip((v) => !v)}
                  className={buttonClass(assistBtn.variant, 'ghost')}
                >
                  <LifeBuoy className="w-4 h-4" />
                  {assistBtn.label}
                </button>
              )}
              {applyBtn.visible && (
                <button
                  type="button"
                  onClick={handleStartApply}
                  className={buttonClass(applyBtn.variant, 'primary')}
                >
                  <span>{applyBtn.label}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {showAssistTip && (
            <div className="p-3 rounded-xl bg-accent-soft/60 text-xs text-slate-800 dark:text-slate-100 flex items-center justify-between gap-2">
              <span>
                Click <strong>{applyBtn.label}</strong> to choose your sub-service; you can pick &ldquo;{consultBtn.label}&rdquo; before paying.
              </span>
              <button
                type="button"
                onClick={() => setShowAssistTip(false)}
                className="cursor-pointer shrink-0"
                aria-label="Dismiss tip"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </motion.section>
      )}

      {/* Progress Bar (during application flow) */}
      {stepIndex >= 0 && !isConfirmed && flowSteps.length > 0 && (
        <div
          className="grid gap-1.5"
          style={{ gridTemplateColumns: `repeat(${flowSteps.length}, minmax(0, 1fr))` }}
        >
          {flowSteps.map((st, idx) => {
            const active = idx === stepIndex;
            const done = idx < stepIndex;
            return (
              <div
                key={st.id}
                className={`px-1.5 py-2 rounded-xl border text-center transition-colors ${
                  active
                    ? 'border-accent bg-accent text-white font-semibold'
                    : done
                      ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-medium'
                      : 'avelon-border text-slate-400 dark:text-slate-500'
                }`}
              >
                <p className="text-[10px] truncate">
                  {idx + 1}. {st.title}
                </p>
              </div>
            );
          })}
        </div>
      )}

      {/* Active Step Body */}
      {stepIndex >= 0 && (
        <AnimatePresence mode="wait">
          <motion.div
            key={`req-step-${stepIndex}`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18, ease: AVELON_EASE }}
          >
            {/* OPTIONS / SUB-SERVICE */}
            {currentStep?.kind === 'options' && (
              <section className={`${surfaceCls} p-5 sm:p-6 space-y-4`}>
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    {stepIndex + 1}. {currentStep.title}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {currentStep.description ||
                      `Choose the exact ${service.shortName} sub-service you need. Charges apply per sub-service.`}
                  </p>
                </div>

                <div className="space-y-2.5">
                  {activeOptions.map((opt) => {
                    const active = selectedOptionId === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setSelectedOptionId(opt.id);
                          clearErr('option');
                        }}
                        className={`w-full p-4 rounded-xl border text-left transition-all cursor-pointer flex items-start justify-between gap-3 ${
                          active
                            ? 'border-accent bg-accent-soft/50 dark:bg-slate-800/70'
                            : 'avelon-border hover:border-slate-300 dark:hover:border-slate-700'
                        }`}
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                                active
                                  ? 'border-accent bg-accent text-white'
                                  : 'border-slate-300 dark:border-slate-600'
                              }`}
                            >
                              {active && <Check className="w-2.5 h-2.5" />}
                            </span>
                            <span className="text-sm font-bold text-slate-900 dark:text-white">
                              {opt.label}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-400 pl-6">
                            {opt.description}
                          </p>
                          {opt.turnaround && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 pl-6 inline-flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              {opt.turnaround}
                            </p>
                          )}
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-sm font-extrabold text-slate-900 dark:text-white">
                            {opt.feeAmount === 0 ? '₹0' : `₹${opt.feeAmount}`}
                          </p>
                          <p className="text-[10px] text-slate-500">
                            {opt.feeAmount === 0 ? 'Free inquiry' : '+ 18% GST'}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {errors.option && (
                  <p className="text-xs text-rose-600 flex items-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5" />
                    {errors.option}
                  </p>
                )}
              </section>
            )}

            {/* BASIC INFO + DYNAMIC FIELDS */}
            {currentStep?.kind === 'basic_info' && (
              <section className={`${surfaceCls} p-5 sm:p-6 space-y-5`}>
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    {stepIndex + 1}. {currentStep.title}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Selected:{' '}
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {service.shortName} → {selectedOption?.label}
                    </span>
                  </p>
                </div>

                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">
                      Full Name <span className="text-rose-600">*</span>
                    </label>
                    <input
                      type="text"
                      value={fullName}
                      onChange={(e) => {
                        setFullName(e.target.value);
                        clearErr('fullName');
                      }}
                      placeholder="Enter your full name"
                      className={`w-full min-h-[44px] px-3.5 rounded-xl border bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white ${
                        errors.fullName ? 'border-rose-400' : 'avelon-border'
                      }`}
                    />
                    {errors.fullName && (
                      <p className="text-xs text-rose-600 mt-1 flex items-center gap-1">
                        <AlertCircle className="w-3.5 h-3.5" />
                        {errors.fullName}
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">
                        Mobile Number <span className="text-rose-600">*</span>
                      </label>
                      <input
                        type="tel"
                        inputMode="numeric"
                        maxLength={10}
                        value={mobile}
                        onChange={(e) => {
                          setMobile(e.target.value.replace(/\D/g, '').slice(0, 10));
                          clearErr('mobile');
                        }}
                        placeholder="10-digit mobile number"
                        className={`w-full min-h-[44px] px-3.5 rounded-xl border bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white ${
                          errors.mobile ? 'border-rose-400' : 'avelon-border'
                        }`}
                      />
                      {errors.mobile && (
                        <p className="text-xs text-rose-600 mt-1 flex items-center gap-1">
                          <AlertCircle className="w-3.5 h-3.5" />
                          {errors.mobile}
                        </p>
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">
                        Email Address <span className="text-slate-400 font-normal">(optional)</span>
                      </label>
                      <input
                        type="email"
                        value={email}
                        onChange={(e) => {
                          setEmail(e.target.value);
                          clearErr('email');
                        }}
                        placeholder="you@example.com"
                        className={`w-full min-h-[44px] px-3.5 rounded-xl border bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white ${
                          errors.email ? 'border-rose-400' : 'avelon-border'
                        }`}
                      />
                      {errors.email && (
                        <p className="text-xs text-rose-600 mt-1 flex items-center gap-1">
                          <AlertCircle className="w-3.5 h-3.5" />
                          {errors.email}
                        </p>
                      )}
                    </div>
                  </div>

                  {stepFields.length > 0 && (
                    <div className="pt-4 border-t avelon-border space-y-4">
                      <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                        Details for {selectedOption?.label}
                      </p>
                      {stepFields.map((field) => renderFieldBlock(field))}
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* CUSTOM WORKFLOW STEP */}
            {currentStep?.kind === 'custom' && (
              <section className={`${surfaceCls} p-5 sm:p-6 space-y-4`}>
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    {stepIndex + 1}. {currentStep.title}
                  </h2>
                  {currentStep.description && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {currentStep.description}
                    </p>
                  )}
                </div>
                {stepFields.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No extra fields assigned to this step yet. Click continue to proceed.
                  </p>
                ) : (
                  <div className="space-y-4">{stepFields.map((f) => renderFieldBlock(f))}</div>
                )}
              </section>
            )}

            {/* DOCUMENTS */}
            {currentStep?.kind === 'documents' && (
              <section className={`${surfaceCls} p-5 sm:p-6 space-y-5`}>
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    {stepIndex + 1}. {currentStep.title}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {currentStep.description ||
                      `Documents typically needed for ${selectedOption?.label}.`}
                  </p>
                </div>

                {visibleDocs.length > 0 && (
                  <div className="rounded-xl border avelon-border bg-slate-50/70 dark:bg-slate-900/40 p-3.5 space-y-2">
                    <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                      Checklist ({visibleDocs.length})
                    </p>
                    <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                      {visibleDocs.map((d) => (
                        <li key={d.id} className="flex items-start gap-2">
                          <FileCheck2 className="w-3.5 h-3.5 text-accent shrink-0 mt-0.5" />
                          <span>
                            <strong>{d.label}</strong>
                            {d.description ? ` — ${d.description}` : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {currentStep.requireDocs !== true && currentStep.allowUploadLater !== false && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setDocChoice('now');
                        clearErr('docChoice');
                      }}
                      className={`p-4 rounded-xl border text-left transition-all cursor-pointer space-y-1 ${
                        docChoice === 'now'
                          ? 'border-accent bg-accent-soft/60 dark:bg-slate-800/80'
                          : 'avelon-border hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-white">
                        <Upload className="w-4 h-4 text-accent" />
                        {uploadNowBtn.label}
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        Upload files right now to speed up processing.
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setDocChoice('later');
                        clearErr('docChoice');
                      }}
                      className={`p-4 rounded-xl border text-left transition-all cursor-pointer space-y-1 ${
                        docChoice === 'later'
                          ? 'border-accent bg-accent-soft/60 dark:bg-slate-800/80'
                          : 'avelon-border hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-white">
                        <Clock className="w-4 h-4 text-accent" />
                        Upload Later
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        Skip for now. Our team will collect them after you submit.
                      </p>
                    </button>
                  </div>
                )}

                {errors.docChoice && (
                  <p className="text-xs text-rose-600 flex items-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5" />
                    {errors.docChoice}
                  </p>
                )}

                {(docChoice === 'now' ||
                  currentStep.requireDocs === true ||
                  currentStep.allowUploadLater === false) && (
                  <div className="space-y-3 pt-2 border-t avelon-border">
                    {uploadError && (
                      <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 text-xs text-rose-700 dark:text-rose-200">
                        {uploadError}
                      </div>
                    )}

                    {(visibleDocs.length > 0
                      ? visibleDocs
                      : [
                          {
                            id: 'general_doc',
                            label: 'Supporting Document (Optional)',
                            description: 'ID proof, existing certificate, or reference copy (PDF/JPG/PNG, max 5 MB)',
                            required: false,
                          },
                        ]
                    ).map((docItem) => {
                      const attached = docs.find((d) => d.label === docItem.label);
                      const busy = uploadingDocId === `doc_${docItem.id}`;
                      return (
                        <div
                          key={docItem.id}
                          className={`p-3.5 rounded-xl border space-y-2 ${
                            errors[`doc_${docItem.id}`]
                              ? 'border-rose-400'
                              : attached
                                ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20'
                                : 'avelon-border'
                          }`}
                        >
                          <div>
                            <p className="text-xs font-bold text-slate-900 dark:text-white">
                              {docItem.label}{' '}
                              <span className="text-[10px] font-semibold uppercase text-slate-400 ml-1">
                                {docItem.required ? 'Required' : 'Optional'}
                              </span>
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                              {docItem.description}
                            </p>
                          </div>

                          {attached ? (
                            <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-white dark:bg-slate-900 border avelon-border text-xs">
                              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200 truncate">
                                <FileCheck2 className="w-4 h-4 text-emerald-600 shrink-0" />
                                {attached.fileName} ({formatFileSize(attached.fileSizeBytes)})
                              </span>
                              <button
                                type="button"
                                onClick={() => setDocs((prev) => prev.filter((d) => d.label !== docItem.label))}
                                className="text-xs font-semibold text-rose-600 cursor-pointer shrink-0"
                              >
                                Remove
                              </button>
                            </div>
                          ) : (
                            <div className="flex flex-wrap gap-2">
                              <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-accent text-white text-xs font-semibold cursor-pointer">
                                <Upload className="w-3.5 h-3.5" />
                                {busy ? 'Uploading...' : 'Choose File'}
                                <input
                                  type="file"
                                  accept={buildAcceptAttr(docItem.acceptedFileTypes)}
                                  className="hidden"
                                  disabled={busy}
                                  onChange={(e) => {
                                    const f = e.target.files?.[0] ?? null;
                                    void handleUploadFile(
                                      docItem.label,
                                      `doc_${docItem.id}`,
                                      docItem.required,
                                      f,
                                      {
                                        acceptedFileTypes: docItem.acceptedFileTypes,
                                        maxFileSizeMb: docItem.maxFileSizeMb,
                                      }
                                    );
                                    e.target.value = '';
                                  }}
                                />
                              </label>
                              {vaultDocs.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setVaultPickerFor(vaultPickerFor === docItem.id ? null : docItem.id)
                                  }
                                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border avelon-border text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                                >
                                  <FolderOpen className="w-3.5 h-3.5" />
                                  From Vault
                                </button>
                              )}
                            </div>
                          )}

                          {vaultPickerFor === docItem.id && (
                            <div className="p-2 rounded-lg border avelon-border bg-slate-50 dark:bg-slate-900 space-y-1">
                              {vaultDocs.map((vd) => (
                                <button
                                  key={vd.id}
                                  type="button"
                                  onClick={() => handleAttachFromVault(docItem, vd)}
                                  className="w-full px-3 py-2 rounded-lg text-left text-xs flex items-center justify-between hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  <span className="text-slate-800 dark:text-slate-200 font-medium">
                                    {vd.title} ({vd.maskedValue})
                                  </span>
                                  <span className="text-accent font-semibold">Attach</span>
                                </button>
                              ))}
                            </div>
                          )}

                          {errors[`doc_${docItem.id}`] && (
                            <p className="text-xs text-rose-600">{errors[`doc_${docItem.id}`]}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* PAYMENT */}
            {currentStep?.kind === 'payment' && (
              <section className={`${surfaceCls} p-5 sm:p-6 space-y-5`}>
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    {stepIndex + 1}. {currentStep.title}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {currentStep.description ||
                      'Choose whether to pay now or ask our team to help you complete the application first.'}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  {service.payNowEnabled && payNowBtn.visible && (
                    <button
                      type="button"
                      onClick={() => {
                        setProceedMode('pay_now');
                        clearErr('proceed');
                      }}
                      className={`rounded-2xl border p-4 text-left flex flex-col justify-between gap-3 cursor-pointer transition-all ${
                        proceedMode === 'pay_now'
                          ? 'border-accent bg-accent-soft/40 dark:bg-slate-800/80 ring-1 ring-accent'
                          : 'avelon-border hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-accent font-bold text-xs uppercase tracking-wider">
                            <CreditCard className="w-4 h-4" />
                            Pay Now
                          </span>
                          <span
                            className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                              proceedMode === 'pay_now'
                                ? 'border-accent bg-accent text-white'
                                : 'border-slate-300 dark:border-slate-600'
                            }`}
                          >
                            {proceedMode === 'pay_now' && <Check className="w-2.5 h-2.5" />}
                          </span>
                        </div>
                        <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                          {payNowBtn.label}
                        </h3>
                        <p className="text-xs text-slate-600 dark:text-slate-300">
                          {payNowTotal === 0
                            ? 'No upfront AVELON charge for this sub-service.'
                            : `₹${payNowFee} + GST ₹${payNowGst} = ₹${payNowTotal}`}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Sandbox mode receipt (no real card charge). Official govt fees, if any, are confirmed separately.
                        </p>
                      </div>
                    </button>
                  )}

                  {service.consultFirstEnabled &&
                    consultBtn.visible &&
                    currentStep.allowConsultFirst !== false &&
                    currentStep.requirePayment !== true && (
                      <button
                        type="button"
                        onClick={() => {
                          setProceedMode('consult_first');
                          clearErr('proceed');
                        }}
                        className={`rounded-2xl border p-4 text-left flex flex-col justify-between gap-3 cursor-pointer transition-all ${
                          proceedMode === 'consult_first'
                            ? 'border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/25 ring-1 ring-emerald-500'
                            : 'avelon-border hover:border-slate-300 dark:hover:border-slate-700'
                        }`}
                      >
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300 font-bold text-xs uppercase tracking-wider">
                              <PhoneCall className="w-4 h-4" />
                              Get Help
                            </span>
                            <span
                              className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                                proceedMode === 'consult_first'
                                  ? 'border-emerald-600 bg-emerald-600 text-white'
                                  : 'border-slate-300 dark:border-slate-600'
                              }`}
                            >
                              {proceedMode === 'consult_first' && <Check className="w-2.5 h-2.5" />}
                            </span>
                          </div>
                          <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                            {consultBtn.label}
                          </h3>
                          <p className="text-xs text-slate-600 dark:text-slate-300">
                            {consultTotal === 0
                              ? 'Free callback from our team before any payment.'
                              : `Consultation Fee: ₹${consultFee} + GST ₹${consultGst} = ₹${consultTotal}`}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            Our team helps verify details, documents, and exact charges with you first.
                          </p>
                        </div>
                      </button>
                    )}
                </div>

                {activeExtraChargesList.length > 0 && proceedMode === 'pay_now' && (
                  <div className="rounded-xl border avelon-border bg-slate-50/70 dark:bg-slate-900/40 p-3.5 text-xs space-y-1.5">
                    <p className="font-semibold text-slate-700 dark:text-slate-200">Fee Breakup</p>
                    <div className="flex justify-between">
                      <span className="text-slate-500">{selectedOption?.label || 'Base Fee'}</span>
                      <span className="font-mono">₹{basePayNowFee}</span>
                    </div>
                    {activeExtraChargesList.map((c) => (
                      <div key={c.id} className="flex justify-between">
                        <span className="text-slate-500">
                          {c.label} {c.taxable === false ? '(no GST)' : ''}
                        </span>
                        <span className="font-mono">₹{Math.round(Number(c.amount) || 0)}</span>
                      </div>
                    ))}
                    <div className="flex justify-between border-t avelon-border pt-1.5 font-semibold">
                      <span>GST (18%)</span>
                      <span className="font-mono">₹{payNowGst}</span>
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Optional note for our team <span className="text-slate-400 font-normal">(optional)</span>
                  </label>
                  <input
                    type="text"
                    value={extraNote}
                    onChange={(e) => setExtraNote(e.target.value)}
                    maxLength={240}
                    placeholder="Preferred call time, urgency, or quick question"
                    className="w-full min-h-[42px] px-3.5 rounded-xl border avelon-border bg-white dark:bg-slate-900 text-xs sm:text-sm text-slate-900 dark:text-white"
                  />
                </div>

                {errors.proceed && (
                  <p className="text-xs text-rose-600 flex items-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5" />
                    {errors.proceed}
                  </p>
                )}
              </section>
            )}

            {/* REVIEW & SUBMIT */}
            {currentStep?.kind === 'review' && (
              <section className={`${surfaceCls} p-5 sm:p-6 space-y-5`}>
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    {stepIndex + 1}. {currentStep.title}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Confirm your choices below and submit your request. You will get an AVELON Request ID immediately.
                  </p>
                </div>

                <div className="rounded-xl border avelon-border bg-slate-50/70 dark:bg-slate-900/50 p-4 space-y-2.5 text-xs">
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Service</span>
                    <span className="font-bold text-slate-900 dark:text-white text-right">{service.name}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Sub-Service</span>
                    <span className="font-bold text-slate-900 dark:text-white text-right">
                      {selectedOption?.label}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Applicant</span>
                    <span className="font-semibold text-slate-900 dark:text-white text-right">
                      {fullName} · {mobile}
                    </span>
                  </div>
                  {email && (
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500">Email</span>
                      <span className="font-semibold text-slate-900 dark:text-white text-right">{email}</span>
                    </div>
                  )}
                  {visibleFields
                    .filter(
                      (f) =>
                        !FIELD_TYPE_META[f.type]?.isLayoutOnly &&
                        fieldValues[f.id] !== undefined &&
                        String(fieldValues[f.id]).trim() !== ''
                    )
                    .map((f) => {
                      const v = fieldValues[f.id];
                      const display = Array.isArray(v)
                        ? v.join(', ')
                        : v === true
                          ? 'Confirmed'
                          : String(v).replace(/ \| /g, ', ');
                      return (
                        <div key={f.id} className="flex justify-between gap-2">
                          <span className="text-slate-500">{f.label}</span>
                          <span className="font-semibold text-slate-900 dark:text-white text-right">
                            {display}
                          </span>
                        </div>
                      );
                    })}
                  <div className="flex justify-between gap-2 border-t avelon-border pt-2">
                    <span className="text-slate-500">Documents</span>
                    <span className="font-semibold text-slate-900 dark:text-white text-right">
                      {docs.length > 0 ? `${docs.length} file(s) attached` : 'Upload later'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Payment Option</span>
                    <span className="font-bold text-slate-900 dark:text-white text-right">
                      {proceedMode === 'consult_first'
                        ? consultTotal === 0
                          ? `${consultBtn.label} (Free)`
                          : `${consultBtn.label} (₹${consultTotal})`
                        : payNowTotal === 0
                          ? `${payNowBtn.label} (₹0)`
                          : `₹${payNowTotal} incl. GST`}
                    </span>
                  </div>
                </div>

                {submitError && (
                  <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-200 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    {submitError}
                  </div>
                )}

                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 space-y-2.5 text-xs">
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={contactFollowUpConsent}
                      onChange={(e) => setContactFollowUpConsent(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded shrink-0 accent-[#8e0f2d]"
                    />
                    <span className="text-slate-700 dark:text-slate-300 leading-relaxed">
                      <strong className="text-slate-900 dark:text-white">Optional:</strong> I agree to receive manual application follow-up from{' '}
                      <strong>Avelon Services</strong> (you can withdraw consent anytime inside My Applications).
                    </span>
                  </label>
                  {contactFollowUpConsent && (
                    <div className="pl-6 flex flex-wrap items-center gap-2">
                      <span className="text-[11px] text-slate-500">Preferred channel:</span>
                      <select
                        aria-label="Preferred manual follow-up channel"
                        value={contactFollowUpChannel}
                        onChange={(e) =>
                          setContactFollowUpChannel(
                            e.target.value as 'whatsapp_manual' | 'phone_manual'
                          )
                        }
                        className="min-h-[32px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px] text-slate-900 dark:text-white"
                      >
                        <option value="whatsapp_manual">WhatsApp Business (Manual)</option>
                        <option value="phone_manual">Phone Call (Manual)</option>
                      </select>
                    </div>
                  )}
                </div>

                {service.disclaimer && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-start gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-accent shrink-0 mt-0.5" />
                    {service.disclaimer}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  {backBtn.visible && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={handleBackStep}
                      className={buttonClass(backBtn.variant, 'outline')}
                    >
                      <ArrowLeft className="w-4 h-4" />
                      {backBtn.label}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleSubmit(proceedMode)}
                    className={buttonClass(submitBtn.variant, 'primary')}
                  >
                    {submitting
                      ? 'Submitting...'
                      : previewMode
                        ? `${submitBtn.label} (Preview)`
                        : proceedMode === 'consult_first'
                          ? `${submitBtn.label}`
                          : payNowTotal === 0
                            ? submitBtn.label
                            : `${submitBtn.label} · ₹${payNowTotal}`}
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </section>
            )}

            {/* CONFIRMATION */}
            {isConfirmed && submittedRecord && (
              <section className={`${surfaceCls} p-6 sm:p-8 text-center space-y-5`}>
                <div className="w-14 h-14 rounded-2xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 flex items-center justify-center mx-auto">
                  <CheckCircle2 className="w-7 h-7" />
                </div>

                <div className="space-y-1.5">
                  <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                    {workflow.confirmationTitle || 'Request Confirmed!'}
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
                    {workflow.confirmationMessage?.trim() ||
                      (proceedMode === 'consult_first'
                        ? 'Our team received your consultation request and will contact you shortly to guide every step.'
                        : 'Your request is logged with AVELON. Our team will review your details and coordinate the next steps.')}
                  </p>
                </div>

                <div className="inline-flex flex-col items-center gap-1 px-6 py-3.5 rounded-2xl border avelon-border bg-slate-50 dark:bg-slate-900">
                  <span className="text-[10px] uppercase tracking-widest text-slate-500">
                    {previewMode ? 'Simulated Request ID' : 'AVELON Request ID'}
                  </span>
                  <span className="text-lg font-mono font-extrabold text-slate-900 dark:text-white">
                    {submittedRecord.id}
                  </span>
                  <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                    Status: {submittedRecord.status}
                  </span>
                  {submittedRecord.paymentStatus && (
                    <span className="text-[11px] text-slate-600 dark:text-slate-300">
                      Payment:{' '}
                      {submittedRecord.paymentStatus === 'verified'
                        ? 'Verified'
                        : submittedRecord.totalAmount === 0
                          ? 'Free / ₹0'
                          : 'Pending'}
                    </span>
                  )}
                </div>

                {paymentNotice && (
                  <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-xl px-4 py-2.5 max-w-md mx-auto">
                    {paymentNotice}
                  </p>
                )}

                {syncNotice && (
                  <p
                    role="status"
                    className="text-xs text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-xl px-4 py-2.5 max-w-md mx-auto"
                  >
                    {syncNotice}
                  </p>
                )}

                <div className="flex flex-wrap justify-center gap-2.5 pt-1">
                  {workflow.showReceiptButton !== false && !previewMode && (
                    <button
                      type="button"
                      onClick={() => onOpenReceipt(submittedRecord)}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-accent text-white text-xs font-semibold cursor-pointer"
                    >
                      <Receipt className="w-4 h-4" />
                      View Receipt
                    </button>
                  )}
                  {workflow.showTrackButton !== false && !previewMode && (
                    <button
                      type="button"
                      onClick={onViewRequests}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border avelon-border text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      Track My Requests
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (previewMode) {
                        setStepIndex(showOverviewStep ? -1 : 0);
                        setSubmittedRecord(null);
                      } else {
                        onBack();
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-semibold text-accent hover:underline cursor-pointer"
                  >
                    {previewMode ? 'Run Preview Again' : 'Browse Other Services'}
                  </button>
                </div>
              </section>
            )}
          </motion.div>
        </AnimatePresence>
      )}

      {/* Footer Nav for non-review, non-overview steps */}
      {stepIndex >= 0 && !isConfirmed && currentStep?.kind !== 'review' && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-2">
            {backBtn.visible && (
              <button
                type="button"
                onClick={handleBackStep}
                className={buttonClass(backBtn.variant, 'outline')}
              >
                <ArrowLeft className="w-4 h-4" />
                {stepIndex === 0 && showOverviewStep ? 'Overview' : backBtn.label}
              </button>
            )}
            {cancelBtn.visible && (
              <button
                type="button"
                onClick={onBack}
                className={buttonClass(cancelBtn.variant, 'danger')}
              >
                {cancelBtn.label}
              </button>
            )}
          </div>
          {continueBtn.visible && (
            <button
              type="button"
              onClick={handleNext}
              className={buttonClass(continueBtn.variant, 'primary')}
            >
              {continueBtn.label}
              <ArrowRight className="w-4 h-4" />
            </button>
          )}
        </div>
      )}
    </div>
  );
};
