// Long request texts (up to 200 pages ≈ 1.2 MB of Hebrew) don't fit a Firestore document (1 MiB).
// Up to BRIEF_INLINE_MAX the text stays on the document as today; beyond it the document keeps an excerpt
// and the full text lives in Storage. Repositories pack on write and unpack on read, so callers always see
// the whole text in `brief`.
import { createHash } from 'node:crypto';
import { BRIEF_EXCERPT_MAX, BRIEF_INLINE_MAX } from '@obms/shared';
import { storage } from './admin.js';

export interface PackedBrief {
  brief: string; // the whole text, or its excerpt when briefPath is set
  briefLength?: number;
  briefPath?: string;
  briefSha256?: string;
}

export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** The fields to store for `text`; a long text is written to `path` in Storage first. */
export async function packBrief(text: string, path: string): Promise<PackedBrief> {
  if (text.length <= BRIEF_INLINE_MAX) return { brief: text };
  await storage.bucket().file(path).save(text, { contentType: 'text/plain; charset=utf-8', resumable: false });
  return { brief: text.slice(0, BRIEF_EXCERPT_MAX), briefLength: text.length, briefPath: path, briefSha256: sha256(text) };
}

/** The document with its whole text in `brief` (downloaded from Storage when it was packed). */
export async function unpackBrief<T extends { brief?: string | null; briefPath?: string }>(doc: T): Promise<T> {
  if (!doc.briefPath) return doc;
  const [buf] = await storage.bucket().file(doc.briefPath).download();
  return { ...doc, brief: buf.toString('utf8') };
}

/** Remove a packed text (a request number that lost the race to another request). */
export async function dropPackedBrief(packed: PackedBrief): Promise<void> {
  if (packed.briefPath) await storage.bucket().file(packed.briefPath).delete({ ignoreNotFound: true });
}
