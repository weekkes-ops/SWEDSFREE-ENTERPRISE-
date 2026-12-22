import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import {
  ArchivedReceipt,
  Customer,
  Employee,
  Job,
  JobPayment,
  SavedInvoice,
} from '../types';
import {
  buildProformaInvoicePdfContent,
  buildReceiptPdfContent,
  getLogoDataUrl,
  ProformaPdfItem,
} from './pdfGenerator';

export const BANK_DETAILS_LINE =
  'UBA Bank • B-BAN: 540810160001602 • SWIFT CODE: UNAFSLFRXXX';

export function isProformaRecord(inv: SavedInvoice): boolean {
  return (
    inv.template === 'PROFORMA' ||
    inv.docType === 'PROFORMA' ||
    String(inv.invoiceNo || '').toUpperCase().startsWith('PRO-')
  );
}

export function sanitizeFilename(input: string): string {
  return (input || 'Document')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 60) || 'Document';
}

export function getReceiptArchiveId(jobId: string, paymentId: string): string {
  // Firestore document IDs cannot contain forward slashes
  return `${String(jobId).replace(/\//g, '_')}__${String(paymentId).replace(/\//g, '_')}`;
}

export function getReceiptNo(paymentId: string): string {
  const clean = String(paymentId || '').toUpperCase();
  return clean.startsWith('REC-') ? clean : `REC-${clean}`;
}

export function buildArchivedReceipt(
  job: Job,
  payment: JobPayment,
  customer?: Customer | null,
  currentUser?: Employee | null,
  options?: {
    receiptNo?: string;
    date?: string;
    customerName?: string;
    method?: string;
    projectTitle?: string;
    amount?: number;
    companyName?: string;
    companySub?: string;
    acknowledgeText?: string;
    receivedBy?: string;
    logoUrl?: string;
    isFullClearance?: boolean;
    status?: 'Cleared' | 'Voided';
    source?: ArchivedReceipt['source'];
    existingArchivedAt?: string;
  }
): ArchivedReceipt {
  const now = new Date().toISOString();
  const payments = Array.isArray(job.payments) ? job.payments : [];
  const totalContract = Number(job.quoteAmount || 0);
  const totalPaidToDate = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
  const balanceRemaining = Math.max(0, totalContract - totalPaidToDate);

  return {
    id: getReceiptArchiveId(job.id, payment.id),
    receiptNo: options?.receiptNo || getReceiptNo(payment.id),
    jobId: job.id,
    paymentId: payment.id,
    customerId: job.customerId || customer?.id,
    customerName: options?.customerName || customer?.name || job.customerName || 'Client',
    customerCompany: customer?.company || '',
    customerPhone: customer?.phone || '',
    customerEmail: customer?.email || '',
    customerAddress: customer?.address || '',
    projectTitle: options?.projectTitle || job.title || 'Woodwork Commission',
    amount: options?.amount !== undefined ? options.amount : Number(payment.amount || 0),
    date: options?.date || payment.date || now.split('T')[0],
    method: options?.method || payment.method || 'Cash',
    note: payment.note || '',
    totalContract,
    totalPaidToDate,
    balanceRemaining,
    companyName: options?.companyName || 'SWEDS WOOD ENTERPRISE',
    companySub: options?.companySub || '2 Swed Free Avenue, Sussex • Official Commission Receipt',
    acknowledgeText:
      options?.acknowledgeText ||
      'We hereby acknowledge receipt of the payment value. This clearance constitutes official receipt of funds towards the specified bespoke carpentry or fine timber woodwork commission order.',
    receivedBy:
      options?.receivedBy ||
      (currentUser ? `${currentUser.name} (${currentUser.role})` : 'Sweds Wood Enterprise'),
    logoUrl: options?.logoUrl || '/logo.svg',
    isFullClearance: Boolean(options?.isFullClearance),
    status: options?.status || 'Cleared',
    source: options?.source || 'PAYMENT',
    jobSnapshot: {
      id: job.id,
      customerId: job.customerId,
      customerName: job.customerName,
      title: job.title,
      description: job.description,
      quoteAmount: job.quoteAmount,
      startDate: job.startDate,
      dueDate: job.dueDate,
      status: job.status,
      payments: payments.map((p) => ({ ...p })),
    },
    paymentSnapshot: { ...payment },
    archivedAt: options?.existingArchivedAt || now,
    lastUpdated: now,
  };
}

export interface UnifiedReceiptRecord {
  id: string; // `${jobId}::${paymentId}` or archived id
  archiveId: string;
  receiptNo: string;
  job: Job;
  payment: JobPayment;
  customerName: string;
  customerPhone?: string;
  customerEmail?: string;
  projectTitle: string;
  amount: number;
  date: string;
  method: string;
  note?: string;
  totalContract: number;
  totalPaidToDate: number;
  balanceRemaining: number;
  status: 'Cleared' | 'Voided';
  isArchivedInCloud: boolean;
  isFullClearance?: boolean;
  archivedRecord?: ArchivedReceipt;
}

/**
 * Merges permanently archived receipts with live job payments so every receipt
 * ever created, issued, or downloaded can be viewed and bulk-downloaded at any time—
 * even if the originating job was later modified or deleted.
 */
export function mergeReceiptsWithArchive(
  archivedReceipts: ArchivedReceipt[],
  jobs: Job[],
  customers: Customer[] = []
): UnifiedReceiptRecord[] {
  const byKey = new Map<string, UnifiedReceiptRecord>();

  // 1. Load live payments from active jobs first
  (jobs || []).forEach((job) => {
    const cust = customers.find((c) => c.id === job.customerId);
    const payments = Array.isArray(job.payments) ? job.payments : [];
    const totalContract = Number(job.quoteAmount || 0);
    const totalPaid = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
    const balanceRemaining = Math.max(0, totalContract - totalPaid);

    payments.forEach((payment) => {
      const archiveId = getReceiptArchiveId(job.id, payment.id);
      byKey.set(archiveId, {
        id: `${job.id}::${payment.id}`,
        archiveId,
        receiptNo: getReceiptNo(payment.id),
        job,
        payment,
        customerName: job.customerName,
        customerPhone: cust?.phone,
        customerEmail: cust?.email,
        projectTitle: job.title,
        amount: payment.amount,
        date: payment.date,
        method: payment.method,
        note: payment.note,
        totalContract,
        totalPaidToDate: totalPaid,
        balanceRemaining,
        status: 'Cleared',
        isArchivedInCloud: false,
      });
    });
  });

  // 2. Overlay / add permanently archived receipts (preserves deleted/voided/full-clearance receipts)
  (archivedReceipts || []).forEach((arch) => {
    if (!arch || !arch.id) return;
    const key = arch.id;
    const existingLive = byKey.get(key);

    if (existingLive) {
      byKey.set(key, {
        ...existingLive,
        receiptNo: arch.receiptNo || existingLive.receiptNo,
        status: arch.status || existingLive.status,
        isArchivedInCloud: true,
        isFullClearance: arch.isFullClearance,
        archivedRecord: arch,
      });
      return;
    }

    // Reconstruct a safe Job & JobPayment from the archived snapshot
    const fallbackPayment: JobPayment = arch.paymentSnapshot || {
      id: arch.paymentId || arch.id,
      amount: arch.amount,
      date: arch.date,
      method: (arch.method as JobPayment['method']) || 'Cash',
      note: arch.note || '',
    };

    const fallbackJob: Job = arch.jobSnapshot
      ? {
          ...arch.jobSnapshot,
          assignedEmployees: [],
          materialsUsed: [],
          laborCost: 0,
          otherCosts: 0,
        }
      : {
          id: arch.jobId || 'archived-job',
          customerId: arch.customerId || '',
          customerName: arch.customerName,
          title: arch.projectTitle,
          description: arch.note || '',
          assignedEmployees: [],
          status: 'Completed',
          startDate: arch.date,
          dueDate: arch.date,
          quoteAmount: arch.totalContract || arch.amount,
          materialsUsed: [],
          laborCost: 0,
          otherCosts: 0,
          payments: [fallbackPayment],
        };

    byKey.set(key, {
      id: `${fallbackJob.id}::${fallbackPayment.id}`,
      archiveId: arch.id,
      receiptNo: arch.receiptNo || getReceiptNo(fallbackPayment.id),
      job: fallbackJob,
      payment: fallbackPayment,
      customerName: arch.customerName,
      customerPhone: arch.customerPhone,
      customerEmail: arch.customerEmail,
      projectTitle: arch.projectTitle,
      amount: arch.amount,
      date: arch.date,
      method: arch.method,
      note: arch.note,
      totalContract: arch.totalContract,
      totalPaidToDate: arch.totalPaidToDate,
      balanceRemaining: arch.balanceRemaining,
      status: arch.status || 'Cleared',
      isArchivedInCloud: true,
      isFullClearance: arch.isFullClearance,
      archivedRecord: arch,
    });
  });

  // Sort newest date / receipt first
  return Array.from(byKey.values()).sort((a, b) => {
    const dateCmp = String(b.date || '').localeCompare(String(a.date || ''));
    if (dateCmp !== 0) return dateCmp;
    return String(b.receiptNo || '').localeCompare(String(a.receiptNo || ''));
  });
}

function buildProformaOptionsFromSaved(
  inv: SavedInvoice,
  currentUser: Employee | null,
  logoDataUrl: string | null
) {
  const pdfItems: ProformaPdfItem[] = (inv.items || []).map((it, idx) => {
    const qty = it.quantity || 1;
    const unitPrice = it.unitPrice ?? (it.amount && qty ? it.amount / qty : it.amount || 0);
    const total = it.total ?? it.amount ?? qty * unitPrice;
    return {
      index: idx + 1,
      description: it.description || 'Custom Woodwork Item',
      woodSpecies: it.woodSpecies,
      dimensions: it.dimensions,
      quantity: qty,
      price: unitPrice,
      total,
    };
  });

  const computedSubtotal =
    inv.subtotal ||
    pdfItems.reduce((sum, it) => sum + (it.total || 0), 0);

  let formattedDate = inv.date || new Date().toISOString().split('T')[0];
  try {
    const d = new Date(inv.date);
    if (!Number.isNaN(d.getTime())) {
      formattedDate = d.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    }
  } catch {
    // Keep original date string
  }

  return {
    proformaNo: inv.invoiceNo || 'PRO',
    date: formattedDate,
    validUntil: inv.validUntil || '',
    leadTime: inv.leadTime || '2 - 3 Weeks from deposit confirmation',
    paymentTerms:
      inv.paymentTerms ||
      inv.terms ||
      '50% Advance Deposit on approval, 50% Balance upon Delivery & Site Inspection',
    customerName: inv.customerName || 'Valued Client',
    customerCompany: inv.customerCompany,
    customerPhone: inv.customerPhone,
    customerEmail: inv.customerEmail,
    customerAddress: inv.customerAddress,
    projectTitle:
      inv.projectTitle ||
      inv.items?.[0]?.description ||
      'Custom Bespoke Architectural Woodwork',
    projectDescription: inv.projectDescription || inv.customerMessage || '',
    items: pdfItems,
    subtotal: computedSubtotal,
    discountPercent: inv.discountPercent || 0,
    taxPercent: inv.taxPercent || 0,
    depositPercent: inv.depositPercent !== undefined ? inv.depositPercent : 50,
    bankDetails: BANK_DETAILS_LINE,
    notes: inv.notes || '',
    preparedBy:
      inv.preparedBy ||
      (currentUser ? `${currentUser.name} (${currentUser.role})` : 'Sweds Wood Enterprise'),
    logoDataUrl,
  };
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeCsv(val: unknown): string {
  const str = String(val ?? '');
  return `"${str.replace(/"/g, '""')}"`;
}

export async function generateProformaPdfDoc(
  inv: SavedInvoice,
  fallbackLogoUrl: string | undefined,
  currentUser: Employee | null
): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logoDataUrl = await getLogoDataUrl(inv.logoUrl || fallbackLogoUrl || '/logo.svg');
  buildProformaInvoicePdfContent(doc, buildProformaOptionsFromSaved(inv, currentUser, logoDataUrl));
  return doc;
}

export async function exportProformasZip(
  records: SavedInvoice[],
  fallbackLogoUrl: string | undefined,
  currentUser: Employee | null,
  onProgress?: (pct: number) => void
): Promise<void> {
  if (records.length === 0) return;
  const zip = new JSZip();
  const logoCache = new Map<string, string | null>();

  for (let i = 0; i < records.length; i++) {
    const inv = records[i];
    const logoKey = inv.logoUrl || fallbackLogoUrl || '/logo.svg';
    if (!logoCache.has(logoKey)) {
      logoCache.set(logoKey, await getLogoDataUrl(logoKey));
    }
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    buildProformaInvoicePdfContent(
      doc,
      buildProformaOptionsFromSaved(inv, currentUser, logoCache.get(logoKey) || null)
    );
    const filename = `Proforma_${sanitizeFilename(inv.invoiceNo)}_${sanitizeFilename(inv.customerName)}.pdf`;
    zip.file(filename, doc.output('arraybuffer'));
    onProgress?.(Math.round(((i + 1) / records.length) * 100));
    await new Promise((r) => setTimeout(r, 20));
  }

  zip.file('proforma_index.csv', buildProformasCsvString(records));
  const content = await zip.generateAsync({ type: 'blob' });
  triggerBlobDownload(
    content,
    `SwedsWood_Proforma_Archive_${new Date().toISOString().split('T')[0]}.zip`
  );
}

export async function exportProformasCombinedPdf(
  records: SavedInvoice[],
  fallbackLogoUrl: string | undefined,
  currentUser: Employee | null,
  onProgress?: (pct: number) => void
): Promise<void> {
  if (records.length === 0) return;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logoCache = new Map<string, string | null>();

  for (let i = 0; i < records.length; i++) {
    if (i > 0) doc.addPage();
    const inv = records[i];
    const logoKey = inv.logoUrl || fallbackLogoUrl || '/logo.svg';
    if (!logoCache.has(logoKey)) {
      logoCache.set(logoKey, await getLogoDataUrl(logoKey));
    }
    buildProformaInvoicePdfContent(
      doc,
      buildProformaOptionsFromSaved(inv, currentUser, logoCache.get(logoKey) || null)
    );
    onProgress?.(Math.round(((i + 1) / records.length) * 100));
    await new Promise((r) => setTimeout(r, 20));
  }

  doc.save(
    `SwedsWood_All_Proformas_Combined_${new Date().toISOString().split('T')[0]}.pdf`
  );
}

export async function exportReceiptsZip(
  records: UnifiedReceiptRecord[],
  customers: Customer[],
  fallbackLogoUrl: string | undefined,
  companyName: string | undefined,
  onProgress?: (pct: number) => void
): Promise<void> {
  if (records.length === 0) return;
  const zip = new JSZip();
  const logoCache = new Map<string, string | null>();

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const logoKey = rec.archivedRecord?.logoUrl || fallbackLogoUrl || '/logo.svg';
    if (!logoCache.has(logoKey)) {
      logoCache.set(logoKey, await getLogoDataUrl(logoKey));
    }
    const customer = customers.find((c) => c.id === rec.job.customerId);
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    buildReceiptPdfContent(
      doc,
      rec.job,
      rec.payment,
      customer,
      undefined,
      rec.receiptNo,
      rec.date,
      rec.customerName,
      rec.method,
      rec.projectTitle,
      rec.amount,
      rec.archivedRecord?.acknowledgeText,
      rec.archivedRecord?.companyName || companyName || 'SWEDS WOOD ENTERPRISE',
      rec.archivedRecord?.companySub,
      logoCache.get(logoKey) || null
    );
    const filename = `Receipt_${sanitizeFilename(rec.receiptNo)}_${sanitizeFilename(rec.customerName)}.pdf`;
    zip.file(filename, doc.output('arraybuffer'));
    onProgress?.(Math.round(((i + 1) / records.length) * 100));
    await new Promise((r) => setTimeout(r, 20));
  }

  zip.file('receipts_index.csv', buildReceiptsCsvString(records));
  const content = await zip.generateAsync({ type: 'blob' });
  triggerBlobDownload(
    content,
    `SwedsWood_Receipts_Archive_${new Date().toISOString().split('T')[0]}.zip`
  );
}

export async function exportReceiptsCombinedPdf(
  records: UnifiedReceiptRecord[],
  customers: Customer[],
  fallbackLogoUrl: string | undefined,
  companyName: string | undefined,
  onProgress?: (pct: number) => void
): Promise<void> {
  if (records.length === 0) return;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logoCache = new Map<string, string | null>();

  for (let i = 0; i < records.length; i++) {
    if (i > 0) doc.addPage();
    const rec = records[i];
    const logoKey = rec.archivedRecord?.logoUrl || fallbackLogoUrl || '/logo.svg';
    if (!logoCache.has(logoKey)) {
      logoCache.set(logoKey, await getLogoDataUrl(logoKey));
    }
    const customer = customers.find((c) => c.id === rec.job.customerId);
    buildReceiptPdfContent(
      doc,
      rec.job,
      rec.payment,
      customer,
      undefined,
      rec.receiptNo,
      rec.date,
      rec.customerName,
      rec.method,
      rec.projectTitle,
      rec.amount,
      rec.archivedRecord?.acknowledgeText,
      rec.archivedRecord?.companyName || companyName || 'SWEDS WOOD ENTERPRISE',
      rec.archivedRecord?.companySub,
      logoCache.get(logoKey) || null
    );
    onProgress?.(Math.round(((i + 1) / records.length) * 100));
    await new Promise((r) => setTimeout(r, 20));
  }

  doc.save(
    `SwedsWood_All_Receipts_Combined_${new Date().toISOString().split('T')[0]}.pdf`
  );
}

export async function exportAllProformasAndReceiptsZip(
  proformas: SavedInvoice[],
  receipts: UnifiedReceiptRecord[],
  customers: Customer[],
  fallbackLogoUrl: string | undefined,
  companyName: string | undefined,
  currentUser: Employee | null,
  onProgress?: (pct: number) => void
): Promise<void> {
  const totalWork = Math.max(1, proformas.length + receipts.length);
  let completed = 0;

  const zip = new JSZip();
  const proformaFolder = zip.folder('Proformas');
  const receiptFolder = zip.folder('Receipts');
  const logoCache = new Map<string, string | null>();

  const getCachedLogo = async (url?: string) => {
    const key = url || fallbackLogoUrl || '/logo.svg';
    if (!logoCache.has(key)) {
      logoCache.set(key, await getLogoDataUrl(key));
    }
    return logoCache.get(key) || null;
  };

  // Individual & Combined Proformas
  if (proformas.length > 0 && proformaFolder) {
    const combinedProformaDoc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    for (let i = 0; i < proformas.length; i++) {
      const inv = proformas[i];
      const logo = await getCachedLogo(inv.logoUrl);
      const singleDoc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const opts = buildProformaOptionsFromSaved(inv, currentUser, logo);
      buildProformaInvoicePdfContent(singleDoc, opts);
      proformaFolder.file(
        `Proforma_${sanitizeFilename(inv.invoiceNo)}_${sanitizeFilename(inv.customerName)}.pdf`,
        singleDoc.output('arraybuffer')
      );
      if (i > 0) combinedProformaDoc.addPage();
      buildProformaInvoicePdfContent(combinedProformaDoc, opts);

      completed++;
      onProgress?.(Math.round((completed / totalWork) * 100));
      await new Promise((r) => setTimeout(r, 15));
    }
    proformaFolder.file('ALL_PROFORMAS_COMBINED.pdf', combinedProformaDoc.output('arraybuffer'));
    proformaFolder.file('proforma_index.csv', buildProformasCsvString(proformas));
  }

  // Individual & Combined Receipts
  if (receipts.length > 0 && receiptFolder) {
    const combinedReceiptDoc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    for (let i = 0; i < receipts.length; i++) {
      const rec = receipts[i];
      const logo = await getCachedLogo(rec.archivedRecord?.logoUrl);
      const customer = customers.find((c) => c.id === rec.job.customerId);
      const singleDoc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      buildReceiptPdfContent(
        singleDoc,
        rec.job,
        rec.payment,
        customer,
        undefined,
        rec.receiptNo,
        rec.date,
        rec.customerName,
        rec.method,
        rec.projectTitle,
        rec.amount,
        rec.archivedRecord?.acknowledgeText,
        rec.archivedRecord?.companyName || companyName || 'SWEDS WOOD ENTERPRISE',
        rec.archivedRecord?.companySub,
        logo
      );
      receiptFolder.file(
        `Receipt_${sanitizeFilename(rec.receiptNo)}_${sanitizeFilename(rec.customerName)}.pdf`,
        singleDoc.output('arraybuffer')
      );
      if (i > 0) combinedReceiptDoc.addPage();
      buildReceiptPdfContent(
        combinedReceiptDoc,
        rec.job,
        rec.payment,
        customer,
        undefined,
        rec.receiptNo,
        rec.date,
        rec.customerName,
        rec.method,
        rec.projectTitle,
        rec.amount,
        rec.archivedRecord?.acknowledgeText,
        rec.archivedRecord?.companyName || companyName || 'SWEDS WOOD ENTERPRISE',
        rec.archivedRecord?.companySub,
        logo
      );

      completed++;
      onProgress?.(Math.round((completed / totalWork) * 100));
      await new Promise((r) => setTimeout(r, 15));
    }
    receiptFolder.file('ALL_RECEIPTS_COMBINED.pdf', combinedReceiptDoc.output('arraybuffer'));
    receiptFolder.file('receipts_index.csv', buildReceiptsCsvString(receipts));
  }

  // Raw JSON backup inside archive
  zip.file(
    'archive_manifest.json',
    JSON.stringify(
      {
        enterprise: 'SWEDS WOOD ENTERPRISE',
        exportedAt: new Date().toISOString(),
        exportedBy: currentUser ? `${currentUser.name} (${currentUser.role})` : 'System User',
        proformaCount: proformas.length,
        receiptCount: receipts.length,
        proformas,
        receipts: receipts.map((r) => r.archivedRecord || {
          id: r.archiveId,
          receiptNo: r.receiptNo,
          jobId: r.job.id,
          paymentId: r.payment.id,
          customerName: r.customerName,
          projectTitle: r.projectTitle,
          amount: r.amount,
          date: r.date,
          method: r.method,
          note: r.note,
          status: r.status,
        }),
      },
      null,
      2
    )
  );

  const content = await zip.generateAsync({ type: 'blob' });
  triggerBlobDownload(
    content,
    `SwedsWood_Complete_Proforma_And_Receipt_Archive_${new Date().toISOString().split('T')[0]}.zip`
  );
}

export function buildProformasCsvString(records: SavedInvoice[]): string {
  const headers = [
    'Proforma No',
    'Date',
    'Valid Until',
    'Status',
    'Client Name',
    'Company',
    'Phone',
    'Email',
    'Project Title',
    'Subtotal (Le)',
    'Discount (%)',
    'Tax (%)',
    'Deposit (%)',
    'Prepared By',
    'Items Count',
  ];
  const rows = records.map((inv) => [
    inv.invoiceNo,
    inv.date,
    inv.validUntil || '',
    inv.status,
    inv.customerName,
    inv.customerCompany || '',
    inv.customerPhone || '',
    inv.customerEmail || '',
    inv.projectTitle || '',
    inv.subtotal || 0,
    inv.discountPercent || 0,
    inv.taxPercent || 0,
    inv.depositPercent !== undefined ? inv.depositPercent : 50,
    inv.preparedBy || '',
    (inv.items || []).length,
  ]);
  return [headers, ...rows].map((row) => row.map(escapeCsv).join(',')).join('\n');
}

export function buildReceiptsCsvString(records: UnifiedReceiptRecord[]): string {
  const headers = [
    'Receipt No',
    'Date',
    'Status',
    'Client Name',
    'Phone',
    'Project Title',
    'Payment Method',
    'Amount Cleared (Le)',
    'Total Contract (Le)',
    'Total Paid To Date (Le)',
    'Balance Remaining (Le)',
    'Note',
    'Archived In Cloud',
  ];
  const rows = records.map((r) => [
    r.receiptNo,
    r.date,
    r.status,
    r.customerName,
    r.customerPhone || '',
    r.projectTitle,
    r.method,
    r.amount,
    r.totalContract,
    r.totalPaidToDate,
    r.balanceRemaining,
    r.note || '',
    r.isArchivedInCloud ? 'Yes' : 'Pending Sync',
  ]);
  return [headers, ...rows].map((row) => row.map(escapeCsv).join(',')).join('\n');
}

export function exportProformasCsv(records: SavedInvoice[]): void {
  const blob = new Blob([buildProformasCsvString(records)], { type: 'text/csv;charset=utf-8;' });
  triggerBlobDownload(blob, `SwedsWood_Proformas_Index_${new Date().toISOString().split('T')[0]}.csv`);
}

export function exportReceiptsCsv(records: UnifiedReceiptRecord[]): void {
  const blob = new Blob([buildReceiptsCsvString(records)], { type: 'text/csv;charset=utf-8;' });
  triggerBlobDownload(blob, `SwedsWood_Receipts_Index_${new Date().toISOString().split('T')[0]}.csv`);
}
