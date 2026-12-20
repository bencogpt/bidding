import { z } from 'zod';
import { TENDER_STATUSES } from './tender.js';
import { SYSTEM_FORMULAS } from './templates.js';
import type {
  SupervisionSummary,
  ValueSource,
  BidDraftRecord,
  SupervisionRunState,
  FindingDecisionRecord,
} from './supervision.js';
import { requesterDetailsSchema, requesterDetailsInputSchema } from './requesterFields.js';
import { createTenderTeamFields, type CaseApprovals, type CaseTeam, type TeamRole } from './team.js';
import type { DocumentStatus, ResearchSummary } from './draft.js';

// Inline string-literal tuples so z.enum infers a literal union (passing values from a
// const object widens to a non-tuple and fails tsc).
export const roleSchema = z.enum([
  'tender_manager',
  'requester',
  'legal',
  'security',
  'finance',
  'supplier',
]);

export const tenderTypeSchema = z.enum(['goods', 'service', 'project']);

export const tenderStatusSchema = z.enum(TENDER_STATUSES);
export const accessLevelSchema = z.enum(['view', 'comment', 'edit']);

// ---- Firestore documents ----

export const userDocSchema = z.object({
  uid: z.string(),
  email: z.string().email(),
  displayName: z.string().min(1),
  role: roleSchema,
  googleEmail: z.string().email().optional(),
  phone: z.string().optional(), // the requester's contact number on the tender document
  supplierId: z.string().optional(), // present for supplier accounts
  createdAt: z.number(), // epoch ms
});
export type UserDoc = z.infer<typeof userDocSchema>;

export const supplierDocSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  // Optional: a supplier may be added to the registry from AI sourcing before a contact address
  // is known. Required only when creating their login (see createSupplierAccount).
  contactEmail: z.string().email().optional(),
  country: z.string().default('IL'),
  isIsraeli: z.boolean().default(true),
  status: z.enum(['active', 'inactive']).default('active'),
  domainTags: z.array(z.string()).optional(), // free-text domains the supplier can serve
  createdAt: z.number(),
});
export type SupplierDoc = z.infer<typeof supplierDocSchema>;

export const templateDocSchema = z.object({
  type: tenderTypeSchema,
  title: z.string(),
  googleTemplateDocId: z.string().nullable(), // bound Google Doc id (used when USE_GOOGLE_DOCS)
  sourceUrl: z.string().nullable().optional(), // original Google Doc link the manager pasted
  bodyTemplate: z.string(), // text template with {{param}} placeholders (used by dev docs service)
  // param schema is described declaratively so the UI can render a dynamic form
  params: z.array(
    z.object({
      key: z.string(),
      labelHe: z.string(),
      type: z.enum(['text', 'number', 'date', 'textarea', 'checkbox']),
      required: z.boolean().default(true),
      internal: z.boolean().optional(),
      order: z.number().optional(),
      hidden: z.boolean().optional(),
      display: z.boolean().optional(),
      defaultFrom: z.enum(['guarantee_pct']).optional(),
      fill: z
        .discriminatedUnion('kind', [
          z.object({ kind: z.literal('fixed'), value: z.string() }),
          z.object({ kind: z.literal('copy'), from: z.string() }),
          z.object({ kind: z.literal('formula'), formula: z.enum(SYSTEM_FORMULAS) }),
        ])
        .optional(),
    }),
  ),
  // reference "good example" bid documents for this type (manager-curated links)
  examples: z
    .array(z.object({ title: z.string().min(1), url: z.string().min(1) }))
    .optional(),
  // per-type "bid manager skill" guidance, authored in Markdown
  skillMd: z.string().optional(),
  // Conversion of Word-based documents into real templates (templateConverter).
  fieldsStatus: z.enum(['ready', 'needs_conversion']).optional(),
  unresolvedSpots: z.number().optional(),
  supplierFillQuotes: z.array(z.string()).optional(), // spots the supplier fills — left as-is
  backupDocIds: z.array(z.string()).optional(),
});
export type TemplateDoc = z.infer<typeof templateDocSchema>;

export const comparisonReportSchema = z.object({
  generatedAt: z.number(),
  model: z.string(),
  isStub: z.boolean(),
  note: z.string(),
  preferredSupplierId: z.string().nullable(),
  ranking: z.array(
    z.object({
      supplierId: z.string(),
      score: z.number(),
      strengthsHe: z.array(z.string()),
      weaknessesHe: z.array(z.string()),
      rationaleHe: z.string(),
      // Per-criterion scores (each proposal is scored alone); the total is their weighted mean.
      criteriaScores: z.array(z.object({ name: z.string(), score: z.number() })).optional(),
      // Instructions found inside the proposal (prompt injection) — for the bid manager only.
      injection: z.object({ source: z.enum(['rules', 'ai']), evidence: z.string() }).optional(),
    }),
  ),
});
export type ComparisonReport = z.infer<typeof comparisonReportSchema>;

export const tenderDocSchema = z.object({
  id: z.string(),
  title: z.string().min(1),
  type: tenderTypeSchema,
  params: z.record(z.union([z.string(), z.number()])),
  status: tenderStatusSchema,
  googleDocId: z.string().nullable(),
  docExportPath: z.string().nullable(), // Storage path of exported PDF (dev/in-system view)
  ownerUid: z.string(),
  submissionDeadline: z.number().nullable(), // epoch ms
  awardDate: z.number().nullable(),
  awardedSupplierId: z.string().nullable(),
  comparisonReport: comparisonReportSchema.nullable().optional(),
  domainTags: z.array(z.string()).optional(), // for supplier matching
  evaluationCriteria: z
    .array(z.object({ name: z.string(), weight: z.number() }))
    .optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
/** The final check of an approval round (plan G-D3, G-D5). */
export interface FinalCheckRecord {
  // changed: the content changed after approvals, which were cancelled; error: the check itself failed (rerun).
  state: 'running' | 'passed' | 'blocked' | 'ai_unavailable' | 'overridden' | 'changed' | 'error';
  at: number;
  runId?: string;
  /** Fingerprint of the content the check passed (publishing verifies it is unchanged — G-D6). */
  docHash?: string | null;
  /** Continuing without the AI check (G-D5): who and why. */
  by?: string;
  byName?: string;
  reason?: string;
}

/** The four dates of the "לוחות זמנים" tab, yyyy-mm-dd (Israel date). conf is optional. */
export interface TimelineDates {
  conf?: string | null;
  qdead?: string | null;
  submit?: string | null;
  valid?: string | null;
}

export type TenderDoc = z.infer<typeof tenderDocSchema> & {
  lastSupervision?: SupervisionSummary;
  publishedDocHash?: string | null;
  serial?: string; // BID-2026-0042
  team?: CaseTeam; // role → uid (one user per required role)
  requiredRoles?: TeamRole[];
  memberUids?: string[]; // owner + team: the only internal users (besides managers) who see the case
  approvals?: CaseApprovals; // role → sign-off on the document; cleared when a review starts or the document is reset
  publishedAt?: number; // when the case was published to suppliers
  // Earlier, locked documents of the case, kept when it was reopened (plan B5): the original stays as approved.
  lockedDocuments?: LockedDocument[];
  lockedAt?: number | null; // the final check passed (→ "ready"): the document is locked
  // "שליחה לאישור" (plan G-D1): procurement's approval, which opens the team's approvals. Cleared by reopening.
  sentForApproval?: { uid: string; name: string; at: number; docHash?: string } | null;
  // The latest final check of this approval round (plan G-D3, G-D5).
  finalCheck?: FinalCheckRecord | null;
  // Approvals cancelled by a content change after them (plan G-D4): role → when. Cleared when they approve again.
  cancelledApprovals?: Partial<Record<TeamRole, number>>;
  // The four dates of the "לוחות זמנים" tab (plan G-D7), as yyyy-mm-dd; submit mirrors submissionDeadline.
  timeline?: TimelineDates;
  // The supervising agent's current run, shared by everyone viewing the case (plan B1).
  supervisionRun?: SupervisionRunState;
  // Units asked to assign their own contact (plan D3): their home lists the case until the slot is filled.
  unitRequests?: ('legal' | 'finance' | 'security')[];
  // The manager's decisions on findings of the latest check, by finding key (plan B2; warnings only).
  findingDecisions?: Record<string, FindingDecisionRecord>;
  // Draft-first: the document is created only after the inspector passes (see draft.ts).
  documentStatus?: DocumentStatus;
  documentGeneratedAt?: number;
  documentGeneratedBy?: string;
  replacedDocuments?: string[]; // earlier documents of a draft, kept (not deleted) when it was regenerated
  draftDataHash?: string; // fingerprint of the current draft data (compared with the last check)
};

export const accessDocSchema = z.object({
  principalId: z.string(), // supplierId or internal uid
  kind: z.enum(['supplier', 'internal']),
  level: accessLevelSchema,
  displayName: z.string(),
  grantedBy: z.string(),
  grantedAt: z.number(),
});
export type AccessDoc = z.infer<typeof accessDocSchema>;

// ANONYMOUS by construction. The asker's identity deliberately lives in a sibling collection
// (questionAuthorDocSchema) and must never be added here: every authorized supplier can read
// these documents, and Firestore rules cannot hide individual fields from a read. Knowing who
// asked would tell a bidder who else is bidding, which is exactly what enables collusion.
export const questionDocSchema = z.object({
  id: z.string(),
  text: z.string().min(1),
  clusterId: z.string().nullable(),
  answered: z.boolean().default(false),
  createdAt: z.number(),
});
export type QuestionDoc = z.infer<typeof questionDocSchema>;

// Identity of a question's asker. Readable by internal users, and by a supplier only for their
// own questions (so the UI can mark "השאלה שלך"). Never readable by a competing supplier.
export const questionAuthorDocSchema = z.object({
  questionId: z.string(),
  supplierId: z.string(),
  supplierName: z.string(),
  createdAt: z.number(),
});
export type QuestionAuthorDoc = z.infer<typeof questionAuthorDocSchema>;

export const answerDocSchema = z.object({
  id: z.string(),
  clusterId: z.string(),
  questionIds: z.array(z.string()),
  text: z.string().min(1),
  answeredBy: z.string(),
  createdAt: z.number(),
});
export type AnswerDoc = z.infer<typeof answerDocSchema>;

export const submissionFileSchema = z.object({
  name: z.string(),
  size: z.number(),
  path: z.string(), // Storage path under tenders/{id}/submissions/{supplierId}/
});

export const submissionDocSchema = z.object({
  supplierId: z.string(),
  supplierName: z.string(),
  files: z.array(submissionFileSchema),
  summary: z.string(), // proposal summary text — the basis for AI comparison
  status: z.enum(['editable', 'locked']),
  submittedAt: z.number(),
});
export type SubmissionDoc = z.infer<typeof submissionDocSchema>;

export const auditDocSchema = z.object({
  id: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  actorUid: z.string(),
  actorName: z.string(),
  action: z.string(),
  prevState: z.string().nullable(),
  newState: z.string().nullable(),
  detail: z.string().optional(),
  tenderId: z.string().nullable().optional(), // related bid, when the action concerns a tender
  at: z.number(),
});
export type AuditDoc = z.infer<typeof auditDocSchema>;

// ---- Callable function payloads ----

/** About 3,000 characters make a page of the request. */
export const BRIEF_PAGE_CHARS = 3000;
/** Longest request text in pages. Long texts are kept in Storage (not Firestore) and reach the AI as a digest. */
export const BRIEF_MAX_PAGES = 200;
/** Longest request text the requester may write (the description itself). */
export const BRIEF_MAX_LENGTH = BRIEF_MAX_PAGES * BRIEF_PAGE_CHARS;
/**
 * Longest stored request: the description plus what the screen appends to it — clarifications from the
 * agent (up to 20 answers × 1,000), notes (2,000) and the chosen recommendations (6 × 300).
 */
export const COMPOSED_BRIEF_MAX = BRIEF_MAX_LENGTH + 30000;
/** The requester's notes on the summary step. */
export const REQUEST_NOTES_MAX = 2000;

export const createTenderInput = z.object({
  title: z.string().optional(), // blank: the system names the case from its type and serial
  bidRequestId: z.string().regex(/^\d{4}-\d{1,3}$/), // the request being turned into this tender (its bid number)
  type: tenderTypeSchema,
  params: z.record(z.union([z.string(), z.number()])),
  submissionDeadline: z.number().nullable().optional(),
  awardDate: z.number().nullable().optional(),
  domainTags: z.array(z.string()).optional(),
  evaluationCriteria: z.array(z.object({ name: z.string(), weight: z.number() })).optional(),
  // AI draft this tender was built from (provenance for the supervisor). Omitted when typed by hand.
  draftId: z.string().optional(),
  // One id per form submission: a retried submission returns the case already created, never a copy.
  requestId: z.string().min(8).max(100).optional(),
  ...createTenderTeamFields,
});
export type CreateTenderInput = z.infer<typeof createTenderInput>;

// ---- bid requests (phase 1: the requester's summary + bid number) ----
export const bidRequestDocSchema = z.object({
  serial: z.string(), // 2026-31 — also the document id
  year: z.number(),
  n: z.number(),
  // Short requests keep the whole text here. Long ones (over BRIEF_INLINE_MAX) keep only the excerpt and
  // the text lives in Storage at briefPath — a 200-page request does not fit in a Firestore document.
  brief: z.string(),
  briefLength: z.number().optional(),
  briefPath: z.string().optional(),
  briefSha256: z.string().optional(),
  details: requesterDetailsSchema.optional(), // the requester's phase 1 answers (older requests have none)
  requesterUid: z.string(),
  requesterName: z.string(),
  status: z.enum(['open', 'converted']),
  tenderId: z.string().nullable(),
  clientRequestId: z.string().optional(),
  createdAt: z.number(),
  convertedAt: z.number().nullable(),
});
export type BidRequestDoc = z.infer<typeof bidRequestDocSchema> & {
  research?: ResearchSummary; // requirement research (agent), see draft.ts
};

export const createBidRequestInput = z.object({
  brief: z.string().trim().min(3).max(COMPOSED_BRIEF_MAX),
  details: requesterDetailsInputSchema, // the requester's answers to the phase 1 questions
  requestId: z.string().min(8).max(100).optional(), // one per form: a retried submit returns the same request
  researchRunId: z.string().min(8).max(100).optional(), // the web research already run on the summary step
});
export type CreateBidRequestInput = z.infer<typeof createBidRequestInput>;

/** The whole text of a long request (the document keeps only its excerpt). */
export const getRequestBriefInput = z.object({ serial: z.string().regex(/^\d{4}-\d{1,3}$/) }).strict();
export type GetRequestBriefInput = z.infer<typeof getRequestBriefInput>;

export const draftBidInput = z.object({
  type: tenderTypeSchema,
  brief: z.string().min(3).max(COMPOSED_BRIEF_MAX),
  bidRequestId: z.string().regex(/^\d{4}-\d{1,3}$/).optional(), // its requester answers are added to the brief
});
export type DraftBidInput = z.infer<typeof draftBidInput>;

export const searchSuppliersInput = z.object({
  type: tenderTypeSchema,
  domainTags: z.array(z.string()).default([]),
});
export type SearchSuppliersInput = z.infer<typeof searchSuppliersInput>;

export const grantAccessInput = z.object({
  tenderId: z.string(),
  // suppliers to share with (view) + internal reviewers to assign (comment)
  supplierIds: z.array(z.string()).default([]),
  internalUids: z.array(z.string()).default([]),
});
export type GrantAccessInput = z.infer<typeof grantAccessInput>;

/** The suppliers the case will be published to (picked before publication; internal until then). */
export const setPendingSuppliersInput = z.object({
  tenderId: z.string(),
  supplierIds: z.array(z.string()).max(200),
});
export type SetPendingSuppliersInput = z.infer<typeof setPendingSuppliersInput>;

export const QUESTION_MAX_LENGTH = 2000;
export const askQuestionInput = z.object({
  tenderId: z.string(),
  text: z.string().trim().min(3).max(QUESTION_MAX_LENGTH),
});
export type AskQuestionInput = z.infer<typeof askQuestionInput>;

export const answerQuestionsInput = z.object({
  tenderId: z.string(),
  clusterId: z.string(),
  questionIds: z.array(z.string()).min(1),
  text: z.string().min(1),
});
export type AnswerQuestionsInput = z.infer<typeof answerQuestionsInput>;

export const setUserRoleInput = z.object({
  uid: z.string(),
  role: roleSchema,
  supplierId: z.string().optional(),
});
export type SetUserRoleInput = z.infer<typeof setUserRoleInput>;

export const transitionTenderInput = z.object({
  tenderId: z.string(),
  to: tenderStatusSchema,
  // Kept for older clients; publishing no longer runs the AI review (plan G-D6), so there is nothing to override.
  overrideReason: z.string().trim().min(10).optional(),
  // Publishing: the suppliers picked in the dialog, saved and published in one step (plan G-D6).
  supplierIds: z.array(z.string()).max(500).optional(),
});
export type TransitionTenderInput = z.infer<typeof transitionTenderInput>;

/** Continue to "פרסום לספקים" without the AI review when it was unavailable at the final check (plan G-D5). */
export const continueWithoutAiInput = z.object({
  tenderId: z.string(),
  reason: z.string().trim().min(10).max(500),
});

/** Run the final check again after it failed to complete (state "error"). */
export const rerunFinalCheckInput = z.object({ tenderId: z.string() });

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable();
/** The "לוחות זמנים" dates (plan G-D7); null clears a date. Only fields present change. */
export const setTimelineInput = z.object({
  tenderId: z.string(),
  dates: z.object({ conf: isoDate.optional(), qdead: isoDate.optional(), submit: isoDate.optional(), valid: isoDate.optional() }),
});

export const upsertSupplierInput = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  // '' (untouched field) is normalised to undefined rather than rejected.
  contactEmail: z
    .string()
    .trim()
    .email()
    .optional()
    .or(z.literal('').transform(() => undefined)),
  country: z.string().min(1),
  isIsraeli: z.boolean(),
  status: z.enum(['active', 'inactive']),
  domainTags: z.array(z.string()).optional(),
});
export type UpsertSupplierInput = z.infer<typeof upsertSupplierInput>;

// Shape returned by the brief→draft agent (non-binding suggestions for the create form).
export interface BidDraft {
  title: string;
  params: Record<string, string | number>;
  domainTags: string[];
  submissionDeadlineDays: number | null;
  awardDays: number | null;
  evaluationCriteria: { name: string; weight: number }[];
  // Supervisor provenance: saved draft id, per-param sources (G11), values the brief didn't give.
  draftId: string | null;
  status: BidDraftRecord['status'];
  sources: Record<string, ValueSource>;
  missing: string[];
  model: string | null;
}

export interface ExternalSupplierSuggestion {
  name: string;
  domain: string;
  isIsraeli: boolean;
  rationaleHe: string;
  website?: string;
  // Discovered by the sourcing agent via web search. Unverified — the manager confirms before use.
  contactEmail?: string;
  country?: string;
  sourceUrl?: string;
  // Track record with the Government of Israel (ministries, central tenders, government bodies), with
  // the page it was found on. hasGovRecord is true only when that page was really returned by the search.
  govRecordHe?: string;
  govSourceUrl?: string;
  hasGovRecord?: boolean;
}

export type ExternalSearchStatus = 'ok' | 'none' | 'no_tags' | 'failed';

export const createSupplierAccountInput = z.object({
  supplierId: z.string(),
});
export type CreateSupplierAccountInput = z.infer<typeof createSupplierAccountInput>;

// Internal (non-supplier) roles only.
export const internalRoleSchema = z.enum([
  'tender_manager',
  'requester',
  'legal',
  'security',
  'finance',
]);
export const createInternalUserInput = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  role: internalRoleSchema,
  // Real Google account used for Google Docs permissions. Without it the user gets no Doc access
  // (the @obms.test login is not a Google identity and Google silently rejects it).
  googleEmail: z
    .string()
    .trim()
    .email()
    .optional()
    .or(z.literal('').transform(() => undefined)),
  // The bid manager's phone is printed in documents (BID_MANAGER_PHONE): required for that role.
  phone: z
    .string()
    .trim()
    .regex(/^[0-9+\-() ]{7,20}$/, 'מספר טלפון לא תקין')
    .optional()
    .or(z.literal('').transform(() => undefined)),
}).superRefine((u, ctx) => {
  if (u.role === 'tender_manager' && !u.phone) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['phone'], message: 'יש להזין מספר טלפון למנהל מכרז.' });
  }
});
export type CreateInternalUserInput = z.infer<typeof createInternalUserInput>;

export const deleteInternalUserInput = z.object({ uid: z.string() });
export type DeleteInternalUserInput = z.infer<typeof deleteInternalUserInput>;

export const bindTemplateInput = z.object({
  type: tenderTypeSchema,
  urlOrId: z.string().min(1),
  title: z.string().optional(),
});
export type BindTemplateInput = z.infer<typeof bindTemplateInput>;

export const SUBMISSION_SUMMARY_MAX_LENGTH = 10000;
export const saveSubmissionInput = z.object({
  tenderId: z.string(),
  files: z.array(submissionFileSchema).max(30),
  summary: z.string().max(SUBMISSION_SUMMARY_MAX_LENGTH),
});

// ---- the supplier's side: functions only (suppliers have no direct database or storage access) ----
export const supplierTenderInput = z.object({ tenderId: z.string() });
export const SUBMISSION_FILE_MAX_BYTES = 50 * 1024 * 1024;
export const SUBMISSION_CONTENT_TYPES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/zip',
  'application/x-zip-compressed',
  'image/png',
  'image/jpeg',
  'text/plain',
] as const;
export const createSubmissionUploadInput = z.object({
  tenderId: z.string(),
  fileName: z.string().trim().min(1).max(200),
  size: z.number().int().positive().max(SUBMISSION_FILE_MAX_BYTES),
  contentType: z.enum(SUBMISSION_CONTENT_TYPES),
});
export type CreateSubmissionUploadInput = z.infer<typeof createSubmissionUploadInput>;

/** What a supplier may see of a tender — never internal fields (team, reports, supervision, …). */
export interface SupplierTenderView {
  id: string;
  serial: string | null;
  title: string;
  type: string;
  status: string;
  submissionDeadline: number | null;
  awardDate: number | null;
  domainTags: string[];
  evaluationCriteria: { name: string; weight: number }[];
  awarded: boolean | null; // after award: whether THIS supplier won (never who did)
}
export type SaveSubmissionInput = z.infer<typeof saveSubmissionInput>;

export const runComparisonInput = z.object({ tenderId: z.string() });

export const refreshTenderDocumentInput = z.object({
  tenderId: z.string(),
  overrideReason: z.string().trim().min(10).optional(),
});
export type RefreshTenderDocumentInput = z.infer<typeof refreshTenderDocumentInput>;

/** The manager decides on findings of the latest check: incorporate, or leave as is (warnings only). */
export const decideFindingInput = z.object({
  tenderId: z.string(),
  keys: z.array(z.string().min(1).max(80)).min(1).max(60),
  action: z.enum(['applied', 'skipped']),
});
export type DecideFindingInput = z.infer<typeof decideFindingInput>;

/** View one stored version of the document, or compare it with the current one (plan B6). */
export const getVersionViewInput = z.object({
  tenderId: z.string(),
  n: z.number().int().min(1),
  compare: z.boolean().optional(),
});
export type GetVersionViewInput = z.infer<typeof getVersionViewInput>;

/** Reopen a locked case: a new editable copy of its document, the locked one is kept (plan B5). */
export const reopenTenderInput = z.object({ tenderId: z.string() });
export type ReopenTenderInput = z.infer<typeof reopenTenderInput>;

/** A document that was approved and locked, kept when the case was reopened. */
export interface LockedDocument {
  googleDocId: string | null;
  docExportPath: string | null;
  lockedAt: number | null;
  reopenedAt: number;
  reopenedBy: string;
  approvals: CaseApprovals;
}

export const runSupervisionInput = z.object({
  tenderId: z.string(),
  // The first check right after creation (started by the case page); skipped if one already ran.
  initial: z.boolean().optional(),
});

export const recomputeCaseScoreInput = z.object({ tenderId: z.string() });
export type RecomputeCaseScoreInput = z.infer<typeof recomputeCaseScoreInput>;

const metricTargetSchema = z
  .object({ good: z.number().finite(), bad: z.number().finite() })
  .refine((t) => t.good !== t.bad, 'יעד ותקרה חייבים להיות שונים');
export const updateScoringTargetsInput = z.object({
  targets: z.object({
    dci: metricTargetSchema,
    daysToPublish: metricTargetSchema,
    backSteps: metricTargetSchema,
    firstCheck: metricTargetSchema,
    blockRuns: metricTargetSchema,
    blockersAtPublish: metricTargetSchema,
    overrides: metricTargetSchema,
    acceptance: metricTargetSchema,
    editSize: metricTargetSchema,
    questionsPerSupplier: metricTargetSchema,
    addenda: metricTargetSchema,
    responseRate: metricTargetSchema,
    participantRating: metricTargetSchema,
  }),
  dci: z
    .object({
      targetSessions: z.number().positive(),
      reworkWeight: z.number().min(0).max(1),
    })
    .optional(),
});
export type UpdateScoringTargetsInput = z.infer<typeof updateScoringTargetsInput>;
export type RunSupervisionInput = z.infer<typeof runSupervisionInput>;
export type RunComparisonInput = z.infer<typeof runComparisonInput>;

export const awardTenderInput = z.object({
  tenderId: z.string(),
  supplierId: z.string(),
});
export type AwardTenderInput = z.infer<typeof awardTenderInput>;

export const createTemplateDocInput = z.object({
  type: tenderTypeSchema,
  title: z.string().optional(),
});
export type CreateTemplateDocInput = z.infer<typeof createTemplateDocInput>;

export const syncTemplateFieldsInput = z.object({ type: tenderTypeSchema });
export type SyncTemplateFieldsInput = z.infer<typeof syncTemplateFieldsInput>;

export const updateTemplateMetaInput = z.object({
  type: tenderTypeSchema,
  examples: z.array(z.object({ title: z.string().min(1), url: z.string().min(1) })).optional(),
  skillMd: z.string().optional(),
});
export type UpdateTemplateMetaInput = z.infer<typeof updateTemplateMetaInput>;

// Internal-only template fields (never placeholders in the document): replaces the full set.
export const setTemplateInternalFieldsInput = z.object({
  type: tenderTypeSchema,
  fields: z.array(
    z.object({
      key: z.string().trim().regex(/^[\p{L}\p{N}_]+$/u, 'מפתח: אותיות, ספרות וקו תחתון בלבד'),
      labelHe: z.string().trim().min(1),
      type: z.enum(['text', 'number']),
    }),
  ),
});
export type SetTemplateInternalFieldsInput = z.infer<typeof setTemplateInternalFieldsInput>;
