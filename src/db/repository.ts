// src/db/repository.ts
import { eq, inArray } from 'drizzle-orm';
import { db } from './index.ts';
import {
  customers,
  employees,
  jobs,
  dailyWorkLogs,
  registrationRequests,
  warningLetters,
  savedInvoices,
  archivedReceipts,
  paymentAuditLogs,
  officialDocuments,
} from './schema.ts';

export type CollectionName =
  | 'customers'
  | 'employees'
  | 'jobs'
  | 'dailyWorkLogs'
  | 'registrationRequests'
  | 'warningLetters'
  | 'savedInvoices'
  | 'archivedReceipts'
  | 'paymentAuditLogs'
  | 'officialDocuments';

type AnyRecord = Record<string, unknown> & { id: string };

const TABLE_MAP = {
  customers,
  employees,
  jobs,
  dailyWorkLogs,
  registrationRequests,
  warningLetters,
  savedInvoices,
  archivedReceipts,
  paymentAuditLogs,
  officialDocuments,
} as const;

export function isValidCollectionName(name: string): name is CollectionName {
  return Object.prototype.hasOwnProperty.call(TABLE_MAP, name);
}

function asStr(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  const s = String(val);
  return s.length > 0 ? s : null;
}

function buildRow(collectionName: CollectionName, id: string, item: AnyRecord) {
  const now = new Date();
  const data = { ...item, id };

  switch (collectionName) {
    case 'customers':
      return {
        id,
        name: asStr(item.name) ?? 'Client',
        phone: asStr(item.phone),
        email: asStr(item.email),
        data,
        updatedAt: now,
      };
    case 'employees':
      return {
        id,
        name: asStr(item.name) ?? 'Employee',
        email: asStr(item.email),
        role: asStr(item.role),
        status: asStr(item.status),
        data,
        updatedAt: now,
      };
    case 'jobs':
      return {
        id,
        customerId: asStr(item.customerId),
        customerName: asStr(item.customerName),
        title: asStr(item.title),
        status: asStr(item.status),
        data,
        updatedAt: now,
      };
    case 'dailyWorkLogs':
      return {
        id,
        employeeId: asStr(item.employeeId),
        jobId: asStr(item.jobId),
        date: asStr(item.date),
        data,
        updatedAt: now,
      };
    case 'registrationRequests':
      return {
        id,
        email: asStr(item.email),
        status: asStr(item.status),
        data,
        updatedAt: now,
      };
    case 'warningLetters':
      return {
        id,
        employeeId: asStr(item.employeeId),
        date: asStr(item.date),
        data,
        updatedAt: now,
      };
    case 'savedInvoices':
      return {
        id,
        invoiceNo: asStr(item.invoiceNo),
        docType: asStr(item.docType),
        customerName: asStr(item.customerName),
        status: asStr(item.status),
        date: asStr(item.date),
        data,
        updatedAt: now,
      };
    case 'archivedReceipts':
      return {
        id,
        receiptNo: asStr(item.receiptNo),
        jobId: asStr(item.jobId),
        customerName: asStr(item.customerName),
        status: asStr(item.status),
        date: asStr(item.date),
        data,
        updatedAt: now,
      };
    case 'paymentAuditLogs':
      return {
        id,
        jobId: asStr(item.jobId),
        paymentId: asStr(item.paymentId),
        action: asStr(item.action),
        timestamp: asStr(item.timestamp),
        data,
        updatedAt: now,
      };
    case 'officialDocuments':
      return {
        id,
        title: asStr(item.title),
        referenceNumber: asStr(item.referenceNumber),
        category: asStr(item.category),
        status: asStr(item.status),
        data,
        updatedAt: now,
      };
  }
}

function getUpdateSet(row: ReturnType<typeof buildRow>) {
  const { id: _ignored, ...rest } = row;
  return rest;
}

export async function listCollection(collectionName: CollectionName): Promise<AnyRecord[]> {
  try {
    const table = TABLE_MAP[collectionName];
    const rows = await db.select({ id: table.id, data: table.data }).from(table);
    return rows.map((row) => ({ ...(row.data as Record<string, unknown>), id: row.id }));
  } catch (error) {
    console.error(`Database list failed for ${collectionName}:`, error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function upsertDocument(
  collectionName: CollectionName,
  id: string,
  item: AnyRecord,
): Promise<AnyRecord> {
  try {
    const table = TABLE_MAP[collectionName] as any;
    const row = buildRow(collectionName, id, item);
    await db
      .insert(table)
      .values(row)
      .onConflictDoUpdate({
        target: table.id,
        set: getUpdateSet(row),
      });
    return row.data;
  } catch (error) {
    console.error(`Database upsert failed for ${collectionName}/${id}:`, error);
    throw new Error('Database write failed. Please try again later.', { cause: error });
  }
}

export async function patchDocumentById(
  collectionName: CollectionName,
  id: string,
  partial: Record<string, unknown>,
  fullFallback?: AnyRecord,
): Promise<AnyRecord> {
  try {
    const table = TABLE_MAP[collectionName] as any;
    const existingRows = await db
      .select({ data: table.data })
      .from(table)
      .where(eq(table.id, id))
      .limit(1);

    const baseData =
      existingRows.length > 0
        ? (existingRows[0].data as Record<string, unknown>)
        : fullFallback || {};

    const merged = { ...baseData, ...partial, id } as AnyRecord;
    return await upsertDocument(collectionName, id, merged);
  } catch (error) {
    console.error(`Database patch failed for ${collectionName}/${id}:`, error);
    throw new Error('Database update failed. Please try again later.', { cause: error });
  }
}

export async function upsertBatch(
  collectionName: CollectionName,
  items: AnyRecord[],
): Promise<number> {
  if (!items.length) return 0;
  try {
    const table = TABLE_MAP[collectionName] as any;
    for (const item of items) {
      if (!item || !item.id) continue;
      const docId = String(item.id);
      const row = buildRow(collectionName, docId, item);
      await db
        .insert(table)
        .values(row)
        .onConflictDoUpdate({
          target: table.id,
          set: getUpdateSet(row),
        });
    }
    return items.length;
  } catch (error) {
    console.error(`Database batch upsert failed for ${collectionName}:`, error);
    throw new Error('Database batch write failed. Please try again later.', { cause: error });
  }
}

export async function deleteDocumentById(
  collectionName: CollectionName,
  id: string,
): Promise<void> {
  try {
    const table = TABLE_MAP[collectionName] as any;
    await db.delete(table).where(eq(table.id, id));
  } catch (error) {
    console.error(`Database delete failed for ${collectionName}/${id}:`, error);
    throw new Error('Database delete failed. Please try again later.', { cause: error });
  }
}

export async function deleteBatchByIds(
  collectionName: CollectionName,
  ids: string[],
): Promise<void> {
  const cleanIds = ids.map(String).filter(Boolean);
  if (!cleanIds.length) return;
  try {
    const table = TABLE_MAP[collectionName] as any;
    await db.delete(table).where(inArray(table.id, cleanIds));
  } catch (error) {
    console.error(`Database batch delete failed for ${collectionName}:`, error);
    throw new Error('Database batch delete failed. Please try again later.', { cause: error });
  }
}

export async function clearCollection(collectionName: CollectionName): Promise<void> {
  try {
    const table = TABLE_MAP[collectionName] as any;
    await db.delete(table);
  } catch (error) {
    console.error(`Database clear failed for ${collectionName}:`, error);
    throw new Error('Database clear failed. Please try again later.', { cause: error });
  }
}
