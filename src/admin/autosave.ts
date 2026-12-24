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
  /** GitHub changed the body too, and the author hasn't confirmed replacing it. */
  bodyConflict?: boolean;
  /**
   * The save this session sent last, if it never learned the result (the
   * reply was lost, or the page was closed first): the file it wrote and
   * that file's blob SHA. If GitHub holds that blob, the save landed.
   */
  sent?: { path: string; sha: string };
}

export interface StoredAutosave extends Autosave {
  key: string;
}

/**
 * Where one editing session keeps its autosave. Every session has its own
 * record, so neither a second tab nor an edit made after "나중에" can
 * overwrite text another session left behind. Records without an id were
 * written by older versions.
 */
export function autosaveKey(path: string | null, id: string) {
  return `${AUTOSAVE_PREFIX}${path ?? "new"}#${id}`;
}

/** Every readable autosave, newest first, with the post (or "new") and the session it belongs to. */
function records(): { post: string; id: string; saved: StoredAutosave }[] {
  const found: ReturnType<typeof records> = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) ?? "";
      if (!key.startsWith(AUTOSAVE_PREFIX)) continue;
      const [, post = "", id = "old"] = /^(.*?)(?:#([\w-]+))?$/.exec(key.slice(AUTOSAVE_PREFIX.length)) ?? [];
      try {
        const record = JSON.parse(localStorage.getItem(key) ?? "null") as Autosave | null;
        if (typeof record?.text === "string") found.push({ post, id, saved: { ...record, key } });
      } catch {
        /* unreadable: nothing to offer */
      }
    }
  } catch {
    /* storage is blocked */
  }
  return found.sort((a, b) => b.saved.at - a.saved.at);
}

/** Every autosave of a post (null: of new posts), newest first. */
export function readAutosaves(path: string | null): StoredAutosave[] {
  return records()
    .filter(({ post }) => post === (path ?? "new"))
    .map(({ saved }) => saved);
}

/** False when the browser refused (full or blocked); the previous record is then still there. */
export function storeAutosave(key: string, record: Autosave): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

export function removeAutosave(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/** Move a record to another key. Removed first, so a full storage has room; put back if that still fails. */
export function moveAutosave({ key: from, ...record }: StoredAutosave, to: string, changes: Partial<Autosave> = {}) {
  removeAutosave(from);
  if (!storeAutosave(to, { ...record, ...changes })) storeAutosave(from, record);
}

/** After a draft's address changed, its remaining autosaves follow it. */
export function renameAutosaves(from: { path: string; slug: string }, to: { path: string; slug: string }) {
  for (const { post, id, saved } of records()) {
    // A record that hadn't changed the address must not change it back.
    if (post === from.path) moveAutosave(saved, autosaveKey(to.path, id), saved.slug === from.slug ? { slug: to.slug } : {});
  }
}

/**
 * Records whose last save landed although its session never heard so go on
 * from the file GitHub holds: kept under that file's path with it as their
 * base, or dropped when they hold nothing else. Left as they were, the
 * record of a new post or of a renamed draft would be offered as a new
 * post, at an address its own save has already taken.
 */
export function settleAutosaves(files: readonly { path: string; sha: string; text: string }[]) {
  for (const { id, saved } of records()) {
    const { sent, ...record } = saved;
    const file = sent && files.find((f) => f.path === sent.path && f.sha === sent.sha);
    if (!file) continue;
    if (record.text === file.text) removeAutosave(saved.key);
    else moveAutosave(record, autosaveKey(file.path, id), { baseSha: file.sha, baseText: file.text });
  }
}

/**
 * Autosaves of posts no longer on GitHub (deleted or renamed from another
 * tab or device) can't be reached through the list, so they are offered as
 * new posts instead.
 */
export function releaseAutosaves(paths: readonly string[]) {
  for (const { post, id, saved } of records()) {
    if (post !== "new" && !paths.includes(post)) {
      // Records of older versions all share one id.
      moveAutosave(saved, autosaveKey(null, id === "old" ? crypto.randomUUID() : id));
    }
  }
}

/**
 * What the editor shows for a restored autosave: the autosave as written,
 * or merged with GitHub's file if that changed since. `remoteBody` is set
 * when saving would replace a body the author hasn't agreed to replace,
 * including one an earlier restore already reported.
 */
export function restoreAutosave(saved: Autosave, remote: { sha: string; text: string } | null) {
  const { data, body } = parsePost(saved.text);
  if (!remote) return { data, body, merged: false, remoteBody: null };
  const changed = Boolean(saved.baseSha) && saved.baseText !== undefined && saved.baseSha !== remote.sha;
  const result = changed
    ? mergeAutosave(saved.baseText ?? "", saved.text, remote.text)
    : { data, body, bodyConflict: false, remoteBody: parsePost(remote.text).body };
  const conflict = result.bodyConflict || (saved.bodyConflict === true && result.body.trim() !== result.remoteBody.trim());
  return { data: result.data, body: result.body, merged: changed, remoteBody: conflict ? result.remoteBody : null };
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
