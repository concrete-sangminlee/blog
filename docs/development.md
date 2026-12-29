# 개발

## 명령

Node 22.23.4 이상이 필요합니다(`.nvmrc`는 24).

```bash
npm run dev                         # 개발 서버 (초안도 보임)
npm run dev:fixture                 # 테스트용 예시 글로 개발 서버
npm run new-post "글 제목"           # src/content/blog/에 초안 생성
npm run check                       # 커밋 전 전체 검사 (아래 참고)
npm run build && npm run preview    # 프로덕션 빌드 확인
```

## 기능과 설계

- **PNG social cards**: 글마다 1200×630 카드를 자동 생성합니다. 카카오톡·X·페이스북·슬랙은 SVG `og:image`를 표시하지 않으므로 PNG로 굽습니다. 카드는 글 머리(태그, 제목, 설명, 날짜)를 그대로 옮긴 모양이고, 제목이 길면 글자를 줄여 3줄 안에 넣습니다. 글이 아닌 쪽에는 홈 화면의 제목과 소개가 적힌 기본 카드를 씁니다.
- **Page frame**: 머리글, 본문, 바닥글이 폭 65rem인 한 틀(`.page-frame`)을 함께 씁니다. 틀은 글 열 45rem과 여백 열 14rem으로 나뉘고, 여백 열에는 글의 목차와 목록의 날짜·태그가 들어갑니다. 메뉴 링크 세 개는 폭과 자바스크립트에 상관없이 늘 보이고, 머리글은 화면 위에 붙어 따라옵니다. 폭이 22.5rem보다 좁아 메뉴가 둘째 줄로 내려가면 따라오지 않습니다.
- **Heading font**: 제목의 한글은 Noto Serif KR로 씁니다. 전체 글꼴(14MB) 대신 제목에 나온 글자만 담은 `/blog/fonts/heading.woff2`를 빌드 때 만듭니다(`src/utils/heading-font.ts`, 예시 글 4편에 약 22KB). 글 제목과 절 제목은 저절로 들어가지만, **페이지나 컴포넌트에 새 제목(h1~h4)을 넣으면 그 파일의 `FIXED` 목록에도 적어야 합니다.** 빠뜨리면 `check:dist`가 알려 줍니다. admin과 그 미리보기에는 쓰지 않습니다. 새 글의 글자가 배포된 글꼴에는 아직 없기 때문입니다.
- **Publish gate**: `draft: false` 글은 `verified: true`가 있어야 스키마·감사·admin 저장을 모두 통과합니다.
- **One rulebook**: 제목·설명 길이, slug, 날짜, 문체 감사 규칙이 `src/lib/post-rules.ts` 한 곳에 있고 콘텐츠 스키마, `audit:blog`, `new-post`, admin이 모두 이것을 씁니다.
- **Writing extras**: 단에 맞춰 줄어든 그림은 눌러서 화면에 꽉 차게 보기(휴대전화를 세로로 들면 넓은 그림은 눕혀서 보여 주고, 파일이 더 크면 원본 링크도 나옴), 섹션 고유 링크(`#`, 누르면 주소가 복사됨), 코드 줄 번호(```` ```python showLineNumbers ````), 모바일 접이식 목차, 태그 기반 관련 글, 각주(한국어 라벨), 번호 붙은 식·그림·표로 가는 링크([쓰는 법](writing.md#식-그림-표를-번호로-가리키기)), 가로 스크롤 표(열이 다섯 개 이상이면 휴대전화에서 첫 열을 고정), KaTeX(수식이 있는 글에서만 로드), 인쇄용 스타일, MDX 컴포넌트 `<Callout>`·`<Figure>`.
- **Reading on a phone**: 수식은 `rehype-prose`가 식과 번호를 나눠 두어 번호가 늘 화면 안에 있고, 식은 관계 기호 뒤에서 줄이 바뀝니다(괄호 안은 끊지 않음). `src/scripts/formulas.ts`가 조금 넘치는 식을 80%까지 줄여 한 줄에 맞춥니다. 조사는 앞의 수식·링크·각주 번호·괄호·`%`와 같은 줄에 남고, 짧은 문장 속 수식(`$w = 0$`)은 중간에서 끊기지 않으며, 가로로 스크롤되는 식과 표는 이어지는 쪽 가장자리가 흐려집니다. JavaScript가 없어도 줄바꿈과 스크롤은 그대로 됩니다.
- **Look without leaving**: 각주 번호나 "식 (3)", "그림 2", "표 1" 링크에 마우스를 올리거나 Tab으로 가면 가리키는 내용이 링크 옆에 뜹니다(이미 화면에 다 보이는 식·그림·표는 띄우지 않음). 터치 화면에서는 누르면 화면 아래에 열리고, 스크롤해도 남아 있으며, 바깥이나 ×를 누르면 닫힙니다. "본문에서 보기"로 그 자리에 갈 수 있고 뒤로 가기로 돌아옵니다. JavaScript가 없으면 평범한 링크입니다(`src/scripts/references.ts`).
- **Dark-only theme**: 모든 페이지를 다크 테마로 고정합니다. 모든 글자색이 WCAG AA 명도 대비(4.5:1)를 넘습니다.
- **Accessible & fast**: CI가 매번 axe-core 검사(WCAG 2.2 AA), 페이지 용량 예산, Lighthouse(모바일, 3회 중앙값)를 돌립니다. 접근성·권장사항·SEO는 100, 성능은 85 미만이면 실패합니다.
- **Cite & history**: 글 끝의 "이 글 인용하기"에서 참고문헌 형식과 BibTeX를 바로 복사할 수 있고, GitHub의 수정 이력으로 이어집니다. 긴 글에는 맨 위로 버튼이 나타납니다(좁은 화면에서는 본문을 가리지 않도록 위로 스크롤할 때만).
- **Archive**: 전체 글 목록은 최신 10개를 제목·설명·날짜·태그로, 나머지는 연도별로 날짜와 제목만 한 줄씩 보여 줘 글이 많아져도 가볍습니다. 그림은 글에 대표 이미지를 직접 넣었을 때만 나옵니다. 홈은 추천 글 3개와 최근 글 8개까지 보여 주고, 남는 글이 있으면 "전체 글 보기"를 붙입니다.
- **Smart 404**: 없는 주소로 오면 주소가 가장 비슷한 글이나 페이지를 "혹시 이 글을 찾으셨나요?"로 제안하고(대소문자, 뒤에 붙은 경로, 중간에 잘린 한글 주소도 처리), 최근 글을 보여 줍니다.
- **Stable layout**: `public/images/`의 이미지는 빌드 때 크기를 읽어 `width`·`height`를 넣으므로, 이미지가 늦게 떠도 화면이 밀리지 않고 `#섹션` 링크가 정확히 그 위치로 갑니다(`check:dist`가 확인).

## 검사

| 명령 | 내용 |
| --- | --- |
| `npm run typecheck` | `astro check`: `.astro`와 `.ts` 전체를 strictest 설정으로 검사 |
| `npm run audit:blog` | 글 감사: 빌드와 같은 파서로 읽어 찾는 문제(`.mdx` 문법과 `{…}`, 없는 컴포넌트, KaTeX가 못 그리는 수식, 글자 그대로 보일 `**`·`~~`·공백 든 이미지 경로·정의 없는 각주, 조사를 삼키는 주소, `===` 밑줄 h1), frontmatter 값의 형식(true/false, 따옴표 문자열, 숫자 태그, URL에 못 쓰는 slug, 대표 이미지의 url·alt), 길이, 섹션 수, em dash, `#` 제목, 미래 날짜, `/blog` 빠진 링크, alt 없는 이미지, 닫히지 않은 코드 블록, 없는 식·그림·표 번호로 가는 `#eq-…`·`#fig-…`·`#tbl-…` 링크와 두 번 쓴 번호, 수식으로 읽혀 사라지는 가격의 `$`(가격은 `\$`로), 여는 `$$`와 같은 줄에 쓴 수식(발행 글에서 사라짐), 표 안 수식의 `|`와 칸이 넘치는 표 행, 없는 절·글·파일로 가는 링크와 끝의 `/`가 빠진 링크, 상대 주소, 크기를 안 적은 `<img>`, `.mdx`의 import/export 줄, `.md`에 쓴 `<Callout>`·`<Figure>`, `.md`에서 태그로 읽혀 사라지는 낱말(`vector<double>`), 크기를 읽을 수 없는 이미지 파일, 스크립트가 실행될 수 있는 HTML(`<style>`·`<noscript>`처럼 태그를 숨길 수 있는 것 포함), 페이지가 이미 쓰는 id와 겹치는 제목, 없는 날짜(2월 30일 등), 하위 폴더나 예약된 주소(`about`, `posts`, `admin`, `og`, `fonts`, `images`, `404`), slug 충돌 (`-- --show-warnings`로 경고까지). 링크·id·이미지 크기·표 칸 수처럼 발행할 때만 문제인 것은 초안에서는 경고입니다 |
| `npm test` | 공유 모듈과 소셜 카드 단위 테스트 (Node 내장 테스트 러너). 카드를 실제로 그려 보므로 [빌드용 글꼴](#글꼴)이 필요합니다 |
| `npm run build:fixture` | `tests/fixtures/blog`의 예시 글로 사이트를 `dist-fixture/`에 빌드 |
| `npm run check:dist` | 빌드 결과의 내부 링크·앵커, 메타데이터, JSON-LD, 자동 생성한 소셜 카드의 크기(직접 넣은 대표 이미지는 크기 제한 없음), sitemap, 제목 글꼴에 빠진 한글과 글꼴 크기(120KB), 페이지 용량 예산(gzip: HTML 60KB, CSS 70KB, 함께 불러오는 파일까지 합친 JS 25KB) 검사 |
| `npm run test:e2e` | 브라우저 테스트: admin(가짜 GitHub API, 이미지 업로드 포함), 예시 사이트(목차, 모바일, 페이지 전환), axe-core 접근성 검사 |
| `npm run test:lighthouse` | 예시 사이트에 Lighthouse 모바일 검사(3회 중앙값). 기준 미달 시 실패, 보고서는 `lighthouse-reports/` |
| `npm run check:links` | 글 속 외부 링크가 살아 있는지 확인 (CI가 매주 월요일 자동 실행) |
| `npm run check` | typecheck → 감사 → 단위 테스트 → 두 빌드 → 산출물 검사 |

실제 블로그가 비어 있어도 글 템플릿이 망가지지 않도록, CI는 항상 예시 글(fixture)로도 빌드하고 테스트합니다. 예시 글은 `tests/fixtures/`에만 있고 배포되지 않습니다.

## 배포

`main`에 push하면 GitHub Actions가 CI(위 검사 전부 + 브라우저 테스트)를 돌리고, 통과한 경우에만 GitHub Pages로 배포합니다. 배포 뒤에는 실제 사이트의 `/blog/version.json`이 방금 배포한 커밋을 가리킬 때까지 기다렸다가 주요 페이지가 응답하는지 확인합니다(배포는 "성공"했는데 옛 사이트가 계속 보이는 경우를 잡음). Pull request에도 같은 CI가 돕니다. Dependabot이 매주 의존성 업데이트 PR을 묶어서 올립니다.

수식(TeX)에 오타가 있으면 빨간 원문이 그대로 배포되는 대신 빌드가 실패하고, 파일과 줄을 알려 줍니다.

소셜 카드 글꼴 어디에도 없는 글자(이모지 등)가 제목·설명·태그에 있으면 카드에는 네모로 그려지고, 빌드 로그에 `[social-card]` 경고로 어떤 글자인지 나옵니다. 한자와 ∇ 같은 기호는 Noto Serif KR에 있어 그대로 나옵니다.

### 글꼴

빌드는 TTF 네 개를 씁니다. 소셜 카드의 설명·태그·날짜에는 Pretendard(Regular, Bold), 카드 제목과 사이트 제목의 한글에는 Noto Serif KR SemiBold, 카드의 블로그 이름에는 Newsreader SemiBold입니다. `src/utils/og-fonts.ts`가 jsDelivr에서 버전을 고정해 받아 SHA-256으로 검증한 뒤 `node_modules/.cache/og-fonts/`에 캐시합니다. 오프라인에서 빌드하려면 `OG_FONT_DIR`에 같은 이름의 파일이 있는 폴더를 지정하세요. 세 글꼴 모두 SIL Open Font License 1.1이라 제목 글꼴처럼 일부만 담아 배포해도 됩니다.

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

## 폴더 구조

```
src/
  lib/          프레임워크 없는 공유 모듈 (사이트·스크립트·admin·테스트가 함께 사용)
    post-rules.ts   제한값, slug, 날짜, 감사 규칙
    frontmatter.ts  frontmatter 파싱/직렬화 (왕복 보존)
    markdown/       Markdown 문법 설정(syntax.ts: 빌드와 감사가 함께 씀), remark·rehype 플러그인 (섹션 링크, 표 캡션, 수식 등)
  admin/        /admin/ 페이지 스크립트 (GitHub 클라이언트, 편집기)
  components/   Astro 컴포넌트 (mdx/: 글에서 쓰는 컴포넌트)
  scripts/      글 페이지의 브라우저 스크립트 (수식 맞춤, 각주·번호 미리보기)
  utils/        Astro 전용 헬퍼 (컬렉션, 소셜 카드 렌더러, 제목 글꼴)
scripts/        audit, new-post, check-dist, check-external-links, vendor-pretendard
tests/          unit/, e2e/, fixtures/blog/, lighthouse.mjs
```
