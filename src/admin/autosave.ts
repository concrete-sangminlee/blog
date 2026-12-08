import { parsePost, type FrontmatterData } from "../lib/frontmatter.ts";

/**
 * Local autosaves of the editor, and how a restored one is combined with
 * what GitHub holds now. Framework-free so it is unit-tested in Node.
 */

const AUTOSAVE_PREFIX = "blog-admin:autosave:";

export interface Autosave {
  text: string;
  at: number;
  /** Blob SHA and text the edit started from (absent for a new post). */
  baseSha?: string | null;
  baseText?: string;
  slug?: string;
  slugTouched?: boolean;
}

export function autosaveKey(path: string | null) {
  return AUTOSAVE_PREFIX + (path ?? "new");
}

export function readAutosave(path: string | null): Autosave | null {
  try {
    const raw = localStorage.getItem(autosaveKey(path));
    return raw ? (JSON.parse(raw) as Autosave) : null;
  } catch {
    return null;
  }
}

export function storeAutosave(path: string | null, record: Autosave) {
  try {
    localStorage.setItem(autosaveKey(path), JSON.stringify(record));
  } catch {
    /* quota or privacy mode: autosave is best effort */
  }
}

export function clearAutosave(path: string | null) {
  try {
    localStorage.removeItem(autosaveKey(path));
  } catch {
    /* ignore */
  }
}

/**
 * Combine an autosave made on top of `base` with the file as it is now on
 * GitHub (`remote`), when GitHub changed in between: for each frontmatter
 * key and for the body, the local value wins only where the author
 * actually changed it. If both sides changed the body, the local body is
 * kept and `bodyConflict` reports it.
 */
export function mergeAutosave(base: string, local: string, remote: string) {
  const b = parsePost(base);
  const l = parsePost(local);
  const r = parsePost(remote);
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  const data: FrontmatterData = { ...r.data };
  for (const key of new Set([...Object.keys(l.data), ...Object.keys(b.data)])) {
    if (!same(l.data[key], b.data[key])) {
      if (l.data[key] === undefined) delete data[key];
      else data[key] = l.data[key];
    }
  }
  const bodyChangedHere = l.body !== b.body;
  const bodyChangedThere = r.body !== b.body;
  return {
    data,
    body: bodyChangedHere ? l.body : r.body,
    bodyConflict: bodyChangedHere && bodyChangedThere && l.body !== r.body,
    remoteBody: r.body,
  };
}
