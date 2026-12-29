/**
 * End-to-end test of the browser admin against a fake GitHub API.
 *
 * Guards the bugs the previous admin had: Korean text decoded with atob()
 * (mojibake that was then committed back), `verified` never written (so a
 * published post broke the deploy), and unknown frontmatter such as
 * `image` silently dropped on save. Also checks that the CSP holds and that
 * a hostile post body can't run script in the preview.
 *
 *   DIST_DIR=dist node --test tests/e2e/admin.test.mjs
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { AxeBuilder } from "@axe-core/playwright";
import { launchBrowser, serveDist } from "./helpers.mjs";

const DIST = process.env.DIST_DIR ?? "dist";
const DIR = "src/content/blog";

const KOREAN_POST = `---
title: "'유레카' 순간의 진실"
description: "발견은 번개처럼 오기보다 천천히 쌓인다는 이야기."
pubDate: 2026-04-15T18:00:00+09:00
tags: ["연구", "에세이"]
draft: true
verified: false
featured: false
math: false
image: {"url": "/blog/images/cover.png", "alt": "표지 그림"}
series: "발견 시리즈"
---

영화 속 과학자는 갑자기 "유레카!"를 외친다.

## 현실의 발견
`;

/** A valid RGBA PNG of the given size (a gradient, so it doesn't compress to nothing). */
function makePng(width, height) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 4);
    for (let x = 0; x < width; x++) {
      row[1 + x * 4] = (x * 255) / width;
      row[2 + x * 4] = (y * 255) / height;
      row[3 + x * 4] = 128;
      row[4 + x * 4] = 255;
    }
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Width and height from a lossy (VP8) or lossless (VP8L) WebP header. */
function webpSize(buf) {
  assert.equal(buf.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(buf.subarray(8, 12).toString("ascii"), "WEBP");
  const format = buf.subarray(12, 16).toString("ascii");
  if (format === "VP8 ") return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  if (format === "VP8L") {
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (format === "VP8X") return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
  throw new Error(`unknown WebP format ${format}`);
}

/** In-memory GitHub: path -> { text, sha }. */
let repo;
/** Every file change, in order: { method: "PUT" | "DELETE", path, ... }. */
let commits;
/** Every commit (push to main): { message, paths }. */
let pushes;
let headOid;
let shaCounter;
/** How the fake Actions API answers: "success" | "failure" | "forbidden". */
let deployMode;
let deployPolls;
/** Requests for the deploy status that fail, by number: { 2: "502" | "abort" | "ratelimit" }. */
let deployFaults;
/** Milliseconds the fake API waits before answering a commit. */
let putDelay;
/** Lose the reply to the next commit after applying it: "abort" (connection reset), "502" or null. */
let loseReply;

/** Git's blob id, as GitHub (and the admin) compute it. */
const gitBlobSha = (bytes) => createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes])).digest("hex");

async function graphql(body) {
  const { query, variables } = body;
  if (query.includes("viewerPermission")) {
    return { data: { viewer: { login: "tester" }, repository: { viewerPermission: "WRITE" } } };
  }
  if (query.includes("createCommitOnBranch")) {
    if (putDelay) await new Promise((resolve) => setTimeout(resolve, putDelay));
    const { input } = variables;
    if (input.expectedHeadOid !== headOid) {
      return { errors: [{ type: "STALE_DATA", message: `Expected branch to point to "${input.expectedHeadOid}" but it did not` }] };
    }
    const paths = [];
    for (const { path, contents } of input.fileChanges.additions) {
      const bytes = Buffer.from(contents, "base64");
      const text = bytes.toString("utf8");
      repo.set(path, { text, sha: gitBlobSha(bytes) });
      commits.push({ method: "PUT", path, message: input.message.headline, text, bytes, branch: input.branch.branchName });
      paths.push(path);
    }
    for (const { path } of input.fileChanges.deletions) {
      repo.delete(path);
      commits.push({ method: "DELETE", path, message: input.message.headline });
      paths.push(path);
    }
    headOid = `commit-sha${++shaCounter}`;
    pushes.push({ message: input.message.headline, paths });
    return { data: { createCommitOnBranch: { commit: { oid: headOid, url: `https://github.com/x/commit/${headOid}` } } } };
  }
  if (query.includes("qualifiedName")) {
    // The head and the current blob of each file a commit expects.
    const fields = { ref: { target: { oid: headOid } } };
    for (const [key, value] of Object.entries(variables)) {
      if (!/^e\d+$/.test(key)) continue;
      const file = repo.get(String(value).replace(/^main:/, ""));
      fields[`f${key.slice(1)}`] = file ? { oid: file.sha } : null;
    }
    return { data: { repository: fields } };
  }
  if ("e0" in variables) {
    // missingFiles(): one aliased object() per path.
    const fields = {};
    for (const [key, value] of Object.entries(variables)) {
      if (!/^e\d+$/.test(key)) continue;
      const file = repo.get(String(value).replace(/^main:/, ""));
      fields[`f${key.slice(1)}`] = file ? { oid: file.sha } : null;
    }
    return { data: { repository: fields } };
  }
  const expr = variables.expr.replace(/^main:/, "");
  if (query.includes("entries { path type }")) {
    // listPaths(): one level of a folder.
    const entries = [...repo.keys()]
      .filter((p) => p.startsWith(`${expr}/`) && !p.slice(expr.length + 1).includes("/"))
      .map((p) => ({ path: p, type: "blob" }));
    return { data: { repository: { object: entries.length ? { entries } : null } } };
  }
  if (query.includes("entries")) {
    const entries = [...repo.entries()]
      .filter(([p]) => p.startsWith(`${expr}/`))
      .map(([p, f]) => ({ name: p.split("/").pop(), path: p, oid: f.sha, type: "blob", object: { text: f.text, isTruncated: false } }));
    return { data: { repository: { object: { entries } } } };
  }
  const file = repo.get(expr);
  return { data: { repository: { object: file ? { oid: file.sha, text: file.text } : null } } };
}

async function installFakeGitHub(page) {
  await page.route("https://api.github.com/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    assert.equal(request.headers()["authorization"], "Bearer test-token");
    if (url.pathname === "/graphql") {
      const body = request.postDataJSON();
      const json = await graphql(body);
      if (loseReply && body.query.includes("createCommitOnBranch")) {
        const how = loseReply;
        loseReply = null;
        return how === "abort" ? route.abort("connectionreset") : route.fulfill({ status: 502, json: { message: "Bad gateway" } });
      }
      return route.fulfill({ json });
    }
    if (url.pathname === "/repos/concrete-sangminlee/blog/actions/runs") {
      if (deployMode === "forbidden") {
        return route.fulfill({ status: 403, json: { message: "Resource not accessible by personal access token" } });
      }
      const sha = url.searchParams.get("head_sha");
      deployPolls++;
      const fault = deployFaults[deployPolls];
      if (fault === "abort") return route.abort("connectionreset");
      if (fault === "502") return route.fulfill({ status: 502, json: { message: "Bad gateway" } });
      if (fault === "ratelimit") {
        return route.fulfill({
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 60),
            "access-control-expose-headers": "x-ratelimit-remaining, x-ratelimit-reset",
          },
          json: { message: "API rate limit exceeded" },
        });
      }
      // Not queued yet, then running, then done.
      const runs =
        deployPolls === 1
          ? []
          : [
              { path: ".github/workflows/ci.yml", status: "completed", conclusion: "success", html_url: "https://github.com/x/ci" },
              {
                path: ".github/workflows/deploy.yml",
                status: deployPolls === 2 ? "in_progress" : "completed",
                conclusion: deployPolls === 2 ? null : deployMode,
                html_url: `https://github.com/x/runs/${sha}`,
              },
            ];
      return route.fulfill({ json: { workflow_runs: runs } });
    }
    // Writes go through createCommitOnBranch; the REST contents API is unused.
    return route.fulfill({ status: 405, json: { message: `unexpected ${request.method()} ${url.pathname}` } });
  });
}

async function signIn(page) {
  await page.fill("#token-input", "test-token");
  await page.click("#login-form button[type=submit]");
  await page.locator(".post-open").first().waitFor();
}

/** Every stored autosave of a post ("new": of new posts). */
function autosaves(page, path) {
  return page.evaluate(
    (prefix) =>
      Object.keys(localStorage)
        .filter((key) => key === prefix || key.startsWith(`${prefix}#`))
        .map((key) => JSON.parse(localStorage.getItem(key))),
    `blog-admin:autosave:${path}`,
  );
}

/** Reload (which drops the token), sign in again and open the post up to its restore prompt. */
async function reopenAfterReload(page) {
  await page.reload();
  await signIn(page);
  await page.locator(".post-open").first().click();
  await page.locator("#choice-dialog[open]").waitFor();
}

/** Longer than the editor's autosave delay. */
const AUTOSAVED = 1000;

/** Opening an editor ends by focusing the title; text typed before that lands there. */
async function editorReady(page) {
  await page.locator("#ed-title:focus").waitFor();
}

async function openPost(page, index = 0) {
  await page.locator(".post-open").nth(index).click();
  await page.locator("#view-editor:not([hidden])").waitFor();
}

/** Open the post with this title, after the list was changed behind the admin's back. */
async function openTitled(page, title) {
  await page.click("#refresh-btn");
  await page.locator(".post-open", { hasText: title }).click();
  await page.locator("#view-editor:not([hidden])").waitFor();
  await editorReady(page);
}

/** Lose the reply to the next commit and stay offline from there on, reads included, until online(). */
async function offlineAfterCommit(page) {
  let offline = false;
  await page.route("https://api.github.com/graphql", async (route) => {
    if (offline) return route.abort("internetdisconnected");
    if ((route.request().postData() ?? "").includes("createCommitOnBranch")) offline = loseReply !== null;
    await route.fallback();
  });
  loseReply = "abort";
  return { online: () => (offline = false) };
}

/** A body long enough to publish, with three sections. */
const LONG = ["## 하나", "가".repeat(400), "## 둘", "나".repeat(400), "## 셋", "다".repeat(200)].join("\n\n");

/** A post that passes every check as published. */
const publishedPost = (title, body = LONG) =>
  KOREAN_POST.replace("'유레카' 순간의 진실", title)
    .replace("draft: true", "draft: false")
    .replace("verified: false", "verified: true")
    .replace(/영화 속[\s\S]*$/, `${body}\n`);

describe("admin", () => {
  let server;
  let browser;
  let page;
  let problems;

  before(async () => {
    server = await serveDist(DIST);
    browser = await launchBrowser();
  });

  after(async () => {
    await browser?.close();
    await server?.close();
  });

  // One context per test; left open, their renderers pile up until the run ends.
  afterEach(async () => {
    await page?.context().close();
  });

  beforeEach(async () => {
    repo = new Map([
      [`${DIR}/eureka.mdx`, { text: KOREAN_POST, sha: "sha0" }],
      ["public/images/cover.png", { text: "", sha: "cover" }],
    ]);
    commits = [];
    pushes = [];
    headOid = "head0";
    shaCounter = 0;
    deployMode = "success";
    deployPolls = 0;
    deployFaults = {};
    putDelay = 0;
    loseReply = null;
    const context = await browser.newContext();
    page = await context.newPage();
    problems = [];
    page.on("console", (msg) => {
      if (msg.type() === "error" && !/cdn\.jsdelivr\.net|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(msg.text())) {
        problems.push(msg.text());
      }
    });
    page.on("pageerror", (error) => problems.push(String(error)));
    page.__dialogs = [];
    page.on("dialog", (dialog) => {
      page.__dialogs.push(dialog.message());
      // page.__refuse: a pattern of confirms to answer "cancel".
      if (page.__refuse?.test(dialog.message())) return void dialog.dismiss();
      void dialog.accept(dialog.type() === "prompt" ? page.__promptAnswer ?? "" : undefined);
    });
    // Fonts from the CDN are irrelevant here and may be unreachable in CI sandboxes.
    await page.route("https://cdn.jsdelivr.net/**", (route) => route.fulfill({ status: 200, contentType: "text/css", body: "" }));
    await installFakeGitHub(page);
    await page.goto(`${server.origin}/blog/admin/`);
    await page.fill("#token-input", "test-token");
    await page.click("#login-form button[type=submit]");
    await page.locator(".post-open").first().waitFor();
  });

  it("lists posts with their Korean titles intact", async () => {
    assert.equal(await page.locator(".post-name").first().textContent(), "'유레카' 순간의 진실");
    assert.match(await page.locator("#whoami").textContent(), /tester/);
    assert.deepEqual(problems, []);
  });

  it("loads Korean text without mojibake and saves it back byte-for-byte", async () => {
    await openPost(page);
    assert.equal(await page.inputValue("#ed-title"), "'유레카' 순간의 진실");
    assert.match(await page.inputValue("#ed-body"), /유레카!"를 외친다/);

    await page.fill("#ed-body", `${await page.inputValue("#ed-body")}\n\n추가한 문단.`);
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();

    assert.equal(commits.length, 1);
    const [commit] = commits;
    assert.equal(commit.path, `${DIR}/eureka.mdx`);
    assert.equal(commit.branch, "main");
    assert.match(commit.text, /^title: "'유레카' 순간의 진실"$/m);
    assert.match(commit.text, /^pubDate: 2026-04-15T18:00:00\+09:00$/m, "pubDate preserved exactly");
    assert.match(commit.text, /^verified: false$/m, "verified is always written");
    assert.match(commit.text, /^image: \{"url":"\/blog\/images\/cover.png","alt":"표지 그림"\}$/m, "image kept");
    assert.match(commit.text, /^series: "발견 시리즈"$/m, "unknown keys kept");
    assert.match(commit.text, /추가한 문단\.\n$/);
    assert.deepEqual(problems, []);
  });

  it("refuses to save a post that would fail the build, without committing", async () => {
    await openPost(page);
    await page.uncheck("#ed-draft");
    await page.fill("#ed-body", "짧은 본문 — 대시 포함");
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="error"]').waitFor();
    const audit = await page.locator("#audit-list").textContent();
    assert.match(audit, /verified: true/);
    assert.match(audit, /em dash/);
    assert.equal(commits.length, 0);
  });

  it("creates a new draft at the slugged path with an offset pubDate", async () => {
    await page.click("#new-btn");
    await page.locator("#view-editor:not([hidden])").waitFor();
    await page.fill("#ed-title", "새 글: 구조 해석 101");
    assert.equal(await page.inputValue("#ed-slug"), "새-글-구조-해석-101");
    await page.fill("#ed-desc", "자동으로 만들어진 슬러그와 날짜를 확인하는 글입니다.");
    await page.fill("#ed-tags", "구조공학, 테스트");
    await page.fill("#ed-body", "초안 본문입니다.");
    await page.keyboard.press("Control+s");
    await page.locator('#editor-status[data-tone="success"]').waitFor();

    const [commit] = commits;
    assert.equal(commit.path, `${DIR}/새-글-구조-해석-101.mdx`);
    assert.equal(commit.message, "New post: 새 글: 구조 해석 101");
    assert.match(commit.text, /^pubDate: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/m);
    assert.match(commit.text, /^tags: \["구조공학","테스트"\]$/m);
    assert.match(commit.text, /^draft: true$/m);
    assert.match(commit.text, /^verified: false$/m);
  });

  it("blocks a new post whose slug already exists", async () => {
    await page.click("#new-btn");
    await page.locator("#view-editor:not([hidden])").waitFor();
    await page.fill("#ed-title", "Eureka");
    await page.fill("#ed-slug", "eureka");
    assert.match(await page.locator("#audit-list").textContent(), /같은 주소의 글이 이미 있습니다/);
  });

  it("reports a conflict instead of overwriting someone else's change", async () => {
    await openPost(page);
    repo.set(`${DIR}/eureka.mdx`, { text: KOREAN_POST.replace("천천히", "느리게"), sha: "sha-other" });
    await page.fill("#ed-desc", "다른 곳에서 동시에 고친 경우를 확인하는 설명입니다.");
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="error"]').waitFor();
    assert.match(await page.locator("#editor-status").textContent(), /자동 저장/);
    assert.equal(repo.get(`${DIR}/eureka.mdx`).sha, "sha-other");

    // Following the hint (back to the list, reopen) must offer the autosave.
    await page.click("#back-btn");
    await page.locator("#view-list:not([hidden])").waitFor();
    // The list reloads asynchronously; the badge appears once it has.
    await page.locator(".badge", { hasText: "자동 저장본" }).waitFor();
    assert.equal(await page.locator(".badge", { hasText: "자동 저장본" }).count(), 1, "the list marks the post");
    await page.locator(".post-open").first().click();
    await page.locator("#choice-dialog[open]").waitFor();
    assert.match(await page.locator("#choice-message").textContent(), /자동 저장된 내용/);
    await page.click("#choice-restore");
    await page.locator("#editor-status", { hasText: "자동 저장본" }).waitFor();
    assert.equal(await page.inputValue("#ed-desc"), "다른 곳에서 동시에 고친 경우를 확인하는 설명입니다.");

    // Saving now merges: the other device's body change is kept, not reverted.
    repo.set(`${DIR}/eureka.mdx`, { text: KOREAN_POST.replace("천천히", "느리게").replace("## 현실의 발견", "다른 기기에서 쓴 문단.\n\n## 현실의 발견"), sha: "sha-other-2" });
    await page.click("#back-btn");
    await page.locator(".post-open").first().click();
    await page.locator("#choice-dialog[open]").waitFor();
    await page.click("#choice-restore");
    await page.locator("#editor-status", { hasText: "합쳐 불러왔습니다" }).waitFor();
    assert.match(await page.inputValue("#ed-body"), /다른 기기에서 쓴 문단/, "remote body taken where only GitHub changed it");
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    const saved = repo.get(`${DIR}/eureka.mdx`).text;
    assert.match(saved, /다른 기기에서 쓴 문단/);
    assert.match(saved, /다른 곳에서 동시에 고친 경우/);
  });

  it("asks before replacing a body both sides changed, and keeps an autosave on 나중에", async () => {
    await openPost(page);
    await page.fill("#ed-body", `${await page.inputValue("#ed-body")}\n\n이 기기에서 쓴 문단.`);
    await page.waitForTimeout(1000); // autosave debounce
    await page.click("#back-btn");
    await page.locator(".post-open").first().click();
    await page.locator("#choice-dialog[open]").waitFor();
    await page.click("#choice-later");
    await page.locator("#choice-dialog:not([open])").waitFor({ state: "attached" });
    assert.equal((await autosaves(page, `${DIR}/eureka.mdx`)).length, 1, "나중에 keeps it");

    repo.set(`${DIR}/eureka.mdx`, { text: `${KOREAN_POST}\n다른 기기에서 쓴 문단.\n`, sha: "sha-other" });
    await page.click("#back-btn");
    await page.locator(".post-open").first().click();
    await page.locator("#choice-dialog[open]").waitFor();
    await page.click("#choice-restore");
    await page.locator("#editor-status", { hasText: "GitHub의 본문도 그사이 바뀌었습니다" }).waitFor();
    page.__dialogs.length = 0;
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.ok(page.__dialogs.some((m) => m.includes("GitHub의 본문이 그사이 바뀌었습니다")), "the overwrite is confirmed");
  });

  it("blocks Markdown that MDX can't parse and points at the field", async () => {
    await openPost(page);
    const body = await page.inputValue("#ed-body");
    await page.fill("#ed-body", `${body}\n\n<!-- 나중에 그림 추가 -->\n`);
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="error"]').waitFor();
    assert.match(await page.locator("#audit-list").textContent(), /MDX 문법 오류/);
    assert.equal(await page.getAttribute("#ed-body", "aria-invalid"), "true");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "ed-body");
    assert.equal(commits.length, 0);
  });

  it("won't leave the editor while a save is in flight", async () => {
    putDelay = 1500;
    await openPost(page);
    await page.fill("#ed-desc", "저장 중에 목록으로 나가려는 경우를 확인하는 설명입니다.");
    await page.click("#save-btn");
    await page.click("#back-btn");
    await page.locator("#editor-status", { hasText: "저장이 끝날 때까지" }).waitFor();
    assert.equal(await page.locator("#view-editor").isVisible(), true);
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.deepEqual(commits.map((c) => c.path), [`${DIR}/eureka.mdx`]);
  });

  it("refuses to save a post pointing at images that aren't in the repository", async () => {
    repo.set("public/images/eureka/kept-11111111.webp", { text: "", sha: "img1" });
    await openPost(page);
    const body = await page.inputValue("#ed-body");
    // e.g. an autosave restored after a reload: the image bytes were never uploaded.
    await page.fill("#ed-body", `${body}\n\n![사라진 사진](/blog/images/eureka/gone-22222222.webp)\n`);
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="error"]').waitFor();
    assert.match(await page.locator("#editor-status").textContent(), /gone-22222222\.webp/);
    assert.equal(commits.length, 0);

    await page.fill("#ed-body", `${body}\n\n![남은 사진](/blog/images/eureka/kept-11111111.webp)\n`);
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.deepEqual(commits.map((c) => c.path), [`${DIR}/eureka.mdx`]);
  });

  it("deletes only after the title is typed back", async () => {
    await openPost(page);
    page.__promptAnswer = "틀린 제목";
    await page.click("#delete-btn");
    await page.locator('#editor-status[data-tone="error"]', { hasText: "제목이 일치하지 않아" }).waitFor();
    assert.equal(commits.length, 0);
    page.__promptAnswer = "'유레카' 순간의 진실";
    await page.click("#delete-btn");
    await page.locator(".empty").waitFor();
    assert.deepEqual(commits.map((c) => c.method), ["DELETE"]);
    await page.locator("#list-status", { hasText: "“'유레카' 순간의 진실” 글을 삭제했습니다." }).waitFor();
  });

  it("previews in a sandbox where post HTML cannot run script", async () => {
    await openPost(page);
    await page.fill("#ed-body", '## 미리보기\n\n<img src="x" onerror="parent.document.title=\'pwned\'">\n\n<script>parent.document.title="pwned"</script>');
    await page.click("#preview-btn");
    const frame = page.frameLocator("#preview-frame");
    await frame.locator("h2").waitFor();
    assert.equal(await frame.locator("h2").textContent(), "미리보기");
    await page.waitForTimeout(300);
    assert.notEqual(await page.title(), "pwned");
  });

  it("has no accessibility violations in the list and editor views", async () => {
    const scan = async () =>
      (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations.map(
        (v) => `${v.id}: ${v.nodes[0]?.target.join(" ")}`,
      );
    assert.deepEqual(await scan(), [], "list view");
    await openPost(page);
    assert.deepEqual(await scan(), [], "editor view");
  });

  it("resizes an uploaded image to WebP and commits it before the post", async () => {
    await openPost(page);
    await page.locator("#ed-body").evaluate((el) => el.setSelectionRange(el.value.length, el.value.length));
    await page.setInputFiles("#image-input", { name: "단면 Photo.png", mimeType: "image/png", buffer: makePng(2400, 1200) });
    await page.locator('#editor-status[data-tone="success"]').waitFor();

    const body = await page.inputValue("#ed-body");
    const match = body.match(/!\[\]\((\/blog\/images\/eureka\/photo-[0-9a-f]{8}\.webp)\)/);
    assert.ok(match, `image markdown inserted: ${body.slice(-120)}`);
    const url = match[1];
    assert.match(await page.locator("#audit-list").textContent(), /설명\(alt\)이 없습니다/, "missing alt blocks saving");
    assert.match(await page.locator("#pending-images").textContent(), /1개/);

    // Caret sits inside the brackets: typing fills the alt text.
    await page.keyboard.type("단면 사진");
    assert.ok((await page.inputValue("#ed-body")).includes(`![단면 사진](${url})`));

    await page.click("#save-btn");
    // The status is already green from "추가됨"; wait for the save itself.
    await page.locator('#editor-status[data-tone="success"]', { hasText: "저장했습니다" }).waitFor();
    assert.deepEqual(commits.map((c) => c.path), [`public${url.replace("/blog", "")}`, `${DIR}/eureka.mdx`]);
    const size = webpSize(commits[0].bytes);
    assert.deepEqual(size, { width: 1600, height: 800 }, "downscaled to 1600px, aspect kept");
    assert.ok(commits[0].bytes.length < 200_000, `WebP is small (${commits[0].bytes.length} bytes)`);
    assert.equal(await page.locator("#pending-images").textContent(), "");
  });

  it("rejects SVG uploads (they could run script on this origin)", async () => {
    await openPost(page);
    const before = await page.inputValue("#ed-body");
    await page.setInputFiles("#image-input", {
      name: "diagram.svg",
      mimeType: "image/svg+xml",
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    });
    await page.locator('#editor-status[data-tone="error"]').waitFor();
    assert.match(await page.locator("#editor-status").textContent(), /SVG/);
    assert.equal(await page.inputValue("#ed-body"), before);
  });

  it("wraps the selection with ⌘/Ctrl+B and ⌘/Ctrl+K", async () => {
    await openPost(page);
    await page.fill("#ed-body", "강조할 단어");
    await page.locator("#ed-body").evaluate((el) => el.setSelectionRange(0, 3));
    await page.keyboard.press("Control+b");
    assert.equal(await page.inputValue("#ed-body"), "**강조할** 단어");
    await page.locator("#ed-body").evaluate((el) => el.setSelectionRange(el.value.length - 2, el.value.length));
    await page.keyboard.press("Control+k");
    assert.equal(await page.inputValue("#ed-body"), "**강조할** [단어](https://)");
    // Ctrl+Z undoes the formatting like any other edit.
    await page.keyboard.press("Control+z");
    assert.equal(await page.inputValue("#ed-body"), "**강조할** 단어");
  });

  it("renders math and pending images in the preview", async () => {
    await openPost(page);
    await page.fill("#ed-body", "## 수식\n\n응력 $\\sigma = E\\varepsilon$\n\n$$\nx^2\n$$\n");
    await page.locator("#ed-body").evaluate((el) => el.setSelectionRange(el.value.length, el.value.length));
    await page.setInputFiles("#image-input", { name: "small.png", mimeType: "image/png", buffer: makePng(40, 20) });
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    await page.click("#preview-btn");
    const frame = page.frameLocator("#preview-frame");
    await frame.locator(".katex").first().waitFor();
    assert.equal(await frame.locator(".katex-display").count(), 1);
    assert.match(await frame.locator("img").first().getAttribute("src"), /^data:image\/(webp|png);base64,/);
    assert.deepEqual(problems, []);
  });

  it("inserts links to numbered equations, figures and tables, and they work in the preview", async () => {
    await openPost(page);
    await page.fill("#ed-body", "본문");
    await page.click('[popovertarget="ref-menu"]');
    assert.equal(await page.locator("#ref-empty").isVisible(), true, "explains how to number when nothing is numbered");
    await page.keyboard.press("Escape");
    await page.fill("#ed-body", '$$\nx^2 \\tag{3.14}\n$$\n\n\n\n<Figure src="/blog/og/index.png" alt="카드" caption="그림 2. 카드" />\n\n**표 1.** 물성\n\n| 기호 | 값 |\n| --- | ---: |\n| E | 30 |');
    // Above the figure, which pushes what is below it down when it loads: the click in the preview could miss.
    await page.locator("#ed-body").evaluate((el) => el.setSelectionRange(el.value.indexOf("<Figure") - 2, el.value.indexOf("<Figure") - 2));
    await page.click('[popovertarget="ref-menu"]');
    assert.deepEqual(await page.locator(".ref-item strong").allTextContents(), ["식 (3.14)", "그림 2", "표 1"]);
    assert.equal(await page.locator("#ref-empty").isVisible(), false);
    const axe = await new AxeBuilder({ page }).include("#ref-menu").analyze();
    assert.deepEqual(axe.violations.map((v) => v.id), []);
    await page.locator(".ref-item").first().click();
    assert.match(await page.inputValue("#ed-body"), /\n\n\[식 \(3\.14\)\]\(#eq-3\.14\)\n\n<Figure/);
    await page.keyboard.type("와 같다");
    assert.match(await page.inputValue("#ed-body"), /#eq-3\.14\)와 같다\n\n<Figure/, "the caret is after the link");

    await page.click("#preview-btn");
    const frame = page.frameLocator("#preview-frame");
    await frame.locator('a[href$="#eq-3.14"]').click();
    await frame.locator('.math-display:target[id="eq-3.14"]').waitFor();
    assert.equal(await frame.locator("figure#fig-2").count(), 1);
    assert.equal(await frame.locator("figure#tbl-1 figcaption").textContent(), "표 1. 물성");
    assert.deepEqual(problems, []);
  });

  it("follows the deploy of the saved commit until it is live", async () => {
    await openPost(page);
    await page.uncheck("#ed-draft");
    await page.check("#ed-verified");
    const long = ["## 하나", "가".repeat(400), "## 둘", "나".repeat(400), "## 셋", "다".repeat(200)].join("\n\n");
    await page.fill("#ed-body", long);
    await page.click("#save-btn");
    await page.locator('#deploy-status[data-tone="success"]').waitFor({ timeout: 20_000 });
    const status = page.locator("#deploy-status");
    assert.match(await status.textContent(), /배포 완료/);
    assert.equal(await status.locator("a", { hasText: "사이트에서 보기" }).getAttribute("href"), "/blog/eureka/");
    assert.equal(await status.locator("a", { hasText: "진행 기록" }).getAttribute("href"), "https://github.com/x/runs/commit-sha1");
    assert.ok(deployPolls >= 3, "polled through queued → running → done");
  });

  it("reports a failed deploy with a link to its log", async () => {
    deployMode = "failure";
    await openPost(page);
    await page.fill("#ed-desc", "배포가 실패하는 경우를 확인하기 위한 설명 문장입니다.");
    await page.click("#save-btn");
    await page.locator('#deploy-status[data-tone="error"]').waitFor({ timeout: 20_000 });
    assert.match(await page.locator("#deploy-status").textContent(), /배포 실패/);
  });

  it("explains how to see deploy status when the token can't read Actions", async () => {
    deployMode = "forbidden";
    await openPost(page);
    await page.fill("#ed-desc", "권한이 없는 토큰으로 저장하는 경우를 확인하는 설명입니다.");
    await page.click("#save-btn");
    await page.locator("#deploy-status", { hasText: "Actions 읽기 권한" }).waitFor();
    assert.equal(commits.length, 1, "the save itself still succeeded");
  });

  it("keeps text typed while a save is in flight as unsaved", async () => {
    putDelay = 1500;
    await openPost(page);
    await page.fill("#ed-body", `${await page.inputValue("#ed-body")}\n\n저장 직전에 쓴 문단.`);
    await page.click("#save-btn");
    await page.locator("#editor-status", { hasText: "저장하는 중" }).waitFor();
    await page.locator("#ed-body").evaluate((el) => el.setSelectionRange(el.value.length, el.value.length));
    await page.keyboard.type(" 저장 중에 이어서 쓴 문장.");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.match(await page.locator("#editor-status").textContent(), /저장하는 동안 고친 내용은 아직 저장되지 않았습니다/);
    assert.doesNotMatch(repo.get(`${DIR}/eureka.mdx`).text, /이어서 쓴 문장/);
    assert.match(await page.title(), /^● /, "the tab title marks unsaved changes");
    putDelay = 0;
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]:not(:has-text("아직 저장되지"))').waitFor();
    assert.match(repo.get(`${DIR}/eureka.mdx`).text, /이어서 쓴 문장/);
    assert.doesNotMatch(await page.title(), /^● /);
  });

  it("locks the editor from the first click of Save, even while the checker loads", async () => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    await page.route(/\/_astro\/content-check\.[^/]*\.js$/, async (route) => {
      await gate;
      await route.continue();
    });
    // A fresh page: the checker is fetched when the editor opens.
    await page.reload();
    await page.fill("#token-input", "test-token");
    await page.click("#login-form button[type=submit]");
    await page.locator(".post-open").first().waitFor();
    await openPost(page);
    await page.fill("#ed-desc", "점검 모듈을 받는 동안 저장을 누른 경우를 확인합니다.");
    await page.click("#save-btn");
    assert.equal(await page.locator("#save-btn").isDisabled(), true);
    await page.click("#back-btn");
    await page.locator("#editor-status", { hasText: "저장이 끝날 때까지" }).waitFor();
    release();
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.equal(pushes.length, 1);
  });

  it("explains a checker that failed to download instead of doing nothing", async () => {
    await page.route(/\/_astro\/content-check\.[^/]*\.js$/, (route) => route.abort("internetdisconnected"));
    await page.reload();
    await page.fill("#token-input", "test-token");
    await page.click("#login-form button[type=submit]");
    await page.locator(".post-open").first().waitFor();
    await openPost(page);
    await page.fill("#ed-desc", "점검 모듈을 받지 못한 경우의 안내를 확인하는 설명입니다.");
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="error"]', { hasText: "새로고침" }).waitFor();
    assert.equal(pushes.length, 0);
    assert.equal(await page.locator("#save-btn").isDisabled(), false);
    assert.equal((await autosaves(page, `${DIR}/eureka.mdx`)).length, 1, "autosaved at once");
    problems.length = 0; // the aborted chunk is logged as an error by design
  });

  it("drops a slow post load once something else was opened", async () => {
    repo.set(`${DIR}/second.mdx`, { text: KOREAN_POST.replace("'유레카' 순간의 진실", "두 번째 글의 제목입니다"), sha: "sha-second" });
    await page.click("#refresh-btn");
    await page.locator(".post-open").nth(1).waitFor();
    await page.route("https://api.github.com/graphql", async (route) => {
      const body = route.request().postData() ?? "";
      if (body.includes("eureka.mdx") && body.includes("Blob")) await new Promise((r) => setTimeout(r, 1500));
      await route.fallback();
    });
    await page.locator(".post-open", { hasText: "유레카" }).click();
    await page.click("#new-btn");
    await page.locator("#view-editor:not([hidden])").waitFor();
    await page.fill("#ed-title", "새로 쓰기 시작한 글");
    await page.waitForTimeout(2000);
    assert.equal(await page.inputValue("#ed-title"), "새로 쓰기 시작한 글", "the late load did not replace the new post");
    assert.equal(await page.locator("#editor-heading").textContent(), "새 글");
  });

  it("returns to the editor with the text intact after the token expires", async () => {
    await openPost(page);
    await page.fill("#ed-body", `${await page.inputValue("#ed-body")}\n\n만료 직전에 쓴 문장.`);
    await page.route("https://api.github.com/graphql", async (route) => {
      if ((route.request().postData() ?? "").includes("qualifiedName")) {
        await page.unroute("https://api.github.com/graphql");
        return route.fulfill({ status: 401, json: { message: "Bad credentials" } });
      }
      await route.fallback();
    });
    await page.click("#save-btn");
    await page.locator("#view-login:not([hidden])").waitFor();
    assert.match(await page.locator("#login-status").textContent(), /편집하던 글로 돌아갑니다/);
    await page.fill("#token-input", "test-token");
    await page.click("#login-form button[type=submit]");
    await page.locator("#view-editor:not([hidden])").waitFor();
    assert.match(await page.inputValue("#ed-body"), /만료 직전에 쓴 문장/);
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.match(repo.get(`${DIR}/eureka.mdx`).text, /만료 직전에 쓴 문장/);
  });

  it("adds several images as separate paragraphs and saves everything in one commit", async () => {
    await openPost(page);
    await page.locator("#ed-body").evaluate((el) => el.setSelectionRange(el.value.length, el.value.length));
    await page.setInputFiles("#image-input", [
      { name: "a.png", mimeType: "image/png", buffer: makePng(60, 30) },
      { name: "b.png", mimeType: "image/png", buffer: makePng(70, 30) },
      { name: "c.png", mimeType: "image/png", buffer: makePng(80, 30) },
    ]);
    await page.locator("#pending-images", { hasText: "3개" }).waitFor();
    const body = await page.inputValue("#ed-body");
    assert.equal(body.match(/^!\[\]\(\/blog\/images\/eureka\/[a-c]-[0-9a-f]{8}\.(?:webp|png)\)$/gm)?.length, 3, body.slice(-300));
    // The caret waits in the first image's alt text.
    await page.keyboard.type("첫 그림");
    assert.match(await page.inputValue("#ed-body"), /!\[첫 그림\]\(\/blog\/images\/eureka\/a-/);
    await page.fill("#ed-body", (await page.inputValue("#ed-body")).replace(/!\[\]/g, "![그림]"));
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]', { hasText: "저장했습니다" }).waitFor();
    assert.equal(pushes.length, 1, "one commit, so one deploy");
    assert.equal(pushes[0].paths.length, 4);
  });

  it("pastes text when the clipboard also holds a picture of it (spreadsheets)", async () => {
    await openPost(page);
    await page.fill("#ed-body", "");
    await page.locator("#ed-body").evaluate((el) => {
      const data = new DataTransfer();
      data.setData("text/plain", "하중\t120\tkN");
      data.items.add(new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    assert.equal(await page.locator("#pending-images").textContent(), "", "no image was queued");
  });

  it("refuses a cover image that isn't in the repository", async () => {
    repo.delete("public/images/cover.png");
    await openPost(page);
    await page.fill("#ed-desc", "표지 이미지가 저장소에 없는 경우를 확인하는 설명입니다.");
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="error"]', { hasText: "cover.png" }).waitFor();
    assert.equal(pushes.length, 0);
  });

  it("renames a draft in one commit and dates it when it is published", async () => {
    await openPost(page);
    assert.equal(await page.locator("#slug-field").isVisible(), true, "a draft's address can still change");
    await page.fill("#ed-slug", "eureka-moment");
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.deepEqual(pushes.at(-1).paths, [`${DIR}/eureka-moment.mdx`, `${DIR}/eureka.mdx`]);
    assert.ok(repo.has(`${DIR}/eureka-moment.mdx`) && !repo.has(`${DIR}/eureka.mdx`));

    await page.uncheck("#ed-draft");
    await page.check("#ed-verified");
    assert.equal(await page.locator("#publish-now-wrap").isVisible(), true);
    const long = ["## 하나", "가".repeat(400), "## 둘", "나".repeat(400), "## 셋", "다".repeat(200)].join("\n\n");
    await page.fill("#ed-body", long);
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]', { hasText: "배포가 끝나면" }).waitFor();
    const published = repo.get(`${DIR}/eureka-moment.mdx`).text;
    assert.doesNotMatch(published, /^pubDate: 2026-04-15T18:00:00\+09:00$/m, "not the day the draft was started");
    const pub = new Date(published.match(/^pubDate: (.+)$/m)[1]);
    assert.ok(Math.abs(Date.now() - pub.valueOf()) < 60_000);
    assert.equal(await page.locator("#slug-field").isVisible(), false, "a published address is permanent");
  });

  it("deletes a post together with its own images", async () => {
    repo.set("public/images/eureka/a-11111111.webp", { text: "", sha: "i1" });
    repo.set("public/images/eureka/shared-22222222.webp", { text: "", sha: "i2" });
    repo.set(`${DIR}/other.mdx`, { text: KOREAN_POST.replace("영화 속", "![공유](/blog/images/eureka/shared-22222222.webp)\n\n영화 속"), sha: "o1" });
    await page.click("#refresh-btn");
    await page.locator(".post-open").nth(1).waitFor();
    await page.locator(".post-open").first().click();
    await page.locator("#view-editor:not([hidden])").waitFor();
    page.__promptAnswer = await page.inputValue("#ed-title");
    await page.click("#delete-btn");
    await page.locator("#list-status", { hasText: "글과 이미지 1개를 삭제했습니다" }).waitFor();
    assert.equal(pushes.length, 1);
    assert.ok(!repo.has("public/images/eureka/a-11111111.webp"), "its own image is gone");
    assert.ok(repo.has("public/images/eureka/shared-22222222.webp"), "an image another post uses stays");
  });

  it("never commits a JPEG's EXIF metadata (GPS)", async () => {
    await openPost(page);
    const jpeg = Buffer.from(
      await page.evaluate(async () => {
        const canvas = new OffscreenCanvas(320, 200);
        const ctx = canvas.getContext("2d");
        for (let i = 0; i < 2000; i++) {
          ctx.fillStyle = `hsl(${i % 360} 70% ${30 + (i % 40)}%)`;
          ctx.fillRect((i * 37) % 320, (i * 53) % 200, 6, 6);
        }
        const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.4 });
        return [...new Uint8Array(await blob.arrayBuffer())];
      }),
    );
    // Splice an APP1 "Exif" segment (with a GPS tag id) right after SOI.
    const exifPayload = Buffer.concat([Buffer.from("Exif\0\0II*\0\x08\0\0\0\x01\0\x25\x88\x04\0\x01\0\0\0\x1a\0\0\0\0\0\0\0", "latin1")]);
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([0, exifPayload.length + 2]), exifPayload]);
    const withExif = Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
    assert.ok(withExif.includes(Buffer.from("Exif")));
    await page.locator("#ed-body").evaluate((el) => el.setSelectionRange(el.value.length, el.value.length));
    await page.setInputFiles("#image-input", { name: "photo.jpg", mimeType: "image/jpeg", buffer: withExif });
    await page.locator("#pending-images", { hasText: "1개" }).waitFor();
    await page.keyboard.type("사진");
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]', { hasText: "저장했습니다" }).waitFor();
    const image = commits.find((c) => c.path.startsWith("public/images/"));
    assert.ok(image, "image committed");
    assert.ok(!image.bytes.includes(Buffer.from("Exif")), "no EXIF in the committed file");
  });

  it("previews code, footnotes and MDX the way the site renders them", async () => {
    await openPost(page);
    await page.fill(
      "#ed-body",
      '## 코드\n\n```python\nimport numpy as np\nexport_value = 1\n```\n\n본문에 각주가 있다[^출처].\n\n강도 24~30 MPa, 두께 150~200 mm, ~~취소(strike)~~는\n\n<Callout type="tip">\n팁 내용\n</Callout>\n\n[^출처]: 출처 설명.\n',
    );
    await page.click("#preview-btn");
    const frame = page.frameLocator("#preview-frame");
    await frame.locator("pre").waitFor();
    assert.match(await frame.locator("pre").textContent(), /import numpy as np\nexport_value = 1/, "code lines are never stripped as MDX imports");
    assert.equal(await frame.locator("sup.fn-ref a").textContent(), "1");
    assert.match(await frame.locator(".footnotes li").textContent(), /출처 설명/);
    assert.equal(await frame.locator(".callout-tip strong").textContent(), "팁");
    assert.deepEqual(await frame.locator("del").allTextContents(), ["취소(strike)"], "a range's ~ strikes nothing through");
    // An in-page link stays in the preview (it used to load the admin there).
    await frame.locator("sup.fn-ref a").click();
    await frame.locator(".footnotes li#fn-1:target").waitFor();
    const box = await page.locator("#preview-dialog").boundingBox();
    const width = await page.evaluate(() => document.documentElement.clientWidth);
    // Centred (within the scrollbar gutter's few pixels), not pinned top-left.
    assert.ok(Math.abs(box.x + box.width / 2 - width / 2) < 12 && box.y > 10, `the dialog is centred (${JSON.stringify(box)} in ${width})`);
  });

  it("points each finding at its body line and jumps there on click", async () => {
    await openPost(page);
    await page.fill("#ed-body", "첫 줄\n\n셋째 줄 — 대시\n");
    const finding = page.locator("#audit-list button.finding", { hasText: "em dash" });
    assert.match(await finding.textContent(), /^본문 3행/);
    await finding.click();
    const selection = await page.locator("#ed-body").evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd));
    assert.equal(selection, "셋째 줄 — 대시");
    assert.match(await page.locator("#audit-list").textContent(), /em dash\(—\)가 있습니다/, "messages are Korean");
  });

  it("shows what publishing a draft will require", async () => {
    await openPost(page);
    const checklist = page.locator("#publish-checklist");
    assert.match(await checklist.textContent(), /발행 준비: ○ 본문 \d+\/900자 · ○ "## " 절 1\/3개 · ○ 사실 확인/);
    await page.check("#ed-verified");
    assert.match(await checklist.textContent(), /✓ 사실 확인/);
  });

  it("goes back from the editor to the list with the browser's Back", async () => {
    await openPost(page);
    await page.goBack();
    await page.locator("#view-list:not([hidden])").waitFor();
    assert.match(page.url(), /\/blog\/admin\/$/, "still in the admin");
    assert.equal(await page.locator("#whoami").isVisible(), true, "still signed in");
  });

  it("formats with the toolbar, filters the list by status and suggests tags", async () => {
    await openPost(page);
    await page.fill("#ed-body", "강조할 단어");
    await page.locator("#ed-body").evaluate((el) => el.setSelectionRange(0, 3));
    await page.click('[data-format="bold"]');
    assert.equal(await page.inputValue("#ed-body"), "**강조할** 단어");
    await page.locator("#ed-body").evaluate((el) => el.setSelectionRange(0, 0));
    await page.click('[data-format="h2"]');
    assert.equal(await page.inputValue("#ed-body"), "## **강조할** 단어");
    assert.equal(await page.locator("#tag-options option").count(), 2);
    await page.fill("#ed-body", "");
    await page.click('[data-format="math"]');
    assert.equal(await page.inputValue("#ed-body"), "$$\nE = mc^2\n$$\n\n");
    await page.keyboard.type("\\sigma = E\\varepsilon");
    assert.match(await page.inputValue("#ed-body"), /^\$\$\n\\sigma = E\\varepsilon\n\$\$/, "the TeX placeholder is selected");
    await page.locator("#ed-body").evaluate((el) => el.setSelectionRange(el.value.length, el.value.length));
    await page.click('[data-format="table"]');
    assert.match(await page.inputValue("#ed-body"), /\| 항목 \| 값 \(단위\) \|\n\| --- \| ---: \|/);

    page.__dialogs.length = 0;
    await page.click("#back-btn");
    repo.set(`${DIR}/live.mdx`, { text: KOREAN_POST.replace("draft: true", "draft: false"), sha: "live1" });
    await page.click("#refresh-btn");
    await page.locator(".post-open").nth(1).waitFor();
    await page.click('[data-filter="draft"]');
    assert.equal(await page.locator(".post-open").count(), 1);
    assert.match(await page.locator("#list-status").textContent(), /2개 중 1개/);
    assert.match(await page.locator('[data-filter="live"]').textContent(), /발행 1/);
  });

  it("refuses to run in a window another page opened or navigated", async () => {
    // A script on a post page (e.g. Disqus) keeping a handle to the admin
    // could read the token as it is typed.
    const opener = await page.context().newPage();
    await opener.goto(`${server.origin}/blog/`);
    const [popup] = await Promise.all([
      opener.waitForEvent("popup"),
      opener.evaluate(() => void window.open("/blog/admin/")),
    ]);
    await popup.waitForLoadState();
    assert.match(await popup.locator("body").textContent(), /다른 페이지가 연 창/);
    assert.equal(await popup.locator("#token-input").count(), 0);

    // Even with the opener link cut, arriving from another page of the site is refused.
    await opener.evaluate(() => (location.href = "/blog/admin/"));
    await opener.waitForURL("**/blog/admin/");
    assert.match(await opener.locator("body").textContent(), /다른 페이지가 연 창/);
    await opener.close();
    await popup.close();
  });

  it("never puts the token in Web Storage, and removes tokens older versions stored", async () => {
    // Web Storage is shared with every page on the github.io origin, including
    // post pages running Disqus's third-party script.
    const stored = await page.evaluate(() => [sessionStorage.getItem("blog-admin:token"), localStorage.getItem("blog-admin:token")]);
    assert.deepEqual(stored, [null, null]);
    await page.evaluate(() => {
      localStorage.setItem("blog-admin:token", "legacy");
      sessionStorage.setItem("blog-admin:token", "legacy");
    });
    await page.reload();
    await page.locator("#view-login:not([hidden])").waitFor();
    const after = await page.evaluate(() => [sessionStorage.getItem("blog-admin:token"), localStorage.getItem("blog-admin:token")]);
    assert.deepEqual(after, [null, null]);
  });

  it("never overwrites an autosave left with 나중에, however often", async () => {
    const start = async (title, body) => {
      await page.click("#new-btn");
      await page.locator("#view-editor:not([hidden])").waitFor();
      for (const _ of await autosaves(page, "new")) {
        await page.locator("#choice-dialog[open]").waitFor();
        await page.click("#choice-later");
      }
      await editorReady(page);
      await page.fill("#ed-title", title);
      await page.fill("#ed-body", body);
      await page.waitForTimeout(AUTOSAVED);
      await page.click("#back-btn");
      await page.locator("#draft-banner", { hasText: title }).waitFor();
    };
    await start("첫째 초안", "첫째 초안의 본문");
    await start("둘째 초안", "둘째 초안의 본문");
    await start("셋째 초안", "셋째 초안의 본문");
    assert.match(await page.locator("#draft-banner").textContent(), /외 2개/);

    // Newest first; throwing one away leaves the others.
    await page.click("#new-btn");
    const message = page.locator("#choice-message");
    await message.filter({ hasText: "3개 중 1번째: “셋째 초안”" }).waitFor();
    await page.click("#choice-discard");
    await message.filter({ hasText: "3개 중 2번째: “둘째 초안”" }).waitFor();
    await page.click("#choice-later");
    await message.filter({ hasText: "3개 중 3번째: “첫째 초안”" }).waitFor();
    await page.click("#choice-restore");
    await page.locator("#editor-status", { hasText: "불러왔습니다" }).waitFor();
    assert.equal((await page.inputValue("#ed-body")).trim(), "첫째 초안의 본문");
    assert.deepEqual((await autosaves(page, "new")).map((a) => /본문/.test(a.text) && a.text.match(/(.째) 초안의/)[1]).sort(), ["둘째", "첫째"]);
  });

  it("still offers an autosave left with 나중에 after another edit was saved, and drops it with the post", async () => {
    await openPost(page);
    await page.fill("#ed-body", `${await page.inputValue("#ed-body")}\n\n아직 저장하지 않은 문단.`);
    await page.waitForTimeout(AUTOSAVED);
    await reopenAfterReload(page);
    await page.click("#choice-later");
    await editorReady(page);
    await page.fill("#ed-desc", "나중에를 고른 뒤 설명만 고쳐서 저장하는 경우입니다.");
    await page.fill("#ed-slug", "eureka-moment"); // the autosave follows a rename
    await page.waitForTimeout(AUTOSAVED);
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    await page.click("#back-btn");
    await page.locator(".badge", { hasText: "자동 저장본" }).waitFor();
    await page.locator(".post-open").first().click();
    await page.locator("#choice-dialog[open]").waitFor();
    await page.click("#choice-restore");
    await page.locator("#editor-status", { hasText: "합쳐 불러왔습니다" }).waitFor();
    assert.match(await page.inputValue("#ed-body"), /아직 저장하지 않은 문단/);
    assert.equal(await page.inputValue("#ed-desc"), "나중에를 고른 뒤 설명만 고쳐서 저장하는 경우입니다.");
    assert.equal(await page.inputValue("#ed-slug"), "eureka-moment", "the old address does not come back");

    page.__promptAnswer = await page.inputValue("#ed-title");
    await page.click("#delete-btn");
    await page.locator("#list-status", { hasText: "삭제했습니다" }).waitFor();
    assert.deepEqual(await autosaves(page, `${DIR}/eureka-moment.mdx`), []);
  });

  it("keeps two tabs' new posts apart", async () => {
    const other = await page.context().newPage();
    await other.route("https://cdn.jsdelivr.net/**", (route) => route.fulfill({ status: 200, contentType: "text/css", body: "" }));
    await installFakeGitHub(other);
    await other.goto(`${server.origin}/blog/admin/`);
    await signIn(other);
    for (const tab of [page, other]) {
      await tab.click("#new-btn");
      await tab.locator("#view-editor:not([hidden])").waitFor();
    }
    await page.fill("#ed-body", "첫 탭의 본문");
    await other.fill("#ed-body", "다른 탭의 본문");
    await page.waitForTimeout(AUTOSAVED);
    const bodies = async () => (await autosaves(page, "new")).map((a) => a.text.trim().split("\n").at(-1)).sort();
    assert.deepEqual(await bodies(), ["다른 탭의 본문", "첫 탭의 본문"]);

    // A third session throwing both away can't take them from tabs still editing.
    const third = await page.context().newPage();
    await third.goto(`${server.origin}/blog/admin/`);
    await third.evaluate(() => localStorage.clear());
    await page.waitForTimeout(300);
    assert.deepEqual(await bodies(), ["다른 탭의 본문", "첫 탭의 본문"]);
    await third.close();
    await other.close();
  });

  it("keeps asking about a two-sided body conflict after a reload", async () => {
    await openPost(page);
    await page.fill("#ed-body", `${await page.inputValue("#ed-body")}\n\n이 기기에서 쓴 문단.`);
    await page.waitForTimeout(AUTOSAVED);
    const theirs = `${KOREAN_POST}\n다른 기기에서 쓴 문단.\n`;
    repo.set(`${DIR}/eureka.mdx`, { text: theirs, sha: "sha-other" });
    const warning = page.locator("#editor-status", { hasText: "GitHub의 본문도 그사이 바뀌었습니다" });
    for (const remote of [theirs, theirs, theirs.replace("천천히", "느리게")]) {
      repo.set(`${DIR}/eureka.mdx`, { text: remote, sha: gitBlobSha(Buffer.from(remote)) });
      await reopenAfterReload(page);
      await page.click("#choice-restore");
      await warning.waitFor();
      await page.waitForTimeout(AUTOSAVED);
    }
    page.__dialogs.length = 0;
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.ok(page.__dialogs.some((m) => m.includes("GitHub의 본문이 그사이 바뀌었습니다")), "the overwrite is confirmed");
  });

  it("still offers the autosave of a post deleted from another device", async () => {
    await openPost(page);
    await page.fill("#ed-body", "지운 글에 쓰던 문단.");
    await page.waitForTimeout(AUTOSAVED);
    repo.delete(`${DIR}/eureka.mdx`);
    await page.click("#back-btn");
    await page.locator("#draft-banner", { hasText: "유레카" }).getByRole("button").click();
    await page.locator("#choice-dialog[open]").waitFor();
    await page.click("#choice-restore");
    await page.locator("#editor-status", { hasText: "불러왔습니다" }).waitFor();
    assert.equal((await page.inputValue("#ed-body")).trim(), "지운 글에 쓰던 문단.");
    assert.equal(await page.inputValue("#ed-slug"), "eureka");
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.match(commits[0].text, /^series: "?발견 시리즈"?$/m, "fields the form doesn't show survive");
  });

  it("autosaves the last words when the page is closed right after typing", async () => {
    await openPost(page);
    await page.fill("#ed-body", "닫기 직전에 쓴 문장.");
    await page.reload();
    assert.match((await autosaves(page, `${DIR}/eureka.mdx`))[0]?.text ?? "", /닫기 직전에 쓴 문장/);
  });

  it("restores a removed cover image as removed", async () => {
    await openPost(page);
    await page.fill("#ed-image-url", "");
    await page.fill("#ed-image-alt", "");
    await page.waitForTimeout(AUTOSAVED);
    await reopenAfterReload(page);
    await page.click("#choice-restore");
    await page.locator("#editor-status", { hasText: "불러왔습니다" }).waitFor();
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.doesNotMatch(commits[0].text, /^image:/m);
    assert.match(commits[0].text, /^series: "발견 시리즈"$/m, "unknown keys kept");
  });

  it("treats a changed draft address as an unsaved change and restores it", async () => {
    await openPost(page);
    await page.fill("#ed-slug", "eureka-moment");
    assert.match(await page.title(), /^● /);
    const asked = page.waitForEvent("dialog");
    await page.click("#back-btn"); // at once: leaving writes the autosave itself
    assert.match((await asked).message(), /저장하지 않은 변경 사항/);
    await page.locator(".badge", { hasText: "자동 저장본" }).waitFor();
    await reopenAfterReload(page);
    await page.click("#choice-restore");
    await page.locator("#editor-status", { hasText: "불러왔습니다" }).waitFor();
    assert.equal(await page.inputValue("#ed-slug"), "eureka-moment");
  });

  it("drops the autosave when the edit is undone", async () => {
    await openPost(page);
    const desc = await page.inputValue("#ed-desc");
    await page.fill("#ed-desc", "잠깐 고쳤다가 되돌리는 설명입니다.");
    await page.waitForTimeout(AUTOSAVED);
    assert.equal((await autosaves(page, `${DIR}/eureka.mdx`)).length, 1);
    await page.fill("#ed-desc", desc);
    await page.waitForTimeout(AUTOSAVED);
    assert.deepEqual(await autosaves(page, `${DIR}/eureka.mdx`), []);
  });

  it("says so when the browser can't store the autosave", async () => {
    await openPost(page);
    await page.fill("#ed-desc", "저장 공간이 가득 차기 전에 고친 설명입니다.");
    await page.waitForTimeout(AUTOSAVED);
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException("full", "QuotaExceededError");
      };
    });
    await page.fill("#ed-desc", "저장 공간이 가득 찬 뒤에 고친 설명입니다.");
    await page.locator('#editor-status[data-tone="error"]', { hasText: "자동 저장하지 못했습니다" }).waitFor();
    assert.match((await autosaves(page, `${DIR}/eureka.mdx`))[0].text, /가득 차기 전/, "the last stored text survives");
    const asked = page.waitForEvent("dialog");
    await page.click("#back-btn");
    assert.match((await asked).message(), /나가면 사라집니다/);
  });

  for (const how of ["abort", "502"]) {
    it(`recognises its own commit when the reply is lost (${how})`, async () => {
      await page.click("#new-btn");
      await page.locator("#view-editor:not([hidden])").waitFor();
      await page.fill("#ed-title", "응답을 잃은 글");
      await page.fill("#ed-desc", "커밋은 되었지만 응답을 받지 못한 경우를 확인합니다.");
      await page.fill("#ed-tags", "테스트");
      await page.fill("#ed-body", "초안 본문입니다.");
      loseReply = how;
      await page.click("#save-btn");
      await page.locator('#editor-status[data-tone="success"]').waitFor();
      assert.equal(pushes.length, 1);
      await page.click("#back-btn");
      await page.locator(".post-open", { hasText: "응답을 잃은 글" }).waitFor();
      assert.equal(await page.locator("#draft-banner").isVisible(), false);
      problems.length = 0;
    });
  }

  it("continues from a commit it could only confirm at the next save", async () => {
    await openPost(page);
    await page.fill("#ed-body", "처음 저장한 본문.");
    // Offline from the lost reply on, reads included.
    let offline = false;
    await page.route("https://api.github.com/graphql", async (route) => {
      if (offline) return route.abort("internetdisconnected");
      if ((route.request().postData() ?? "").includes("createCommitOnBranch")) offline = loseReply !== null;
      await route.fallback();
    });
    loseReply = "abort";
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="error"]').waitFor();
    assert.equal(pushes.length, 1);
    await page.fill("#ed-body", "처음 저장한 본문. 그 뒤에 이어 쓴 문장.");
    // Still offline: this failure must not make it forget the first save.
    await page.click("#save-btn");
    await page.locator("#save-btn:not([disabled])").waitFor();
    await page.locator('#editor-status[data-tone="error"]').waitFor();
    offline = false;
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.equal(pushes.length, 2);
    assert.match(repo.get(`${DIR}/eureka.mdx`).text, /이어 쓴 문장/);
    assert.deepEqual(await autosaves(page, `${DIR}/eureka.mdx`), []);
  });

  it("republishes a draft that carries an old updatedDate", async () => {
    const long = ["## 하나", "가".repeat(400), "## 둘", "나".repeat(400), "## 셋", "다".repeat(200)].join("\n\n");
    repo.set(`${DIR}/eureka.mdx`, {
      text: KOREAN_POST.replace("tags:", "updatedDate: 2026-05-01T18:00:00+09:00\ntags:").replace(/영화 속[\s\S]*$/, `${long}\n`),
      sha: "sha-old",
    });
    await openPost(page);
    await page.check("#ed-verified");
    await page.uncheck("#ed-draft");
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.equal(pushes.length, 1);
    assert.doesNotMatch(commits[0].text, /^updatedDate:/m);
  });

  it("blocks publishing links to posts that aren't there, but not saving a draft", async () => {
    const long = ["## 하나", "가".repeat(400), "## 둘", "나".repeat(400), "## 셋", "[자기 글](/blog/eureka/), [다른 글](/blog/later/) ".repeat(9)].join("\n\n");
    await openPost(page);
    await page.fill("#ed-body", long);
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.equal(pushes.length, 1, "a draft may link ahead");

    await page.check("#ed-verified");
    await page.uncheck("#ed-draft");
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="error"]', { hasText: "점검 오류" }).waitFor();
    assert.match(await page.locator("#audit-list").textContent(), /\/blog\/later\//);
    assert.equal(pushes.length, 1);

    // Published from another device meanwhile: the stale list doesn't block it.
    repo.set(`${DIR}/later.mdx`, { text: KOREAN_POST.replace("draft: true", "draft: false"), sha: "sha-later" });
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.equal(pushes.length, 2);

    // A #section is checked against the headings the linked post really has.
    await page.fill("#ed-body", `${long}\n\n[없는 절](/blog/later/#없는-절)`);
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="error"]', { hasText: "점검 오류" }).waitFor();
    assert.match(await page.locator("#audit-list").textContent(), /본문 13행\/blog\/later\/ 글에 #없는-절 절이 없습니다/);
    assert.equal(pushes.length, 2);
    await page.fill("#ed-body", `${long}\n\n[있는 절](/blog/later/#현실의-발견), [이 글의 절](/blog/eureka/#둘)`);
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.equal(pushes.length, 3);
  });

  it("won't delete or unpublish a post that another published post links to", async () => {
    repo.set(`${DIR}/beam.mdx`, { text: publishedPost("보의 처짐을 다룬 글"), sha: "beam0" });
    const linking = publishedPost("그 글로 링크하는 글", `${LONG}\n\n[보의 처짐](/blog/beam/)과 [둘째 절](/blog/beam/#둘)을 보라.`);
    repo.set(`${DIR}/linking.mdx`, { text: linking, sha: "link0" });
    await openTitled(page, "보의 처짐을 다룬 글");
    const refused = page.locator('#editor-status[data-tone="error"]');

    page.__promptAnswer = "보의 처짐을 다룬 글";
    await page.click("#delete-btn");
    await refused.filter({ hasText: "삭제하지 않았습니다" }).waitFor();
    assert.match(await refused.textContent(), /^“그 글로 링크하는 글” 글 본문 13행에 이 글로 가는 링크가 있어/);
    assert.deepEqual(page.__dialogs, [], "the title isn't asked for when the post can't be deleted");

    await page.check("#ed-draft");
    await page.click("#save-btn");
    await refused.filter({ hasText: "초안으로 돌리지 않았습니다" }).waitFor();
    assert.match(await refused.textContent(), /^“그 글로 링크하는 글” 글 본문 13행에 이 글로 가는 링크가 있어/);
    assert.equal(pushes.length, 0);

    // Once the other post no longer links here (fixed on another device, so
    // the list this tab holds is older), the post can go.
    repo.set(`${DIR}/linking.mdx`, { text: linking.replace(/\n\n\[보의 처짐\].*/, ""), sha: "link1" });
    await page.click("#delete-btn");
    await page.locator("#list-status", { hasText: "“보의 처짐을 다룬 글” 글을 삭제했습니다." }).waitFor();
    assert.deepEqual(pushes.map((push) => push.paths), [[`${DIR}/beam.mdx`]]);
  });

  it("asks before a section another post links to goes away, then says which post to fix", async () => {
    repo.set(`${DIR}/beam.mdx`, { text: publishedPost("보의 처짐을 다룬 글"), sha: "beam0" });
    repo.set(`${DIR}/linking.mdx`, {
      text: publishedPost("그 글로 링크하는 글", `${LONG}\n\n[보의 처짐](/blog/beam/)과 [둘째 절](/blog/beam/#둘)을 보라.`),
      sha: "link0",
    });
    await openTitled(page, "보의 처짐을 다룬 글");
    await page.fill("#ed-body", LONG.replace("## 둘", "## 둘째"));

    page.__refuse = /다른 글이 링크하고 있는 절/;
    await page.click("#save-btn");
    await page.locator("#editor-status", { hasText: "저장하지 않았습니다" }).waitFor();
    assert.match(page.__dialogs.at(-1), /^다른 글이 링크하고 있는 절[\s\S]*\n“그 글로 링크하는 글” 글 본문 13행\(#둘\)\n/);
    assert.equal(pushes.length, 0);

    // The other post can't be fixed first (its new target doesn't exist yet),
    // so this save goes through once the author agrees.
    page.__refuse = null;
    await page.click("#save-btn");
    const saved = page.locator('#editor-status[data-tone="success"]');
    await saved.waitFor();
    assert.match(await saved.textContent(), /이제 “그 글로 링크하는 글” 글 본문 13행\(#둘\)의 링크를 .*고치거나 지워 주세요/);
    assert.equal(pushes.length, 1);

    await page.click("#back-btn");
    await page.locator(".post-open", { hasText: "그 글로 링크하는 글" }).click();
    await page.locator("#view-editor:not([hidden])").waitFor();
    await editorReady(page);
    await page.fill("#ed-body", (await page.inputValue("#ed-body")).replace("#둘", "#둘째"));
    page.__dialogs.length = 0;
    await page.click("#save-btn");
    await saved.waitFor();
    assert.equal(pushes.length, 2);
    assert.doesNotMatch(await saved.textContent(), /이제 /);
    assert.deepEqual(page.__dialogs, []);
  });

  // Each acts on a post that another device linked to after this tab loaded its list.
  for (const [what, act, refusal] of [
    ["deleting a post", () => page.click("#delete-btn"), "삭제하지 않았습니다"],
    [
      "making a post a draft",
      async () => {
        await page.check("#ed-draft");
        await page.click("#save-btn");
      },
      "초안으로 돌리지 않았습니다",
    ],
    [
      "renaming a section",
      async () => {
        page.__refuse = /다른 글이 링크하고 있는 절/;
        await page.fill("#ed-body", LONG.replace("## 둘", "## 둘째"));
        await page.click("#save-btn");
      },
      "저장하지 않았습니다. 절 제목을",
    ],
  ]) {
    it(`sees a link added elsewhere since the list was loaded when ${what}`, async () => {
      repo.set(`${DIR}/beam.mdx`, { text: publishedPost("보의 처짐을 다룬 글"), sha: "beam0" });
      await openTitled(page, "보의 처짐을 다룬 글");
      repo.set(`${DIR}/linking.mdx`, { text: publishedPost("그 글로 링크하는 글", `${LONG}\n\n[둘째 절](/blog/beam/#둘)을 보라.`), sha: "link0" });
      page.__promptAnswer = "보의 처짐을 다룬 글";
      await act();
      await page.locator("#editor-status", { hasText: refusal }).waitFor();
      assert.equal(pushes.length, 0);
    });
  }

  it("won't publish a link to a post unpublished elsewhere since the list was loaded", async () => {
    repo.set(`${DIR}/beam.mdx`, { text: publishedPost("보의 처짐을 다룬 글"), sha: "beam0" });
    repo.set(`${DIR}/other.mdx`, { text: publishedPost("링크를 넣을 글의 제목"), sha: "other0" });
    await openTitled(page, "링크를 넣을 글의 제목");
    repo.set(`${DIR}/beam.mdx`, { text: publishedPost("보의 처짐을 다룬 글").replace("draft: false", "draft: true"), sha: "beam1" });
    await page.fill("#ed-body", `${LONG}\n\n[보의 처짐](/blog/beam/)을 보라.`);
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="error"]', { hasText: "점검 오류" }).waitFor();
    assert.match(await page.locator("#audit-list").textContent(), /본문 13행\/blog\/beam\/로 가는 링크가 있지만 발행된 글 중에 그 주소가 없습니다/);
    assert.equal(pushes.length, 0);
  });

  it("keeps an image that another post began to use since the list was loaded", async () => {
    const image = "public/images/eureka/beam-11111111.webp";
    repo.set(image, { text: "", sha: "i1" });
    await openPost(page);
    repo.set(`${DIR}/copy.mdx`, { text: KOREAN_POST.replace("영화 속", "![보](/blog/images/eureka/beam-11111111.webp)\n\n영화 속"), sha: "copy0" });
    page.__promptAnswer = "'유레카' 순간의 진실";
    await page.click("#delete-btn");
    await page.locator("#list-status", { hasText: "글을 삭제했습니다" }).waitFor();
    assert.deepEqual(pushes.map((push) => push.paths), [[`${DIR}/eureka.mdx`]]);
    assert.ok(repo.has(image));
  });

  it("doesn't report a draft renamed elsewhere as deleted", async () => {
    await openPost(page);
    repo.set(`${DIR}/eureka-moment.mdx`, { text: KOREAN_POST, sha: "moved0" });
    repo.delete(`${DIR}/eureka.mdx`);
    page.__promptAnswer = "'유레카' 순간의 진실";
    await page.click("#delete-btn");
    await page.locator('#editor-status[data-tone="error"]', { hasText: "그사이 바뀌었거나" }).waitFor();
    assert.equal(await page.locator("#view-editor").isVisible(), true);
    assert.ok(repo.has(`${DIR}/eureka-moment.mdx`));
    assert.equal(pushes.length, 0);
  });

  it("returns to the list on the first 목록 after Back or Forward crossed an old editor entry", async () => {
    const list = page.locator("#view-list:not([hidden]) .post-open");
    const leave = async () => {
      await page.click("#back-btn");
      await list.first().waitFor();
    };
    // Forward to the editor just left, then into a post and out again.
    await openPost(page);
    await leave();
    await page.goForward();
    await list.first().waitFor();
    await openPost(page);
    await leave();

    // The same over the entry of a post that was deleted.
    repo.set(`${DIR}/second.mdx`, { text: KOREAN_POST.replace("'유레카' 순간의 진실", "두 번째 글의 제목입니다"), sha: "sha-second" });
    await openTitled(page, "유레카");
    page.__promptAnswer = "'유레카' 순간의 진실";
    await page.click("#delete-btn");
    await page.locator("#list-status", { hasText: "글을 삭제했습니다" }).waitFor();
    await page.goBack();
    await page.locator("#list-status", { hasText: "1개의 글" }).waitFor();
    await openPost(page);
    await leave();
  });

  for (const [what, title, text] of [
    ["an edit of a published post", "고쳐서 저장한 글의 제목", publishedPost("고쳐서 저장한 글의 제목")],
    ["publishing a draft", "'유레카' 순간의 진실", publishedPost("'유레카' 순간의 진실").replace("draft: false", "draft: true")],
  ]) {
    it(`offers no autosave of ${what} that landed without a reply`, async () => {
      repo.set(`${DIR}/eureka.mdx`, { text, sha: "sha1" });
      await openTitled(page, title);
      await page.fill("#ed-desc", "커밋은 되었지만 응답을 받지 못한 채 연결이 끊긴 경우입니다.");
      if (await page.isChecked("#ed-draft")) await page.uncheck("#ed-draft");
      const { online } = await offlineAfterCommit(page);
      await page.click("#save-btn");
      await page.locator('#editor-status[data-tone="error"]').waitFor({ timeout: 15_000 });
      assert.equal(pushes.length, 1);
      assert.equal((await autosaves(page, `${DIR}/eureka.mdx`)).length, 1, "kept while it isn't known to be saved");
      online();
      await page.reload();
      await signIn(page);
      assert.equal(await page.locator(".badge", { hasText: "자동 저장본" }).count(), 0);
      assert.deepEqual(await autosaves(page, `${DIR}/eureka.mdx`), []);
      await openPost(page);
      await editorReady(page);
      problems.length = 0;
    });
  }

  it("doesn't leave the last deploy's result next to a save confirmed without a reply", async () => {
    await openPost(page);
    await page.fill("#ed-desc", "처음 저장하고 배포가 끝날 때까지 기다리는 설명입니다.");
    await page.click("#save-btn");
    const deployed = page.locator('#deploy-status[data-tone="success"]');
    await deployed.waitFor({ timeout: 20_000 });

    // A refused save leaves it: that deploy is still the last one.
    const text = repo.get(`${DIR}/eureka.mdx`);
    repo.set(`${DIR}/eureka.mdx`, { text: KOREAN_POST, sha: "sha-other" });
    await page.fill("#ed-desc", "두 번째로 저장하는데 응답을 받지 못하는 설명입니다.");
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="error"]').waitFor();
    assert.equal(await deployed.isVisible(), true);

    repo.set(`${DIR}/eureka.mdx`, text);
    loseReply = "502";
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.equal(pushes.length, 2);
    assert.equal(await page.locator("#deploy-status").isVisible(), false);
    problems.length = 0;
  });

  it("still says which post to fix when the save is confirmed only at the next try", async () => {
    repo.set(`${DIR}/beam.mdx`, { text: publishedPost("보의 처짐을 다룬 글"), sha: "beam0" });
    repo.set(`${DIR}/linking.mdx`, { text: publishedPost("그 글로 링크하는 글", `${LONG}\n\n[둘째 절](/blog/beam/#둘)을 보라.`), sha: "link0" });
    await openTitled(page, "보의 처짐을 다룬 글");
    await page.fill("#ed-body", LONG.replace("## 둘", "## 둘째"));
    const { online } = await offlineAfterCommit(page);
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="error"]').waitFor({ timeout: 15_000 });
    online();
    await page.click("#save-btn");
    const saved = page.locator('#editor-status[data-tone="success"]');
    await saved.waitFor();
    assert.match(await saved.textContent(), /이제 “그 글로 링크하는 글” 글 본문 13행\(#둘\)의 링크를/);
    assert.equal(pushes.length, 1);
    problems.length = 0;
  });

  it("doesn't open a preview over the list after Back", async () => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    await page.route(/\/_astro\/marked\.esm\.[^/]*\.js$/, async (route) => {
      await gate;
      await route.continue();
    });
    await page.evaluate(() => {
      const open = HTMLDialogElement.prototype.showModal;
      window.__opened = [];
      HTMLDialogElement.prototype.showModal = function () {
        window.__opened.push(document.getElementById("view-list").hidden ? "over the editor" : "over the list");
        open.call(this);
      };
    });
    await openPost(page);
    await page.click("#preview-btn");
    await page.goBack();
    await page.locator("#view-list:not([hidden]) .post-open").first().waitFor();
    release();
    // The first preview's turn comes before that of one asked for later.
    await openPost(page);
    await page.click("#preview-btn");
    await page.locator("#preview-dialog[open]").waitFor();
    assert.deepEqual(await page.evaluate(() => window.__opened), ["over the editor"]);
  });

  it("doesn't open a post that was still loading when Back was pressed", async () => {
    let answer;
    const held = new Promise((resolve) => (answer = resolve));
    const isLoad = (request) => /eureka\.mdx/.test(request.postData() ?? "") && /Blob/.test(request.postData() ?? "");
    await page.route("https://api.github.com/graphql", async (route) => {
      if (isLoad(route.request())) await held;
      await route.fallback();
    });
    const asked = page.waitForRequest(isLoad);
    await page.locator(".post-open").first().click();
    const request = await asked;
    await page.goBack();
    await page.locator("#view-list:not([hidden]) .post-open").first().waitFor();
    answer();
    await (await request.response()).finished();
    // By the time a later request is answered, the post has been dealt with.
    await page.click("#refresh-btn");
    await page.locator("#list-status", { hasText: "1개의 글" }).waitFor();
    assert.equal(await page.locator("#view-editor").isVisible(), false);
  });

  it("counts in its message what the list it points to shows", async () => {
    await openPost(page);
    await page.fill("#ed-body", "이 식은 항상 성립하고 누구나 안다.\n\n자료는 https://example.com/data에서 받았다.");
    await page.click("#save-btn");
    const saved = page.locator('#editor-status[data-tone="success"]');
    await saved.waitFor();
    const shown = await page.locator("#audit-list li").count();
    assert.ok(shown > 1, "the line rules found something too");
    assert.match(await page.locator("#audit-summary").textContent(), new RegExp(`확인 ${shown}개`));
    assert.match(await saved.textContent(), new RegExp(`점검 목록에 확인할 점이 ${shown}개 있습니다`));
  });

  it("shows what only the parser finds after a save, until the text changes", async () => {
    await openPost(page);
    await page.fill("#ed-body", "이 보는 **휨 모멘트 **를 받는다.\n\n자료는 https://example.com/data에서 받았다.");
    assert.doesNotMatch(await page.locator("#audit-list").textContent(), /닫히지 않은/, "the line rules can't see it");
    await page.click("#save-btn");
    const saved = page.locator('#editor-status[data-tone="success"]');
    await saved.waitFor();
    assert.match(await saved.textContent(), /점검 목록에 확인할 점이 2개 있습니다/);
    assert.equal(pushes.length, 1, "warnings don't block the save");
    const findings = page.locator("#audit-list li[data-severity=warning]");
    assert.match(await findings.filter({ hasText: "닫히지 않은" }).textContent(), /^본문 1행/);
    assert.match(await findings.filter({ hasText: "한글로 끝납니다" }).textContent(), /^본문 3행/);

    await page.locator("#ed-body").press("Control+End");
    await page.keyboard.type(" 끝");
    const after = await page.locator("#audit-list").textContent();
    assert.doesNotMatch(after, /닫히지 않은|한글로 끝납니다/, "they were about the text as it was saved");
  });

  it("keeps following the deploy through failed status requests", async () => {
    deployFaults = { 1: "502", 2: "abort", 3: "ratelimit" };
    await openPost(page);
    await page.fill("#ed-desc", "배포 상태 요청이 몇 번 실패하는 경우를 확인하는 설명입니다.");
    await page.click("#save-btn");
    await page.locator('#deploy-status[data-tone="success"]').waitFor({ timeout: 30_000 });
    assert.match(await page.locator("#deploy-status").textContent(), /배포 완료/);
    assert.ok(deployPolls >= 4, "asked again after each failure");
    problems.length = 0; // the failed requests are logged by the browser
  });

  it("leaves no dead history entries behind, and Back closes what is open over the editor first", async () => {
    const entries = () => page.evaluate(() => history.length);
    await openPost(page);
    await page.click("#back-btn");
    await page.locator(".post-open").first().waitFor();
    const afterOne = await entries();
    for (let i = 0; i < 2; i++) {
      await openPost(page);
      await page.click("#back-btn");
      await page.locator(".post-open").first().waitFor();
    }
    assert.equal(await entries(), afterOne, "opening a post and returning with 목록 adds nothing");

    await openPost(page);
    await page.click("#preview-btn");
    await page.locator("#preview-dialog[open]").waitFor();
    await page.goBack();
    await page.locator("#preview-dialog:not([open])").waitFor({ state: "attached" });
    assert.equal(await page.locator("#view-editor").isVisible(), true, "still in the editor");
    await page.goBack();
    await page.locator(".post-open").first().waitFor();

    // The restore prompt: Back closes it like Esc does, and the autosave stays.
    await openPost(page);
    await page.fill("#ed-body", "뒤로 가기 전에 쓴 문단.");
    const asked = page.waitForEvent("dialog");
    await page.click("#back-btn");
    await asked;
    await page.locator(".post-open").first().click();
    await page.locator("#choice-dialog[open]").waitFor();
    await page.goBack();
    await page.locator("#choice-dialog:not([open])").waitFor({ state: "attached" });
    await editorReady(page);
    assert.equal(await page.locator("#view-editor").isVisible(), true);
    assert.equal((await autosaves(page, `${DIR}/eureka.mdx`)).length, 1);
  });

  it("scales an image taller than WebP allows instead of cutting its bottom off", async () => {
    await openPost(page);
    await page.setInputFiles("#image-input", { name: "tall.png", mimeType: "image/png", buffer: makePng(8, 17_000) });
    const added = page.locator('#editor-status[data-tone="success"]');
    await added.waitFor();
    assert.match(await added.textContent(), /tall\.png 추가됨 \(8×16383, /, "the size shown is the size encoded");
    await page.keyboard.type("긴 화면 갈무리");
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]', { hasText: "저장했습니다" }).waitFor();
    const image = commits.find((c) => c.path.startsWith("public/images/"));
    // makePng's green channel runs from 0 at the top to 255 at the bottom.
    const committed = await page.evaluate(async (bytes) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
      const canvas = new OffscreenCanvas(bitmap.width, 1);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, -(bitmap.height - 1));
      return { height: bitmap.height, green: ctx.getImageData(0, 0, 1, 1).data[1] };
    }, [...image.bytes]);
    assert.equal(committed.height, 16383);
    assert.ok(committed.green >= 250, `the last row is the source's last row (green ${committed.green})`);
  });

  it("pastes a URL over the link placeholder instead of nesting a link in it", async () => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
    await openPost(page);
    await page.evaluate(() => navigator.clipboard.writeText("https://example.com/docs"));
    const body = page.locator("#ed-body");
    const select = (text) =>
      body.evaluate((el, part) => {
        el.focus();
        el.setSelectionRange(el.value.indexOf(part), el.value.indexOf(part) + part.length);
      }, text);

    await page.fill("#ed-body", "자세한 내용은 문서 참고.");
    await select("문서");
    await page.keyboard.press("Control+k");
    await page.keyboard.press("Control+v");
    assert.equal(await page.inputValue("#ed-body"), "자세한 내용은 [문서](https://example.com/docs) 참고.");

    // The toolbar's button leaves the same placeholder selected.
    await page.fill("#ed-body", "");
    await page.click('[data-format="link"]');
    await page.keyboard.press("Control+v");
    assert.equal(await page.inputValue("#ed-body"), "[링크 텍스트](https://example.com/docs)");

    // Replacing a link's destination, whatever it was.
    await page.fill("#ed-body", "[문서](/blog/old/)와 https://old.example/x 주소");
    await select("/blog/old/");
    await page.keyboard.press("Control+v");
    await select("https://old.example/x");
    await page.keyboard.press("Control+v");
    assert.equal(await page.inputValue("#ed-body"), "[문서](https://example.com/docs)와 https://example.com/docs 주소");

    // Words still become the link's text, and Ctrl+Z takes it back.
    await page.fill("#ed-body", "자세한 내용은 문서 참고.");
    await select("문서");
    await page.keyboard.press("Control+v");
    assert.equal(await page.inputValue("#ed-body"), "자세한 내용은 [문서](https://example.com/docs) 참고.");
    await page.keyboard.press("Control+z");
    assert.equal(await page.inputValue("#ed-body"), "자세한 내용은 문서 참고.");
  });

  for (const how of ["abort", "502"]) {
    it(`recognises its own deletion when the reply is lost (${how})`, async () => {
      await openPost(page);
      page.__promptAnswer = "'유레카' 순간의 진실";
      loseReply = how;
      await page.click("#delete-btn");
      await page.locator("#list-status", { hasText: "글을 삭제했습니다" }).waitFor();
      assert.equal(await page.locator(".post-open").count(), 0);
      assert.equal(pushes.length, 1);
      problems.length = 0;
    });
  }

  it("finds the post already gone when a deletion could only be confirmed later", async () => {
    await openPost(page);
    page.__promptAnswer = "'유레카' 순간의 진실";
    // Offline from the lost reply on, reads included.
    let offline = false;
    await page.route("https://api.github.com/graphql", async (route) => {
      if (offline) return route.abort("internetdisconnected");
      if ((route.request().postData() ?? "").includes("createCommitOnBranch")) offline = loseReply !== null;
      await route.fallback();
    });
    loseReply = "abort";
    await page.click("#delete-btn");
    const failed = page.locator('#editor-status[data-tone="error"]');
    await failed.waitFor({ timeout: 15_000 });
    assert.match(await failed.textContent(), /삭제되었는지도 확인하지 못했습니다.*삭제를 다시 눌러 주세요/);
    assert.equal(await page.locator("#view-editor").isVisible(), true);

    offline = false;
    await page.click("#delete-btn");
    await page.locator("#list-status", { hasText: "글을 삭제했습니다" }).waitFor();
    assert.equal(pushes.length, 1, "not deleted twice, and no conflict reported");
    problems.length = 0;
  });

  it("doesn't offer a new post again whose save landed before the page was closed", async () => {
    const write = async () => {
      await page.click("#new-btn");
      await page.locator("#view-editor:not([hidden])").waitFor();
      await editorReady(page);
      await page.fill("#ed-title", "응답을 잃고 닫은 글");
      await page.fill("#ed-desc", "커밋은 되었지만 응답을 받기 전에 페이지를 닫은 경우입니다.");
      await page.fill("#ed-tags", "테스트");
      await page.fill("#ed-body", "초안 본문입니다.");
    };
    // The reply is lost and GitHub can't be asked either; then the page goes.
    let offline = false;
    await page.route("https://api.github.com/graphql", async (route) => {
      if (offline) return route.abort("internetdisconnected");
      if ((route.request().postData() ?? "").includes("createCommitOnBranch")) offline = loseReply !== null;
      await route.fallback();
    });
    await write();
    loseReply = "abort";
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="error"]').waitFor({ timeout: 15_000 });
    assert.equal(pushes.length, 1);
    await page.locator("#ed-body").press("Control+End");
    await page.keyboard.type(" 그 뒤에 이어 쓴 문장.");
    offline = false;
    await page.reload();
    await signIn(page);

    // It is a post now, with what was written after the save as its autosave.
    assert.equal(await page.locator("#draft-banner").isVisible(), false, "not offered as a new post");
    assert.deepEqual(await autosaves(page, "new"), []);
    const row = page.locator(".post-open", { hasText: "응답을 잃고 닫은 글" });
    assert.equal(await row.locator(".badge", { hasText: "자동 저장본" }).count(), 1);
    await row.click();
    await page.locator("#choice-dialog[open]").waitFor();
    await page.click("#choice-restore");
    await page.locator("#editor-status", { hasText: "자동 저장본을 불러왔습니다" }).waitFor();
    await page.click("#save-btn");
    await page.locator('#editor-status[data-tone="success"]').waitFor();
    assert.equal(pushes.length, 2);
    assert.match(repo.get(`${DIR}/응답을-잃고-닫은-글.mdx`).text, /초안 본문입니다\. 그 뒤에 이어 쓴 문장\.\n$/);
    problems.length = 0;
  });

  it("says why a file that isn't an image wasn't added", async () => {
    await openPost(page);
    const before = await page.inputValue("#ed-body");
    await page.locator("#ed-body").evaluate((el) => {
      const data = new DataTransfer();
      data.items.add(new File(["%PDF-1.7"], "계산서.pdf", { type: "application/pdf" }));
      el.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    });
    const status = page.locator('#editor-status[data-tone="error"]');
    await status.waitFor();
    assert.match(await status.textContent(), /^계산서\.pdf: 이미지가 아니라서 넣지 않았습니다/);
    assert.equal(await page.inputValue("#ed-body"), before);
  });

  it("previews a .md post without the components the site doesn't draw there", async () => {
    repo.set(`${DIR}/plain.md`, { text: KOREAN_POST.replace("'유레카' 순간의 진실", "Markdown으로 쓴 글"), sha: "md0" });
    await openTitled(page, "Markdown으로 쓴 글");
    const figure = '<Figure src="/blog/og/index.png" alt="카드" caption="그림 1. 카드" />';
    await page.fill("#ed-body", `## 그림\n\n${figure}\n`);
    await page.click("#preview-btn");
    const frame = page.frameLocator("#preview-frame");
    await frame.locator("h2").waitFor();
    assert.equal(await frame.locator("img").count(), 0, "as on the site, there is no picture");
    await page.click("#preview-close");

    // The same body in an .mdx post draws the figure.
    await page.click("#back-btn");
    await page.locator(".post-open", { hasText: "유레카" }).click();
    await page.locator("#view-editor:not([hidden])").waitFor();
    await editorReady(page);
    await page.fill("#ed-body", `## 그림\n\n${figure}\n`);
    await page.click("#preview-btn");
    await frame.locator("figure#fig-1 img").waitFor({ state: "attached" });
  });

  it("previews $$ the way the build reads it", async () => {
    await openPost(page);
    await page.fill("#ed-body", "본문 $$E = mc^2$$ 안의 식.\n\n$$E = mc^2$$\n\n문단 바로 뒤\n$$\nx^2\n$$\n");
    await page.click("#preview-btn");
    const frame = page.frameLocator("#preview-frame");
    await frame.locator(".katex").first().waitFor();
    assert.equal(await frame.locator(".katex").count(), 3);
    assert.equal(await frame.locator(".math-display").count(), 1, "only the fenced formula is a display");
  });

  it("doesn't insert an image into a post opened while it was processed", async () => {
    await openPost(page);
    await page.evaluate(() => {
      const decode = window.createImageBitmap;
      window.createImageBitmap = async (...args) => {
        await new Promise((resolve) => setTimeout(resolve, 800));
        return decode(...args);
      };
    });
    await page.setInputFiles("#image-input", { name: "slow.png", mimeType: "image/png", buffer: makePng(60, 30) });
    await page.locator("#editor-status", { hasText: "처리 중" }).waitFor();
    await page.click("#back-btn");
    await page.click("#new-btn");
    await page.locator("#view-editor:not([hidden])").waitFor();
    await page.waitForTimeout(1500);
    assert.equal(await page.inputValue("#ed-body"), "");
    assert.equal(await page.locator("#editor-status").textContent(), "");
  });

  it("says nothing matched, not that there are no posts, when a filter is empty", async () => {
    await page.click('[data-filter="live"]');
    assert.equal(await page.locator(".empty").textContent(), "찾는 글이 없습니다.");
  });
});
