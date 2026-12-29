/**
 * Behavioural checks on the fixture build (tests/fixtures/blog), which
 * exercises every feature the real blog may use: math, code, tables,
 * footnotes, MDX components, drafts, ignored partials, related posts.
 *
 *   npm run build:fixture && node --test tests/e2e/site.test.mjs
 */
import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { AxeBuilder } from "@axe-core/playwright";
import sharp from "sharp";
import { launchBrowser, serveDist } from "./helpers.mjs";

const DIST = path.resolve(process.env.DIST_DIR ?? "dist-fixture");
const read = (rel) => readFile(path.join(DIST, rel), "utf8");
const exists = (rel) => stat(path.join(DIST, rel)).then(() => true, () => false);
const jsonLd = (html) =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap((m) => JSON.parse(m[1])["@graph"]);

describe("fixture build output", () => {
  it("publishes posts, but never drafts or _partials", async () => {
    assert.ok(await exists("structural-analysis-notes/index.html"));
    assert.ok(await exists("plain-markdown-post/index.html"), ".md files are part of the collection");
    assert.ok(!(await exists("draft-in-progress/index.html")));
    assert.ok(!(await exists("og/draft-in-progress.png")));
    assert.ok(!(await exists("partial-notes/index.html")));
    assert.doesNotMatch(await read("sitemap-0.xml"), /draft-in-progress|partial|admin|404/);
  });

  it("renders math with self-hosted KaTeX CSS only where needed", async () => {
    const mathPage = await read("structural-analysis-notes/index.html");
    assert.match(mathPage, /class="katex"/);
    assert.match(mathPage, /<link rel="stylesheet" href="\/blog\/_astro\/katex[^"]*\.css">/);
    assert.doesNotMatch(mathPage, /cdn\.jsdelivr\.net\/npm\/katex/);
    assert.doesNotMatch(await read("plain-markdown-post/index.html"), /katex[^"]*\.css/);
  });

  it("adds section permalinks, wraps tables and localises footnotes", async () => {
    const html = await read("structural-analysis-notes/index.html");
    assert.match(html, /<h2 id="결과-비교" aria-label="결과 비교">결과 비교<a class="heading-anchor" href="#결과-비교" aria-label="‘결과 비교’ 섹션 링크">/);
    assert.match(html, /<div class="table-scroll" tabindex="0" role="region"/);
    assert.match(html, /id="footnote-label">각주<\/h2>/, "footnote heading has no permalink");
    assert.doesNotMatch(html, /data-toc-slug="footnote-label"/, "footnotes are not a TOC section");
    assert.match(html, /<div class="callout callout-warning" role="note" aria-label="단위 주의"/);
    assert.match(html, /<figcaption><span class="caption-number">그림 1\.<\/span> 픽스처에서/);
  });

  it("collects heading ids and TOC text before KaTeX renders them", async () => {
    const html = await read("column-buckling-notes/index.html");
    // "### $K$ 값이 뜻하는 것": TeX source, not KaTeX's three copies ("KKK").
    assert.match(html, /<h3 id="k-값이-뜻하는-것" aria-label="K 값이 뜻하는 것">/);
    assert.match(html, /data-toc-slug="k-값이-뜻하는-것"[^>]*>\s*K 값이 뜻하는 것\s*</);
    assert.match(html, /aria-label="‘K 값이 뜻하는 것’ 섹션 링크"/);
    assert.doesNotMatch(html, /KKK/);
  });

  it("loads KaTeX CSS when remark-math parsed math, even without math: true", async () => {
    // plain-markdown-post has math: false and no math; the others do.
    assert.match(await read("column-buckling-notes/index.html"), /katex[^"]*\.css/);
    assert.doesNotMatch(await read("plain-markdown-post/index.html"), /katex[^"]*\.css/);
  });

  it("shows dates in Korea time even when built in UTC", async () => {
    // pubDate 2026-01-20T08:00+09:00 is still January 19th in UTC.
    assert.match(await read("plain-markdown-post/index.html"), /2026년 1월 20일/);
  });

  it("emits complete article metadata", async () => {
    const html = await read("structural-analysis-notes/index.html");
    assert.match(html, /<meta property="og:locale" content="ko_KR">/);
    assert.match(html, /<meta property="og:image" content="https:\/\/concrete-sangminlee\.github\.io\/blog\/og\/structural-analysis-notes\.png">/);
    assert.match(html, /<meta property="og:image:type" content="image\/png">/);
    const graph = jsonLd(html);
    const article = graph.find((node) => node["@type"] === "BlogPosting");
    assert.equal(article.headline, "단순보 처짐 계산을 코드로 검증하기");
    // In the author's zone, so the date part matches the visible date.
    assert.equal(article.datePublished, "2026-03-02T09:30:00+09:00");
    assert.equal(article.dateModified, "2026-03-10T21:00:00+09:00");
    assert.match(html, /<time datetime="2026-03-02T09:30:00\+09:00"[^>]*>2026년 3월 2일<\/time>/);
    assert.match(html, /<meta property="og:title" content="단순보 처짐 계산을 코드로 검증하기">/, "og:site_name already carries the site name");
    assert.match(html, /<meta name="robots" content="max-image-preview:large">/);
    // The author is the homepage's Person, not a second entity.
    const person = graph.find((node) => node["@type"] === "Person");
    assert.equal(person["@id"], "https://concrete-sangminlee.github.io/#person");
    assert.equal(article.author["@id"], person["@id"]);
    assert.ok(person.sameAs.some((url) => url.startsWith("https://orcid.org/")));
    assert.deepEqual(article.keywords, ["구조공학", "수치해석"]);
    assert.match(article.timeRequired, /^PT\d+M$/);
    assert.ok(graph.some((node) => node["@type"] === "BreadcrumbList"));
  });

  it("makes the about page the homepage Person's profile and links the homepage", async () => {
    const about = await read("about/index.html");
    for (const profile of [
      "https:\\/\\/concrete-sangminlee\\.github\\.io\\/",
      "mailto:[^\"]+",
      "https:\\/\\/scholar\\.google\\.com\\/[^\"]+",
      "https:\\/\\/orcid\\.org\\/[^\"]+",
      "https:\\/\\/github\\.com\\/[^\"]+",
    ]) {
      const main = about.slice(about.indexOf("<main"), about.indexOf("</main>"));
      assert.match(main, new RegExp(`<a href="${profile}"[^>]* rel="[^"]*\\bme"`), profile);
    }
    // One name for the ear: a real space keeps the two scripts apart.
    assert.match(about, /<h1[^>]*>이상민 <span lang="en">Sang Min Lee<\/span><\/h1>/);
    assert.match(about, /<title>소개 \| /);
    const profile = jsonLd(about).find((node) => node["@type"] === "ProfilePage");
    assert.equal(profile.mainEntity["@id"], "https://concrete-sangminlee.github.io/#person");
    assert.match(await read("index.html"), /<title>Sang Min Lee’s Blog · 구조공학과 인공지능의 기록<\/title>/);
  });

  it("keeps an empty post list out of search until the first post exists", async () => {
    const real = path.resolve("dist");
    const empty = await readFile(path.join(real, "posts/index.html"), "utf8");
    assert.match(empty, /<meta name="robots" content="noindex, follow">/);
    // Nothing to sort yet: the line about the order stays in the metadata.
    const order = /<p class="page-description">[^<]*최신순으로/;
    assert.doesNotMatch(empty, order);
    assert.match(empty, /<meta name="description" content="[^"]*최신순으로/);
    assert.match(await read("posts/index.html"), order);
    assert.match(empty, /첫 글을 준비하고 있습니다\./);
    assert.doesNotMatch(await readFile(path.join(real, "sitemap-0.xml"), "utf8"), /\/blog\/posts\//);
    assert.doesNotMatch(await read("posts/index.html"), /noindex/);
    assert.match(await read("sitemap-0.xml"), /\/blog\/posts\/<\/loc>/);
  });

  it("links related posts by shared tags and prev/next by date", async () => {
    // Newest first: structural (Mar) > attention (Feb) > plain (Jan) > column (Dec).
    const structural = await read("structural-analysis-notes/index.html");
    assert.match(structural, /<a href="\/blog\/attention-basics\/" class="[^"]*" rel="prev"/);
    assert.doesNotMatch(structural, /rel="next"/, "newest post has no next");
    const related = structural.slice(structural.indexOf('id="related-heading"'));
    assert.match(related, /href="\/blog\/column-buckling-notes\/"/, "shares the 구조공학 tag");
    assert.doesNotMatch(related.slice(0, related.indexOf("</section>")), /attention-basics/, "prev/next are not repeated");
  });

  it("renders CJK emphasis, keeps -- as typed, and labels math headings as shown", async () => {
    const plain = await read("plain-markdown-post/index.html");
    assert.match(plain, /<strong>중요\(important\)<\/strong>는/);
    assert.match(plain, /<em>기울임\(italic\)<\/em>은/);
    assert.match(plain, /<del>취소\(strike\)<\/del>는/);
    assert.match(plain, /강도 24~30 MPa, 두께 150~200 mm처럼/, "a range's ~ strikes nothing through (.md)");
    assert.match(await read("structural-analysis-notes/index.html"), /11~101개에서 1\.5%p, 101~2001개에서/, "nor in .mdx");
    assert.match(plain, /<strong>12\.5%<\/strong>이다/);
    assert.match(plain, /옵션 --force 는/);
    assert.doesNotMatch(plain, /\u2014force/);
    const column = await read("column-buckling-notes/index.html");
    assert.match(column, /data-toc-slug="강성-행렬-mathbfk의-조립"[^>]*>\s*강성 행렬 K의 조립\s*</);
    assert.match(column, /aria-label="‘강성 행렬 K의 조립’ 섹션 링크"/);
    // TeX may remain in KaTeX's MathML annotation, but not in TOC text.
    assert.doesNotMatch(column, /data-toc-slug="[^"]*"[^>]*>[^<]*\\/);
  });

  it("localises Expressive Code and highlights common fence aliases", async () => {
    const html = await read("structural-analysis-notes/index.html");
    assert.doesNotMatch(html, /Copy to clipboard|Copied!|Terminal window/);
    assert.match(html, /title="코드 복사" data-copied="복사했습니다"/);
    // Marked lines are amber like the rest of the site, not the theme's blue.
    assert.match(html, /--ec-tm-markBg:rgba\(232, 168, 73, 0\.1\);/);
    // ```fortran is Shiki's fortran-free-form: coloured, not plain text.
    const plain = await read("plain-markdown-post/index.html");
    const fortran = plain.slice(plain.indexOf("program"), plain.indexOf("end program"));
    assert.match(fortran, /style="--0:#/);
  });

  it("marks featured posts, except under the heading that says so", async () => {
    const [home, posts] = [await read("index.html"), await read("posts/index.html")];
    assert.match(home, /추천 글<\/h2>/);
    assert.doesNotMatch(home, /class="featured-badge"/);
    assert.match(posts, /class="featured-badge"[^>]*>추천</);
    assert.doesNotMatch(home, /전체 글 보기/, "the home page already shows all four posts");
  });

  it("draws every social card at 1200×630, and no list thumbnails", async () => {
    const cards = await readdir(path.join(DIST, "og"));
    assert.ok(cards.includes("index.png") && cards.includes("structural-analysis-notes.png"));
    for (const card of cards) {
      assert.match(card, /\.png$/);
      const png = await readFile(path.join(DIST, "og", card));
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630], card);
    }
  });
});

describe("fixture site in a browser", () => {
  let server;
  let browser;

  before(async () => {
    server = await serveDist(DIST);
    browser = await launchBrowser();
  });

  after(async () => {
    await browser?.close();
    await server?.close();
  });

  async function open(pathname, options = {}) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    const problems = [];
    page.on("pageerror", (error) => problems.push(String(error)));
    page.on("console", (msg) => {
      if (msg.type() === "error" && !/disqus|jsdelivr|Failed to load resource|ERR_/.test(msg.text())) problems.push(msg.text());
    });
    // Third parties (Disqus, CDN fonts) are out of scope and may be offline.
    await page.route(/^https:\/\/(?!127\.0\.0\.1)/, (route) => route.fulfill({ status: 204, body: "" }));
    await page.goto(`${server.origin}${pathname}`);
    return { page, problems };
  }

  /** The page's fonts are in and, with JavaScript, the formulas have been fitted with them. */
  async function fontsLoaded(page, { javaScriptEnabled = true } = {}) {
    await page.waitForLoadState("load");
    while ((await page.evaluate(() => document.fonts.status)) !== "loaded") await sleep(20);
    // Without JavaScript the callback would never run.
    if (javaScriptEnabled) await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }

  /** Whether the focus ring is drawn half-way down an element's left and right sides. */
  async function ringShows(page, locator) {
    const { x, y, width, height } = await locator.boundingBox();
    // 2px wide, 2px from the element: its middle is 3px out.
    const clip = { x: Math.floor(x) - 3, y: Math.floor(y + height / 2), width: Math.ceil(width) + 6, height: 1 };
    const { data, info } = await sharp(await page.screenshot({ clip })).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    // --accent, give or take the page's noise texture.
    const accent = (i) => [0xe8, 0xa8, 0x49].every((value, c) => Math.abs(data[i * info.channels + c] - value) < 6);
    return accent(0) && accent(info.width - 1);
  }

  it("renders every page without script errors", async () => {
    for (const pathname of ["/blog/", "/blog/posts/", "/blog/about/", "/blog/structural-analysis-notes/", "/blog/does-not-exist/"]) {
      const { page, problems } = await open(pathname);
      await page.waitForLoadState("networkidle");
      assert.deepEqual(problems, [], pathname);
      await page.context().close();
    }
  });

  it("has no WCAG 2.2 AA accessibility violations (axe-core)", async () => {
    const pages = [
      ["/blog/", 1360],
      ["/blog/", 390],
      ["/blog/posts/", 1360],
      ["/blog/about/", 1360],
      ["/blog/structural-analysis-notes/", 1360],
      ["/blog/structural-analysis-notes/", 390],
      ["/blog/plain-markdown-post/", 390],
      ["/blog/column-buckling-notes/", 390],
      ["/blog/does-not-exist/", 1360],
    ];
    const failures = [];
    for (const [pathname, width] of pages) {
      const { page } = await open(pathname, { viewport: { width, height: 900 } });
      // Let entrance animations and Expressive Code's scroll-region script settle.
      await page.waitForTimeout(800);
      const { violations } = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
        .analyze();
      for (const v of violations) {
        failures.push(`${pathname} @${width}px: [${v.impact}] ${v.id} (${v.nodes.length}) ${v.nodes[0]?.target.join(" ")}`);
      }
      await page.context().close();
    }
    assert.deepEqual(failures, []);
  });

  it("names task-list checkboxes and puts the sidebar TOC before the article in tab order", async () => {
    const html = await read("structural-analysis-notes/index.html");
    assert.match(html, /<input type="checkbox" checked disabled aria-label="오일러 베르누이 보로 검증"\/?>/);
    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1360, height: 900 } });
    const order = await page.evaluate(() => {
      const toc = document.querySelector(".toc-sticky a");
      const prose = document.querySelector(".prose a");
      return toc && prose ? toc.compareDocumentPosition(prose) & Node.DOCUMENT_POSITION_FOLLOWING : 0;
    });
    assert.ok(order, "TOC links come before the article's links");
    const tocX = await page.locator(".toc-sticky").boundingBox();
    const proseX = await page.locator(".prose").boundingBox();
    assert.ok(tocX.x > proseX.x, "but the TOC is still drawn on the right");
    await page.context().close();
  });

  it("numbers ordered lists and footnotes, including lists nested in bullets", async () => {
    const { page } = await open("/blog/column-buckling-notes/");
    const styles = await page.evaluate(() =>
      [...document.querySelectorAll(".prose ol")].map((ol) => {
        const li = ol.querySelector("li");
        return {
          list: getComputedStyle(ol).listStyleType,
          before: li ? getComputedStyle(li, "::before").content : "",
        };
      }),
    );
    assert.ok(styles.length > 0);
    for (const s of styles) {
      assert.equal(s.list, "decimal");
      assert.notEqual(s.before, '"-"', "nested ordered items must not get the bullet dash");
    }
    await page.goto(page.url().replace("column-buckling-notes", "structural-analysis-notes"));
    const footnotes = await page.evaluate(() => getComputedStyle(document.querySelector(".footnotes ol")).listStyleType);
    assert.equal(footnotes, "decimal");
    await page.context().close();
  });

  it("highlights the current section in the table of contents", async () => {
    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1360, height: 900 } });
    const current = page.locator('.toc-sticky [aria-current="location"]');
    assert.equal(await current.getAttribute("data-toc-slug"), "문제-설정");
    await page.locator("#결과-비교").scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -100 + document.getElementById("결과-비교").getBoundingClientRect().top));
    await page.waitForFunction(
      () => document.querySelector('.toc-sticky [aria-current="location"]')?.getAttribute("data-toc-slug") === "결과-비교",
    );
    await page.context().close();
  });

  it("works on a phone: inline TOC opens, nothing overflows sideways", async () => {
    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 375, height: 740 }, isMobile: true, hasTouch: true });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 0, `page scrolls sideways by ${overflow}px`);

    await page.locator(".toc-inline summary").click();
    await page.locator(".toc-inline a", { hasText: "결과 비교" }).click();
    await page.waitForFunction(() => location.hash === "#%EA%B2%B0%EA%B3%BC-%EB%B9%84%EA%B5%90" || decodeURIComponent(location.hash) === "#결과-비교");
    assert.equal(await page.locator(".toc-inline").getAttribute("open"), null, "inline TOC closes after a jump");
    const copy = page.locator(".expressive-code .copy button").first();
    assert.equal(await copy.evaluate((button) => getComputedStyle(button).opacity), "1", "code shows through the copy button");
    await page.context().close();
  });

  it("copies a section link when its # permalink is clicked", async () => {
    const { page, problems } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1360, height: 900 } });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
    const heading = page.locator("#결과-비교");
    await heading.hover();
    await heading.locator(".heading-anchor").click();
    await page.locator("#copy-toast.show").waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(decodeURIComponent(copied), `${server.origin}/blog/structural-analysis-notes/#결과-비교`);
    assert.equal(decodeURIComponent(new URL(page.url()).hash), "#결과-비교");
    assert.deepEqual(problems, []);
    await page.context().close();
  });

  it("suggests the closest post on a 404 and lists recent posts", async () => {
    const { page } = await open("/blog/attention-basic/");
    const hint = page.locator("#did-you-mean");
    await hint.waitFor();
    assert.equal(await hint.locator("a").getAttribute("href"), "/blog/attention-basics/");
    assert.equal(await page.locator(".recent li").count(), 3);
    const { page: unrelated } = await open("/blog/zzzz-nothing-like-it/");
    await unrelated.waitForTimeout(300);
    assert.equal(await unrelated.locator("#did-you-mean").isHidden(), true);
    await page.context().close();
    await unrelated.context().close();
  });

  it("numbers code lines only where the author asked", async () => {
    const html = await read("structural-analysis-notes/index.html");
    const python = html.slice(html.indexOf('aria-label="코드 블록 1: deflection.py"'), html.indexOf('aria-label="코드 블록 2 (bash)"'));
    const bash = html.slice(html.indexOf('aria-label="코드 블록 2 (bash)"'));
    assert.match(python, /class="gutter"/);
    assert.doesNotMatch(bash.slice(0, bash.indexOf("</pre>")), /class="gutter"/);
  });

  it("keeps units, symbols and column alignment in table headers and tags", async () => {
    const { page } = await open("/blog/structural-analysis-notes/");
    const header = await page.evaluate(() => {
      const th = document.querySelector(".prose th:nth-child(2)");
      return { text: th.innerText, align: getComputedStyle(th).textAlign, chip: document.querySelector(".tag-chip").innerText };
    });
    // innerText applies text-transform, so "(MM)" would mean the unit changed.
    assert.equal(header.text, "해석해 (mm)");
    assert.equal(header.align, "right", "a ---: column keeps its alignment in the header");
    assert.equal(header.chip, "구조공학");
    await page.context().close();
  });

  it("lays out the empty live site, the skip target and the scrolled header cleanly", async () => {
    const real = await serveDist(path.resolve("dist"));
    try {
      const tops = [];
      for (const pathname of ["/blog/", "/blog/posts/", "/blog/about/"]) {
        for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
          const context = await browser.newContext({ viewport });
          const page = await context.newPage();
          await page.goto(`${real.origin}${pathname}`);
          const m = await page.evaluate(() => ({
            footer: document.querySelector(".footer").getBoundingClientRect().bottom,
            h1: document.querySelector("h1").getBoundingClientRect().top,
          }));
          assert.ok(m.footer >= viewport.height - 1, `${pathname} @${viewport.width}: footer ends at ${m.footer}, window is ${viewport.height}`);
          tops.push(`${viewport.width}:${Math.round(m.h1)}`);
          if (pathname === "/blog/" && viewport.width === 1440) {
            await page.keyboard.press("Tab");
            await page.keyboard.press("Enter");
            const focus = await page.evaluate(() => [document.activeElement.id, getComputedStyle(document.activeElement).outlineStyle]);
            assert.deepEqual(focus, ["main-content", "none"], "the skip target is not outlined as a page-sized box");
          }
          await context.close();
        }
      }
      // The title sits at the same height on every top-level page.
      assert.equal(new Set(tops.filter((t) => t.startsWith("1440"))).size, 1, tops.join(" "));
      assert.equal(new Set(tops.filter((t) => t.startsWith("390"))).size, 1, tops.join(" "));
    } finally {
      await real.close();
    }

    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1360, height: 900 } });
    await page.mouse.wheel(0, 1200);
    await page.waitForFunction(() => document.getElementById("site-header").classList.contains("scrolled"));
    // A minifier once kept only -webkit-backdrop-filter, which Chromium ignores.
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.getElementById("site-header")).backdropFilter), "none");
    const selection = await page.evaluate(() => getComputedStyle(document.body, "::selection").backgroundColor);
    assert.ok(Number(selection.match(/[\d.]+(?=\)$)/)?.[0] ?? 1) >= 0.25, `selection is visible (${selection})`);
    await page.context().close();
  });

  it("lists posts as rows of text that open the post wherever they are clicked", async () => {
    const TITLE = "'어텐션'은 무엇을 보는가: 가중합으로 다시 읽기";
    for (const viewport of [{ width: 1360, height: 900 }, { width: 390, height: 844 }]) {
      const { page } = await open("/blog/posts/", { viewport });
      await page.waitForLoadState("networkidle");
      const downloads = await page.evaluate(() => performance.getEntriesByType("resource").filter((e) => e.name.includes("/og/")).length);
      assert.equal(downloads, 0, "a list downloads no social cards");
      const row = page.locator(".post-card").nth(1);
      // The link is the title, not the date, tags and description too.
      assert.equal(await row.getByRole("link").count(), 1);
      assert.equal(await row.getByRole("link", { name: TITLE, exact: true }).count(), 1);
      // Keyboard focus rings the whole row, clear of the text.
      await page.locator("#site-header nav a").last().focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      const ring = await row.locator("a").evaluate((a) => {
        const { outlineStyle, left, right, top, bottom } = getComputedStyle(a, "::after");
        return { focused: a === document.activeElement, title: getComputedStyle(a).outlineStyle, row: outlineStyle, left, right, top, bottom };
      });
      assert.deepEqual(ring, { focused: true, title: "none", row: "solid", left: "-12px", right: "-12px", top: "0px", bottom: "0px" });
      for (const part of [".post-card-meta time", ".post-card-desc"]) {
        await page.goto(`${server.origin}/blog/posts/`);
        const box = await row.locator(part).boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await page.waitForURL("**/attention-basics/");
      }
      await page.context().close();
    }
  });

  it("lines the header, titles, columns and footer up on one frame", async () => {
    // Text edges, not boxes: links have padding around them.
    const edges = (page) =>
      page.evaluate(() => {
        const text = (selector) => {
          const el = document.querySelector(selector);
          if (!el) return null;
          const range = document.createRange();
          range.selectNodeContents(el);
          const rects = [...range.getClientRects()].filter((r) => r.width > 1);
          return { left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)) };
        };
        return {
          left: [".wordmark", "h1", ".post-card-title", ".prose p", ".footer p"].map((s) => text(s)?.left).filter((x) => x !== undefined),
          right: ["#site-header nav a:last-child", ".footer li:last-child a"].map((s) => text(s).right),
          end: document.querySelector(".footer").getBoundingClientRect().top - ([...document.querySelectorAll(".post-card")].at(-1)?.getBoundingClientRect().bottom ?? NaN),
          margin: [".post-card-meta time", ".toc-sticky nav a"].map((s) => text(s)?.left).find((x) => x !== undefined && x > 0),
        };
      });
    const spread = (xs) => Math.max(...xs) - Math.min(...xs);
    for (const width of [1360, 1024, 390]) {
      const margins = [];
      const ends = [];
      for (const pathname of ["/blog/", "/blog/posts/", "/blog/about/", "/blog/nope/", "/blog/structural-analysis-notes/"]) {
        const { page } = await open(pathname, { viewport: { width, height: 900 } });
        const e = await edges(page);
        assert.ok(spread(e.left) <= 1, `${pathname} @${width}: left edges at ${e.left}`);
        if (width >= 1024) {
          assert.ok(spread(e.right) <= 1, `${pathname} @${width}: right edges at ${e.right}`);
          if (e.margin) margins.push(e.margin);
        }
        if (e.end) ends.push(e.end);
        await page.context().close();
      }
      assert.ok(ends.length === 2 && spread(ends) <= 1, `space under the lists @${width}: ${ends}`);
      // Dates in a list stand where a post has its table of contents.
      if (width >= 1024) assert.ok(margins.length === 3 && spread(margins) <= 1, `margin column @${width}: ${margins}`);
    }
  });

  it("never strands a meta separator, and keeps a video inside the column", async () => {
    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 320, height: 700 } });
    const firstOnLine = await page.evaluate(() => {
      const box = document.querySelector(".post-meta").getBoundingClientRect();
      // Items starting a line sit left of the clip box: their "·" is hidden.
      return [...document.querySelectorAll(".post-meta-row > *")]
        .filter((el) => el.getBoundingClientRect().left - box.left < 1)
        .map((el) => el.getBoundingClientRect().left - box.left);
    });
    assert.ok(firstOnLine.length >= 2, "the meta row wraps at 320px");
    // The same for tags, once there are enough to wrap: every line starts
    // with a tag at the page's left edge.
    const tags = await page.evaluate(() => {
      const list = document.querySelector(".post-tags");
      for (let i = 0; i < 6; i++) list.append(list.firstElementChild.cloneNode(true));
      const starts = [...list.children].map((li) => {
        const range = document.createRange();
        range.selectNodeContents(li);
        return { line: li.offsetTop, x: range.getBoundingClientRect().left };
      });
      const lines = Object.values(Object.groupBy(starts, ({ line }) => line)).map(([first]) => first.x);
      const box = list.getBoundingClientRect();
      const clip = parseFloat(/inset\((?:0px )*([\d.]+)px\)/.exec(getComputedStyle(list).clipPath)?.[1] ?? "0");
      return { lines, edge: box.left + clip, h1: document.querySelector("h1").getBoundingClientRect().left };
    });
    assert.ok(tags.lines.length >= 2, "the tags wrap");
    assert.equal(tags.edge, tags.h1, "what is left of the title is clipped");
    assert.deepEqual([...new Set(tags.lines)], [tags.h1], "each line starts with a tag, not a separator");
    // The revision date has its own row, whichever font has loaded: when it
    // wrapped by width, the page shifted as fonts came in.
    for (const width of [320, 390, 600]) {
      await page.setViewportSize({ width, height: 700 });
      const rows = await page.evaluate(() => {
        const y = (s) => document.querySelector(s).getBoundingClientRect().top;
        return { date: y(".post-meta-row > time"), reading: y(".reading-time"), updated: y(".post-updated") };
      });
      assert.ok(rows.updated > rows.date + 10 && Math.abs(rows.reading - rows.date) < 10, `@${width}: ${JSON.stringify(rows)}`);
    }
    await page.context().close();

    const { page: video } = await open("/blog/plain-markdown-post/", { viewport: { width: 375, height: 740 }, isMobile: true });
    const v = await video.evaluate(() => ({
      iframe: document.querySelector(".prose iframe").getBoundingClientRect().width,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    assert.ok(v.iframe <= 340 && v.overflow <= 0, `a 560px YouTube embed fits (${v.iframe}px, overflow ${v.overflow})`);
    await video.context().close();
  });

  it("keeps every formula and its number inside the column of a phone, with and without JavaScript", async () => {
    for (const javaScriptEnabled of [true, false]) {
      for (const width of [320, 360, 390]) {
        const { page } = await open("/blog/column-buckling-notes/", { viewport: { width, height: 740 }, isMobile: true, javaScriptEnabled });
        await fontsLoaded(page, { javaScriptEnabled });
        const at = `@${width}px ${javaScriptEnabled ? "with" : "without"} JavaScript`;
        const { overflow, column, rows } = await page.evaluate(() => {
          const box = (el) => (({ left, right }) => ({ left, right }))(el.getBoundingClientRect());
          return {
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            column: box(document.querySelector(".prose")),
            rows: [...document.querySelectorAll(".katex-html:has(> .katex-tag)")].map((row) => ({
              number: box(row.querySelector(".katex-tag > :last-child")),
              formula: box(row.querySelector(".eq-body")),
              name: row.querySelector(".katex-tag").textContent.trim(),
            })),
          };
        });
        assert.ok(overflow <= 0, `${at} the page scrolls sideways by ${overflow}px`);
        assert.equal(rows.length, 4);
        for (const { name, number, formula } of rows) {
          assert.ok(number.right <= column.right + 0.5 && formula.left >= column.left - 0.5, `${at} ${name} ends at ${number.right}, the column at ${column.right}`);
          assert.ok(number.left >= formula.right + 8, `${at} ${name} starts at ${number.left}, its formula ends at ${formula.right}`);
        }
        // Two integrals and a sum of fractions wrap instead of scrolling.
        if (width >= 360) {
          for (const id of ["eq-3\\.14", "eq-3\\.17"]) {
            const { over, lines } = await page.locator(`#${id} .eq-body`).evaluate((el) => ({
              over: el.scrollWidth - el.clientWidth,
              lines: new Set([...el.querySelectorAll(".katex-base")].map((b) => Math.round(b.getBoundingClientRect().bottom / 20))).size,
            }));
            assert.ok(over <= 0 && lines > 1, `${at} #${id}: ${over}px too wide on ${lines} lines`);
          }
        }
        await page.context().close();
      }
    }
  });

  it("shrinks a formula that is a little too wide, and centres one that fits", async () => {
    // Without motion, as the script must not measure a size that is still changing.
    const { page } = await open("/blog/column-buckling-notes/", { viewport: { width: 1360, height: 900 }, reducedMotion: "reduce" });
    await fontsLoaded(page);
    const lines = await page.evaluate(() =>
      [...document.querySelectorAll(".katex-display")].map((el) => {
        const column = el.getBoundingClientRect();
        const boxes = [...el.querySelectorAll(".katex-base")].map((b) => b.getBoundingClientRect());
        return {
          // A longer one leaves no room for equal space on both sides.
          short: boxes.at(-1).right - boxes[0].left < column.width * 0.7,
          offCentre: (boxes[0].left + boxes.at(-1).right) / 2 - (column.left + column.right) / 2,
          wrapped: boxes.some((b, i) => i > 0 && b.left < boxes[i - 1].right - 1),
          fit: el.querySelector(".katex-html").style.getPropertyValue("--fit"),
        };
      }),
    );
    assert.ok(lines.filter(({ short }) => short).length >= 3);
    for (const [i, { short, offCentre, wrapped, fit }] of lines.entries()) {
      assert.ok(!wrapped && fit === "", `formula ${i + 1} is on one line at its own size`);
      if (short) assert.ok(Math.abs(offCentre) < 2, `formula ${i + 1} is ${offCentre}px off centre`);
    }
    /** Narrows the column until a formula is a tenth too wide, and waits for it to be fitted. */
    const narrow = async (formula, scales) => {
      await formula.evaluate((el, scales) => {
        const width = [...el.querySelectorAll(".katex-base")].reduce((sum, b) => sum + b.getBoundingClientRect().width, 0);
        const beside = el.parentElement.getBoundingClientRect().right - el.getBoundingClientRect().right;
        const number = el.parentElement.querySelector(".katex-tag > :last-child");
        const numberWidth = Math.min(beside, number.getBoundingClientRect().width + parseFloat(getComputedStyle(number).marginLeft));
        document.querySelector(".prose").style.width = `${scales ? (width + numberWidth) * 0.9 : width * 0.9 + numberWidth}px`;
        dispatchEvent(new Event("resize"));
      }, scales);
      await page.waitForFunction((el) => el.parentElement.style.getPropertyValue("--fit") !== "", await formula.elementHandle());
      return formula.evaluate((el) => ({ fit: Number(el.parentElement.style.getPropertyValue("--fit")), over: el.scrollWidth - el.clientWidth, height: el.offsetHeight, focusable: el.tabIndex === 0 }));
    };
    const formula = page.locator("#eq-3\\.17 .eq-body");
    const full = await formula.evaluate((el) => el.offsetHeight);
    const fitted = await narrow(formula, false);
    assert.ok(fitted.fit > 0.85 && fitted.fit < 0.9, `--fit is ${fitted.fit}`);
    assert.ok(fitted.over <= 0 && fitted.height <= full, "it is still on one line");
    assert.equal(fitted.focusable, false, "it doesn't scroll, so Tab passes it by");

    // The numbers of an align block shrink with its rows, or they would drift apart.
    const rows = page.locator(".katex-display:has(#eq-3\\.16) .eq-body");
    assert.ok((await narrow(rows, true)).fit > 0.8);
    const offsets = await rows.evaluate((el) => {
      const equals = [...el.querySelectorAll(".mrel")].map((sign) => sign.getBoundingClientRect().bottom);
      return ["eq-3.15", "eq-3.16"].map((id, i) => document.getElementById(id).getBoundingClientRect().bottom - equals[i]);
    });
    assert.ok(Math.abs(offsets[0] - offsets[1]) < 0.5, `the numbers sit ${offsets}px off their rows`);
    await page.context().close();
  });

  it("lets the keyboard scroll only the formula that has to scroll, and shows its focus ring", async () => {
    const { page } = await open("/blog/column-buckling-notes/", { viewport: { width: 390, height: 740 }, reducedMotion: "reduce" });
    await fontsLoaded(page);
    const regions = page.locator(".eq-body[tabindex]");
    assert.deepEqual(await regions.evaluateAll((els) => els.map((el) => [el.closest("[id]").id, el.getAttribute("role"), el.tabIndex])), [["eq-3.18", "region", 0]]);
    assert.match(await regions.getAttribute("aria-label"), /^수식 \d+ \(가로로 스크롤 가능\)$/);
    await regions.scrollIntoViewIfNeeded();
    // The edge where it goes on fades by a mask, which would hide the ring too.
    assert.notEqual(await regions.evaluate((el) => getComputedStyle(el).maskImage), "none");
    await page.locator("#강성-행렬-mathbfk의-조립 .heading-anchor").focus();
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.className), "eq-body");
    assert.ok(await ringShows(page, regions), "the focus ring is drawn on both sides");
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => document.activeElement.scrollLeft > 0);
    await page.context().close();
  });

  it("lands on a numbered formula, and stays where a reload puts the reader back", async () => {
    // Safari doesn't keep the text in place when what is above it changes height.
    const noAnchoring = { content: "html { overflow-anchor: none }" };
    const settled = async (page) => {
      await fontsLoaded(page);
      return page.evaluate(async () => {
        const top = () => document.getElementById("eq-3.18").getBoundingClientRect().top;
        for (let last = NaN, same = 0; same < 5; ) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          same = top() === last ? same + 1 : 0;
          last = top();
        }
        return top();
      });
    };
    for (const viewport of [{ width: 1360, height: 700 }, { width: 390, height: 700 }]) {
      const at = `@${viewport.width}px`;
      const { page } = await open("/blog/plain-markdown-post/", { viewport });
      await page.addInitScript(({ content }) => {
        new MutationObserver((_, observer) => {
          if (!document.head) return;
          observer.disconnect();
          document.head.append(Object.assign(document.createElement("style"), { textContent: content }));
        }).observe(document, { childList: true, subtree: true });
      }, noAnchoring);
      await page.addStyleTag(noAnchoring);
      // Through the client router, by a click (which also counts as touching the page).
      await page.locator('.prose a[href="/blog/structural-analysis-notes/"]').evaluate((a) => (a.href = "/blog/column-buckling-notes/#eq-3.18"));
      await page.locator('.prose a[href="/blog/column-buckling-notes/#eq-3.18"]').click();
      await page.waitForURL("**/column-buckling-notes/#eq-3.18");
      let top = await settled(page);
      assert.ok(top >= 60 && top <= 100, `${at} through the router it lands at ${Math.round(top)}px`);

      const { page: direct } = await open("/blog/does-not-exist/", { viewport });
      await direct.goto(`${server.origin}/blog/column-buckling-notes/#eq-3.18`);
      await direct.addStyleTag(noAnchoring);
      top = await settled(direct);
      assert.ok(top >= 60 && top <= 100, `${at} opened directly it lands at ${Math.round(top)}px`);

      // Read on, then reload: the browser puts back the old position.
      await direct.mouse.wheel(0, 900);
      await direct.waitForFunction(() => scrollY > 0 && document.getElementById("eq-3.18").getBoundingClientRect().top < -300);
      await settled(direct);
      await direct.reload();
      // Give or take what late fonts move; the address would put it at 80px.
      const back = await settled(direct);
      assert.ok(back < -400, `${at} after a reload the formula is at ${Math.round(back)}px`);
      await direct.context().close();
      await page.context().close();
    }
  });

  it("starts no line with a lone particle, and breaks no short formula", async () => {
    const { page } = await open("/blog/column-buckling-notes/", { viewport: { width: 430, height: 740 } });
    await fontsLoaded(page);
    // In a column this narrow a line breaks wherever it may (but not inside a word for want of room).
    const breaks = await page.addStyleTag({ content: ".prose { width: 1px } .prose * { overflow-wrap: normal !important } .glue.whole { white-space: nowrap }" });
    const { lone, glued } = await page.evaluate(() => {
      const lone = [];
      let glued = 0;
      for (const block of document.querySelectorAll(".prose p, .prose li, .prose figcaption")) {
        // Each visible character, or formula box, with the one before it.
        let before = null;
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (node.parentElement.closest(".katex-mathml")) continue;
          const box = node.parentElement.closest(".katex-base");
          if (box) {
            before = { char: "식", rect: box.getBoundingClientRect() };
            continue;
          }
          for (let i = 0; i < node.length; i++) {
            const range = document.createRange();
            range.setStart(node, i);
            range.setEnd(node, i + 1);
            const char = node.data[i];
            const rect = range.getBoundingClientRect();
            if (/[가-힣]/.test(char) && before && /[^\s가-힣]|식/.test(before.char) && !/[-/·.,:]/.test(before.char)) {
              glued++;
              if (rect.left < before.rect.left && rect.top > before.rect.top) lone.push(`${before.char}|${node.data.slice(i, i + 8)}`);
            }
            before = { char, rect };
          }
        }
      }
      return { lone, glued };
    });
    assert.ok(glued > 20, `the fixture has ${glued} particles after a formula, link, code or bracket`);
    assert.deepEqual(lone, []);
    await breaks.evaluate((style) => style.remove());

    const { count, split, wide } = await page.evaluate(() => {
      const prose = document.querySelector(".prose");
      const inline = [...prose.querySelectorAll(":not(.katex-display) > .katex")].map((formula) => [...formula.querySelectorAll(".katex-base")]);
      const short = inline.filter((boxes) => boxes.length > 1 && boxes.map((box) => box.textContent).join("").length <= 12);
      const split = new Set();
      // Every width of a phone's column.
      for (let width = 382; width >= 260; width -= 2) {
        prose.style.width = `${width}px`;
        for (const boxes of short) {
          const lefts = boxes.map((box) => box.getBoundingClientRect().left);
          if (lefts.some((left, i) => i > 0 && left < lefts[i - 1])) split.add(`${boxes[0].parentElement.textContent} @${width}px`);
        }
      }
      // With large text a word can be wider than the column: then it has to wrap.
      prose.style.width = "5.5rem";
      const edge = prose.getBoundingClientRect().right;
      const wide = short.filter((boxes) => boxes.at(-1).closest(".glue")?.getBoundingClientRect().right > edge + 1).map((boxes) => boxes[0].parentElement.textContent);
      return { count: short.length, split: [...split], wide };
    });
    assert.ok(count >= 3, `${count} short formulas of several boxes`);
    assert.deepEqual(split, []);
    assert.deepEqual(wide, []);
    // With Pretendard (not loaded here) Chromium would draw the particle after this link in the link's colour.
    const joiner = await page.locator('.prose a[href="/blog/structural-analysis-notes/"]:has(.katex)').evaluate((a) => getComputedStyle(a, "::after").content);
    assert.equal(joiner, "none");
    // What holds a particle to a link would be an empty line below a linked picture.
    const below = await page.evaluate(() => {
      const link = document.createElement("a");
      link.href = "/blog/";
      link.innerHTML = '<img alt="" width="100" height="50" style="margin: 0">';
      const paragraph = document.querySelector(".prose").appendChild(document.createElement("p"));
      paragraph.append(link);
      return paragraph.getBoundingClientRect().bottom - link.firstChild.getBoundingClientRect().bottom;
    });
    assert.ok(below < 1, `${below}px below a linked picture`);
    await page.context().close();
  });

  it("prints code, tables and collapsed details in full on light paper", async () => {
    // As wide as landscape or scaled-down paper, where the sidebar would fit.
    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1280, height: 900 } });
    await page.emulateMedia({ media: "print" });
    const p = await page.evaluate(() => ({
      pre: getComputedStyle(document.querySelector(".expressive-code pre")).overflowX,
      wrap: getComputedStyle(document.querySelector(".expressive-code .ec-line .code")).whiteSpace,
      table: getComputedStyle(document.querySelector(".table-scroll")).overflowX,
      scheme: getComputedStyle(document.documentElement).colorScheme,
      sidebar: getComputedStyle(document.querySelector(".toc-column")).display,
      codeBreak: getComputedStyle(document.querySelector(".prose .expressive-code")).breakInside,
      tableFont: getComputedStyle(document.querySelector(".prose table")).fontSize,
      mask: getComputedStyle(document.querySelector(".table-scroll")).maskImage,
    }));
    assert.deepEqual(p, {
      pre: "visible",
      wrap: "pre-wrap",
      table: "visible",
      scheme: "light",
      sidebar: "none",
      codeBreak: "avoid",
      tableFont: "12.8px",
      mask: "none",
    });
    await page.context().close();

    const { page: links } = await open("/blog/plain-markdown-post/");
    await links.emulateMedia({ media: "print" });
    const address = await links.locator('.prose a[href="https://docs.astro.build/"]').evaluate((a) => getComputedStyle(a, "::after").content);
    assert.match(address, /https:\/\/docs\.astro\.build\//, "a printed link shows where it leads");
    await links.context().close();
  });

  it("shows the three links at every width, without JavaScript and with a large font", async () => {
    const LINKS = ["홈", "전체 글", "소개"];
    const check = async (page, label) => {
      const header = page.locator("#site-header");
      assert.equal(await header.locator("nav").count(), 1, label);
      for (const name of LINKS) assert.equal(await header.getByRole("link", { name, exact: true }).isVisible(), true, `${label}: ${name}`);
      const m = await page.evaluate(() => {
        const bar = document.getElementById("site-header").getBoundingClientRect();
        return {
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          inside: [...document.querySelectorAll("#site-header a")].every((a) => {
            const r = a.getBoundingClientRect();
            return r.left >= 0 && r.right <= innerWidth && r.bottom <= bar.bottom;
          }),
          clear: document.querySelector("h1").getBoundingClientRect().top >= bar.bottom,
        };
      });
      assert.ok(m.sideways <= 0, `${label}: scrolls sideways by ${m.sideways}px`);
      assert.ok(m.inside, `${label}: every link is inside the header`);
      assert.ok(m.clear, `${label}: the title starts below the header`);
    };
    for (const javaScriptEnabled of [true, false]) {
      const { page } = await open("/blog/structural-analysis-notes/", { javaScriptEnabled });
      for (const width of [320, 390, 768, 1360]) {
        await page.setViewportSize({ width, height: 800 });
        await check(page, `${width}px, JavaScript ${javaScriptEnabled}`);
      }
      await page.context().close();
    }
    // A browser's default font size at twice the usual 16px.
    const { page: large } = await open("/blog/structural-analysis-notes/");
    const cdp = await large.context().newCDPSession(large);
    await cdp.send("Page.setFontSizes", { fontSizes: { standard: 32 } });
    for (const pathname of ["/blog/", "/blog/about/", "/blog/structural-analysis-notes/"]) {
      await large.goto(`${server.origin}${pathname}`);
      assert.equal(await large.evaluate(() => getComputedStyle(document.documentElement).fontSize), "32px");
      for (const width of [320, 390, 768, 1360]) {
        await large.setViewportSize({ width, height: 800 });
        await check(large, `${pathname} ${width}px at 32px`);
      }
    }
    await large.context().close();
  });

  it("keeps the header in view while reading, with a backdrop, and marks the current page", async () => {
    for (const viewport of [{ width: 390, height: 844 }, { width: 1360, height: 900 }]) {
      const { page } = await open("/blog/structural-analysis-notes/", { viewport });
      await page.evaluate(() => window.scrollTo({ top: 2000, behavior: "instant" }));
      await page.waitForFunction(() => document.getElementById("site-header").classList.contains("scrolled"));
      const m = await page.evaluate(() => [window.scrollY, document.getElementById("site-header").getBoundingClientRect().top]);
      assert.deepEqual(m, [2000, 0], `@${viewport.width}`);
      await page.context().close();
    }

    // Where the links take a second row, it scrolls away with the page.
    const { page: narrow } = await open("/blog/structural-analysis-notes/", { viewport: { width: 320, height: 700 } });
    await narrow.evaluate(() => window.scrollTo({ top: 2000, behavior: "instant" }));
    assert.ok((await narrow.evaluate(() => document.getElementById("site-header").getBoundingClientRect().bottom)) < 0);
    await narrow.context().close();

    // No script adds the scrolled look, so the header has it from the start.
    const { page: noJs } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1360, height: 700 }, javaScriptEnabled: false });
    const background = await noJs.evaluate(() => getComputedStyle(document.getElementById("site-header")).backgroundColor);
    assert.notEqual(background, "rgba(0, 0, 0, 0)", "article text does not show through the header");
    await noJs.context().close();

    const { page: forced } = await open("/blog/", { forcedColors: "active" });
    const current = await forced.evaluate(() => getComputedStyle(document.querySelector('nav a[aria-current="page"]')).textDecorationLine);
    assert.equal(current, "underline", "the current page is marked without colour");
    await forced.context().close();
  });

  it("sets Korean headings in the serif, and loads that font once", async () => {
    const { page, problems } = await open("/blog/", { viewport: { width: 1360, height: 900 } });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    // The fonts that really drew an element, by the browser's own account.
    const drawnWith = async (selector) => {
      const { root } = await cdp.send("DOM.getDocument");
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
      const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
      return fonts.map((font) => font.familyName).join(", ");
    };
    const loaded = () => page.waitForFunction(() => [...document.fonts].some((f) => f.family.includes("Heading KR") && f.status === "loaded"));
    const requests = [];
    page.on("request", (request) => request.url().includes("/fonts/heading") && requests.push(request.url()));
    await page.reload();
    await loaded();
    assert.equal(await page.evaluate(() => document.fonts.check("600 20px 'Heading KR'", "구조공학")), true);
    assert.match(await drawnWith("h1"), /Noto Serif KR/);
    assert.match(await drawnWith(".post-card-title a"), /Noto Serif KR/);

    await page.evaluate(() => (window.rule = [...document.querySelectorAll("head style")].find((s) => s.textContent.includes("Heading KR"))));
    await page.locator(".post-card-title a").first().click();
    await page.waitForURL("**/structural-analysis-notes/");
    await page.locator("h1", { hasText: "단순보" }).waitFor();
    assert.equal(await page.evaluate(() => window.rule.isConnected), true, "the font's rule stays in place across the navigation");
    await page.waitForLoadState("networkidle");
    await loaded();
    assert.equal(await page.evaluate(() => document.fonts.check("600 20px 'Heading KR'", "단순보")), true);
    for (const selector of ["h1", ".prose h2", ".prose h3"]) assert.match(await drawnWith(selector), /Noto Serif KR/, selector);
    // Emphasis within a heading too: running text sets it in another stack.
    await page.locator(".prose h3").first().evaluate((h) => h.replaceChildren(Object.assign(document.createElement("em"), { textContent: "가정" })));
    assert.equal(await drawnWith(".prose h3 em"), "Noto Serif KR SemiBold");
    assert.deepEqual(requests.length, 1, `font requests: ${requests}`);

    // Running text, quotes included, stays in one upright sans.
    const quote = await page.evaluate(() => {
      const style = getComputedStyle(document.querySelector(".prose blockquote"));
      return { style: style.fontStyle, same: style.fontFamily === getComputedStyle(document.querySelector(".prose")).fontFamily };
    });
    assert.deepEqual(quote, { style: "normal", same: true });
    assert.deepEqual(problems, []);
    await page.context().close();
    // The admin has none of it: a new post's syllables aren't in the file.
    assert.doesNotMatch(await read("admin/index.html"), /fonts\/heading/);
  });

  it("lands on a #section in another post after a client-side navigation", async () => {
    for (const viewport of [{ width: 1360, height: 900 }, { width: 390, height: 844 }]) {
      const { page } = await open("/blog/plain-markdown-post/", { viewport });
      await page.locator('.prose a[href^="/blog/structural-analysis-notes/#"]').click();
      await page.waitForURL("**/structural-analysis-notes/**");
      // Let the smooth scroll and any late style application settle.
      await page.waitForTimeout(1500);
      const { top, header } = await page.evaluate(() => ({
        top: document.getElementById("결과-비교").getBoundingClientRect().top,
        header: document.getElementById("site-header").getBoundingClientRect().bottom,
      }));
      assert.ok(top > header && top < 160, `@${viewport.width}px the heading is at ${Math.round(top)}px, the header ends at ${header}px`);
      await page.context().close();
    }
  });

  it("keeps the reading position when Tab follows a click in the article", async () => {
    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 900, height: 800 } });
    await page.locator("#결과-비교").scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const before = await page.evaluate(() => window.scrollY);
    await page.locator(".prose p", { hasText: "요소 수를 늘리면" }).click();
    await page.keyboard.press("Tab");
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => window.scrollY);
    assert.ok(after >= before - 50, `scrolled from ${before} to ${after}`);
    await page.context().close();
  });

  it("wraps a long unbroken word in the phone TOC and in lists of posts", async () => {
    const title = "F.scaled_dot_product_attention과 FlashAttention 비교";
    const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    // Right edges of the row's parts, and of the row itself.
    const edges = (page, row, parts) =>
      page.evaluate(
        ([row, parts]) => {
          const right = (el) => Math.round(el.getBoundingClientRect().right);
          const box = document.querySelector(row);
          return { row: right(box), parts: [...box.querySelectorAll(parts)].map(right) };
        },
        [row, parts],
      );
    const inside = (e, what) => assert.ok(e.parts.length > 0 && e.parts.every((x) => x <= e.row), `${what}: parts end at ${e.parts}, the row at ${e.row}`);

    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 360, height: 740 } });
    await page
      .locator(".toc-inline .toc-link")
      .first()
      .evaluate((a) => (a.textContent = "1.1 compute_equivalent_rectangular_stress_block_depth_for_doubly_reinforced_section"));
    await page.locator(".toc-inline summary").click();
    await page.locator(".toc-inline[open]").waitFor();
    inside(await edges(page, ".toc-inline", ".toc-link"), "open TOC");
    assert.ok((await sideways(page)) <= 0, "the open TOC does not widen the page");
    await page.locator(".related-name").first().evaluate((el, text) => (el.textContent = text), title);
    inside(await edges(page, ".related-link", ".related-name, .related-date"), "related post");
    assert.ok((await sideways(page)) <= 0, "a related title does not widen the page");
    await page.context().close();

    const { page: missing } = await open("/blog/nope/", { viewport: { width: 320, height: 740 } });
    await missing.locator(".recent a").first().evaluate((el, text) => (el.textContent = text), title);
    inside(await edges(missing, ".recent li", "a, time"), "recent post on the 404 page");
    assert.ok((await sideways(missing)) <= 0, "a recent title does not widen the page");
    await missing.context().close();

    // The archive rows need an eleventh post and the fixture has four, so
    // build one row as posts.astro would, inside that page's style scope.
    const { page: list } = await open("/blog/posts/", { viewport: { width: 320, height: 740 } });
    await list.locator(".post-card-title a").first().evaluate((el, text) => (el.textContent = text), `torch.nn.functional.${title}`);
    inside(await edges(list, ".post-card", ".post-card-title, .post-card-desc"), "row of a post");
    assert.ok((await sideways(list)) <= 0, "a post's title does not widen the page");
    const display = await list.evaluate((text) => {
      const css = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).map((rule) => rule.cssText).join("\n");
      const scope = /\.archive-list\[(data-astro-cid-\w+)\]/.exec(css)[1];
      const ul = document.createElement("ul");
      ul.className = "archive-list";
      const li = ul.appendChild(document.createElement("li"));
      li.appendChild(document.createElement("time")).textContent = "3월 2일";
      li.appendChild(document.createElement("a")).textContent = text;
      for (const el of [ul, ...ul.querySelectorAll("*")]) el.setAttribute(scope, "");
      document.querySelector("main").append(ul);
      return getComputedStyle(li).display;
    }, "scaled_dot_product_attention 구현 비교");
    assert.equal(display, "flex", "the row is styled as an archive row");
    inside(await edges(list, ".archive-list li", "a, time"), "archive row");
    assert.ok((await sideways(list)) <= 0, "an archive title does not widen the page");
    await list.context().close();
  });

  it("highlights the TOC entry the reader clicked, even at the bottom of a tall page", async () => {
    const { page } = await open("/blog/attention-basics/", { viewport: { width: 1024, height: 1366 } });
    const slugs = await page.locator(".toc-sticky [data-toc-slug]").evaluateAll((links) => links.map((a) => a.dataset.tocSlug));
    for (const slug of slugs) {
      await page.locator(`.toc-sticky [data-toc-slug="${slug}"]`).click();
      await page.waitForTimeout(900);
      assert.equal(await page.locator('.toc-sticky [aria-current="location"]').getAttribute("data-toc-slug"), slug);
    }
    await page.context().close();
  });

  it("explains blocked comments, and stays lazy after Disqus has loaded once", async () => {
    const { page } = await open("/blog/structural-analysis-notes/");
    await page.route(/disqus\.com/, (route) => route.abort());
    await page.locator("#comments").scrollIntoViewIfNeeded();
    const status = page.locator("#comments-status");
    await status.getByRole("button", { name: "다시 시도" }).waitFor();
    assert.match(await status.innerText(), /불러오지 못했습니다/);
    await page.context().close();

    // A stub embed.js that renders a thread and counts resets.
    const { page: lazy } = await open("/blog/structural-analysis-notes/");
    await lazy.route(/disqus\.com\/embed\.js/, (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: "window.__resets=0;window.DISQUS={reset(){window.__resets++;document.getElementById('disqus_thread').innerHTML='<iframe title=\\'Disqus\\'></iframe>'}};document.getElementById('disqus_thread').innerHTML='<iframe title=\\'Disqus\\'></iframe>';",
      }),
    );
    await lazy.locator("#comments").scrollIntoViewIfNeeded();
    await lazy.waitForFunction(() => window.DISQUS !== undefined);
    assert.equal(await lazy.locator("#comments-status").innerText(), "", "loaded: no status message");
    await lazy.evaluate(() => window.scrollTo(0, 0));
    await lazy.locator('a[href="/blog/attention-basics/"]').first().click();
    await lazy.waitForURL("**/attention-basics/");
    await lazy.waitForTimeout(500);
    assert.equal(await lazy.evaluate(() => window.__resets), 0, "the next post does not contact Disqus at page open");
    await lazy.locator("#comments").scrollIntoViewIfNeeded();
    await lazy.waitForFunction(() => window.__resets === 1);
    await lazy.context().close();
  });

  it("drops the failure notice when Disqus answers after all", async () => {
    const { page } = await open("/blog/structural-analysis-notes/");
    // Fake timers: the 15-second watchdog is run by hand below.
    await page.clock.install();
    let answer;
    const slow = new Promise((resolve) => (answer = resolve));
    await page.route(/disqus\.com\/embed\.js/, async (route) => {
      await slow;
      await route.fulfill({
        contentType: "text/javascript",
        body: "document.getElementById('disqus_thread').innerHTML='<iframe title=\\'Disqus\\'></iframe>';",
      });
    });
    await page.locator("#comments").scrollIntoViewIfNeeded();
    await page.locator("#comments-status", { hasText: "불러오는 중" }).waitFor();
    await page.clock.fastForward(15_000);
    const status = page.locator("#comments-status");
    await status.getByRole("button", { name: "다시 시도" }).waitFor();
    answer();
    await page.locator("#disqus_thread iframe").waitFor({ state: "attached" });
    assert.equal(await status.innerText(), "", "the notice and its retry button are gone");
    await page.context().close();
  });

  it("opens a figure wider than the column, and closes it", async () => {
    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1360, height: 900 } });
    const figure = page.locator(".prose figure img");
    await figure.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector(".prose figure img")?.complete);
    await figure.hover();
    assert.equal(await figure.evaluate((img) => img.classList.contains("zoomable")), true);
    await figure.click();
    const dialog = page.locator("#image-zoom[open]");
    await dialog.waitFor();
    assert.equal(await dialog.locator("img").evaluate((img) => img.naturalWidth), 1200);
    assert.match(await dialog.locator(".image-zoom-caption").textContent(), /그림 1/);
    // A click on the zoomed picture closes it, as its cursor promises.
    await dialog.locator("img").click();
    await page.locator("#image-zoom:not([open])").waitFor({ state: "attached" });

    // Keyboard: the figure is focusable and Enter opens it; Escape closes.
    assert.equal(await figure.getAttribute("role"), "button");
    await figure.focus();
    await page.keyboard.press("Enter");
    await page.locator("#image-zoom[open]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("#image-zoom:not([open])").waitFor({ state: "attached" });
    await page.context().close();
  });

  it("shows a wide figure whole and as large as each window allows, however the phone is turned", async () => {
    const { page, problems } = await open("/blog/column-buckling-notes/", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const figure = page.locator("#fig-1 img");
    await figure.scrollIntoViewIfNeeded();
    await page.locator("#fig-1 img.zoomable").waitFor();
    const inline = await figure.boundingBox();
    await figure.tap();
    const dialog = page.locator("#image-zoom[open]");
    await dialog.waitFor();
    // Upright phone, turned while the figure is open, then a desktop window.
    for (const [viewport, turned] of [[{ width: 390, height: 844 }, true], [{ width: 844, height: 390 }, false], [{ width: 1360, height: 850 }, false], [{ width: 320, height: 640 }, true]]) {
      const at = `@${viewport.width}x${viewport.height}`;
      await page.setViewportSize(viewport);
      await page.waitForFunction((width) => innerWidth === width, viewport.width);
      const image = await dialog.locator("img").boundingBox();
      assert.ok(image.x >= 0 && image.y >= 0 && image.x + image.width <= viewport.width && image.y + image.height <= viewport.height, `${at} the figure is cut off: ${JSON.stringify(image)}`);
      assert.equal(image.height > image.width, turned, `${at} ${turned ? "turned" : "upright"}`);
      const [long, short] = [Math.max(image.width, image.height), Math.min(image.width, image.height)];
      assert.ok(Math.abs(long / short - 2080 / 736) < 0.02, `${at} it keeps its proportions`);
      if (viewport.width === 390) assert.ok(long >= 2 * inline.width, `${long}px long, ${inline.width}px in the text`);
      for (const part of [".image-zoom-caption", ".image-zoom-file", ".image-zoom-close"]) {
        const box = await dialog.locator(part).boundingBox();
        assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height, `${at} ${part} is in the window`);
      }
    }
    // The text written between the tags follows the number on its line, with a space between.
    for (const caption of ["#fig-1 figcaption", ".image-zoom-caption"]) {
      const { text, line } = await page.locator(caption).evaluate((el) => {
        const [number, description] = [el.querySelector(".caption-number"), el.querySelector("p")].map((part) => part.getClientRects()[0]);
        return { text: el.textContent.replace(/\s+/g, " "), line: Math.abs(number.top - description.top) < 5 && description.left > number.right + 2 };
      });
      assert.match(text, /^그림 1\. 핀-핀 기둥의/, caption);
      assert.ok(line, `${caption} is one line of text`);
    }
    assert.equal(await dialog.locator("[id]").count(), 0, "the caption's copy repeats no id");
    const { violations } = await new AxeBuilder({ page }).include("#image-zoom").analyze();
    assert.deepEqual(violations.map((v) => v.id), []);
    assert.deepEqual(problems, []);
    await page.context().close();
  });

  it("offers a figure's file when it has more to show, and leaves the figure open behind it", async () => {
    // 1200px wide: twice what a phone shows, all of it on a desktop.
    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const figure = page.locator("#fig-1 img");
    await figure.scrollIntoViewIfNeeded();
    await page.locator("#fig-1 img.zoomable").waitFor();
    await figure.tap();
    const link = page.locator("#image-zoom[open] .image-zoom-file");
    assert.equal(await link.getAttribute("href"), `${server.origin}/blog/og/index.png`);
    assert.notEqual(await link.getAttribute("data-astro-reload"), null, "the client router leaves the file to the browser");
    const closed = await link.evaluate((a) => {
      a.addEventListener("click", (event) => event.preventDefault());
      a.click();
      return !document.getElementById("image-zoom").open;
    });
    assert.equal(closed, false);
    await page.setViewportSize({ width: 1360, height: 900 });
    await link.waitFor({ state: "hidden" });
    await page.locator("#image-zoom .image-zoom-close").click();
    await page.locator("#image-zoom:not([open])").waitFor({ state: "attached" });

    // An SVG that gives only its proportions reports 300×150.
    const svg = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1600 400'/%3E";
    await figure.evaluate((img, src) => Object.assign(img, { src, width: 1600, height: 400 }), svg);
    await page.waitForFunction(() => document.querySelector("#fig-1 img").naturalWidth === 300);
    await figure.click();
    const box = await page.locator("#image-zoom[open] img").boundingBox();
    assert.ok(box.width > 1300 && Math.abs(box.width / box.height - 4) < 0.02, `${box.width}x${box.height}`);
    await page.context().close();
  });

  it("numbers tables, keeps their values whole on a phone and the first column in place", async () => {
    const { page } = await open("/blog/column-buckling-notes/", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    await fontsLoaded(page);
    assert.match(await page.locator("figure#tbl-1 figcaption").innerText(), /^표 1\. 요소 수에 따른/);
    assert.equal(await page.locator("#tbl-2 .table-scroll").getAttribute("aria-label"), "표 2 (가로로 스크롤 가능)");
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const { values, wrapped, over } = await page.locator("#tbl-1").evaluate((figure) => {
        const lines = (cell) => {
          const range = document.createRange();
          range.selectNodeContents(cell);
          return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
        };
        const values = [...figure.querySelectorAll("td")].filter((cell) => getComputedStyle(cell).textAlign === "right");
        // Pretendard is not loaded here: give the font standing in for it the same width of digits (0.614em).
        const table = figure.querySelector("table");
        table.style.fontSize = "";
        const size = parseFloat(getComputedStyle(table).fontSize);
        const probe = values[0].appendChild(Object.assign(document.createElement("span"), { textContent: "0000000000" }));
        table.style.fontSize = `${(size * size * 6.14) / probe.getBoundingClientRect().width}px`;
        probe.remove();
        const scroller = figure.querySelector(".table-scroll");
        return { values: values.length, wrapped: values.filter((cell) => lines(cell) > 1).map((cell) => cell.textContent), over: scroller.scrollWidth - scroller.clientWidth };
      });
      assert.equal(values, 20);
      assert.deepEqual(wrapped, [], `@${width}px`);
      if (width === 390) assert.equal(over, 0, "five columns fit a phone");
    }
    await page.setViewportSize({ width: 390, height: 844 });

    // Seven columns scroll under the first one.
    const wide = page.locator("#tbl-2 .table-scroll");
    await wide.scrollIntoViewIfNeeded();
    const cells = () => wide.evaluate((el) => [...el.querySelectorAll("tbody tr:first-child td")].slice(0, 2).map((td) => Math.round(td.getBoundingClientRect().left)));
    const before = await cells();
    await wide.evaluate((el) => (el.scrollLeft = 20));
    const after = await cells();
    assert.equal(after[0], before[0], "the first column stays");
    assert.equal(after[1], before[1] - 20, "the second scrolls");
    // Opaque, in the colour of whatever the table sits on.
    const backgrounds = await wide.evaluate((el) => {
      const of = (node) => getComputedStyle(node).backgroundColor;
      const fold = document.querySelector(".prose").appendChild(document.createElement("details"));
      fold.open = true;
      const copy = fold.appendChild(el.cloneNode(true));
      return { page: [of(el.querySelector("tbody td")), of(document.body)], fold: [of(copy.querySelector("tbody td")), of(fold)] };
    });
    assert.equal(backgrounds.page[0], backgrounds.page[1]);
    assert.equal(backgrounds.fold[0], backgrounds.fold[1]);
    await wide.focus();
    assert.ok(await ringShows(page, wide), "the focus ring is drawn on both sides");
    await page.context().close();

    const { page: callout } = await open("/blog/structural-analysis-notes/", { viewport: { width: 390, height: 844 } });
    const [cell, box] = await callout.locator(".callout").evaluate((el) => {
      el.querySelector(".callout-body").innerHTML = '<div class="table-scroll wide"><table><tr><td>1</td></tr></table></div>';
      return [el.querySelector("td"), el].map((node) => getComputedStyle(node).backgroundColor);
    });
    assert.equal(cell, box);
    await callout.context().close();
  });

  it("offers a citation to copy and the post's revision history", async () => {
    const { page, problems } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1360, height: 900 } });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
    const cite = page.locator(".post-cite");
    await cite.locator("summary").click();
    assert.match(await cite.locator("#cite-bibtex").textContent(), /^@misc\{lee2026structuralanalysisnotes,/);
    assert.match(await cite.locator("#cite-plain").textContent(), /^이상민 \(2026\)\. 단순보 처짐 계산을 코드로 검증하기\. Sang Min Lee’s Blog\. https:\/\/concrete-sangminlee\.github\.io\/blog\/structural-analysis-notes\/$/);
    await cite.locator('[data-copy-target="cite-bibtex"]').click();
    await page.locator("#copy-toast.show").waitFor();
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /howpublished = \{\\url\{/);
    assert.match(
      await cite.locator(".cite-history a").getAttribute("href"),
      /^https:\/\/github\.com\/concrete-sangminlee\/blog\/commits\/main\/.*structural-analysis-notes\.mdx$/,
    );
    assert.deepEqual(problems, []);
    await page.context().close();
  });

  it("links to numbered equations and figures", async () => {
    const { page, problems } = await open("/blog/column-buckling-notes/", { viewport: { width: 1360, height: 900 } });
    await page.locator('.prose a[href="#eq-3.14"]').click();
    await page.waitForFunction(() => location.hash === "#eq-3.14");
    const box = await page.locator("#eq-3\\.14").boundingBox();
    assert.ok(box.y >= 0 && box.y < 450, `equation lands near the top (y=${box.y})`);
    assert.deepEqual(problems, []);
    await page.context().close();

    const { page: fig } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1360, height: 900 } });
    assert.match(await fig.locator("figure#fig-1 figcaption").textContent(), /^그림 1\./);
    await fig.context().close();
  });

  it("previews a footnote beside its number with a mouse, not on touch", async () => {
    const { page, problems } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1360, height: 900 } });
    const ref = page.locator(".prose a[data-footnote-ref]").nth(1);
    await ref.scrollIntoViewIfNeeded();
    await ref.hover();
    const preview = page.locator("#fn-preview");
    await preview.waitFor({ state: "visible" });
    assert.match(await preview.textContent(), /부호 규약은 아래 방향 처짐을 양수로 둔다/);
    assert.equal(await preview.locator("[data-footnote-backref], [id]").count(), 0, "no back link or duplicate ids in the copy");
    assert.equal(await ref.getAttribute("aria-describedby"), "fn-preview");
    const [r, p] = [await ref.boundingBox(), await preview.boundingBox()];
    assert.ok(p.x >= 0 && p.x + p.width <= 1360, "inside the viewport");
    assert.ok(Math.abs(p.y - (r.y + r.height)) < 20 || Math.abs(p.y + p.height - r.y) < 20, "next to its number");
    // The pointer can move onto the preview without it closing.
    await page.mouse.move(p.x + 10, p.y + 10, { steps: 3 });
    await page.waitForTimeout(300);
    assert.equal(await preview.isVisible(), true);
    await page.mouse.move(5, 5);
    await preview.waitFor({ state: "hidden" });
    // A note with a Korean label, whose id is percent-encoded.
    await page.locator(".prose a[data-footnote-ref]").first().hover();
    await preview.waitFor({ state: "visible" });
    assert.match(await preview.textContent(), /한국어 라벨을 쓴 각주도/);
    await page.mouse.move(5, 5);
    await preview.waitFor({ state: "hidden" });
    // Keyboard focus shows it too, and Escape closes it.
    await ref.focus();
    await preview.waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "hidden" });
    // Back and forth between two numbers, faster than the box closes: it shows the one it ends on.
    const back = await page.evaluate(() => {
      const [first, second] = document.querySelectorAll("article .prose a[data-footnote-ref]");
      for (const link of [first, second, first]) {
        link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        if (link === first && second.getAttribute("aria-describedby") === "fn-preview") return "both numbers claim the box";
        link.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
      }
      return document.getElementById("fn-preview").textContent;
    });
    assert.match(back, /한국어 라벨을 쓴 각주/);
    assert.deepEqual(problems, []);
    await page.context().close();

    // On touch the same tap opens the sheet (next test), not this box.
    const { page: phone } = await open("/blog/structural-analysis-notes/", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const tap = phone.locator("article .prose a[data-footnote-ref]").nth(1);
    await tap.scrollIntoViewIfNeeded();
    await tap.tap();
    await phone.locator("#ref-sheet:popover-open").waitFor();
    assert.equal(await phone.locator("#fn-preview:visible").count(), 0);
    await phone.context().close();
  });

  it("shows what a number points to at the bottom of a touch screen, and keeps the reader's place", async () => {
    const { page, problems } = await open("/blog/column-buckling-notes/", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    await fontsLoaded(page);
    const sheet = page.locator("#ref-sheet:popover-open");
    const link = (href) => page.locator(`article .prose a[href="${href}"]`).first();
    const place = () => page.evaluate(() => [Math.round(scrollY), location.hash]);
    const duplicates = () =>
      page.evaluate(() => {
        const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
        return ids.filter((id, i) => ids.indexOf(id) !== i);
      });
    for (const [locator, name, content, go] of [
      [link("#eq-3.14"), "식 (3.14)", ".katex-display .eq-body", "본문에서 보기"],
      // One line of a numbered block shows the whole block.
      [link("#eq-3.16"), "식 (3.16)", ".katex-display .eq-body", "본문에서 보기"],
      [link("#fig-1"), "그림 1", "figure img", "본문에서 보기"],
      [link("#tbl-2"), "표 2", "figure table", "본문에서 보기"],
      // A Korean label, whose id is percent-encoded.
      [page.locator("article .prose a[data-footnote-ref]").first(), "각주 1", "p", "각주 목록에서 보기"],
    ]) {
      await locator.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 200));
      const before = await place();
      await locator.tap();
      await sheet.waitFor();
      assert.equal(await sheet.getAttribute("aria-label"), name);
      assert.equal(await sheet.locator(".ref-sheet-bar strong").innerText(), name);
      assert.equal(await sheet.locator(".ref-sheet-bar a").innerText(), go);
      assert.equal(await sheet.locator(content).first().isVisible(), true, `${name} shows its ${content}`);
      assert.equal(await sheet.locator("[data-footnote-backref]").count(), 0);
      assert.deepEqual(await duplicates(), [], name);
      assert.deepEqual(await place(), before, `${name} leaves the page where it was`);
      assert.equal(await page.evaluate(() => document.activeElement.id), "ref-sheet");
      const box = await sheet.boundingBox();
      assert.ok(Math.abs(box.y + box.height - 844) <= 1 && box.height <= 844 * 0.6 + 1, `${name}: ${JSON.stringify(box)}`);
      // It stays while the reader scrolls, and a tap on the text closes it.
      await page.evaluate(() => window.scrollBy(0, 100));
      assert.equal(await sheet.isVisible(), true);
      await page.touchscreen.tap(4, 90);
      await sheet.waitFor({ state: "hidden" });
      await page.waitForFunction((el) => document.activeElement === el, await locator.elementHandle());
    }
    // Not everyone can tap outside it: a screen reader has no "outside".
    await link("#eq-3.14").tap();
    await sheet.getByRole("button", { name: "닫기" }).tap();
    await sheet.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("href") === "#eq-3.14");
    // A finger's scroll is a gesture of its own, not a tap outside.
    await link("#eq-3.14").tap();
    await sheet.waitFor();
    const cdp = await page.context().newCDPSession(page);
    const from = await page.evaluate(() => scrollY);
    const touch = (type, ...touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    for (let swipe = 0; swipe < 2; swipe++) {
      await touch("touchStart", { x: 195, y: 460 });
      for (let y = 420; y >= 140; y -= 40) await touch("touchMove", { x: 195, y });
      await touch("touchEnd");
    }
    await page.waitForFunction((y) => scrollY > y + 500, from);
    assert.equal(await sheet.isVisible(), true);
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
    assert.deepEqual(violations.map((v) => `${v.id} ${v.nodes[0]?.target}`), []);
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "hidden" });
    assert.deepEqual(problems, []);
    await page.context().close();
  });

  it("goes from the sheet to the formula itself, and Back returns to the line", async () => {
    const { page, problems } = await open("/blog/column-buckling-notes/", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await page.evaluate(() => (document.documentElement.style.scrollBehavior = "auto"));
    await fontsLoaded(page);
    const link = page.locator('article .prose a[href="#tbl-1"]');
    await link.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 700));
    const before = await page.evaluate(() => scrollY);
    await link.tap();
    const sheet = page.locator("#ref-sheet:popover-open");
    await sheet.locator(".ref-sheet-bar a").tap();
    await page.waitForFunction(() => location.hash === "#tbl-1");
    await sheet.waitFor({ state: "hidden" });
    await page.waitForFunction(() => Math.abs(document.getElementById("tbl-1").getBoundingClientRect().top - 80) < 20);
    await page.goBack();
    await page.waitForFunction((y) => location.hash === "" && Math.abs(scrollY - y) <= 5, before);

    // A link cut off inside a percent escape leads nowhere, but breaks nothing.
    await link.evaluate((a) => (a.href = "#eq-%E0"));
    await page.locator('article .prose a[href="#eq-%E0"]').tap();
    assert.equal(await sheet.count(), 0);
    assert.deepEqual(problems, []);
    await page.context().close();
  });

  it("shows a distant formula, figure or table beside its number with a mouse", async () => {
    const { page, problems } = await open("/blog/column-buckling-notes/", { viewport: { width: 1360, height: 850 } });
    await page.evaluate(() => (document.documentElement.style.scrollBehavior = "auto"));
    await fontsLoaded(page);
    // Fake timers that only move by hand: "no card" is checked after the time one would take to show.
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 60_000);
    const card = page.locator("#fn-preview.ref-card");
    const hover = async (locator, y) => {
      await page.mouse.move(2, 400);
      await page.clock.fastForward(1000);
      await locator.evaluate((el, y) => window.scrollBy(0, el.getBoundingClientRect().top - y), y);
      await locator.hover();
      await page.clock.fastForward(1000);
    };
    const link = (href) => page.locator(`article .prose a[href="${href}"]`).first();
    // Far from its target: a copy of the link stands in for a later mention.
    await link("#eq-3.14").evaluate((el) => document.querySelector(".prose").firstElementChild.append(" ", el.cloneNode(true)));
    for (const [href, y, content] of [["#eq-3.14", 300, ".katex-display"], ["#tbl-2", 700, "figure table"], ["#fig-1", 700, "figure img"]]) {
      await hover(link(href), y);
      await card.waitFor();
      assert.equal(await card.locator(content).isVisible(), true);
      assert.equal(await card.locator("[id]").count(), 0);
      assert.equal(await link(href).getAttribute("aria-describedby"), "fn-preview");
      const box = await card.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= 1360 && box.y >= 64 && box.y + box.height <= 850, `${href}: ${JSON.stringify(box)}`);
    }
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "hidden" });
    // The formula right above this line is on screen already.
    await hover(page.locator('article .prose a[href="#eq-3.14"]').nth(1), 500);
    assert.equal(await page.locator("#eq-3\\.14").evaluate((el) => el.getBoundingClientRect().top > 64), true);
    assert.equal(await card.isVisible(), false);
    // Nor does a pointer that only crosses the link open one.
    await hover(link("#fig-1"), 700);
    await card.waitFor();
    await page.keyboard.press("Escape");
    await page.mouse.move(2, 400);
    await page.clock.fastForward(1000);
    await link("#fig-1").hover();
    await page.clock.fastForward(50);
    await page.mouse.move(2, 400);
    await page.clock.fastForward(1000);
    assert.equal(await card.isVisible(), false);
    // A click still goes there.
    await hover(link("#eq-3.14"), 300);
    await card.waitFor();
    await link("#eq-3.14").click();
    await page.waitForFunction(() => location.hash === "#eq-3.14");
    assert.equal(await card.isVisible(), false);
    await page.mouse.move(2, 400);
    await page.clock.fastForward(1000);
    assert.equal(await page.locator('[aria-describedby="fn-preview"]').count(), 0);
    assert.deepEqual(problems, []);
    await page.context().close();

    // A figure the reader hasn't reached yet loads in the card, which grows then.
    const { page: slow } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1360, height: 520 }, reducedMotion: "reduce" });
    let send;
    const held = new Promise((resolve) => (send = resolve));
    await slow.route("**/og/index.png?slow", async (route) => {
      await held;
      await route.continue();
    });
    const early = slow.locator('article .prose a[href="#fig-1"]').first();
    await slow.evaluate(() => {
      document.querySelector("#fig-1 img").src += "?slow";
      document.querySelector(".prose p").append(" ", document.querySelector('.prose a[href="#fig-1"]').cloneNode(true));
    });
    await early.hover();
    const grown = slow.locator("#fn-preview.ref-card");
    await grown.waitFor();
    // The caption alone fits below the link; the figure doesn't.
    const [caption, at] = [await grown.boundingBox(), await early.boundingBox()];
    assert.ok(caption.y > at.y && caption.height < 100, JSON.stringify(caption));
    send();
    await slow.waitForFunction(() => {
      const box = document.getElementById("fn-preview").getBoundingClientRect();
      return box.height > 150 && box.top >= 64 && box.bottom <= innerHeight;
    });
    await slow.context().close();
  });

  it("does not open the footnote preview when the mouse follows a back link", async () => {
    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1360, height: 900 } });
    const ref = page.locator(".prose a[data-footnote-ref]").nth(1);
    const preview = page.locator("#fn-preview");
    await ref.click();
    await page.locator('[data-footnote-backref][href="#user-content-fnref-1"]').click();
    await page.mouse.move(2, 300);
    await page.waitForFunction(() => document.activeElement?.id === "user-content-fnref-1");
    await page.waitForTimeout(400);
    assert.equal(await preview.isVisible(), false);
    // The keyboard's back link still shows it.
    await page.locator('[data-footnote-backref][href="#user-content-fnref-1"]').focus();
    await page.keyboard.press("Enter");
    await preview.waitFor({ state: "visible" });
    await page.context().close();
  });

  it("keeps a long footnote preview between the header and the window's bottom", async () => {
    for (const viewport of [{ width: 1360, height: 640 }, { width: 680, height: 450 }]) {
      const { page } = await open("/blog/structural-analysis-notes/", { viewport });
      await page.evaluate(() => {
        document.documentElement.style.scrollBehavior = "auto";
        const text = document.querySelector("#user-content-fn-1 p");
        text.prepend("가정과 부호 규약을 길게 설명하는 각주이다. ".repeat(30));
      });
      const ref = page.locator(".prose a[data-footnote-ref]").nth(1);
      const preview = page.locator("#fn-preview");
      const inside = async (label) => {
        await preview.waitFor({ state: "visible" });
        const box = await preview.boundingBox();
        const header = await page.locator("#site-header").boundingBox();
        assert.ok(box.y >= header.y + header.height, `${label}: top ${box.y} is under the header`);
        assert.ok(box.y + box.height <= viewport.height, `${label}: bottom ${box.y + box.height}`);
      };
      for (const at of [0.2, 0.44, 0.48, 0.52, 0.56, 0.8]) {
        await page.mouse.move(2, viewport.height - 2);
        await ref.evaluate((el, y) => window.scrollBy(0, el.getBoundingClientRect().top - y), viewport.height * at);
        const r = await ref.boundingBox();
        await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
        await inside(`${viewport.width}x${viewport.height} at ${at}`);
        await page.keyboard.press("Escape");
      }
      // Tab from outside the window: the box is placed before the scroll ends.
      await page.mouse.move(2, viewport.height - 2);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.locator(".prose a[data-footnote-ref]").first().focus();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.keyboard.press("Tab");
      await inside(`${viewport.width}x${viewport.height} by Tab`);
      await page.context().close();
    }
  });

  it("keeps the footnote preview open while the mouse is pressed in it", async () => {
    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1360, height: 900 } });
    await page.evaluate(() => (document.documentElement.style.scrollBehavior = "auto"));
    const preview = page.locator("#fn-preview");
    await page.locator(".prose a[data-footnote-ref]").first().focus();
    await page.keyboard.press("Tab");
    await preview.waitFor({ state: "visible" });
    const box = await preview.boundingBox();
    await page.mouse.move(box.x + 20, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(300);
    assert.equal(await preview.isVisible(), true);
    await page.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    assert.ok((await page.evaluate(() => getSelection().toString())).length > 0, "the note's text can be selected");
    await page.mouse.move(2, 5);
    await preview.waitFor({ state: "hidden" });
    // Tabbing on closes it even when the mouse happens to rest in it.
    await page.locator(".prose a[data-footnote-ref]").first().focus();
    await page.keyboard.press("Tab");
    await preview.waitFor({ state: "visible" });
    await page.mouse.move(box.x + 20, box.y + box.height / 2);
    await page.keyboard.press("Tab");
    await preview.waitFor({ state: "hidden" });
    await page.context().close();
  });

  it("keeps the footnote preview, and the selection inside it, when a drag runs past its edge", async () => {
    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1360, height: 900 } });
    await page.evaluate(() => (document.documentElement.style.scrollBehavior = "auto"));
    // Fake timers: a close that is pending runs in the fast-forward, so
    // "still open" is checked without waiting.
    await page.clock.install();
    const preview = page.locator("#fn-preview");
    await page.locator(".prose a[data-footnote-ref]").nth(1).hover();
    await preview.waitFor({ state: "visible" });
    const box = await preview.boundingBox();
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 60, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width + 40, y, { steps: 6 });
    await page.clock.fastForward(1000);
    assert.equal(await preview.isVisible(), true, "open while the button is down outside it");
    await page.mouse.up();
    await page.clock.fastForward(1000);
    assert.equal(await preview.isVisible(), true, "and after the release, so the selection can be copied");
    const selected = await page.evaluate(() => getSelection().toString());
    assert.ok(selected.length > 0 && (await preview.innerText()).includes(selected), `only the note's text is selected: ${JSON.stringify(selected.slice(0, 80))}`);
    // The next press elsewhere closes it.
    await page.mouse.click(5, 300);
    await preview.waitFor({ state: "hidden" });
    await page.context().close();
  });

  it("leaves the footnote preview in place over a number inside it", async () => {
    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1360, height: 900 } });
    await page.evaluate(() => {
      const number = document.querySelector("#user-content-fnref-1").closest("sup").cloneNode(true);
      document.querySelector("#user-content-fn-1 p").prepend(number);
    });
    await page.locator("#user-content-fnref-1").first().hover();
    const preview = page.locator("#fn-preview");
    await preview.waitFor({ state: "visible" });
    const before = await preview.boundingBox();
    const nested = preview.locator("a[data-footnote-ref]");
    await nested.hover();
    await page.waitForTimeout(300);
    assert.deepEqual(await preview.boundingBox(), before);
    await nested.click();
    await preview.waitFor({ state: "hidden" });
    await page.context().close();
  });

  it("highlights the table of contents on a cut-off section link", async () => {
    const { page, problems } = await open("/blog/structural-analysis-notes/#%EA%B2%B0%EA", { viewport: { width: 1360, height: 900 } });
    await page.mouse.wheel(0, 1200);
    await page.locator('.toc-sticky [data-toc-slug][aria-current="location"]').waitFor();
    await page.locator('a[rel="prev"]').click();
    await page.waitForURL("**/attention-basics/");
    await page.locator('.toc-sticky [data-toc-slug][aria-current="location"]').waitFor();
    assert.deepEqual(problems, []);
    await page.context().close();
  });

  it("names headings without their permalink's label", async () => {
    const { page } = await open("/blog/structural-analysis-notes/");
    assert.equal(await page.getByRole("heading", { name: "문제 설정", exact: true }).count(), 1);
    assert.equal(await page.getByRole("link", { name: "‘문제 설정’ 섹션 링크", exact: true }).count(), 1);
    await page.context().close();
  });

  it("shows a back-to-top button that returns to the title, on a phone only while scrolling up", async () => {
    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 390, height: 700 }, isMobile: true });
    await page.evaluate(() => (document.documentElement.style.scrollBehavior = "auto"));
    const button = page.locator("#to-top");
    /** Scrolls, and waits until the button has had its say. */
    const scroll = (by) => page.evaluate((by) => new Promise((resolve) => {
      window.addEventListener("scroll", () => requestAnimationFrame(() => requestAnimationFrame(resolve)), { once: true });
      window.scrollBy(0, by);
    }), by);
    assert.equal(await button.isVisible(), false);
    await scroll(1000);
    await scroll(1000);
    assert.equal(await button.isVisible(), false, "it would cover the text the reader goes on to");
    await scroll(-4);
    assert.equal(await button.isVisible(), false, "a jitter is not a change of direction");
    await scroll(-4);
    await button.waitFor({ state: "visible" });
    await scroll(300);
    assert.equal(await button.isVisible(), false);
    await scroll(-100);
    await button.focus();
    await scroll(300);
    assert.equal(await button.isVisible(), true, "it stays while it has the focus");
    await button.click();
    await page.waitForFunction(() => window.scrollY < 10);
    assert.equal(await button.isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "post-article-title");
    await page.context().close();

    // Beside the text of a wide window there is room for it.
    const { page: wide } = await open("/blog/structural-analysis-notes/", { viewport: { width: 1360, height: 700 } });
    await wide.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await wide.locator("#to-top").waitFor({ state: "visible" });
    await wide.context().close();
  });

  it("navigates between posts with the client router and keeps scripts alive", async () => {
    const { page, problems } = await open("/blog/posts/");
    await page.locator('a[href="/blog/attention-basics/"]').first().click();
    await page.waitForURL("**/attention-basics/");
    await page.locator("h1", { hasText: "어텐션" }).waitFor();
    // TOC script re-initialised after the swap.
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.waitForFunction(() => document.querySelector('.toc-sticky [aria-current="location"]') !== null);
    assert.deepEqual(problems, []);
    await page.context().close();
  });
});
