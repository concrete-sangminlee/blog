# Notes for agents working on this repo

Personal blog (Korean) at https://concrete-sangminlee.github.io/blog/, built with Astro 7 and deployed to GitHub Pages by `.github/workflows/deploy.yml` after the same CI that runs on pull requests. README.md is a short front page; the detail lives in `docs/`: `writing.md` (publishing steps, MDX components, numbered equations and figures), `admin.md` and `development.md` (commands, features, checks, deployment, search registration). Read the relevant one before changing behaviour it describes, and keep it accurate. Put new detail there, not in the README.

## Owner's standing decisions

Do not propose or reintroduce any of these:

- No RSS/Atom feed, no site search, no tag pages, no favicons, and no "reading paths" or series navigation.
- The site is dark-only. Do not add a light theme or a toggle.
- Comments use Disqus.
- Pretendard font files load from jsDelivr. Only their `@font-face` CSS is vendored, via `scripts/vendor-pretendard.mjs`.
- TypeScript stays on 6, because `@astrojs/check` does not support 7.
- `src/content/blog/` is intentionally empty. Never write real posts there; test content lives in `tests/fixtures/blog/`.
- The admin (`/blog/admin/`) commits straight to `main`. The GitHub token lives in memory only.

## Where things live

- `src/lib/` holds framework-free rules shared by the build, `scripts/`, the admin and the unit tests. Change a rule there once rather than copying it.
  - `post-rules.ts`: frontmatter and line rules.
  - `content-check.ts`: checks that need the real Markdown/MDX parser, including that every `#eq-…`/`#fig-…`/`#tbl-…` link has a target.
  - `markdown/`: rehype and remark plugins. `syntax.ts` is the one list of parser plugins the build and the content check share.
  - `anchors.ts`: ids for numbered equations and tables (`eq-…`, `tbl-…`, given in rehype-prose) and figures (`fig-…`, given in `<Figure>`), and the list behind the admin's "번호 링크" menu.
  - `citation.ts` (BibTeX and plain citations for `PostCite`) and `archive.ts` (year grouping for `/posts/`), both in `SITE_TIME_ZONE`.
  - `decoded.ts` stands alone so that post pages don't load the chunk they would share with the admin.
- `src/scripts/` holds a post page's browser scripts: `formulas.ts` (fitting), `references.ts` (previews of what a number points to) and `copy.ts`.
- `src/utils/heading-font.ts` cuts the Korean heading font down to the characters headings use. A new `h1` to `h4` in a page or component must also go into its `FIXED` list, or `check:dist` fails.
- `src/data/site.config.ts` is the single source for the site origin, base path, author and repository. `astro.config.ts` and `scripts/check-dist.mjs` read it; do not hardcode the URL elsewhere.
- `src/admin/` is the browser admin. `main.ts` wires the UI; `autosave.ts` (autosave storage and three-way merge), `preview.ts` (preview transform) and `lines.ts` are pure and unit-tested in `tests/unit/admin-logic.test.ts`. Every save is one commit through GraphQL `createCommitOnBranch`, with the loaded blob SHAs as concurrency tokens.
- Audit messages are written in Korean, and each says what to do.

## Checks

- `npm run check` runs typecheck, audits, unit tests, both builds and `check:dist`.
- Browser tests: run `npm run test:e2e` with `CHROMIUM_PATH=/opt/pw-browsers/chromium` when Playwright's own browser isn't installed.
- `npm run test:lighthouse` (same env var) is the CI gate. Accessibility, best practices and SEO must stay at 100, and performance at 85 or higher.
- After changing a remark or rehype plugin, delete `node_modules/.astro/`. Astro caches rendered Markdown there and will otherwise serve stale HTML.
- `scripts/check-dist.mjs` enforces links, anchors, metadata, image sizes, page-weight budgets and a cap on view-transition names. Extend it rather than loosening it.
