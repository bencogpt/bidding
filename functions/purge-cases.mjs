// One-off: delete every bidding case from the system, keeping users, suppliers, templates and settings.
//
// Deletes: tenders/** (all subcollections), bidRequests/** (incl. research), caseScores, feedbackRequests,
// bidDrafts, researchDrafts, createRequests, briefDigests, auditLog entries about cases (tender / bidRequest /
// bidDraft), the bidSerial-* counters (numbering restarts at 1), Storage tenders/**, requests/** and
// bidDrafts/** (long request texts), and moves each case's Google
// Doc to the Drive trash (recoverable for 30 days).
//
// Dry run by default — prints what would be deleted and writes nothing.
//   GOOGLE_APPLICATION_CREDENTIALS=<admin key> node functions/purge-cases.mjs
//
// --apply requires a backup folder that already holds a finished Firestore export (the script checks):
//   gcloud firestore export gs://biding-system-backups/pre-purge-<ts>/firestore --project biding-system
//   gcloud storage cp -r gs://biding-system.firebasestorage.app/tenders gs://biding-system-backups/pre-purge-<ts>/files/
//   GOOGLE_OAUTH_CLIENT_ID=… GOOGLE_OAUTH_CLIENT_SECRET=… GOOGLE_OAUTH_REFRESH_TOKEN=… \
//   GOOGLE_APPLICATION_CREDENTIALS=<admin key> \
//     node functions/purge-cases.mjs --apply --backup gs://biding-system-backups/pre-purge-<ts>
// Idempotent: re-running after a partial failure continues where it stopped.
import admin from 'firebase-admin';
import { google } from 'googleapis';

const PROJECT = 'biding-system';
const BUCKET = 'biding-system.firebasestorage.app';
const APPLY = process.argv.includes('--apply');
const backupArg = process.argv[process.argv.indexOf('--backup') + 1];
const BACKUP = process.argv.includes('--backup') ? backupArg?.replace(/\/+$/, '') : null;

const CASE_COLLECTIONS = [
  'tenders',
  'bidRequests',
  'caseScores',
  'feedbackRequests',
  'bidDrafts',
  'researchDrafts',
  'createRequests',
  'briefDigests', // cached digests of long request texts
];
const CASE_AUDIT_TYPES = ['tender', 'bidRequest', 'bidDraft'];
const STORAGE_PREFIXES = ['tenders/', 'requests/', 'bidDrafts/'];
const KEPT_COLLECTIONS = ['users', 'suppliers', 'templates', 'settings'];

admin.initializeApp({ projectId: PROJECT, storageBucket: BUCKET });
const db = admin.firestore();
const bucket = admin.storage().bucket();

const count = async (q) => (await q.count().get()).data().count;

async function inventory() {
  const inv = {};
  for (const c of CASE_COLLECTIONS) inv[c] = await count(db.collection(c));
  inv['tenders/** subcollection docs'] = 0;
  for (const t of (await db.collection('tenders').get()).docs) {
    for (const sub of await t.ref.listCollections()) inv['tenders/** subcollection docs'] += await count(sub);
  }
  inv['bidRequests/*/research docs'] = 0;
  for (const r of (await db.collection('bidRequests').get()).docs) {
    for (const sub of await r.ref.listCollections()) inv['bidRequests/*/research docs'] += await count(sub);
  }
  inv['auditLog (case entries)'] = await count(db.collection('auditLog').where('entityType', 'in', CASE_AUDIT_TYPES));
  inv['auditLog (kept entries)'] = (await count(db.collection('auditLog'))) - inv['auditLog (case entries)'];
  inv['counters bidSerial-*'] = (await db.collection('counters').get()).docs.filter((d) => d.id.startsWith('bidSerial-')).length;
  for (const prefix of STORAGE_PREFIXES) {
    const [files] = await bucket.getFiles({ prefix });
    inv[`storage ${prefix}** files`] = files.length;
  }
  return inv;
}

async function kept() {
  const k = {};
  for (const c of KEPT_COLLECTIONS) k[c] = await count(db.collection(c));
  let authUsers = 0;
  let page;
  do {
    page = await admin.auth().listUsers(1000, page?.pageToken);
    authUsers += page.users.length;
  } while (page.pageToken);
  k['auth users'] = authUsers;
  return k;
}

async function caseDocs() {
  const docs = [];
  for (const t of (await db.collection('tenders').get()).docs) {
    const d = t.data();
    if (d.googleDocId) docs.push({ tenderId: t.id, serial: d.serial ?? null, title: d.title ?? null, googleDocId: d.googleDocId });
  }
  return docs;
}

async function assertBackup() {
  if (!BACKUP?.startsWith('gs://')) throw new Error('--apply needs --backup gs://<bucket>/<folder>');
  const [bName, ...rest] = BACKUP.slice(5).split('/');
  const prefix = `${rest.join('/')}/firestore/`;
  const [objs] = await admin.storage().bucket(bName).getFiles({ prefix });
  if (!objs.some((o) => o.name.endsWith('.overall_export_metadata'))) {
    throw new Error(`No finished Firestore export under ${BACKUP}/firestore/ — take the backup first.`);
  }
  return { bName, folder: rest.join('/') };
}

function driveClient() {
  const { GOOGLE_OAUTH_CLIENT_ID: id, GOOGLE_OAUTH_CLIENT_SECRET: secret, GOOGLE_OAUTH_REFRESH_TOKEN: token } = process.env;
  if (!id || !secret || !token) throw new Error('Set GOOGLE_OAUTH_CLIENT_ID / _SECRET / _REFRESH_TOKEN (the Docs account) to trash the case docs.');
  const oauth = new google.auth.OAuth2(id, secret);
  oauth.setCredentials({ refresh_token: token });
  return google.drive({ version: 'v3', auth: oauth });
}

const table = (o) => console.table(Object.entries(o).map(([what, n]) => ({ what, n })));

// ---- main ----
console.log(`Project ${PROJECT} — ${APPLY ? 'APPLY' : 'DRY RUN (nothing is written)'}\n`);
console.log('Will be deleted:');
table(await inventory());
const docs = await caseDocs();
console.log(`Google Docs to move to Drive trash: ${docs.length}\n`);
console.log('Kept (must be unchanged after):');
const keptBefore = await kept();
table(keptBefore);

if (!APPLY) {
  console.log('\nDry run only. Re-run with --apply --backup gs://… to delete.');
  process.exit(0);
}

const { bName, folder } = await assertBackup();
const drive = driveClient();

// 1. Record the Drive docs next to the backup, so trashed docs can be found and restored.
await admin
  .storage()
  .bucket(bName)
  .file(`${folder}/drive-docs.json`)
  .save(JSON.stringify(docs, null, 2), { contentType: 'application/json' });
console.log(`wrote ${BACKUP}/drive-docs.json`);

// 2. Drive docs → trash.
for (const d of docs) {
  try {
    await drive.files.update({ fileId: d.googleDocId, requestBody: { trashed: true } });
    console.log(`trashed doc ${d.googleDocId} (${d.serial ?? d.tenderId})`);
  } catch (err) {
    const code = err?.code ?? err?.response?.status;
    if (code === 404) console.log(`doc ${d.googleDocId} already gone`);
    else throw err;
  }
}

// 3. Case collections, with all subcollections.
for (const c of CASE_COLLECTIONS) {
  await db.recursiveDelete(db.collection(c));
  console.log(`deleted ${c}/**`);
}

// 4. Case audit entries.
for (;;) {
  const snap = await db.collection('auditLog').where('entityType', 'in', CASE_AUDIT_TYPES).limit(400).get();
  if (snap.empty) break;
  const batch = db.batch();
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}
console.log('deleted case auditLog entries');

// 5. Serial counters → numbering restarts at 1.
for (const d of (await db.collection('counters').get()).docs) {
  if (d.id.startsWith('bidSerial-')) await d.ref.delete();
}
console.log('deleted bidSerial-* counters');

// 6. Case files, and the long request texts kept outside Firestore (lib/longText.ts).
for (const prefix of STORAGE_PREFIXES) await bucket.deleteFiles({ prefix, force: true });
console.log(`deleted storage ${STORAGE_PREFIXES.join(', ')}`);

// ---- verify ----
console.log('\nAfter — deleted categories (all must be 0):');
const after = await inventory();
table(after);
const keptAfter = await kept();
console.log('After — kept:');
table(keptAfter);
const leftovers = Object.entries(after).filter(([k, n]) => n !== 0 && k !== 'auditLog (kept entries)');
const changed = Object.keys(keptBefore).filter((k) => keptBefore[k] !== keptAfter[k]);
if (leftovers.length || changed.length) {
  console.error('CHECK FAILED', { leftovers, changed });
  process.exit(1);
}
console.log('\nDone: all cases removed; users, suppliers, templates, settings and auth users unchanged.');
