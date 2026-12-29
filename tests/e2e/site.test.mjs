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
import { AxeBuilder } from "@axe-core/playwright";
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
    assert.match(html, /<figcaption>그림 1\./);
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

  it("never strands a meta separator, and keeps wide content inside the column", async () => {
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

    const { page: math } = await open("/blog/column-buckling-notes/", { viewport: { width: 375, height: 740 }, isMobile: true });
    const tagged = math.locator("#eq-3\\.14");
    await tagged.scrollIntoViewIfNeeded();
    const t = await math.evaluate(() => {
      const d = document.getElementById("eq-3.14");
      const bases = d.querySelectorAll(".katex-html > .katex-base");
      return {
        tag: d.querySelector(".katex-tag").getBoundingClientRect().left,
        formulaEnd: bases[bases.length - 1].getBoundingClientRect().right,
        focusable: d.getAttribute("tabindex"),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    assert.ok(t.tag >= t.formulaEnd - 1, "the equation number follows the formula instead of covering it");
    assert.equal(t.focusable, "0", "a formula that scrolls can be scrolled from the keyboard");
    assert.ok(t.overflow <= 0);
    const rows = math.locator(".katex-display:has(#eq-3\\.16)");
    assert.equal(await rows.getAttribute("tabindex"), null, "a numbered align block that fits is not a scroll region");
    assert.equal(await rows.locator("#eq-3\\.15").count(), 1, "each row has its own address");
    await math.context().close();

    const { page: video } = await open("/blog/plain-markdown-post/", { viewport: { width: 375, height: 740 }, isMobile: true });
    const v = await video.evaluate(() => ({
      iframe: document.querySelector(".prose iframe").getBoundingClientRect().width,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    assert.ok(v.iframe <= 340 && v.overflow <= 0, `a 560px YouTube embed fits (${v.iframe}px, overflow ${v.overflow})`);
    await video.context().close();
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
    }));
    assert.deepEqual(p, {
      pre: "visible",
      wrap: "pre-wrap",
      table: "visible",
      scheme: "light",
      sidebar: "none",
      codeBreak: "avoid",
      tableFont: "12.8px",
    });
    await page.context().close();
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

  it("opens a figure wider than the column at full size, and closes it", async () => {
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

    // On a phone the figure scrolls sideways; the close button stays in view.
    const { page: phone } = await open("/blog/structural-analysis-notes/", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const small = phone.locator(".prose figure img");
    await small.scrollIntoViewIfNeeded();
    await phone.waitForFunction(() => document.querySelector(".prose figure img")?.complete);
    await small.focus();
    await phone.keyboard.press("Enter");
    await phone.locator("#image-zoom[open]").waitFor();
    await phone.evaluate(() => (document.getElementById("image-zoom").scrollLeft = 10_000));
    const close = await phone.locator(".image-zoom-close").boundingBox();
    assert.ok(close.x >= 0 && close.x + close.width <= 390, `close button at x=${close.x}`);
    await phone.context().close();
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
    assert.deepEqual(problems, []);
    await page.context().close();

    const { page: phone } = await open("/blog/structural-analysis-notes/", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const tap = phone.locator(".prose a[data-footnote-ref]").nth(1);
    await tap.scrollIntoViewIfNeeded();
    await tap.tap();
    await phone.waitForFunction(() => location.hash === "#user-content-fn-1");
    assert.equal(await phone.locator("#fn-preview:visible").count(), 0);
    await phone.context().close();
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

  it("shows a back-to-top button on long posts that returns to the title", async () => {
    const { page } = await open("/blog/structural-analysis-notes/", { viewport: { width: 390, height: 700 }, isMobile: true });
    const button = page.locator("#to-top");
    assert.equal(await button.isVisible(), false);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await button.waitFor({ state: "visible" });
    await button.click();
    await page.waitForFunction(() => window.scrollY < 10);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "post-article-title");
    await page.context().close();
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
