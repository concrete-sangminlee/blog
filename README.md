# Sang Min Lee’s Blog

구조공학과 인공지능의 교차점에서 기록을 남기는 개인 블로그입니다.

**[concrete-sangminlee.github.io/blog](https://concrete-sangminlee.github.io/blog/)**

[![Deploy](https://github.com/concrete-sangminlee/blog/actions/workflows/deploy.yml/badge.svg)](https://github.com/concrete-sangminlee/blog/actions/workflows/deploy.yml)

## 특징

- **공학 글쓰기**: 수식(KaTeX), 번호로 가리키는 식과 그림, 각주 미리보기, 코드 줄 번호, BibTeX 인용
- **브라우저 편집기**: `/blog/admin/`에서 쓰고 저장하면 바로 커밋되고 배포됩니다
- **발행 전 점검**: 깨진 수식, 없는 번호로 가는 링크, 빠진 이미지 설명을 저장하기 전에 잡습니다
- **빠르고 접근 가능하게**: CI의 접근성 검사(WCAG 2.2 AA)와 Lighthouse 기준을 통과해야 배포됩니다

## 시작하기

Node 22.23.4 이상이 필요합니다(`.nvmrc`는 24).

```bash
npm ci
npm run dev                  # 개발 서버 (초안도 보임)
npm run new-post "글 제목"    # 초안 만들기
npm run check                # 커밋 전 전체 검사
```

`npm run dev:fixture`로는 예시 글이 든 사이트를 볼 수 있습니다.

## 문서

| 문서 | 내용 |
| --- | --- |
| [글쓰기](docs/writing.md) | 발행 순서, MDX 컴포넌트, 식·그림 번호, 한국어 Markdown |
| [Admin](docs/admin.md) | 토큰, 이미지, 편집, 안전장치, 보안 |
| [개발](docs/development.md) | 명령, 기능과 설계, 검사, 배포, 검색 등록, 폴더 구조 |

## 기술 스택

- [Astro 7](https://astro.build) + Content Layer (`glob` loader)
- [Tailwind CSS v4](https://tailwindcss.com)
- [MDX](https://mdxjs.com) / Markdown (`.md`, `.mdx` 모두 지원)
- [KaTeX](https://katex.org): 빌드에 쓴 버전의 CSS를 직접 호스팅
- [Expressive Code](https://expressive-code.com)
- [satori](https://github.com/vercel/satori) + [resvg](https://github.com/yisibl/resvg-js): 소셜 카드
- [Disqus](https://disqus.com): 댓글
