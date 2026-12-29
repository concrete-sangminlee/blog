import { REPO } from "@/data/site.config";
import { FrontmatterError, parsePost, serializePost, type FrontmatterData } from "@/lib/frontmatter";
import {
  auditPost,
  hasErrors,
  POST_LIMITS,
  postIdFromPath,
  RESERVED_POST_IDS,
  slugAdvice,
  slugify,
  toOffsetIsoString,
  type Finding,
} from "@/lib/post-rules";
import { checkSiteLinks, type SiteLink } from "@/lib/links";
import type { ContentReport } from "@/lib/content-check";
import { getReadingMinutes } from "@/lib/reading-time";
import { bytesToBase64 } from "@/lib/encoding";
import { GitHubClient, GitHubError, gitBlobSha, type ExpectedFile, type FileAddition, type RemoteFile } from "./github";
import { formatBytes, ImageRejected, prepareImage, type PreparedImage } from "./images";
import {
  autosaveKey,
  moveAutosave,
  readAutosaves,
  releaseAutosaves,
  removeAutosave,
  renameAutosaves,
  restoreAutosave,
  settleAutosaves,
  storeAutosave,
  type StoredAutosave,
} from "./autosave";
import { brokenIncoming, describeIncoming, linkTargets, type IncomingLink, type Inspect } from "./crosslinks";
import { afterFailedPoll } from "./deploy-watch";
import { bodyLine } from "./lines";
import { framePageLinks, mathExtensions, numberedTables, PREVIEW_STYLE, previewSource, strikethrough } from "./preview";
import { numberedTargets } from "@/lib/anchors";
import katexStylesheet from "katex/dist/katex.min.css?url";

/*
 * Refuse to run where another page controls this window. The token is
 * typed here, and every page on this github.io origin (post pages run
 * Disqus's third-party script) is same-origin with the admin:
 * - framed: clickjacking (GitHub Pages can't send frame-ancestors);
 * - opened with window.open(): the opener keeps a handle and could read
 *   the token field or hook fetch;
 * - navigated here by a script on another same-origin page (a referrer
 *   from this origin that isn't the admin itself).
 * A bookmark, the address bar or a link from another site all pass. This
 * raises the bar; it can't fully isolate a same-origin page (GitHub Pages
 * can't send Cross-Origin-Opener-Policy), which is why post bodies may
 * not carry scripts either (src/lib/content-check.ts).
 */
function controlledByAnotherPage(): boolean {
  if (window.top !== window.self || window.opener !== null) return true;
  if (!document.referrer) return false;
  try {
    const from = new URL(document.referrer);
    return from.origin === location.origin && !from.pathname.startsWith(location.pathname);
  } catch {
    return true;
  }
}
if (controlledByAnotherPage()) {
  document.body.textContent = "보안을 위해 다른 페이지가 연 창에서는 관리 페이지를 쓸 수 없습니다. 주소창에 직접 입력하거나 북마크로 열어 주세요.";
  throw new Error("admin must be opened directly");
}

const TOKEN_KEY = "blog-admin:token";
const SITE_BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

/* ── DOM ─────────────────────────────────────────────────────────────── */

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} is missing`);
  return el as T;
}

const views = {
  login: $("view-login"),
  list: $("view-list"),
  editor: $("view-editor"),
};

const ui = {
  loginForm: $<HTMLFormElement>("login-form"),
  tokenInput: $<HTMLInputElement>("token-input"),
  loginStatus: $("login-status"),
  whoami: $("whoami"),
  logoutBtn: $<HTMLButtonElement>("logout-btn"),
  newBtn: $<HTMLButtonElement>("new-btn"),
  refreshBtn: $<HTMLButtonElement>("refresh-btn"),
  filterInput: $<HTMLInputElement>("filter-input"),
  filterChips: $("filter-chips"),
  tagOptions: $<HTMLDataListElement>("tag-options"),
  shortcutHint: $("shortcut-hint"),
  listStatus: $("list-status"),
  postList: $<HTMLUListElement>("post-list"),
  editorHeading: $("editor-heading"),
  backBtn: $<HTMLButtonElement>("back-btn"),
  form: $<HTMLFormElement>("editor-form"),
  title: $<HTMLInputElement>("ed-title"),
  slugField: $("slug-field"),
  slug: $<HTMLInputElement>("ed-slug"),
  desc: $<HTMLTextAreaElement>("ed-desc"),
  tags: $<HTMLInputElement>("ed-tags"),
  pubDate: $<HTMLInputElement>("ed-pubdate"),
  draft: $<HTMLInputElement>("ed-draft"),
  verified: $<HTMLInputElement>("ed-verified"),
  featured: $<HTMLInputElement>("ed-featured"),
  math: $<HTMLInputElement>("ed-math"),
  touchUpdated: $<HTMLInputElement>("ed-touch-updated"),
  touchUpdatedWrap: $("touch-updated-wrap"),
  publishNow: $<HTMLInputElement>("ed-publish-now"),
  publishNowWrap: $("publish-now-wrap"),
  slugHint: $("slug-hint"),
  draftBanner: $("draft-banner"),
  choiceDialog: $<HTMLDialogElement>("choice-dialog"),
  choiceMessage: $("choice-message"),
  imageGroup: $<HTMLDetailsElement>("image-group"),
  imageUrl: $<HTMLInputElement>("ed-image-url"),
  imageAlt: $<HTMLInputElement>("ed-image-alt"),
  body: $<HTMLTextAreaElement>("ed-body"),
  bodyStats: $("body-stats"),
  imageBtn: $<HTMLButtonElement>("image-btn"),
  imageInput: $<HTMLInputElement>("image-input"),
  pendingImages: $("pending-images"),
  auditSummary: $("audit-summary"),
  publishChecklist: $("publish-checklist"),
  refMenu: $("ref-menu"),
  refList: $("ref-list"),
  refEmpty: $("ref-empty"),
  auditList: $<HTMLUListElement>("audit-list"),
  editorStatus: $("editor-status"),
  deployStatus: $("deploy-status"),
  deleteBtn: $<HTMLButtonElement>("delete-btn"),
  previewBtn: $<HTMLButtonElement>("preview-btn"),
  saveBtn: $<HTMLButtonElement>("save-btn"),
  previewDialog: $<HTMLDialogElement>("preview-dialog"),
  previewFrame: $<HTMLIFrameElement>("preview-frame"),
  previewClose: $<HTMLButtonElement>("preview-close"),
};

type Tone = "info" | "error" | "success";
function setStatus(el: HTMLElement, message: string, tone: Tone = "info") {
  el.textContent = message;
  el.dataset["tone"] = tone;
}

type View = keyof typeof views;
let currentView: View = "login";
/** True while handling Back/Forward, so show() doesn't add another entry. */
let fromHistory = false;

function show(view: View) {
  for (const [name, el] of Object.entries(views)) el.hidden = name !== view;
  document.title = { login: "로그인", list: "글 목록", editor: "글 편집" }[view] + " · 블로그 관리";
  // Each view is a history entry, so a phone's Back goes editor -> list
  // instead of leaving the admin (and dropping the in-memory token).
  if (view !== currentView && !fromHistory) {
    if (view === "login") history.replaceState({ view }, "");
    else history.pushState({ view }, "");
  }
  currentView = view;
  window.scrollTo(0, 0);
}

window.addEventListener("popstate", (event) => {
  const target = (event.state as { view?: View } | null)?.view ?? "login";
  fromHistory = true;
  try {
    if (currentView === "editor" && target !== "editor") {
      // Back first closes what is open over the editor; left open, the
      // dialog would cover the list. (Closing the restore prompt keeps the
      // autosave, like Esc.)
      const covered = ui.previewDialog.open || ui.choiceDialog.open;
      ui.previewDialog.close();
      ui.choiceDialog.close();
      if (covered || !confirmDiscard()) {
        // Stay: put the editor entry back.
        history.pushState({ view: "editor" }, "");
        return;
      }
      openTicket++;
      editor = null;
      void openList();
    } else if (target === "editor" && editor && client) {
      show("editor");
    } else if (client) {
      // The list is shown here now, whatever this entry was (the editor of a
      // deleted post, …), and a post still loading must not open over it.
      history.replaceState({ view: "list" }, "");
      openTicket++;
      void openList();
    }
  } finally {
    fromHistory = false;
  }
});

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { dataset?: Record<string, string> } = {},
  ...children: (Node | string | null | false)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { dataset, ...rest } = props;
  Object.assign(node, rest);
  if (dataset) Object.assign(node.dataset, dataset);
  for (const child of children) if (child) node.append(child);
  return node;
}

/* ── Session ─────────────────────────────────────────────────────────── */

/*
 * The token lives in memory only. Web Storage is shared by the whole
 * concrete-sangminlee.github.io origin: every post page (which runs
 * Disqus's third-party script) and every other Pages project of the
 * account could read it there. Browsers' password managers can still
 * remember it (the field is a current-password field), and they only fill
 * it into this page.
 */

/** Remove tokens that older versions of the admin kept in Web Storage. */
function purgeStoredTokens() {
  try {
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

let client: GitHubClient | null = null;

async function signIn(token: string): Promise<boolean> {
  const candidate = new GitHubClient(token, REPO);
  try {
    const me = await candidate.whoAmI();
    if (!me.canWrite) {
      setStatus(ui.loginStatus, `${me.login} 계정은 ${REPO.owner}/${REPO.name}에 쓰기 권한이 없습니다.`, "error");
      return false;
    }
    client = candidate;
    ui.whoami.textContent = `${me.login} · ${REPO.owner}/${REPO.name}@${REPO.branch}`;
    return true;
  } catch (error) {
    setStatus(ui.loginStatus, errorMessage(error), "error");
    return false;
  }
}

function signOut() {
  if (!confirmDiscard()) return;
  openTicket++;
  editor = null;
  client = null;
  posts = [];
  ui.tokenInput.value = "";
  setStatus(ui.loginStatus, "");
  show("login");
}

ui.loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const token = ui.tokenInput.value.trim();
  if (!token) {
    ui.tokenInput.focus();
    setStatus(ui.loginStatus, "토큰을 입력하세요.", "error");
    return;
  }
  setStatus(ui.loginStatus, "확인 중…");
  if (await signIn(token)) {
    ui.tokenInput.value = "";
    // A token that expired mid-edit sent the author here; take them back
    // to the same editor (text and images not yet uploaded are intact).
    if (editor) {
      show("editor");
      setStatus(ui.editorStatus, "다시 로그인했습니다. 저장을 다시 눌러 주세요.");
      refreshEditor();
    } else {
      await openList();
    }
  }
});

ui.logoutBtn.addEventListener("click", signOut);

/* ── Post list ───────────────────────────────────────────────────────── */

interface PostSummary {
  file: RemoteFile;
  /** Its address: /blog/<id>/. */
  id: string;
  title: string;
  pubDate: string;
  tags: string[];
  draft: boolean;
  findings: Finding[];
}

let posts: PostSummary[] = [];

function summarize(file: RemoteFile): PostSummary {
  let data: FrontmatterData = {};
  try {
    data = parsePost(file.text).data;
  } catch {
    /* audit reports the parse error */
  }
  return {
    file,
    id: postIdFromPath(file.name, data["slug"]),
    title: typeof data["title"] === "string" ? data["title"] : file.name,
    pubDate: typeof data["pubDate"] === "string" ? data["pubDate"] : "",
    tags: Array.isArray(data["tags"]) ? data["tags"].map(String) : [],
    draft: data["draft"] === true,
    findings: auditPost(file.text, { base: SITE_BASE }),
  };
}

function setPosts(files: readonly RemoteFile[]) {
  posts = files
    .filter((file) => /\.mdx?$/.test(file.name) && !file.name.startsWith("_"))
    .map(summarize)
    .sort((a, b) => b.pubDate.localeCompare(a.pubDate));
}

async function openList() {
  if (!client) return show("login");
  show("list");
  setStatus(ui.listStatus, "불러오는 중…");
  ui.postList.replaceChildren();
  try {
    const files = await client.listFiles(REPO.contentDir);
    setPosts(files);
    setStatus(ui.listStatus, posts.length ? `${posts.length}개의 글` : "");
    settleAutosaves(files);
    releaseAutosaves(files.map((file) => file.path));
    renderDraftBanner();
    renderTagOptions();
    renderList();
  } catch (error) {
    handleError(error, ui.listStatus);
  }
}

let listFilter: "all" | "draft" | "live" | "error" = "all";

function renderList() {
  const query = ui.filterInput.value.trim().toLowerCase();
  const visible = posts.filter((post) => {
    if (listFilter === "draft" && !post.draft) return false;
    if (listFilter === "live" && post.draft) return false;
    if (listFilter === "error" && !hasErrors(post.findings)) return false;
    return (
      !query ||
      post.title.toLowerCase().includes(query) ||
      post.tags.some((tag) => tag.toLowerCase().includes(query)) ||
      post.file.name.toLowerCase().includes(query) ||
      post.pubDate.includes(query)
    );
  });
  if (posts.length > 0) {
    setStatus(ui.listStatus, visible.length === posts.length ? `${posts.length}개의 글` : `${posts.length}개 중 ${visible.length}개`);
  }
  // Counts on the chips: how many drafts, published posts and posts with errors.
  const counts = {
    all: posts.length,
    draft: posts.filter((p) => p.draft).length,
    live: posts.filter((p) => !p.draft).length,
    error: posts.filter((p) => hasErrors(p.findings)).length,
  };
  for (const chip of ui.filterChips.querySelectorAll<HTMLButtonElement>(".chip")) {
    const key = chip.dataset["filter"] as keyof typeof counts;
    chip.textContent = `${{ all: "전체", draft: "초안", live: "발행", error: "오류" }[key]} ${counts[key]}`;
    chip.setAttribute("aria-pressed", String(key === listFilter));
  }
  if (visible.length === 0) {
    ui.postList.replaceChildren(el("li", { className: "empty" }, posts.length ? "찾는 글이 없습니다." : "아직 글이 없습니다."));
    return;
  }
  ui.postList.replaceChildren(
    ...visible.map((post) => {
      const errors = post.findings.filter((f) => f.severity === "error").length;
      const warnings = post.findings.length - errors;
      return el(
        "li",
        { className: "post-row" },
        el(
          "button",
          { type: "button", className: "post-open", dataset: { path: post.file.path } },
          el("div", { className: "post-name" }, post.title),
          el(
            "div",
            { className: "post-meta" },
            post.draft
              ? el("span", { className: "badge badge-draft" }, "초안")
              : el("span", { className: "badge badge-live" }, "발행"),
            errors > 0 && el("span", { className: "badge badge-error" }, `오류 ${errors}`),
            readAutosaves(post.file.path).length > 0 && el("span", { className: "badge badge-warn" }, "자동 저장본"),
            warnings > 0 && el("span", { className: "badge badge-warn" }, `확인 ${warnings}`),
            post.pubDate && el("time", { dateTime: post.pubDate }, post.pubDate.slice(0, 16).replace("T", " ")),
            el("span", {}, post.file.name),
          ),
        ),
      );
    }),
  );
}

/** Existing tags as suggestions (most used first), so a tag isn't spelled two ways. */
function renderTagOptions() {
  const counts = new Map<string, number>();
  for (const post of posts) for (const tag of post.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  ui.tagOptions.replaceChildren(
    ...[...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ko"))
      .map(([tag, n]) => el("option", { value: tag, label: `${tag} (${n})` })),
  );
}

function autosavedTitle(saved: StoredAutosave): string {
  try {
    const value = parsePost(saved.text).data["title"];
    if (typeof value === "string" && value) return value;
  } catch {
    /* shown without a title */
  }
  return "(제목 없음)";
}

/** An unsaved new post survives a reload in the autosave: offer it. */
function renderDraftBanner() {
  const [saved, ...older] = readAutosaves(null);
  if (!saved) {
    ui.draftBanner.hidden = true;
    ui.draftBanner.replaceChildren();
    return;
  }
  const when = new Date(saved.at).toLocaleString("ko-KR");
  const resume = el("button", { type: "button", className: "btn btn-primary btn-sm" }, "이어 쓰기");
  resume.addEventListener("click", () => void openEditor(null));
  ui.draftBanner.replaceChildren(el("span", {}, `저장하지 않은 새 글: ${autosavedTitle(saved)} · ${when}${older.length ? ` · 외 ${older.length}개` : ""}`), resume);
  ui.draftBanner.hidden = false;
}

ui.postList.addEventListener("click", (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>(".post-open");
  const path = button?.dataset["path"];
  if (path) void openEditor(path);
});
ui.filterInput.addEventListener("input", renderList);
ui.filterChips.addEventListener("click", (event) => {
  const chip = (event.target as Element).closest<HTMLButtonElement>(".chip");
  if (!chip) return;
  listFilter = (chip.dataset["filter"] as typeof listFilter) ?? "all";
  renderList();
});
ui.refreshBtn.addEventListener("click", () => void openList());
ui.newBtn.addEventListener("click", () => void openEditor(null));

/* ── Editor ──────────────────────────────────────────────────────────── */

interface EditorState {
  /** null for a post that doesn't exist on GitHub yet. */
  path: string | null;
  sha: string | null;
  /** The file's text as last loaded or saved (the base of an autosave). */
  baseText: string;
  /** Frontmatter as loaded; unknown keys are written back untouched. */
  original: FrontmatterData;
  /** Serialized post at load time, to detect unsaved changes. */
  baseline: string;
  slugTouched: boolean;
  /**
   * Set when a restored autosave and GitHub both changed the body: the
   * next save must be confirmed, since it replaces the other version.
   */
  remoteBody: string | null;
  /** This session's own autosave record (see autosaveKey). */
  autosaveId: string;
  /** The last save sent, until GitHub's answer to it is known: it may have landed. */
  unconfirmed: Submission | null;
  /** Whether a deletion was sent whose answer was lost. */
  deletionUnconfirmed: boolean;
}

/** What one save sends. */
interface Submission {
  form: FormValues;
  text: string;
  /** Git's blob id of `text`. */
  sha: string;
  target: string;
  images: PreparedImage[];
  /** Other posts' links that this save breaks. */
  incoming: IncomingLink[];
}

let editor: EditorState | null = null;
/** Bumped by every open/close, so a slow load can't replace a newer view. */
let openTicket = 0;

const AUTOSAVE_FAILED = "브라우저 저장 공간이 부족하거나 막혀 있어 자동 저장하지 못했습니다. 저장을 누르거나, 쓴 내용을 다른 곳에 복사해 두세요.";

/**
 * Bring this session's autosave in line with the form: stored while there
 * are unsaved changes, removed once there are none. False if the browser
 * refused to store it.
 */
function autosave(): boolean {
  window.clearTimeout(autosaveTimer);
  if (!editor) return true;
  const key = autosaveKey(editor.path, editor.autosaveId);
  if (!isDirty()) {
    removeAutosave(key);
    return true;
  }
  const { unconfirmed } = editor;
  // Nothing changed since the save that may have landed: keep its very text.
  // Stamped with a new time, it would be offered as an unsaved edit.
  const asSent = unconfirmed !== null && JSON.stringify(readForm()) === JSON.stringify(unconfirmed.form);
  return storeAutosave(key, {
    text: asSent ? unconfirmed.text : composePost().text,
    at: Date.now(),
    baseSha: editor.sha,
    baseText: editor.baseText,
    slug: ui.slug.value.trim(),
    slugTouched: editor.slugTouched,
    bodyConflict: editor.remoteBody !== null,
    ...(unconfirmed ? { sent: { path: unconfirmed.target, sha: unconfirmed.sha } } : {}),
  });
}

// Another tab restored or discarded this session's record while it is still being edited here.
window.addEventListener("storage", (event) => {
  if (event.newValue === null) autosave();
});

function toLocalInput(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function fillForm(data: FrontmatterData, body: string) {
  const str = (key: string) => (typeof data[key] === "string" ? (data[key] as string) : "");
  ui.title.value = str("title");
  ui.desc.value = str("description");
  ui.tags.value = Array.isArray(data["tags"]) ? data["tags"].join(", ") : "";
  ui.pubDate.value = toLocalInput(str("pubDate"));
  ui.pubDate.dataset["original"] = str("pubDate");
  ui.draft.checked = data["draft"] === true;
  ui.verified.checked = data["verified"] === true;
  ui.featured.checked = data["featured"] === true;
  ui.math.checked = data["math"] === true;
  const image = data["image"];
  const imageObj = image && typeof image === "object" && !Array.isArray(image) ? image : null;
  ui.imageUrl.value = imageObj && typeof imageObj["url"] === "string" ? imageObj["url"] : "";
  ui.imageAlt.value = imageObj && typeof imageObj["alt"] === "string" ? imageObj["alt"] : "";
  ui.imageGroup.open = Boolean(ui.imageUrl.value);
  ui.body.value = body.replace(/^\n+/, "");
}

/** Everything the form holds, read at one moment (a save works from this). */
interface FormValues {
  title: string;
  desc: string;
  tags: string;
  pubDate: string;
  pubDateOriginal: string;
  publishNow: boolean;
  draft: boolean;
  verified: boolean;
  featured: boolean;
  math: boolean;
  touchUpdated: boolean;
  imageUrl: string;
  imageAlt: string;
  slug: string;
  body: string;
}

function readForm(): FormValues {
  return {
    title: ui.title.value,
    desc: ui.desc.value,
    tags: ui.tags.value,
    pubDate: ui.pubDate.value,
    pubDateOriginal: ui.pubDate.dataset["original"] ?? "",
    publishNow: ui.publishNow.checked && !ui.publishNowWrap.hidden,
    draft: ui.draft.checked,
    verified: ui.verified.checked,
    featured: ui.featured.checked,
    math: ui.math.checked,
    touchUpdated: ui.touchUpdated.checked && !ui.touchUpdatedWrap.hidden,
    imageUrl: ui.imageUrl.value,
    imageAlt: ui.imageAlt.value,
    slug: ui.slug.value.trim(),
    body: ui.body.value,
  };
}

/**
 * Build the post exactly as it would be committed. With `stamp: false` the
 * save-time stamps (updatedDate, publish time) are left out, which is the
 * form compared against the baseline to detect unsaved changes.
 */
function composeFrom(form: FormValues, original: FrontmatterData, { now = new Date(), stamp = true } = {}): string {
  const tags = form.tags
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);

  // Keep the author's original string (and its offset) unless the instant
  // actually changed. Compare instants, not strings: browsers normalise
  // datetime-local values (e.g. drop ":00" seconds).
  const originalPub = form.pubDateOriginal;
  const picked = form.pubDate ? new Date(form.pubDate) : null;
  const sameInstant =
    originalPub !== "" &&
    picked !== null &&
    Math.floor(new Date(originalPub).valueOf() / 1000) === Math.floor(picked.valueOf() / 1000);
  let pubDate = sameInstant
    ? originalPub
    : picked && !Number.isNaN(picked.valueOf())
      ? toOffsetIsoString(picked)
      : originalPub || toOffsetIsoString(now);
  // Publishing a draft dates it now, not when the draft was started.
  if (stamp && form.publishNow) pubDate = toOffsetIsoString(now);

  const data: FrontmatterData = {
    ...original,
    title: form.title.trim(),
    description: form.desc.trim().replace(/\s*\n\s*/g, " "),
    pubDate,
    tags,
    draft: form.draft,
    verified: form.verified,
    featured: form.featured,
    math: form.math,
  };

  if (stamp && form.touchUpdated) data["updatedDate"] = toOffsetIsoString(now);
  // A post dated now has no earlier revision (the build refuses one).
  else if (stamp && form.publishNow) delete data["updatedDate"];

  const imageUrl = form.imageUrl.trim();
  const imageAlt = form.imageAlt.trim();
  if (imageUrl || imageAlt) data["image"] = { url: imageUrl, alt: imageAlt };
  else delete data["image"];

  return serializePost(data, form.body);
}

function composePost(now = new Date()): { text: string; slug: string } {
  if (!editor) throw new Error("editor is closed");
  const form = readForm();
  return { text: composeFrom(form, editor.original, { now }), slug: form.slug };
}

/** The post id (file name without extension) of a content path. */
function idOf(path: string): string {
  return path.split("/").pop()?.replace(/\.mdx?$/, "") ?? path;
}

/** A draft's address can still change; a published one is permanent. */
function slugEditable(): boolean {
  return editor !== null && (editor.path === null || editor.original["draft"] === true);
}

/** Whether this address differs from the open draft's own (a new post has none yet). */
function changesSlug(slug: string): boolean {
  return Boolean(editor?.path) && slugEditable() && slug !== idOf(editor?.path ?? "");
}

/** Where this save writes: a new post's slug, a renamed draft, or the loaded file. */
function targetFor(slug: string): string {
  if (!editor?.path) return targetPath(slug);
  if (slug && changesSlug(slug)) {
    const ext = editor.path.match(/\.mdx?$/)?.[0] ?? ".mdx";
    return `${REPO.contentDir}/${slug}${ext}`;
  }
  return editor.path;
}

function targetPath(slug: string): string {
  return `${REPO.contentDir}/${slug}.mdx`;
}

function isDirty(): boolean {
  // Not tied to the visible view: after an expired token sends the author
  // to the login view, the open editor's changes still count.
  if (!editor) return false;
  return composeForCompare() !== editor.baseline || changesSlug(ui.slug.value.trim());
}

function composeForCompare(): string {
  if (!editor) return "";
  return composeFrom(readForm(), editor.original, { now: new Date(0), stamp: false });
}

function confirmDiscard(): boolean {
  // Leaving while a save is in flight would let its result land on
  // whichever post is open by then.
  if (saving) {
    setStatus(ui.editorStatus, "저장이 끝날 때까지 기다려 주세요.", "error");
    return false;
  }
  // The last words typed may still be waiting for the autosave's delay.
  const kept = autosave();
  return (
    !isDirty() ||
    confirm(
      kept
        ? "저장하지 않은 변경 사항이 있습니다. 나가시겠습니까?"
        : "저장하지 않은 변경 사항이 있고, 브라우저 저장 공간이 부족하거나 막혀 있어 자동 저장도 하지 못했습니다. 나가면 사라집니다. 나가시겠습니까?",
    )
  );
}

/** Ask with three answers; resolves to the button's value ("" if dismissed). */
function choose(message: string): Promise<"restore" | "later" | "discard" | ""> {
  ui.choiceMessage.textContent = message;
  ui.choiceDialog.returnValue = "";
  ui.choiceDialog.showModal();
  return new Promise((resolve) => {
    ui.choiceDialog.addEventListener(
      "close",
      () => resolve(ui.choiceDialog.returnValue as "restore" | "later" | "discard" | ""),
      { once: true },
    );
  });
}

async function openEditor(path: string | null) {
  if (!client) return show("login");
  if (!confirmDiscard()) return;
  const ticket = ++openTicket;

  let remote: RemoteFile | null = null;
  if (path) {
    setStatus(ui.listStatus, "글을 불러오는 중…");
    ui.postList.setAttribute("aria-busy", "true");
    try {
      remote = await client.getFile(path);
    } catch (error) {
      if (ticket === openTicket) handleError(error, ui.listStatus);
      return;
    } finally {
      ui.postList.removeAttribute("aria-busy");
    }
    // Something else was opened (or the author signed out) meanwhile.
    if (ticket !== openTicket || !client) return;
    if (!remote) {
      setStatus(ui.listStatus, "GitHub에서 파일을 찾을 수 없습니다. 목록을 새로고침하세요.", "error");
      return;
    }
    setStatus(ui.listStatus, "");
  }

  let data: FrontmatterData;
  let body: string;
  if (remote) {
    try {
      ({ data, body } = parsePost(remote.text));
    } catch (error) {
      const reason = error instanceof FrontmatterError ? error.message : String(error);
      setStatus(ui.listStatus, `frontmatter를 읽을 수 없습니다 (${reason}). 저장소에서 직접 고쳐 주세요.`, "error");
      return;
    }
  } else {
    data = {
      title: "",
      description: "",
      pubDate: toOffsetIsoString(),
      tags: [],
      draft: true,
      verified: false,
      featured: false,
      math: false,
    };
    body = "";
  }

  stopDeployWatch();
  editor = {
    path,
    sha: remote?.sha ?? null,
    baseText: remote?.text ?? "",
    original: data,
    baseline: "",
    slugTouched: Boolean(path),
    remoteBody: null,
    autosaveId: crypto.randomUUID(),
    unconfirmed: null,
    deletionUnconfirmed: false,
  };
  pending.clear();
  renderPending();
  fillForm(data, body);
  ui.slug.value = path ? idOf(path) : "";
  ui.deleteBtn.hidden = !path;
  ui.touchUpdatedWrap.hidden = !path;
  ui.touchUpdated.checked = Boolean(path) && data["draft"] !== true;
  ui.publishNow.checked = true;
  ui.editorHeading.textContent = path ? "글 수정" : "새 글";
  setStatus(ui.editorStatus, "");
  updateEditorChrome();
  editor.baseline = composeForCompare();

  const { baseline } = editor;
  const offers = readAutosaves(path).filter((saved) => {
    if (saved.text !== baseline || (saved.slug && changesSlug(saved.slug))) return true;
    removeAutosave(saved.key); // GitHub already has it
    return false;
  });
  for (const [i, saved] of offers.entries()) {
    show("editor");
    const when = new Date(saved.at).toLocaleString("ko-KR");
    const which = offers.length > 1 ? ` ${offers.length}개 중 ${i + 1}번째: “${autosavedTitle(saved)}”.` : "";
    const answer = await choose(`${when}에 자동 저장된 내용이 있습니다.${which} 불러올까요? (나중에: 자동 저장본을 그대로 둡니다)`);
    if (ticket !== openTicket || editor === null) return;
    if (answer === "discard") removeAutosave(saved.key);
    if (answer === "discard" || answer === "later") continue;
    if (answer === "restore") {
      try {
        const restored = restoreAutosave(saved, remote);
        fillForm(restored.data, restored.body);
        editor.remoteBody = restored.remoteBody;
        // No file to take the fields without an input from (series, …).
        if (!remote) editor.original = { ...restored.data, draft: true };
        if (restored.remoteBody !== null) {
          setStatus(
            ui.editorStatus,
            "GitHub의 본문도 그사이 바뀌었습니다. 지금 편집기에는 자동 저장본의 본문이 있고, 저장하면 GitHub의 본문을 덮어씁니다(저장할 때 다시 묻습니다). 바뀐 속성은 합쳤습니다.",
            "error",
          );
        } else if (restored.merged) {
          setStatus(ui.editorStatus, "자동 저장본을 GitHub에서 바뀐 내용과 합쳐 불러왔습니다. 아직 저장되지 않았습니다.");
        } else {
          setStatus(ui.editorStatus, "자동 저장본을 불러왔습니다. 아직 GitHub에는 저장되지 않았습니다.");
        }
        if (saved.slug && slugEditable()) {
          ui.slug.value = saved.slug;
          editor.slugTouched = saved.slugTouched ?? Boolean(path);
        }
        // This session continues that record.
        moveAutosave(saved, autosaveKey(path, editor.autosaveId));
      } catch {
        setStatus(ui.editorStatus, "자동 저장본이 손상되어 불러오지 못했습니다.", "error");
      }
    }
    break;
  }

  show("editor");
  refreshEditor();
  ui.title.focus();
  // Fetch the save-time checker now, while the author writes.
  void import("@/lib/content-check").catch(() => {
    /* reported when saving */
  });
}

/** Which optional controls the current post shows. */
function updateEditorChrome() {
  if (!editor) return;
  const editable = slugEditable();
  ui.slugField.hidden = !editable;
  ui.slug.readOnly = !editable;
  ui.slugHint.textContent = editor.path
    ? "초안인 동안에는 주소를 바꿀 수 있습니다. 바꾸면 저장할 때 파일 이름도 바뀝니다. 발행한 뒤에는 바꿀 수 없습니다."
    : "제목에서 자동으로 만들어집니다. 초안인 동안에는 바꿀 수 있고, 발행한 뒤에는 바꿀 수 없습니다.";
  // Publishing (loaded as a draft or new, now unticked): offer "now" as the date.
  ui.publishNowWrap.hidden = !(editor.original["draft"] === true && !ui.draft.checked);
}

ui.backBtn.addEventListener("click", () => {
  // Leave through the entry the editor was opened from (popstate asks about
  // unsaved changes). Showing the list as a new entry left two dead ones
  // behind for every post opened.
  if ((history.state as { view?: View } | null)?.view === "editor") return history.back();
  if (!confirmDiscard()) return;
  // The autosave is kept on purpose: after a conflict the UI tells the
  // author to reopen the post and compare. It is cleared by a successful
  // save or by choosing "버리기" at the restore prompt.
  openTicket++;
  editor = null;
  void openList();
});

/* Live feedback: counters, slug, audit, autosave. */

function updateCounter(input: HTMLInputElement | HTMLTextAreaElement, min: number, max: number) {
  const counter = document.querySelector<HTMLElement>(`[data-counter-for="${input.id}"]`);
  if (!counter) return;
  const length = input.value.trim().length;
  counter.textContent = `${length} / ${min}–${max}`;
  counter.classList.toggle("over", length > 0 && (length < min || length > max));
}

let autosaveTimer = 0;
/**
 * What the last save's parser and link checks found, with the post's text
 * (as composeForCompare gives it) they are about. Shown with the line
 * rules until that text changes; the line numbers are the file's.
 */
let checked: { session: EditorState; text: string; findings: Finding[] } | null = null;

function refreshEditor() {
  if (!editor) return;
  updateCounter(ui.title, POST_LIMITS.title.min, POST_LIMITS.title.max);
  updateCounter(ui.desc, POST_LIMITS.description.min, POST_LIMITS.description.max);

  if (!editor.path && !editor.slugTouched) ui.slug.value = slugify(ui.title.value);
  updateEditorChrome();
  // Unsaved changes show in the tab title too.
  document.title = `${isDirty() ? "● " : ""}${ui.title.value.trim() || "글 편집"} · 블로그 관리`;

  const body = ui.body.value;
  ui.bodyStats.textContent = `${body.length.toLocaleString("ko-KR")}자 · 약 ${getReadingMinutes(body)}분`;
  renderPending();

  const { text } = composePost();
  if (checked && (checked.session !== editor || checked.text !== composeForCompare())) checked = null;
  const findings = [...auditPost(text, { base: SITE_BASE }), ...slugFindings(), ...(checked?.findings ?? [])];
  renderAudit(findings);
  renderPublishChecklist();

  window.clearTimeout(autosaveTimer);
  autosaveTimer = window.setTimeout(() => {
    if (!autosave()) setStatus(ui.editorStatus, AUTOSAVE_FAILED, "error");
  }, 800);
}

function slugFindings(): Finding[] {
  if (!editor || !slugEditable()) return [];
  const slug = ui.slug.value.trim();
  const own = editor.path ? idOf(editor.path) : null;
  const finding = (message: string): Finding => ({ severity: "error", line: 0, rule: "slug", message });
  if (!slug) return [finding("주소(slug)가 비어 있습니다. 한글·영문·숫자가 필요합니다.")];
  if (slug !== slugify(slug)) return [finding("주소에는 소문자, 숫자, 한글, 하이픈만 쓸 수 있습니다.")];
  if ((RESERVED_POST_IDS as readonly string[]).includes(slug)) {
    return [finding(`/${slug}/ 주소는 사이트가 이미 쓰고 있습니다. 다른 주소를 정해 주세요.`)];
  }
  // Compare post ids, not file paths: an existing foo.md owns /foo/ too.
  if (slug !== own && posts.some((post) => postIdFromPath(post.file.name) === slug)) {
    return [finding("같은 주소의 글이 이미 있습니다.")];
  }
  const advice = slugAdvice(slug);
  return advice ? [{ severity: "warning", line: 0, rule: "slug", message: advice }] : [];
}

/**
 * For a draft, what publishing will require, before the author unticks
 * 초안 and meets a wall of errors: body length, sections, fact check.
 */
function renderPublishChecklist() {
  if (!editor || !ui.draft.checked) {
    ui.publishChecklist.hidden = true;
    return;
  }
  const body = ui.body.value.trim();
  const sections = (ui.body.value.match(/^##\s/gm) ?? []).length;
  const mark = (ok: boolean) => (ok ? "✓" : "○");
  ui.publishChecklist.textContent =
    `발행 준비: ${mark(body.length >= POST_LIMITS.publishedBodyMin)} 본문 ${body.length.toLocaleString("ko-KR")}/${POST_LIMITS.publishedBodyMin}자 · ` +
    `${mark(sections >= POST_LIMITS.publishedSectionsMin)} "## " 절 ${sections}/${POST_LIMITS.publishedSectionsMin}개 · ` +
    `${mark(ui.verified.checked)} 사실 확인`;
  ui.publishChecklist.hidden = false;
}

/** Which form field an audit rule is about, for aria-invalid and focus. */
function fieldFor(finding: Finding): HTMLElement {
  switch (finding.rule) {
    case "slug":
      return ui.slug;
    case "title-length":
      return ui.title;
    case "description-length":
      return ui.desc;
    case "tags":
      return ui.tags;
    case "pub-date":
    case "updated-date":
      return ui.pubDate;
    case "verified":
      return ui.verified;
    case "image":
      return ui.imageUrl;
    case "required-key":
    case "type":
    case "frontmatter":
      return ui.title;
    case "base-path":
      return finding.line === 1 ? ui.imageUrl : ui.body;
    default:
      return ui.body;
  }
}

const auditedFields = () => [ui.slug, ui.title, ui.desc, ui.tags, ui.pubDate, ui.verified, ui.imageUrl, ui.body];

/** Frontmatter rules, shown with their field name instead of a line. */
const FIELD_LABELS: Record<string, string> = {
  slug: "주소",
  "title-length": "제목",
  "description-length": "설명",
  tags: "태그",
  "pub-date": "발행 시각",
  "updated-date": "수정 시각",
  verified: "사실 확인",
  image: "대표 이미지",
  "required-key": "속성",
  type: "속성",
  frontmatter: "속성",
};

/** Select a body line and scroll it into view. */
function jumpToBodyLine(line: number) {
  const lines = ui.body.value.split("\n");
  const index = Math.min(Math.max(line, 1), lines.length) - 1;
  const start = lines.slice(0, index).reduce((n, l) => n + l.length + 1, 0);
  ui.body.focus();
  ui.body.setSelectionRange(start, start + (lines[index]?.length ?? 0));
  const lineHeight = parseFloat(getComputedStyle(ui.body).lineHeight) || 24;
  ui.body.scrollTop = Math.max(0, (index - 3) * lineHeight);
  ui.body.scrollIntoView({ block: "nearest" });
}

/** Take the author to what a finding is about. */
function revealFinding(finding: Finding) {
  const field = fieldFor(finding);
  if (field === ui.imageUrl) ui.imageGroup.open = true;
  if (field === ui.body && finding.line > 0) jumpToBodyLine(bodyLine(finding.line, composePost().text, ui.body.value));
  else field.focus();
}

function renderAudit(findings: Finding[]) {
  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.length - errors;
  // Only the one-line summary is a live region, and it is only rewritten
  // when the counts change: re-announcing the whole list on every
  // keystroke drowned out screen-reader users typing in the editor.
  const summary = findings.length === 0 ? "문제 없음" : `오류 ${errors}개 · 확인 ${warnings}개`;
  if (ui.auditSummary.textContent !== summary) ui.auditSummary.textContent = summary;
  const invalid = new Set(findings.filter((f) => f.severity === "error").map(fieldFor));
  for (const field of auditedFields()) field.setAttribute("aria-invalid", String(invalid.has(field)));
  const text = editor ? composePost().text : "";
  ui.auditList.replaceChildren(
    ...findings.map((f) => {
      const field = fieldFor(f);
      const where =
        field !== ui.body ? (FIELD_LABELS[f.rule] ?? null) : f.line > 0 ? `본문 ${bodyLine(f.line, text, ui.body.value)}행` : null;
      // Each finding is a button that goes to the field or line it is about.
      const button = el("button", { type: "button", className: "finding" }, where ? el("span", { className: "line" }, where) : null, f.message);
      button.addEventListener("click", () => revealFinding(f));
      return el("li", { dataset: { severity: f.severity } }, button);
    }),
  );
}

/** After a refused save, take the author to the first thing to fix. */
function focusFirstInvalid(findings: Finding[]) {
  const first = findings.find((f) => f.severity === "error");
  if (first) revealFinding(first);
}

ui.form.addEventListener("input", (event) => {
  if (event.target === ui.slug && editor) editor.slugTouched = true;
  refreshEditor();
});
ui.form.addEventListener("submit", (event) => event.preventDefault());

/* Images: paste, drop or pick; resized to WebP in the browser and
   committed together with the post on save. */

const pending = new Map<string, PreparedImage>();
/** Images committed from this tab: not on the live site until the deploy finishes. */
const uploaded = new Map<string, PreparedImage>();

function imageFolder(): string {
  if (!editor) return "drafts";
  return idOf(targetFor(ui.slug.value.trim())) || "drafts";
}

/** Site-local image URLs (`/blog/images/...`) a post body points at. */
function referencedImagePaths(text: string): string[] {
  const prefix = `${SITE_BASE}/images/`;
  const found = new Set<string>();
  for (const match of text.matchAll(/\]\(\s*<?([^)\s>]+)|\bsrc=["']([^"']+)["']/g)) {
    const url = (match[1] ?? match[2] ?? "").split(/[?#]/)[0] ?? "";
    if (url.startsWith(prefix)) found.add(decodeURI(url));
  }
  return [...found];
}

function referencedPending(text: string): PreparedImage[] {
  return [...pending.values()].filter((image) => text.includes(image.url));
}

function renderPending() {
  const count = referencedPending(ui.body.value).length;
  ui.pendingImages.textContent = count ? `저장할 때 함께 올릴 이미지 ${count}개` : "";
}

/** Insert text at the caret, keeping the browser's undo history. */
function insertText(textarea: HTMLTextAreaElement, text: string, selectStart?: number, selectEnd?: number) {
  textarea.focus();
  const start = textarea.selectionStart;
  // execCommand keeps Ctrl+Z working in a textarea; setRangeText is the fallback.
  if (!document.execCommand("insertText", false, text)) {
    textarea.setRangeText(text, start, textarea.selectionEnd, "end");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }
  if (selectStart !== undefined) textarea.setSelectionRange(start + selectStart, start + (selectEnd ?? selectStart));
}

async function addImages(files: Iterable<File>) {
  if (!editor) return;
  const session = editor;
  const all = [...files];
  const list = all.filter((file) => file.type.startsWith("image/") || /\.svg$/i.test(file.name));
  // Each image gets its own paragraph after the previous one; the caret
  // ends inside the FIRST image's empty alt text (the audit flags images
  // without alt until it is written). Leaving it inside each alt in turn
  // nested the next image's Markdown inside the previous one.
  let firstAlt: number | null = null;
  for (const file of list) {
    setStatus(ui.editorStatus, `${file.name} 처리 중…`);
    try {
      const image = await prepareImage(file, imageFolder(), SITE_BASE);
      // The post was left meanwhile; the image isn't for the one open now.
      if (editor !== session) return;
      pending.set(image.url, image);
      const start = ui.body.selectionStart;
      const before = ui.body.value.slice(0, start);
      const lead = before === "" || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
      const snippet = `${lead}![](${image.url})\n\n`;
      insertText(ui.body, snippet, snippet.length);
      firstAlt ??= start + lead.length + 2;
      const size =
        image.bytes.byteLength < image.originalBytes
          ? `${formatBytes(image.originalBytes)} → ${formatBytes(image.bytes.byteLength)}`
          : formatBytes(image.bytes.byteLength);
      setStatus(
        ui.editorStatus,
        `${file.name} 추가됨 (${image.width ? `${image.width}×${image.height}, ` : ""}${size}). [ ] 안에 이미지 설명(alt)을 적어 주세요.`,
        "success",
      );
    } catch (error) {
      if (editor !== session) return;
      setStatus(ui.editorStatus, error instanceof ImageRejected ? error.message : `이미지 처리 실패: ${errorMessage(error)}`, "error");
    }
  }
  if (firstAlt !== null) {
    ui.body.focus();
    ui.body.setSelectionRange(firstAlt, firstAlt);
  }
  const others = all.filter((file) => !list.includes(file));
  if (others.length > 0) {
    setStatus(
      ui.editorStatus,
      `${others.map((file) => file.name).join(", ")}: 이미지가 아니라서 넣지 않았습니다. 본문에는 이미지(PNG, JPEG, WebP, AVIF, GIF)만 넣을 수 있습니다.`,
      "error",
    );
  }
  refreshEditor();
}

ui.imageBtn.addEventListener("click", () => ui.imageInput.click());
ui.imageInput.addEventListener("change", () => {
  if (ui.imageInput.files) void addImages(ui.imageInput.files);
  ui.imageInput.value = "";
});

ui.body.addEventListener("paste", (event) => {
  const data = event.clipboardData;
  if (!data) return;
  const files = [...data.files].filter((file) => file.type.startsWith("image/"));
  // Spreadsheets and word processors put text AND a picture of it on the
  // clipboard; the text is what the author meant to paste.
  if (files.length > 0 && data.getData("text/plain").trim() === "") {
    event.preventDefault();
    void addImages(files);
    return;
  }
  // Pasting a URL over selected text makes a link, like GitHub does.
  const pasted = data.getData("text/plain").trim();
  const { selectionStart, selectionEnd, value } = ui.body;
  const selected = value.slice(selectionStart, selectionEnd);
  // Unless the selection is itself an address (the link button leaves
  // "https://" selected to be typed or pasted over) or a link's
  // destination: then the paste replaces it.
  const address = /^https?:\/\/\S*$/.test(selected.trim()) || value.slice(0, selectionStart).endsWith("](");
  if (selected !== "" && !address && /^https?:\/\/\S+$/.test(pasted)) {
    event.preventDefault();
    insertText(ui.body, `[${selected}](${pasted})`);
  }
});

ui.body.addEventListener("dragover", (event) => {
  if (event.dataTransfer?.types.includes("Files")) {
    event.preventDefault();
    ui.body.classList.add("dragging");
  }
});
ui.body.addEventListener("dragleave", () => ui.body.classList.remove("dragging"));
// A file dropped beside the textarea would otherwise make the browser
// navigate away to it (and drop the in-memory token and images).
document.addEventListener("dragover", (event) => {
  if (event.dataTransfer?.types.includes("Files") && !views.editor.hidden) event.preventDefault();
});
document.addEventListener("drop", (event) => {
  if (!event.dataTransfer?.types.includes("Files") || views.editor.hidden || event.target === ui.body) return;
  event.preventDefault();
  void addImages(event.dataTransfer.files);
});
ui.body.addEventListener("drop", (event) => {
  ui.body.classList.remove("dragging");
  const files = event.dataTransfer?.files;
  if (files && files.length > 0) {
    event.preventDefault();
    void addImages(files);
  }
});

/* Formatting shortcuts: ⌘/Ctrl + B, I, K wrap the selection. */

function wrapSelection(before: string, after: string, placeholder: string) {
  const { selectionStart, selectionEnd, value } = ui.body;
  const selected = value.slice(selectionStart, selectionEnd) || placeholder;
  insertText(ui.body, `${before}${selected}${after}`, before.length, before.length + selected.length);
}

/** Prefix every line the selection touches (or the caret's line). */
function prefixLines(prefix: string | ((index: number) => string)) {
  const { selectionStart, selectionEnd, value } = ui.body;
  const start = value.lastIndexOf("\n", selectionStart - 1) + 1;
  const endBreak = value.indexOf("\n", selectionEnd);
  const end = endBreak < 0 ? value.length : endBreak;
  const lines = value.slice(start, end).split("\n");
  const next = lines.map((line, i) => `${typeof prefix === "string" ? prefix : prefix(i)}${line}`).join("\n");
  ui.body.setSelectionRange(start, end);
  insertText(ui.body, next, 0, next.length);
}

/** The formatting buttons (mostly for phones, where there are no shortcuts). */
document.querySelector(".format-tools")?.addEventListener("click", (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>("[data-format]");
  if (!button) return;
  switch (button.dataset["format"]) {
    case "h2":
      prefixLines("## ");
      break;
    case "bold":
      wrapSelection("**", "**", "굵게");
      break;
    case "italic":
      wrapSelection("*", "*", "기울임");
      break;
    case "code":
      wrapSelection("`", "`", "code");
      break;
    case "quote":
      prefixLines("> ");
      break;
    case "list":
      prefixLines("- ");
      break;
    case "math": {
      // A display formula in its own paragraph; the TeX is selected.
      const { selectionStart, selectionEnd, value } = ui.body;
      const tex = value.slice(selectionStart, selectionEnd) || "E = mc^2";
      const before = value.slice(0, selectionStart);
      const lead = before === "" || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
      insertText(ui.body, `${lead}$$\n${tex}\n$$\n\n`, lead.length + 3, lead.length + 3 + tex.length);
      break;
    }
    case "table": {
      const before = ui.body.value.slice(0, ui.body.selectionStart);
      const lead = before === "" || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
      const table = "| 항목 | 값 (단위) |\n| --- | ---: |\n| 하중 | 10 |\n\n";
      insertText(ui.body, `${lead}${table}`, lead.length + 2, lead.length + 4);
      break;
    }
    case "link": {
      const { selectionStart, selectionEnd, value } = ui.body;
      const text = value.slice(selectionStart, selectionEnd) || "링크 텍스트";
      insertText(ui.body, `[${text}](https://)`, text.length + 3, text.length + 11);
      break;
    }
  }
});

/**
 * "번호 링크": lists the body's numbered equations, figures and tables when it
 * opens; choosing one inserts `[식 (3.14)](#eq-3.14)` at the caret (or
 * around the selected words).
 */
ui.refMenu.addEventListener("beforetoggle", (event) => {
  if ((event as ToggleEvent).newState !== "open") return;
  const targets = numberedTargets(ui.body.value);
  ui.refEmpty.hidden = targets.length > 0;
  ui.refList.replaceChildren(
    ...targets.map(({ id, label, hint }) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ref-item";
      const name = document.createElement("strong");
      name.textContent = label;
      const detail = document.createElement("span");
      detail.textContent = hint;
      button.append(name, " ", detail);
      button.addEventListener("click", () => {
        ui.refMenu.hidePopover();
        const { selectionStart, selectionEnd, value } = ui.body;
        const link = `[${value.slice(selectionStart, selectionEnd) || label}](#${id})`;
        insertText(ui.body, link, link.length, link.length);
      });
      item.append(button);
      return item;
    }),
  );
});

// Shortcut names follow the platform: ⌘ on Apple devices, Ctrl elsewhere.
if (!/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) {
  ui.shortcutHint.textContent = ui.shortcutHint.textContent?.replaceAll("⌘", "Ctrl+") ?? "";
  ui.saveBtn.querySelector("kbd")?.replaceChildren("Ctrl+S");
}

/** The letter of a shortcut by physical key, so ⌘B works with a Korean layout (key "ㅠ"). */
function shortcutKey(event: KeyboardEvent): string {
  return /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
}

ui.body.addEventListener("keydown", (event) => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.isComposing) return;
  const key = shortcutKey(event);
  if (key === "b") wrapSelection("**", "**", "굵게");
  else if (key === "i") wrapSelection("*", "*", "기울임");
  else if (key === "k") {
    const { selectionStart, selectionEnd, value } = ui.body;
    const text = value.slice(selectionStart, selectionEnd) || "링크 텍스트";
    const url = "https://";
    // Select the URL part so it can be typed over straight away.
    insertText(ui.body, `[${text}](${url})`, text.length + 3, text.length + 3 + url.length);
  } else return;
  event.preventDefault();
});

/* Deploy status: follow the Pages run for the commit just saved. */

let deployWatch: AbortController | null = null;
const DEPLOY_TIMEOUT_MS = 15 * 60 * 1000;

function showDeploy(parts: (Node | string)[], tone: Tone = "info", pulse = false) {
  ui.deployStatus.hidden = false;
  ui.deployStatus.dataset["tone"] = tone;
  const dot = el("span", { className: `deploy-dot${pulse ? " pulse" : ""}`, ariaHidden: "true" });
  ui.deployStatus.replaceChildren(dot, ...parts);
}

function stopDeployWatch() {
  deployWatch?.abort();
  deployWatch = null;
  ui.deployStatus.hidden = true;
  ui.deployStatus.replaceChildren();
}

async function watchDeploy(commitSha: string, postUrl: string | null) {
  if (!client) return;
  deployWatch?.abort();
  const watch = new AbortController();
  deployWatch = watch;
  const started = Date.now();
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, ms);
      watch.signal.addEventListener("abort", () => (window.clearTimeout(timer), resolve()), { once: true });
    });

  showDeploy(["배포 대기 중…"], "info", true);
  let failures = 0;
  for (let attempt = 0; !watch.signal.aborted; attempt++) {
    // Quick first checks while GitHub queues the run, then every 10 s.
    const pause = attempt < 3 ? 3000 : 10_000;
    let run;
    try {
      run = await client.getDeployRun(commitSha);
      failures = 0;
    } catch (error) {
      if (watch.signal.aborted) return;
      const status = error instanceof GitHubError ? error.status : -1;
      const next = afterFailedPoll(status, errorMessage(error), ++failures, Date.now() - started > DEPLOY_TIMEOUT_MS);
      if (next === "no-permission") {
        showDeploy(["배포 상태를 보려면 토큰에 Actions 읽기 권한을 추가하세요. (배포는 평소처럼 진행됩니다)"]);
        return;
      }
      if (next === "stop") {
        showDeploy([`배포 상태를 확인하지 못했습니다: ${errorMessage(error)}`], "error");
        return;
      }
      // What is shown stays until the next answer.
      await sleep(pause);
      continue;
    }
    if (watch.signal.aborted) return;
    const log = run ? el("a", { href: run.html_url, target: "_blank", rel: "noopener noreferrer" }, "진행 기록") : null;
    if (run?.status === "completed") {
      if (run.conclusion === "cancelled") {
        showDeploy(["이 배포는 바로 뒤에 저장한 내용의 배포로 대체되었습니다. ", log as HTMLAnchorElement]);
      } else if (run.conclusion === "success") {
        const view = postUrl ? el("a", { href: postUrl, target: "_blank", rel: "noopener noreferrer" }, "사이트에서 보기") : null;
        showDeploy(["배포 완료. ", ...(view ? [view, " · "] : []), log as HTMLAnchorElement], "success");
      } else {
        showDeploy([`배포 실패 (${run.conclusion ?? "알 수 없음"}). 글은 저장됐지만 사이트에는 반영되지 않았습니다. `, log as HTMLAnchorElement], "error");
      }
      return;
    }
    if (Date.now() - started > DEPLOY_TIMEOUT_MS) {
      showDeploy(["배포가 오래 걸립니다. ", ...(log ? [log] : [])], "error");
      return;
    }
    showDeploy([run ? "배포 중… 검사와 빌드에 보통 4~5분 걸립니다. " : "배포 대기 중… ", ...(log ? [log] : [])], "info", true);
    await sleep(pause);
  }
}

/* Save / delete */

let saving = false;

/** Load a lazy module, turning a failed chunk download into a clear message. */
async function loadModule<T>(load: () => Promise<T>, what: string): Promise<T> {
  try {
    return await load();
  } catch {
    // The browser won't refetch a dynamic import that failed once.
    throw new Error(`${what}을(를) 불러오지 못했습니다(네트워크 문제). 작성 내용은 이 브라우저에 자동 저장되어 있으니 페이지를 새로고침한 뒤 다시 시도해 주세요.`);
  }
}

/** No usable answer to a commit: it may have landed all the same. */
function outcomeUnknown(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof GitHubError && (error.isTimeout || error.status >= 500));
}

/**
 * Whether GitHub now holds exactly what was sent. The network may only just
 * be coming back, so a failed read is retried; if none succeeds this throws,
 * because "can't tell" must not be taken for "no".
 */
async function landed(github: GitHubClient, { target, text }: Submission): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    try {
      return (await github.getFile(target))?.text === text;
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
  }
}

/** The commit is on GitHub: make it the base the editor goes on from. */
function adoptCommit(session: EditorState, { form, text, sha, target, images }: Submission) {
  stopDeployWatch(); // it followed the commit before this one
  removeAutosave(autosaveKey(session.path, session.autosaveId));
  if (session.path && session.path !== target) {
    renameAutosaves({ path: session.path, slug: idOf(session.path) }, { path: target, slug: idOf(target) });
  }
  for (const image of images) {
    pending.delete(image.url);
    uploaded.set(image.url, image);
  }
  const summary = summarize({ path: target, name: target.split("/").pop() ?? target, sha, text });
  posts = [summary, ...posts.filter((post) => post.file.path !== target && post.file.path !== session.path)];

  session.path = target;
  session.sha = sha;
  session.baseText = text;
  session.remoteBody = null;
  session.unconfirmed = null;
  session.original = parsePost(text).data;
  const pubOriginal = String(session.original["pubDate"] ?? "");
  // The baseline is what was committed, not the form now: anything typed
  // since must still count as unsaved.
  session.baseline = composeFrom({ ...form, pubDateOriginal: pubOriginal, pubDate: toLocalInput(pubOriginal) }, session.original, {
    now: new Date(0),
    stamp: false,
  });
  if (ui.pubDate.value === form.pubDate) ui.pubDate.value = toLocalInput(pubOriginal);
  ui.pubDate.dataset["original"] = pubOriginal;
  // Keep an address the author changed since, but not one that merely followed the title.
  if (!session.slugTouched || !slugEditable() || ui.slug.value.trim() === form.slug) ui.slug.value = idOf(target);
  session.slugTouched = true;
  autosave();
  ui.deleteBtn.hidden = false;
  ui.touchUpdatedWrap.hidden = false;
  ui.editorHeading.textContent = "글 수정";
  updateEditorChrome();
  renderPending();
}

/** What to do next about the other posts' links the save just broke. */
function incomingNote(links: readonly IncomingLink[]): string {
  return links.length > 0
    ? ` 이제 ${describeIncoming(links).join(", ")}의 링크를 이 글의 새 절 주소로 고치거나 지워 주세요. 그때까지는 배포가 실패합니다.`
    : "";
}

function announceSaved(created: boolean, { form, target, incoming }: Submission) {
  // First, so that findings about text that has changed since are gone.
  refreshEditor();
  // Said only when the parser found something new, but counting all that the list shows.
  const toCheck = checked?.findings.length ? ui.auditList.childElementCount : 0;
  setStatus(
    ui.editorStatus,
    `${created ? "만들었습니다" : "저장했습니다"}. ${form.draft ? "초안이라 사이트에는 보이지 않습니다." : `배포가 끝나면 ${SITE_BASE}/${idOf(target)}/ 에 반영됩니다.`}` +
      (toCheck > 0 ? ` 점검 목록에 확인할 점이 ${toCheck}개 있습니다.` : "") +
      incomingNote(incoming) +
      (isDirty() ? " 저장하는 동안 고친 내용은 아직 저장되지 않았습니다." : ""),
    "success",
  );
}

/** The address of the post in a content file, as the build and the audit derive it. */
function postId(path: string, original: FrontmatterData): string {
  return postIdFromPath(path.split("/").pop() ?? path, original["slug"]);
}

/** The other posts of the list. */
function otherPosts(path: string | null): PostSummary[] {
  return posts.filter((post) => post.file.path !== path);
}

/**
 * Links to posts of this blog that aren't published, or to a #section the
 * linked post doesn't have. `own` is the post being published, which may
 * link to itself. Images are checked by missingFiles().
 */
async function linkFindings(
  links: readonly SiteLink[],
  session: EditorState,
  own: { id: string; ids: ContentReport["ids"] } | null,
  draft: boolean,
  inspect: Inspect,
): Promise<Finding[]> {
  const targets = await linkTargets(otherPosts(session.path), links, inspect);
  if (own) targets.set(own.id, own.ids);
  return checkSiteLinks(links, { posts: targets, draft });
}

/**
 * Links from other published posts that stop working when this published
 * post is deleted or made a draft (`ids` undefined), or keeps only the
 * sections in `ids`. The CI audit fails on them, and with it the deploy.
 */
async function incomingLinks({ path, original }: EditorState, ids: ContentReport["ids"] | undefined, inspect: Inspect) {
  return path ? brokenIncoming(otherPosts(path), postId(path, original), ids, inspect) : [];
}

/** The checks that need the real parser, loaded lazily; `inspect` reads another post with them. */
async function loadInspect() {
  const { inspectContent } = await loadModule(() => import("@/lib/content-check"), "점검 모듈");
  const inspect: Inspect = (body, mdx) => inspectContent(body, { mdx, base: SITE_BASE });
  return { inspectContent, inspect };
}

async function save() {
  if (!client || !editor || saving) return;
  // Lock first, before anything awaits: the editor can't be left (or a
  // second save started) while this one is checking, so its result can
  // never land in another post's editor.
  const session = editor;
  const github = client;
  saving = true;
  ui.saveBtn.disabled = true;
  setStatus(ui.editorStatus, "점검하는 중…");
  try {
    // If the last save did land, this one continues from it instead of
    // colliding with it.
    const earlier = session.unconfirmed;
    if (earlier && (await landed(github, earlier))) {
      const created = !session.path;
      adoptCommit(session, earlier);
      if (!isDirty()) {
        announceSaved(created, earlier);
        return;
      }
    }

    const form = readForm();
    const text = composeFrom(form, session.original);
    const target = targetFor(form.slug);
    const renaming = session.path !== null && target !== session.path;
    const title = form.title.trim();
    const findings = [...auditPost(text, { base: SITE_BASE }), ...slugFindings()];
    /** What only the parser and the link check can see. */
    const parsed: Finding[] = [];
    let incoming: IncomingLink[] = [];
    if (!hasErrors(findings)) {
      // The checks that need the real parser (MDX syntax and {…}, TeX that
      // KaTeX rejects, markup that would show literally). Loaded lazily.
      const { inspectContent, inspect } = await loadInspect();
      const { body, bodyStartLine } = parsePost(text);
      const content = await inspectContent(body, { lineOffset: bodyStartLine - 1, mdx: target.endsWith(".mdx"), base: SITE_BASE, draft: form.draft });
      const own = form.draft ? null : { id: postId(target, session.original), ids: content.ids };
      // The list may be older than a post published, unpublished or changed
      // elsewhere. A draft that stays one only gets warnings about links.
      if (!form.draft || session.original["draft"] !== true) setPosts(await github.listFiles(REPO.contentDir));
      const linked = await linkFindings(content.links, session, own, form.draft, inspect);
      // The line rules already caught some of the same links and headings.
      parsed.push(...[...content.findings, ...linked].filter((f) => !findings.some((g) => g.rule === f.rule && g.line === f.line)));
      findings.push(...parsed);
      // A post that was public may be linked from other posts.
      if (!hasErrors(findings) && session.original["draft"] !== true) {
        incoming = await incomingLinks(session, form.draft ? undefined : content.ids, inspect);
      }
    }
    if (editor !== session) return;
    checked = { session, text: composeFrom(form, session.original, { now: new Date(0), stamp: false }), findings: parsed };
    if (hasErrors(findings)) {
      renderAudit(findings);
      setStatus(ui.editorStatus, "점검 오류를 먼저 고쳐 주세요. 그대로 커밋하면 배포가 실패합니다.", "error");
      focusFirstInvalid(findings);
      return;
    }
    if (incoming.length > 0 && form.draft) {
      // Always possible in this order: first the other post, then this one.
      setStatus(
        ui.editorStatus,
        `${describeIncoming(incoming).join(", ")}에 이 글로 가는 링크가 있어 초안으로 돌리지 않았습니다(배포가 실패합니다). 그 글에서 링크를 먼저 지우거나 바꾼 뒤 다시 저장하세요.`,
        "error",
      );
      return;
    }
    // The other post can't be pointed at the new section before this save,
    // so this one goes first, knowingly.
    if (
      incoming.length > 0 &&
      !confirm(
        `다른 글이 링크하고 있는 절이 이 글에서 없어집니다(절 제목을 바꾸면 주소도 바뀝니다):\n\n${describeIncoming(incoming).join("\n")}\n\n이대로 저장하면 위 링크를 고칠 때까지 배포가 실패합니다. 저장한 다음 그 글을 열어 링크를 새 주소로 고쳐 주세요. 저장할까요?`,
      )
    ) {
      setStatus(ui.editorStatus, "저장하지 않았습니다. 절 제목을 원래대로 두면 다른 글의 링크는 그대로 동작합니다.");
      return;
    }
    if (session.remoteBody !== null && !confirm("GitHub의 본문이 그사이 바뀌었습니다. 저장하면 그 본문을 지금 편집기의 본문으로 바꿉니다. 계속할까요?")) {
      setStatus(ui.editorStatus, "저장하지 않았습니다.");
      return;
    }

    // Images referenced but neither waiting in this tab nor in the repo
    // (e.g. after restoring an autosave: image bytes aren't autosaved, or a
    // cover typed by hand) would make the deploy's link check fail.
    const images = referencedPending(text);
    const cover = form.imageUrl.trim().split(/[?#]/)[0] ?? "";
    const referenced = new Set(referencedImagePaths(text));
    if (cover.startsWith(`${SITE_BASE}/images/`)) referenced.add(decodeURI(cover));
    const unknown = [...referenced].filter((url) => !pending.has(url));
    if (unknown.length > 0) {
      setStatus(ui.editorStatus, "이미지를 확인하는 중…");
      const missing = await github.missingFiles(unknown.map((url) => `public${url.slice(SITE_BASE.length)}`));
      if (editor !== session) return;
      if (missing.length > 0) {
        setStatus(
          ui.editorStatus,
          `저장소에 없는 이미지를 가리킵니다: ${missing.map((p) => p.replace(/^public/, SITE_BASE)).join(", ")}. 이미지를 다시 추가해 주세요.`,
          "error",
        );
        return;
      }
    }

    // One commit: the post, its new images, and a renamed draft's old file.
    setStatus(ui.editorStatus, images.length ? `글과 이미지 ${images.length}개를 저장하는 중…` : "글을 저장하는 중…");
    const bytes = new TextEncoder().encode(text);
    const additions: FileAddition[] = [...images.map((image) => ({ path: image.repoPath, bytes: image.bytes })), { path: target, bytes }];
    const expect: ExpectedFile[] = renaming
      ? [
          { path: session.path ?? "", sha: session.sha },
          { path: target, sha: null },
        ]
      : [{ path: target, sha: session.sha }];
    const message = session.path ? (renaming ? `Rename: ${title} (${idOf(session.path)} -> ${idOf(target)})` : `Update: ${title}`) : `New post: ${title}`;
    const submission: Submission = { form, text, sha: await gitBlobSha(bytes), target, images, incoming };
    let commitSha: string | null = null;
    // From here until GitHub answers, the save may have landed. The autosave
    // says so at once: the page may be closed before the answer.
    const before = session.unconfirmed;
    session.unconfirmed = submission;
    autosave();
    try {
      const result = await github.commit(message, { additions, deletions: renaming && session.path ? [session.path] : [] }, expect);
      commitSha = result.commitSha;
    } catch (error) {
      if (!outcomeUnknown(error)) {
        session.unconfirmed = before;
        throw error;
      }
      setStatus(ui.editorStatus, "응답을 받지 못해 저장되었는지 확인하는 중…");
      if (!(await landed(github, submission))) throw error;
    }
    if (editor !== session) return; // defensive: never write into another post's editor

    const created = !session.path;
    adoptCommit(session, submission);
    // What was checked is now the saved text; anything typed since drops it.
    checked = { session, text: session.baseline, findings: parsed };
    if (commitSha) void watchDeploy(commitSha, form.draft ? null : `${SITE_BASE}/${idOf(target)}/`);
    announceSaved(created, submission);
  } catch (error) {
    handleError(error, ui.editorStatus);
  } finally {
    saving = false;
    ui.saveBtn.disabled = false;
  }
}

/** Whether a file is no longer on GitHub; like landed(), a failed read is retried and then thrown. */
async function gone(github: GitHubClient, path: string): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    try {
      return (await github.getFile(path)) === null;
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
  }
}

async function remove() {
  if (!client || !editor?.path || !editor.sha || saving) return;
  const session = editor;
  const github = client;
  const path = editor.path;
  const title = ui.title.value.trim() || path;
  saving = true;
  ui.deleteBtn.disabled = true;
  try {
    // Other posts may link here or show this post's images since the list was loaded.
    setStatus(ui.editorStatus, "이 글을 쓰는 다른 글이 있는지 확인하는 중…");
    setPosts(await github.listFiles(REPO.contentDir));
    // A post that is public may be linked from other posts. Always possible
    // in this order: first the other post, then this one.
    if (session.original["draft"] !== true) {
      const incoming = await incomingLinks(session, undefined, (await loadInspect()).inspect);
      if (incoming.length > 0) {
        setStatus(
          ui.editorStatus,
          `${describeIncoming(incoming).join(", ")}에 이 글로 가는 링크가 있어 삭제하지 않았습니다(배포가 실패합니다). 그 글에서 링크를 먼저 지우거나 바꾼 뒤 다시 삭제하세요.`,
          "error",
        );
        return;
      }
    }
    if (editor !== session) return;
    setStatus(ui.editorStatus, "");
    const typed = prompt(`삭제하려면 글 제목을 그대로 입력하세요:\n${title}`);
    if (typed === null) return;
    if (typed.trim() !== title) {
      setStatus(ui.editorStatus, "제목이 일치하지 않아 삭제하지 않았습니다.", "error");
      return;
    }
    // The post's image folder goes in the same commit, except images that
    // another post also uses.
    const folder = `public/images/${idOf(path)}`;
    const others = otherPosts(path).map((post) => post.file.text);
    const images = (await github.listPaths(folder)).filter((file) => {
      const url = `${SITE_BASE}${file.slice("public".length)}`;
      return !others.some((text) => text.includes(url));
    });
    try {
      await github.commit(`Delete: ${title}`, { additions: [], deletions: [path, ...images] }, [{ path, sha: session.sha }]);
    } catch (error) {
      // No answer: the deletion may have landed. After such a try, the answer
      // that the file isn't as it was loaded can mean that it did. Then the
      // post is gone, which is what was asked for.
      session.deletionUnconfirmed ||= outcomeUnknown(error);
      const conflict = error instanceof GitHubError && error.isConflict;
      if (!session.deletionUnconfirmed || !(outcomeUnknown(error) || conflict)) throw error;
      setStatus(ui.editorStatus, "삭제되었는지 확인하는 중…");
      let deleted;
      try {
        deleted = await gone(github, path);
      } catch {
        throw new Error(`${errorMessage(error)} 삭제되었는지도 확인하지 못했습니다. 연결을 확인한 뒤 삭제를 다시 눌러 주세요(이미 지워졌다면 목록으로 돌아갑니다).`);
      }
      if (!deleted) throw error;
    }
    for (const saved of readAutosaves(path)) removeAutosave(saved.key);
    openTicket++;
    editor = null;
    await openList();
    setStatus(ui.listStatus, `“${title}” ${images.length ? `글과 이미지 ${images.length}개를` : "글을"} 삭제했습니다.`, "success");
  } catch (error) {
    handleError(error, ui.editorStatus);
  } finally {
    saving = false;
    ui.deleteBtn.disabled = false;
  }
}

ui.saveBtn.addEventListener("click", () => void save());
ui.deleteBtn.addEventListener("click", () => void remove());

document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && shortcutKey(event) === "s" && !views.editor.hidden) {
    event.preventDefault();
    void save();
  }
});

window.addEventListener("beforeunload", (event) => {
  autosave();
  if (isDirty()) event.preventDefault();
});

async function openPreview() {
  const session = editor;
  let modules;
  try {
    modules = await loadModule(() => Promise.all([import("marked"), import("katex"), import("marked-cjk-friendly")]), "미리보기 모듈");
  } catch (error) {
    if (editor === session) setStatus(ui.editorStatus, errorMessage(error), "error");
    return;
  }
  if (editor !== session) return; // left for the list meanwhile
  const [{ Marked }, { default: katex }, { default: markedCjkFriendly }] = modules;
  const title = ui.title.value.trim() || "(제목 없음)";
  const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
  const tex = (source: string, displayMode: boolean) =>
    katex.renderToString(source, { displayMode, throwOnError: false, output: "html" });

  // CJK-friendly emphasis, as in the build: **굵게(bold)**는 is bold.
  const marked = new Marked({ gfm: true }, markedCjkFriendly());
  marked.use({ extensions: mathExtensions(tex), tokenizer: strikethrough });

  // A .md post shows <Callout> and <Figure> as the plain tags they are there.
  const source = previewSource(ui.body.value, { mdx: targetFor(ui.slug.value.trim()).endsWith(".mdx") });
  let html = numberedTables(await marked.parse(source.markdown));
  if (source.footnotes.length > 0) {
    const items = await Promise.all(source.footnotes.map(async (note, i) => `<li id="fn-${i + 1}">${await marked.parseInline(note.text)}</li>`));
    html += `<section class="footnotes"><h2>각주</h2><ol>${items.join("")}</ol></section>`;
  }
  if (editor !== session) return;
  // Images this tab added (waiting to upload, or uploaded since the page
  // loaded and not yet deployed): show them from memory.
  for (const image of [...pending.values(), ...uploaded.values()]) {
    html = html.split(`src="${image.url}"`).join(`src="data:${image.type};base64,${bytesToBase64(image.bytes)}"`);
  }
  const katexHref = new URL(katexStylesheet, location.href).href;
  ui.previewFrame.srcdoc = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><link rel="stylesheet" href="${katexHref}"><style>${PREVIEW_STYLE}</style></head><body><main><h1>${escape(title)}</h1><p class="lede">${escape(ui.desc.value)}</p>${framePageLinks(html)}</main></body></html>`;
  ui.previewDialog.showModal();
}

ui.previewBtn.addEventListener("click", () => void openPreview());
ui.previewClose.addEventListener("click", () => ui.previewDialog.close());

/* Errors */

function errorMessage(error: unknown): string {
  if (error instanceof GitHubError) return error.message;
  if (error instanceof TypeError) return "네트워크 오류: GitHub에 연결할 수 없습니다.";
  return error instanceof Error ? error.message : String(error);
}

function handleError(error: unknown, target: HTMLElement) {
  // Whatever went wrong, make sure the latest text is in the autosave now
  // rather than after the debounce: the author may reload next.
  const kept = autosave();
  if (error instanceof GitHubError && error.isAuth) {
    // Keep the editor (and images not yet uploaded): signing in again
    // returns to it.
    client = null;
    show("login");
    setStatus(ui.loginStatus, errorMessage(error) + (editor ? " 다시 로그인하면 편집하던 글로 돌아갑니다." : ""), "error");
    return;
  }
  let hint = "";
  if (!kept) {
    hint = ` ${AUTOSAVE_FAILED}`;
  } else if (error instanceof GitHubError && error.isConflict) {
    hint = " 작성 내용은 이 브라우저에 자동 저장되어 있으니, 목록에서 다시 열어 비교해 주세요.";
  } else if (error instanceof GitHubError && error.status === 403 && target === ui.editorStatus && error.message.startsWith("권한이 없습니다")) {
    hint = " 토큰에 Contents: Read and write 권한이 있는지 확인하세요.";
  }
  setStatus(target, errorMessage(error) + hint, "error");
}

/* Boot */

void (async () => {
  purgeStoredTokens();
  history.replaceState({ view: "login" }, "");
  show("login");
})();
