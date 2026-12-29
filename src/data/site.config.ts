export const SITE = {
  title: "Sang Min Lee’s Blog",
  description: "구조공학과 인공지능의 교차점에서 기록을 남기는 블로그.",
  author: "Sang Min Lee",
  // Kept without a trailing slash so string templates like `${SITE.base}/foo`
  // don't produce `/blog//foo`. astro.config.ts intentionally keeps its own
  // `base: "/blog/"` because Astro's router expects trailing slashes there.
  base: "/blog",
  lang: "ko-KR",
  /** Origin the site is served from (astro.config.ts `site`, scripts/check-dist.mjs). */
  origin: "https://concrete-sangminlee.github.io",
} as const;

export const NAV_ITEMS = [
  { label: "홈", href: "/" },
  { label: "전체 글", href: "/posts/" },
  { label: "소개", href: "/about/" },
] as const;

export const SOCIAL = {
  github: "https://github.com/concrete-sangminlee",
  email: "mailto:201612445@snu.ac.kr",
  /** The owner's homepage, on the same github.io origin. */
  homepage: "https://concrete-sangminlee.github.io/",
  scholar: "https://scholar.google.com/citations?user=ogvd_LsAAAAJ",
  orcid: "https://orcid.org/0000-0002-6822-5252",
} as const;

/**
 * The author is the same Person the homepage describes: the blog refers to
 * its @id instead of declaring a second, poorer entity, so search engines
 * join the homepage, the blog and the profiles in sameAs.
 */
export const AUTHOR = {
  id: "https://concrete-sangminlee.github.io/#person",
  name: "Sang Min Lee",
  alternateName: "이상민",
  affiliation: "서울대학교 협동과정 인공지능전공 박사과정",
  url: SOCIAL.homepage,
  sameAs: [SOCIAL.scholar, SOCIAL.orcid, SOCIAL.github],
} as const;

/** The top of the home page; the site's social card says the same. */
export const HOME = {
  title: "구조공학과 인공지능의 기록",
  description: `${AUTHOR.affiliation} ${AUTHOR.alternateName}이 씁니다.`,
} as const;

/**
 * Search-engine ownership codes, emitted as <meta> on the home page when
 * set: Google Search Console (URL-prefix property for the /blog/ URL) and
 * Naver Search Advisor. See docs/development.md "검색 등록".
 */
export const VERIFICATION = {
  google: "",
  naver: "",
} as const;

/** Where posts live on GitHub; used by the browser admin at /admin/. */
export const REPO = {
  owner: "concrete-sangminlee",
  name: "blog",
  branch: "main",
  contentDir: "src/content/blog",
} as const;
