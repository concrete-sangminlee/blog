# Sang Min Lee’s Blog

[![CI](https://github.com/concrete-sangminlee/blog/actions/workflows/ci.yml/badge.svg)](https://github.com/concrete-sangminlee/blog/actions/workflows/ci.yml) [![Deploy](https://github.com/concrete-sangminlee/blog/actions/workflows/deploy.yml/badge.svg)](https://github.com/concrete-sangminlee/blog/actions/workflows/deploy.yml)

구조공학과 인공지능의 교차점에서 기록을 남기는 개인 블로그.

**https://concrete-sangminlee.github.io/blog/**

## Features

- **PNG social cards**: 글마다 1200×630 카드를 자동 생성합니다. 카카오톡·X·페이스북·슬랙은 SVG `og:image`를 표시하지 않으므로 PNG로 굽고, 목록 썸네일로는 같은 카드를 표시 크기의 두 배(512px) WebP로 줄여 씁니다(약 8KB).
- **Publish gate**: `draft: false` 글은 `verified: true`가 있어야 스키마·감사·admin 저장을 모두 통과합니다.
- **One rulebook**: 제목·설명 길이, slug, 날짜, 문체 감사 규칙이 `src/lib/post-rules.ts` 한 곳에 있고 콘텐츠 스키마, `audit:blog`, `new-post`, admin이 모두 이것을 씁니다.
- **Writing extras**: 단에 맞춰 줄어든 그림은 눌러서 원래 크기로 보기, 섹션 고유 링크(`#`, 누르면 주소가 복사됨), 코드 줄 번호(```` ```python showLineNumbers ````), 모바일 접이식 목차, 태그 기반 관련 글, 각주(한국어 라벨, 마우스를 올리거나 Tab으로 가면 본문 옆에 내용 미리보기), 번호 붙은 식·그림으로 가는 링크(아래 참고), 가로 스크롤 표, KaTeX(수식이 있는 글에서만 로드), 인쇄용 스타일, MDX 컴포넌트 `<Callout>`·`<Figure>`.
- **Dark-only theme**: 모든 페이지를 다크 테마로 고정합니다. 모든 글자색이 WCAG AA 명도 대비(4.5:1)를 넘습니다.
- **Accessible & fast**: CI가 매번 axe-core 검사(WCAG 2.2 AA), 페이지 용량 예산, Lighthouse(모바일, 3회 중앙값)를 돌립니다. 접근성·권장사항·SEO는 100, 성능은 85 미만이면 실패합니다. 현재 성능은 홈·글·목록 모두 100입니다.
- **Cite & history**: 글 끝의 "이 글 인용하기"에서 참고문헌 형식과 BibTeX를 바로 복사할 수 있고, GitHub의 수정 이력으로 이어집니다. 긴 글에는 맨 위로 버튼이 나타납니다.
- **Archive**: 전체 글 목록은 최신 10개를 카드로, 나머지는 연도별로 날짜와 제목만 한 줄씩 보여 줘 글이 많아져도 가볍습니다.
- **Smart 404**: 없는 주소로 오면 주소가 가장 비슷한 글이나 페이지를 "혹시 이 글을 찾으셨나요?"로 제안하고(대소문자, 뒤에 붙은 경로, 중간에 잘린 한글 주소도 처리), 최근 글을 보여 줍니다.
- **Stable layout**: `public/images/`의 이미지는 빌드 때 크기를 읽어 `width`·`height`를 넣으므로, 이미지가 늦게 떠도 화면이 밀리지 않고 `#섹션` 링크가 정확히 그 위치로 갑니다(`check:dist`가 확인).

## Tech Stack

- [Astro 7](https://astro.build) + Content Layer (`glob` loader)
- [Tailwind CSS v4](https://tailwindcss.com)
- [MDX](https://mdxjs.com) / Markdown (`.md`, `.mdx` 모두 지원)
- [KaTeX](https://katex.org): 빌드에 쓴 버전의 CSS를 직접 호스팅
- [Expressive Code](https://expressive-code.com)
- [satori](https://github.com/vercel/satori) + [resvg](https://github.com/yisibl/resvg-js): 소셜 카드
- [Disqus](https://disqus.com): 댓글

## Usage

Node 22.23.4 이상이 필요합니다(`.nvmrc`는 24).

```bash
npm run dev                         # 개발 서버 (초안도 보임)
npm run dev:fixture                 # 테스트용 예시 글로 개발 서버
npm run new-post "글 제목"           # src/content/blog/에 초안 생성
npm run check                       # 커밋 전 전체 검사 (아래 참고)
npm run build && npm run preview    # 프로덕션 빌드 확인
```

### 발행 체크리스트

1. 사실·인용·개인 경험의 범위를 확인
2. frontmatter에 `verified: true` 설정
3. `draft: false` 설정

날짜는 시간대 오프셋까지 적습니다(`2026-11-04T21:00:00+09:00`). `new-post`와 admin은 자동으로 이렇게 씁니다. 오프셋이 없으면 YAML이 UTC로 읽어 저녁에 쓴 글이 다음 날로 표시될 수 있습니다.

### MDX 컴포넌트

`.mdx` 글에서는 import 없이 쓸 수 있습니다.

```mdx
<Callout type="warning" title="단위 주의">
하중은 kN/m, 길이는 m 기준이다.
</Callout>

<Figure src="/blog/images/beam.png" alt="단순보 처짐 곡선" caption="그림 1. 단순보 처짐" />
```

식과 그림은 번호로 가리킬 수 있습니다. `\tag{3.14}`를 붙인 식은 `#eq-3.14`, 캡션이 "그림 2."처럼 번호로 시작하는 `<Figure>`는 `#fig-2` 주소를 갖습니다. `align`처럼 여러 줄인 식은 줄마다 `\tag`를 붙이면 각각 주소가 생깁니다.

```md
비탄성 영역은 [식 (3.14)](#eq-3.14)를 따르고, 처짐 곡선은 [그림 2](#fig-2)와 같다.
```

없는 번호로 가는 링크나 두 번 쓴 번호는 감사와 admin 저장 전 점검에서 오류로 잡힙니다.

`type`은 `note`, `tip`, `warning`, `danger` 중 하나입니다. 이미지는 `public/images/`에 두고 `/blog/images/...`로 참조합니다(`/blog`를 빼면 감사에서 오류로 잡힙니다).

`.mdx`에서 본문의 `{…}`는 JavaScript로 실행됩니다(`{1, 2, 3}`이 `3`으로 바뀜). 중괄호를 글자로 쓰려면 `\{ … \}`나 백틱을 쓰세요. 감사가 이를 오류로 잡습니다.

### 한국어 Markdown에서 주의할 점

- `**중요(important)**는`처럼 닫는 `**` 앞이 괄호·따옴표·`%`이고 뒤에 조사가 붙어도 굵게 표시됩니다(CommonMark 기본 규칙과 다르게, [CJK 친화 규칙](https://github.com/tats-u/markdown-cjk-friendly)을 씁니다). admin 미리보기도 같습니다.
- 주소 뒤에 조사를 바로 붙이면(`https://example.com를`) 조사까지 링크가 됩니다. 한 칸 띄우거나 `[글자](주소)`로 쓰세요. 감사가 잡습니다.
- `--force`처럼 쓴 하이픈 두 개는 그대로 나옵니다(em dash로 바뀌지 않음).

## Checks

| 명령 | 내용 |
| --- | --- |
| `npm run typecheck` | `astro check`: `.astro`와 `.ts` 전체를 strictest 설정으로 검사 |
| `npm run audit:blog` | 글 감사: 빌드와 같은 파서로 읽어 찾는 문제(`.mdx` 문법과 `{…}`, 없는 컴포넌트, KaTeX가 못 그리는 수식, 글자 그대로 보일 `**`·`~~`·공백 든 이미지 경로·정의 없는 각주, 조사를 삼키는 주소, `===` 밑줄 h1), frontmatter 값의 형식(true/false, 따옴표 문자열, 숫자 태그, URL에 못 쓰는 slug, 대표 이미지의 url·alt), 길이, 섹션 수, em dash, `#` 제목, 미래 날짜, `/blog` 빠진 링크, alt 없는 이미지, 닫히지 않은 코드 블록, 없는 식·그림 번호로 가는 `#eq-…`·`#fig-…` 링크와 두 번 쓴 번호, 한 문단의 `$` 두 개 이상(수식으로 읽혀 사라짐: 가격은 `\$`로), 하위 폴더나 예약된 주소(`about`, `posts`, `admin`, `og`, `images`, `404`), slug 충돌 (`-- --show-warnings`로 경고까지) |
| `npm test` | 공유 모듈 단위 테스트 (Node 내장 테스트 러너) |
| `npm run build:fixture` | `tests/fixtures/blog`의 예시 글로 사이트를 `dist-fixture/`에 빌드 |
| `npm run check:dist` | 빌드 결과의 내부 링크·앵커, 메타데이터, JSON-LD, 소셜 카드 크기, sitemap, 페이지 용량 예산(gzip: HTML 60KB, CSS 70KB, JS 25KB) 검사 |
| `npm run test:e2e` | 브라우저 테스트: admin(가짜 GitHub API, 이미지 업로드 포함), 예시 사이트(목차, 모바일, 페이지 전환), axe-core 접근성 검사 |
| `npm run test:lighthouse` | 예시 사이트에 Lighthouse 모바일 검사(3회 중앙값). 기준 미달 시 실패, 보고서는 `lighthouse-reports/` |
| `npm run check:links` | 글 속 외부 링크가 살아 있는지 확인 (CI가 매주 월요일 자동 실행) |
| `npm run check` | typecheck → 감사 → 단위 테스트 → 두 빌드 → 산출물 검사 |

실제 블로그가 비어 있어도 글 템플릿이 망가지지 않도록, CI는 항상 예시 글(fixture)로도 빌드하고 테스트합니다. 예시 글은 `tests/fixtures/`에만 있고 배포되지 않습니다.

## Deployment

`main`에 push하면 GitHub Actions가 CI(위 검사 전부 + 브라우저 테스트)를 돌리고, 통과한 경우에만 GitHub Pages로 배포합니다. 배포 뒤에는 실제 사이트의 `/blog/version.json`이 방금 배포한 커밋을 가리킬 때까지 기다렸다가 주요 페이지가 응답하는지 확인합니다(배포는 "성공"했는데 옛 사이트가 계속 보이는 경우를 잡음). Pull request에도 같은 CI가 돕니다. Dependabot이 매주 의존성 업데이트 PR을 묶어서 올립니다.

수식(TeX)에 오타가 있으면 빨간 원문이 그대로 배포되는 대신 빌드가 실패하고, 파일과 줄을 알려 줍니다.

소셜 카드 글꼴에 없는 글자(한자, 이모지, ∇ 같은 기호)가 제목·설명·태그에 있으면 카드에는 네모로 그려지고, 빌드 로그에 `[social-card]` 경고로 어떤 글자인지 나옵니다.

소셜 카드용 Pretendard TTF는 빌드 때 jsDelivr에서 받아 SHA-256으로 검증한 뒤 `node_modules/.cache/og-fonts/`에 캐시합니다. 오프라인에서 빌드하려면 `OG_FONT_DIR`에 같은 파일이 있는 폴더를 지정하세요.

본문용 Pretendard는 `@font-face` 규칙만 `src/styles/vendor/pretendard.css`로 포함하고 폰트 파일은 jsDelivr에서 필요한 조각만 받습니다(제3자 CSS가 첫 화면을 막지 않도록). 버전을 올릴 때는 `scripts/vendor-pretendard.mjs`의 `VERSION`을 바꾸고 다시 실행하세요.

## 검색 등록

블로그는 홈페이지(`concrete-sangminlee.github.io`)와 같은 주소 아래 있어서, 검색 엔진은 **홈페이지 저장소의 `robots.txt`** 만 읽습니다(이 저장소의 `public/robots.txt`는 참고용). 한 번만 하면 됩니다.

1. 홈페이지 저장소의 `robots.txt`에 한 줄을 추가합니다.
   ```
   Sitemap: https://concrete-sangminlee.github.io/blog/sitemap-index.xml
   ```
2. [Google Search Console](https://search.google.com/search-console)에서 URL 접두어 속성 `https://concrete-sangminlee.github.io/blog/`를 추가하고, "HTML 태그" 확인 코드(`content="…"` 값)를 `src/data/site.config.ts`의 `VERIFICATION.google`에 넣어 배포한 뒤 확인을 누릅니다. 이어서 `sitemap-index.xml`을 제출합니다.
3. [네이버 서치어드바이저](https://searchadvisor.naver.com)는 사이트 단위(`https://concrete-sangminlee.github.io`)로 등록하므로, 확인 태그는 홈페이지 쪽에 넣는 것이 확실합니다. 블로그 홈에 넣어야 하면 `VERIFICATION.naver`를 쓰세요. 등록 뒤 "요청 → 사이트맵 제출"에 위 주소를 넣습니다.
4. 홈페이지 메뉴에 블로그 링크를 하나 두면, 검색 엔진이 블로그를 더 빨리 찾습니다(블로그 쪽에서는 소개 페이지와 푸터가 홈페이지로 연결됩니다).

글이 하나도 없는 동안에는 `/posts/`가 검색에서 빠져 있고(`noindex`, sitemap 제외), 첫 글을 발행하면 자동으로 다시 들어갑니다.

## Admin

브라우저에서 `/blog/admin/`으로 접속해 GitHub 토큰을 넣으면 글을 쓰고 고칠 수 있습니다. 저장은 GitHub API로 `main`에 바로 커밋됩니다.

- **토큰**: [fine-grained token](https://github.com/settings/personal-access-tokens/new)을 이 저장소에만, `Contents: Read and write` 권한으로 만드는 것을 권장합니다(배포 상태를 보려면 `Actions: Read-only` 추가). 토큰은 탭의 메모리에만 두고 `localStorage`·`sessionStorage`에는 저장하지 않습니다. 이 저장소들은 같은 github.io 출처의 모든 페이지(Disqus 스크립트가 도는 글 페이지 포함)가 읽을 수 있기 때문입니다. 새로고침하면 다시 넣어야 하니 브라우저 비밀번호 관리자에 저장해 두세요.
- **한 번 저장 = 커밋 하나**: 글과 새 이미지, 주소를 바꾼 초안의 옛 파일이 한 커밋으로 들어갑니다(배포도 한 번). 중간에 실패하면 아무것도 커밋되지 않습니다. 글을 지우면 그 글만 쓰던 이미지도 같은 커밋에서 지웁니다.
- **이미지**: 본문에 붙여넣기, 끌어놓기, "이미지 추가" 버튼으로 넣습니다. 브라우저에서 가로 1600px 이하로 다시 인코딩해(WebP, 더 작으면 원래 형식) 저장할 때 `public/images/<글 주소>/`에 함께 커밋합니다. 다시 인코딩하므로 사진의 EXIF(GPS 위치 등)는 올라가지 않습니다(GIF만 원본 그대로). 파일명은 내용 해시라 같은 이미지를 두 번 올려도 하나만 남습니다. alt가 비어 있으면 저장되지 않으니 `[ ]` 안에 설명을 적으세요. SVG는 이 출처에서 스크립트를 실행할 수 있어 받지 않습니다(PNG로 내보내 올리세요).
- **배포 상태**: 저장하면 그 커밋의 배포가 "대기 → 진행 → 완료/실패"로 바로 표시되고, 완료되면 사이트 링크가 나옵니다. 토큰에 `Actions: Read-only` 권한이 있어야 보입니다(없어도 배포는 평소처럼 됩니다).
- **편집**: ⌘/Ctrl+B 굵게, ⌘/Ctrl+I 기울임, ⌘/Ctrl+K 링크(한글 자판에서도 동작), 선택한 글자 위에 URL을 붙여넣으면 링크가 됩니다. 본문 위 도구 막대(제목·굵게·기울임·링크·코드·인용·목록·수식·표)는 휴대전화에서 쓰기 좋습니다. "번호 링크"는 글에 있는 번호 붙은 식·그림을 보여 주고, 고르면 `[식 (3.14)](#eq-3.14)` 같은 링크를 넣어 줍니다. 미리보기는 KaTeX 수식, 각주, `<Callout>`·`<Figure>`, 방금 올린 이미지까지 보여 줍니다.
- **점검**: 메시지는 한국어이고, 항목을 누르면 해당 입력란이나 본문 줄로 이동합니다(줄 번호는 본문 기준). 초안에는 "발행 준비"(본문 분량, 절 수, 사실 확인)가 함께 보입니다.
- **목록**: 전체·초안·발행·오류로 거를 수 있고, 제목·태그·날짜로 찾습니다. 태그 입력란은 이미 쓴 태그를 제안합니다. 브라우저의 뒤로 가기는 편집기에서 목록으로 돌아옵니다(admin을 벗어나지 않음).
- **안전장치**: 저장 전에 CI와 같은 감사(빌드와 같은 파서로 MDX·수식까지)를 돌려 오류가 있으면 커밋하지 않습니다. 다른 곳에서 파일이 바뀌었으면 덮어쓰지 않고 알려 줍니다. 작성 중인 내용은 브라우저에 자동 저장되고, 다시 열 때 불러오기·나중에·버리기를 고를 수 있습니다. 그사이 GitHub에서도 바뀌었다면 바뀐 쪽끼리 합치고, 본문이 양쪽에서 바뀌었으면 저장 전에 한 번 더 묻습니다. 저장 중에 쓴 내용은 저장되지 않은 것으로 남고, 토큰이 만료되면 다시 로그인한 뒤 쓰던 글로 돌아갑니다. 알 수 없는 frontmatter 키는 그대로 보존합니다.
- **초안 주소와 발행 시각**: 초안인 동안에는 주소(slug)를 바꿀 수 있고, 발행한 뒤에는 고정됩니다. 초안을 발행할 때는 발행 시각이 기본으로 지금이 됩니다("발행 시각을 지금으로").
- **보안**: 페이지에 Content-Security-Policy를 걸어 스크립트는 같은 출처에서만, 네트워크 요청은 `api.github.com`으로만 가능합니다. 미리보기는 스크립트가 꺼진 sandbox iframe에서 렌더링되어 글 본문의 HTML이 토큰에 접근할 수 없습니다.

## Project layout

```
src/
  lib/          프레임워크 없는 공유 모듈 (사이트·스크립트·admin·테스트가 함께 사용)
    post-rules.ts   제한값, slug, 날짜, 감사 규칙
    frontmatter.ts  frontmatter 파싱/직렬화 (왕복 보존)
    markdown/       rehype 플러그인 (섹션 링크, 표 래퍼 등)
  admin/        /admin/ 페이지 스크립트 (GitHub 클라이언트, 편집기)
  components/   Astro 컴포넌트 (mdx/: 글에서 쓰는 컴포넌트)
  utils/        Astro 전용 헬퍼 (컬렉션, 소셜 카드 렌더러)
scripts/        audit, new-post, check-dist, check-external-links, vendor-pretendard
tests/          unit/, e2e/, fixtures/blog/, lighthouse.mjs
```
