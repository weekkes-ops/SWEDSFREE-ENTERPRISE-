// src/db/schema.ts
import { jsonb, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';

// Authenticated Google/Firebase users synced via atomic upsert
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// Workshop clients / customers
export const customers = pgTable('customers', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  phone: text('phone'),
  email: text('email'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Craftsmen, managers, admins, auditors
export const employees = pgTable('employees', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email'),
  role: text('role'),
  status: text('status'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Woodwork commissions and jobs
export const jobs = pgTable('jobs', {
  id: text('id').primaryKey(),
  customerId: text('customer_id'),
  customerName: text('customer_name'),
  title: text('title'),
  status: text('status'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Daily workshop production logs (supports photos & voice notes without 1 MB limit)
export const dailyWorkLogs = pgTable('daily_work_logs', {
  id: text('id').primaryKey(),
  employeeId: text('employee_id'),
  jobId: text('job_id'),
  date: text('date'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Staff account registration requests
export const registrationRequests = pgTable('registration_requests', {
  id: text('id').primaryKey(),
  email: text('email'),
  status: text('status'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// HR discipline warning letters
export const warningLetters = pgTable('warning_letters', {
  id: text('id').primaryKey(),
  employeeId: text('employee_id'),
  date: text('date'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Saved invoices & permanently archived proforma invoices
export const savedInvoices = pgTable('saved_invoices', {
  id: text('id').primaryKey(),
  invoiceNo: text('invoice_no'),
  docType: text('doc_type'),
  customerName: text('customer_name'),
  status: text('status'),
  date: text('date'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Permanently archived payment clearance receipts & snapshots
export const archivedReceipts = pgTable('archived_receipts', {
  id: text('id').primaryKey(),
  receiptNo: text('receipt_no'),
  jobId: text('job_id'),
  customerName: text('customer_name'),
  status: text('status'),
  date: text('date'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Payment creation / update / deletion audit trail
export const paymentAuditLogs = pgTable('payment_audit_logs', {
  id: text('id').primaryKey(),
  jobId: text('job_id'),
  paymentId: text('payment_id'),
  action: text('action'),
  timestamp: text('timestamp'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Official contracts, permits, tax certificates & blueprints vault
export const officialDocuments = pgTable('official_documents', {
  id: text('id').primaryKey(),
  title: text('title'),
  referenceNumber: text('reference_number'),
  category: text('category'),
  status: text('status'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});
