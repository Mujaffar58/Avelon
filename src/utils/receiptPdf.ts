import { ApplicationRecord } from '../types/avelon';
import { formatFileSize } from './security';

const CRIMSON: [number, number, number] = [124, 11, 35];
const BANNER_DARK: [number, number, number] = [66, 7, 20];
const INK: [number, number, number] = [24, 24, 27];
const MUTED: [number, number, number] = [100, 116, 139];
const LINE: [number, number, number] = [226, 232, 240];
const SOFT_BG: [number, number, number] = [250, 246, 245];
const EMERALD: [number, number, number] = [4, 120, 87];
const AMBER: [number, number, number] = [180, 83, 9];

function safePdfText(value: string | undefined | null, fallback = '-'): string {
  const cleaned = String(value ?? '')
    .replace(/₹/g, 'Rs. ')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

function pdfINR(amount: number): string {
  const safeNum = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `Rs. ${safeNum.toLocaleString('en-IN')}`;
}

function paymentStatusLabel(record: ApplicationRecord): string {
  if (record.paymentStatus === 'verified') return 'Payment Verified';
  if (record.paymentStatus === 'upi_pending_verify') return 'UPI Pending Verification';
  return 'Sandbox Confirmed (Rs. 0 Charged)';
}

async function loadIconDataUrl(): Promise<string | null> {
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('icon load failed'));
      img.src = '/pwa-192x192.png';
    });
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, size, size);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

export async function downloadAcknowledgementPdf(record: ApplicationRecord): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 16;
  const contentW = pageW - margin * 2;

  // Crimson Sovereign header banner
  doc.setFillColor(...BANNER_DARK);
  doc.rect(0, 0, pageW, 38, 'F');
  doc.setFillColor(...CRIMSON);
  doc.rect(0, 35.5, pageW, 2.5, 'F');

  const iconDataUrl = await loadIconDataUrl();
  const titleX = iconDataUrl ? margin + 17 : margin;
  if (iconDataUrl) {
    doc.addImage(iconDataUrl, 'PNG', margin, 10, 13, 13);
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text('AVELON', titleX, 17);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text('Unified Citizen & Digital Services Acknowledgement', titleX, 23);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('ACKNOWLEDGEMENT RECEIPT', pageW - margin, 14, { align: 'right' });
  doc.setFont('courier', 'bold');
  doc.setFontSize(11);
  doc.text(safePdfText(record.id), pageW - margin, 21, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(`Issued: ${safePdfText(record.submittedAt)}`, pageW - margin, 27, { align: 'right' });

  let y = 48;

  // Status summary strip
  doc.setFillColor(...SOFT_BG);
  doc.setDrawColor(...LINE);
  doc.roundedRect(margin, y, contentW, 22, 3, 3, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(...INK);
  doc.text(safePdfText(record.serviceTitle), margin + 5, y + 8.5, {
    maxWidth: contentW - 55,
  });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(...MUTED);
  doc.text(
    `${safePdfText(record.categoryLabel)}  |  Updated: ${safePdfText(record.updatedAt)}`,
    margin + 5,
    y + 15.5
  );

  const isComplete = record.status === 'Completed';
  const isAction = record.status === 'Action Required';
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(...(isComplete ? EMERALD : isAction ? AMBER : CRIMSON));
  doc.text(`Status: ${safePdfText(record.status)}`, pageW - margin - 5, y + 12, {
    align: 'right',
  });

  y += 30;

  // Section helper
  const drawSectionTitle = (title: string) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(...CRIMSON);
    doc.text(title.toUpperCase(), margin, y);
    y += 2.5;
    doc.setDrawColor(...LINE);
    doc.line(margin, y, pageW - margin, y);
    y += 6;
  };

  const drawKeyValueRow = (label: string, value: string, mono = false) => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(...MUTED);
    doc.text(label, margin, y);
    doc.setFont(mono ? 'courier' : 'helvetica', 'bold');
    doc.setTextColor(...INK);
    doc.text(safePdfText(value), margin + 56, y, { maxWidth: contentW - 56 });
    y += 6;
  };

  // Applicant details
  drawSectionTitle('Applicant & Filing Details');
  drawKeyValueRow('Application Reference', safePdfText(record.id), true);
  drawKeyValueRow('Applicant Name', safePdfText(record.applicantName, 'Applicant'));
  drawKeyValueRow('Masked Mobile', safePdfText(record.mobileMasked, 'Not provided'), true);
  drawKeyValueRow('Email Address', safePdfText(record.email));
  drawKeyValueRow('City & State', safePdfText(record.stateCity));
  drawKeyValueRow('Masked ID Reference', safePdfText(record.idReferenceMasked), true);
  drawKeyValueRow(
    'Assigned Handler',
    `${safePdfText(record.assignedTo, 'Unassigned')} (${safePdfText(record.assignedTeamType, 'Internal Ops')})`
  );
  if (record.panFormType || record.panCategory) {
    drawKeyValueRow(
      'PAN Form / Category',
      `Form ${safePdfText(record.panFormType, '49A')}  |  ${safePdfText(record.panCategory, 'Individual')}`
    );
  }
  if (record.panProcessingMethod) {
    drawKeyValueRow(
      'Processing Method',
      record.panProcessingMethod === 'integrated'
        ? 'Option B - Integrated Authorized Provider'
        : 'Option A - Basic (Avelon Admin Processing)'
    );
  }
  if (record.panAckNumber) {
    drawKeyValueRow('Acknowledgement No.', safePdfText(record.panAckNumber), true);
  }
  y += 3;

  // Payment & Fee ledger
  drawSectionTitle('Itemized Fee & Payment Ledger');
  const colRight = pageW - margin - 4;
  const drawFeeRow = (label: string, sublabel: string, amountText: string, highlight = false) => {
    if (highlight) {
      doc.setFillColor(...SOFT_BG);
      doc.roundedRect(margin, y - 4.5, contentW, 11, 2, 2, 'F');
    }
    doc.setFont('helvetica', highlight ? 'bold' : 'normal');
    doc.setFontSize(highlight ? 10 : 9);
    doc.setTextColor(...INK);
    doc.text(label, margin + 4, y + 0.5);
    if (sublabel) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(...MUTED);
      doc.text(sublabel, margin + 4, y + 4.5);
    }
    doc.setFont('courier', 'bold');
    doc.setFontSize(highlight ? 10.5 : 9);
    doc.setTextColor(...(highlight ? CRIMSON : INK));
    doc.text(amountText, colRight, y + 1, { align: 'right' });
    y += sublabel ? 10 : 8;
  };

  drawFeeRow(
    'Official Government Fee',
    'Statutory pass-through fee (exempt from service GST)',
    pdfINR(Number(record.govtFee) || 0)
  );
  drawFeeRow(
    'Avelon Service Fee',
    'Document verification, filing assistance & tracking',
    pdfINR(Number(record.serviceFee) || 0)
  );
  drawFeeRow(
    'GST on Service Fee (18%)',
    'Applied solely on Avelon service charge',
    pdfINR(Number(record.gstAmount) || 0)
  );
  y += 1;
  drawFeeRow('Total Estimated Payable', '', pdfINR(Number(record.totalAmount) || 0), true);
  y += 2;

  drawKeyValueRow('Payment Status', paymentStatusLabel(record));
  drawKeyValueRow('Payment Mode', safePdfText(record.paymentMode, 'Sandbox (Rs. 0 Charged)'));
  if (record.upiRefMasked) {
    drawKeyValueRow('Masked UPI Reference', safePdfText(record.upiRefMasked), true);
  }
  y += 3;

  // Document checklist
  const docs = Array.isArray(record.documents) ? record.documents : [];
  drawSectionTitle(`Submitted Documents (${docs.length})`);
  if (docs.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.setTextColor(...MUTED);
    doc.text('No documents attached yet.', margin, y);
    y += 7;
  } else {
    doc.setFontSize(8.5);
    for (const item of docs.slice(0, 8)) {
      if (y > pageH - 42) break;
      const docState = item.status || 'Submitted';
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(...INK);
      doc.text(safePdfText(item.label, 'Document'), margin + 2, y, { maxWidth: 82 });
      doc.setFont('courier', 'normal');
      doc.setTextColor(...MUTED);
      doc.text(
        `${safePdfText(item.fileName, 'file')} (${formatFileSize(Number(item.fileSizeBytes) || 0)})`,
        margin + 2,
        y + 4,
        { maxWidth: 118 }
      );
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(
        ...(docState === 'Re-upload Requested'
          ? AMBER
          : docState === 'Replaced'
            ? CRIMSON
            : EMERALD)
      );
      doc.text(docState, pageW - margin - 2, y + 1.5, { align: 'right' });
      y += 9.5;
    }
  }

  // Disclaimer box near bottom
  const footerY = pageH - 28;
  doc.setDrawColor(...LINE);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(margin, footerY, contentW, 18, 2, 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...INK);
  doc.text('Acknowledgement & Privacy Notice', margin + 4, footerY + 5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  doc.setTextColor(...MUTED);
  doc.text(
    'This acknowledgement confirms intake inside the Avelon zero-billing sandbox workflow. Sensitive identity and mobile numbers are masked to protect citizen privacy. Internal operations notes are strictly excluded from customer acknowledgements.',
    margin + 4,
    footerY + 9.5,
    { maxWidth: contentW - 8 }
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(...MUTED);
  doc.text(`Avelon Digital Services  |  Ref: ${safePdfText(record.id)}`, pageW / 2, pageH - 5, {
    align: 'center',
  });

  const safeFileId = record.id.replace(/[^A-Za-z0-9_-]/g, '');
  doc.save(`Avelon-${safeFileId}-Acknowledgement.pdf`);
}
