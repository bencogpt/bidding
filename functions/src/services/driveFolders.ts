// Where case documents live in Drive: OBS / <yyyy> / <mm> / <dd>, by the case's creation date (Israel
// time), so a case's document and all its later copies stay together. The app creates and owns the whole
// tree — its token has only the drive.file permission, which covers exactly the files the app created —
// so the folders are tracked by id (the user may move or rename OBS) and recreated if trashed.
import type { drive_v3 } from 'googleapis';
import { db } from '../lib/admin.js';
import { israelDateParts } from './bidNumber.js';

export const ROOT_FOLDER_NAME = 'OBS';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SETTINGS = () => db.collection('settings').doc('drive');

/** The case's folder path under OBS, e.g. ['2026', '12', '21']. */
export function caseFolderPath(createdAt: number): string[] {
  const { yyyy, mm, dd } = israelDateParts(createdAt);
  return [yyyy, mm, dd];
}

async function usable(drive: drive_v3.Drive, id: string | undefined): Promise<boolean> {
  if (!id) return false;
  try {
    const f = await drive.files.get({ fileId: id, fields: 'id,trashed' });
    return !f.data.trashed;
  } catch {
    return false; // deleted, or no longer reachable
  }
}

const escapeQ = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

async function childFolders(drive: drive_v3.Drive, parent: string, name: string): Promise<drive_v3.Schema$File[]> {
  const res = await drive.files.list({
    q: `'${escapeQ(parent)}' in parents and name = '${escapeQ(name)}' and mimeType = '${FOLDER_MIME}' and trashed = false`,
    fields: 'files(id,createdTime)',
    orderBy: 'createdTime',
    pageSize: 10,
  });
  return res.data.files ?? [];
}

/**
 * The folder `name` under `parent`, created if missing. Two requests creating the same folder at once
 * both re-list afterwards and keep the oldest, trashing the extra one, so no document lands in a duplicate.
 */
async function ensureChild(drive: drive_v3.Drive, parent: string, name: string): Promise<string> {
  const found = await childFolders(drive, parent, name);
  if (found.length) return found[0].id!;
  await drive.files.create({ requestBody: { name, mimeType: FOLDER_MIME, parents: [parent] }, fields: 'id' });
  const after = await childFolders(drive, parent, name);
  for (const extra of after.slice(1)) {
    await drive.files.update({ fileId: extra.id!, requestBody: { trashed: true } }).catch(() => undefined);
  }
  return after[0].id!;
}

/** The OBS root folder, created in My Drive on first use (or again if the stored one was trashed). */
async function rootFolderId(drive: drive_v3.Drive): Promise<string> {
  const stored = (await SETTINGS().get()).get('rootFolderId') as string | undefined;
  if (await usable(drive, stored)) return stored!;
  const created = await drive.files.create({
    requestBody: { name: ROOT_FOLDER_NAME, mimeType: FOLDER_MIME },
    fields: 'id',
  });
  const id = created.data.id!;
  await SETTINGS().set({ rootFolderId: id, folders: {} }, { merge: false });
  return id;
}

/** The OBS/<yyyy>/<mm>/<dd> folder for a case created at `createdAt`, created as needed (ids cached). */
export async function caseFolderId(drive: drive_v3.Drive, createdAt: number): Promise<string> {
  const path = caseFolderPath(createdAt);
  const key = path.join('/');
  const root = await rootFolderId(drive);
  const cached = ((await SETTINGS().get()).get('folders') as Record<string, string> | undefined)?.[key];
  if (await usable(drive, cached)) return cached!;
  let parent = root;
  for (const name of path) parent = await ensureChild(drive, parent, name);
  await SETTINGS().set({ folders: { [key]: parent } }, { merge: true });
  return parent;
}

/** Best effort: the case's folder, or undefined (the document then stays in My Drive's root). */
export async function caseFolderOrRoot(drive: drive_v3.Drive, createdAt: number): Promise<string | undefined> {
  try {
    return await caseFolderId(drive, createdAt);
  } catch (e) {
    console.warn('caseFolderId failed; the document stays in My Drive root:', (e as Error).message);
    return undefined;
  }
}

/** Move a file into `folderId` (removing its other parents). */
export async function moveIntoFolder(drive: drive_v3.Drive, fileId: string, folderId: string): Promise<void> {
  const f = await drive.files.get({ fileId, fields: 'parents' });
  const remove = (f.data.parents ?? []).filter((p) => p !== folderId).join(',');
  if ((f.data.parents ?? []).includes(folderId) && !remove) return;
  await drive.files.update({ fileId, addParents: folderId, ...(remove ? { removeParents: remove } : {}), fields: 'id' });
}
