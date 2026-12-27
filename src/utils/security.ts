export function formatINR(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function computeFeeBreakup(govtFee: number, serviceFee: number, gstRate: number) {
  const gstAmount = Math.round(serviceFee * gstRate);
  const totalAmount = govtFee + serviceFee + gstAmount;
  return { govtFee, serviceFee, gstAmount, totalAmount };
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '+91 •••••• ••••';
  return `+91 •••••• ${digits.slice(-4)}`;
}

export function maskIdNumber(raw: string): string {
  const clean = raw.replace(/\s+/g, '').toUpperCase();
  if (clean.length <= 4) return 'XXXX';
  return `${'X'.repeat(Math.max(clean.length - 4, 4))}-${clean.slice(-4)}`;
}

export function generateRefId(): string {
  const num = Math.floor(1000 + Math.random() * 8999);
  return `AVL-2026-${num}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const ALLOWED_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB

export function validateUploadFile(file: { name: string; type: string; size: number }): {
  valid: boolean;
  error?: string;
} {
  if (!ALLOWED_TYPES.includes(file.type)) {
    return { valid: false, error: 'Only PDF, JPG, or PNG files are accepted.' };
  }
  if (file.size > MAX_BYTES) {
    return { valid: false, error: 'File exceeds the 5 MB safety limit.' };
  }
  return { valid: true };
}
