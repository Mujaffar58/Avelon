import {
  FIELD_TYPE_META,
  FieldValueMap,
  InputFormatMode,
  isFieldRequired,
  SimpleFieldConfig,
  ValidationPreset,
} from '../types/catalogue';

const PRESET_PATTERNS: Record<Exclude<ValidationPreset, 'none' | 'custom_regex'>, { re: RegExp; message: string }> = {
  mobile: {
    re: /^[6-9]\d{9}$/,
    message: 'Enter a valid 10-digit Indian mobile number.',
  },
  email: {
    re: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    message: 'Enter a valid email address.',
  },
  pan: {
    re: /^[A-Z]{5}[0-9]{4}[A-Z]$/,
    message: 'Enter a valid 10-character PAN (e.g. ABCDE1234F).',
  },
  aadhaar_last4: {
    re: /^\d{4}$/,
    message: 'Enter only the last 4 digits of Aadhaar (never enter full 12 digits).',
  },
  pincode: {
    re: /^[1-9]\d{5}$/,
    message: 'Enter a valid 6-digit PIN code.',
  },
  gstin: {
    re: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/,
    message: 'Enter a valid 15-character GSTIN.',
  },
  ifsc: {
    re: /^[A-Z]{4}0[A-Z0-9]{6}$/,
    message: 'Enter a valid 11-character IFSC code.',
  },
};

export const VALIDATION_PRESET_LABELS: Record<ValidationPreset, string> = {
  none: 'No preset format check',
  mobile: 'Indian Mobile (10 digits)',
  email: 'Email Address',
  pan: 'PAN Number (ABCDE1234F)',
  aadhaar_last4: 'Aadhaar Last 4 Digits',
  pincode: 'PIN Code (6 digits)',
  gstin: 'GSTIN (15 characters)',
  ifsc: 'IFSC Code (11 characters)',
  custom_regex: 'Custom Regex Pattern',
};

export function applyInputFormat(value: string, format?: InputFormatMode): string {
  if (!format || format === 'none') return value;
  if (format === 'uppercase') return value.toUpperCase();
  if (format === 'lowercase') return value.toLowerCase();
  if (format === 'digits') return value.replace(/\D/g, '');
  return value;
}

export function validateStudioFieldValue(
  field: SimpleFieldConfig,
  fieldValues: FieldValueMap,
  uploadedFileCount?: number
): string | null {
  const meta = FIELD_TYPE_META[field.type];
  if (meta?.isLayoutOnly) return null;

  const required = isFieldRequired(field, fieldValues);
  const raw = fieldValues[field.id];
  const customMsg = field.validationErrorMessage?.trim();

  if (meta?.isUpload) {
    if (required && (!uploadedFileCount || uploadedFileCount === 0)) {
      return customMsg || `Please upload ${field.label}.`;
    }
    return null;
  }

  if (field.type === 'checkbox') {
    if (required && raw !== true) {
      return customMsg || `Please confirm: ${field.label}`;
    }
    return null;
  }

  if (field.type === 'multi_select') {
    const arr = Array.isArray(raw) ? raw : [];
    if (required && arr.length === 0) {
      return customMsg || `Please select at least one option for ${field.label}.`;
    }
    return null;
  }

  const str = String(raw ?? '').trim();
  if (!str) {
    if (required) {
      return customMsg || `Please provide ${field.label}.`;
    }
    return null;
  }

  if (typeof field.minLength === 'number' && field.minLength > 0 && str.length < field.minLength) {
    return customMsg || `${field.label} must be at least ${field.minLength} characters.`;
  }

  if (typeof field.maxLength === 'number' && field.maxLength > 0 && str.length > field.maxLength) {
    return customMsg || `${field.label} must be ${field.maxLength} characters or fewer.`;
  }

  if (field.type === 'number') {
    const num = Number(str);
    if (!Number.isFinite(num)) {
      return customMsg || `Enter a valid number for ${field.label}.`;
    }
    if (typeof field.minValue === 'number' && num < field.minValue) {
      return customMsg || `${field.label} must be at least ${field.minValue}.`;
    }
    if (typeof field.maxValue === 'number' && num > field.maxValue) {
      return customMsg || `${field.label} must be at most ${field.maxValue}.`;
    }
  }

  const preset = field.validationPreset || 'none';
  if (preset !== 'none' && preset !== 'custom_regex') {
    const rule = PRESET_PATTERNS[preset];
    if (rule) {
      const candidate =
        preset === 'pan' || preset === 'gstin' || preset === 'ifsc' ? str.toUpperCase() : str;
      if (!rule.re.test(candidate)) {
        return customMsg || rule.message;
      }
    }
  } else if (preset === 'custom_regex' && field.validationPattern?.trim()) {
    try {
      const re = new RegExp(field.validationPattern.trim());
      if (!re.test(str)) {
        return customMsg || `${field.label} does not match the required format.`;
      }
    } catch {
      // Ignore malformed admin regex safely without blocking customer
    }
  } else if (field.type === 'email' && !PRESET_PATTERNS.email.re.test(str)) {
    return customMsg || PRESET_PATTERNS.email.message;
  } else if (field.type === 'tel' && !/^\d{10}$/.test(str.replace(/\D/g, ''))) {
    return customMsg || 'Enter a valid 10-digit mobile number.';
  }

  return null;
}

export function buildAcceptAttr(acceptedFileTypes?: string[], fieldType?: SimpleFieldConfig['type']): string {
  if (acceptedFileTypes && acceptedFileTypes.length > 0) {
    return acceptedFileTypes
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
      .map((t) => (t.startsWith('.') || t.includes('/') ? t : `.${t}`))
      .join(',');
  }
  if (fieldType === 'image') return '.jpg,.jpeg,.png,image/jpeg,image/png';
  return '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png';
}

export function validateUploadedFileForRule(
  file: File,
  opts?: { acceptedFileTypes?: string[]; maxFileSizeMb?: number; fieldType?: SimpleFieldConfig['type'] }
): string | null {
  const maxMb = opts?.maxFileSizeMb && opts.maxFileSizeMb > 0 ? Math.min(opts.maxFileSizeMb, 20) : 5;
  if (file.size > maxMb * 1024 * 1024) {
    return `File size must be ${maxMb} MB or less.`;
  }
  const allowedList =
    opts?.acceptedFileTypes && opts.acceptedFileTypes.length > 0
      ? opts.acceptedFileTypes.map((t) => t.trim().toLowerCase().replace(/^\./, ''))
      : opts?.fieldType === 'image'
        ? ['jpg', 'jpeg', 'png']
        : ['pdf', 'jpg', 'jpeg', 'png'];
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const mimeMatch =
    (file.type === 'application/pdf' && allowedList.includes('pdf')) ||
    (file.type === 'image/jpeg' && (allowedList.includes('jpg') || allowedList.includes('jpeg'))) ||
    (file.type === 'image/png' && allowedList.includes('png')) ||
    allowedList.includes(file.type.toLowerCase());
  const extMatch = ext && allowedList.includes(ext);
  if (!mimeMatch && !extMatch) {
    return `Allowed file types: ${allowedList.map((x) => x.toUpperCase()).join(', ')}.`;
  }
  return null;
}
