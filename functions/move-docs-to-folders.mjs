// One-off: move existing case Google Docs into the OBS/<yyyy>/<mm>/<dd> tree (by case creation date).
// New cases are placed there on creation (services/driveFolders.ts); this catches up the ones made before.
// Uses the compiled folder logic (npm run build first) and the Docs account's OAuth token.
//
// Dry run (lists what would move, creates nothing):
//   GOOGLE_APPLICATION_CREDENTIALS=<admin key> GOOGLE_OAUTH_CLIENT_ID=… GOOGLE_OAUTH_CLIENT_SECRET=… \
//   GOOGLE_OAUTH_REFRESH_TOKEN=… node functions/move-docs-to-folders.mjs
// Apply:  … node functions/move-docs-to-folders.mjs --apply
import { google } from 'googleapis';
import { db } from './lib/lib/admin.js';
import { caseFolderId, caseFolderPath, moveIntoFolder } from './lib/services/driveFolders.js';

const APPLY = process.argv.includes('--apply');
const { GOOGLE_OAUTH_CLIENT_ID: id, GOOGLE_OAUTH_CLIENT_SECRET: secret, GOOGLE_OAUTH_REFRESH_TOKEN: token } = process.env;
if (!id || !secret || !token) throw new Error('Set GOOGLE_OAUTH_CLIENT_ID / _SECRET / _REFRESH_TOKEN (the Docs account).');
const oauth = new google.auth.OAuth2(id, secret);
oauth.setCredentials({ refresh_token: token });
const drive = google.drive({ version: 'v3', auth: oauth });

console.log(APPLY ? 'APPLY' : 'DRY RUN (nothing is created or moved)');
let moved = 0;
let skipped = 0;
for (const t of (await db.collection('tenders').get()).docs) {
  const { googleDocId, createdAt, serial, title } = t.data();
  if (!googleDocId) {
    skipped++;
    continue;
  }
  const path = `OBS/${caseFolderPath(createdAt ?? Date.now()).join('/')}`;
  console.log(`${APPLY ? 'moving' : 'would move'} ${serial ?? t.id} "${title ?? ''}" → ${path}`);
  if (APPLY) {
    const folder = await caseFolderId(drive, createdAt ?? Date.now());
    await moveIntoFolder(drive, googleDocId, folder);
  }
  moved++;
}
console.log(`\n${moved} document(s) ${APPLY ? 'moved' : 'to move'}, ${skipped} case(s) without a Google Doc.`);
