# 글쓰기

글은 [admin](admin.md)에서 쓰거나, `npm run new-post "글 제목"`으로 `src/content/blog/`에 초안을 만들어 씁니다.

## 발행 체크리스트

1. 사실·인용·개인 경험의 범위를 확인
2. frontmatter에 `verified: true` 설정
3. `draft: false` 설정

날짜는 시간대 오프셋까지 적습니다(`2026-11-04T21:00:00+09:00`). `new-post`와 admin은 자동으로 이렇게 씁니다. 오프셋이 없으면 YAML이 UTC로 읽어 저녁에 쓴 글이 다음 날로 표시될 수 있습니다.

## MDX 컴포넌트

`.mdx` 글에서는 import 없이 쓸 수 있습니다.

```mdx
<Callout type="warning" title="단위 주의">
하중은 kN/m, 길이는 m 기준이다.
</Callout>

<Figure src="/blog/images/beam.png" alt="단순보 처짐 곡선" caption="그림 1. 단순보 처짐" />
```

`type`은 `note`, `tip`, `warning`, `danger` 중 하나입니다. 이미지는 `public/images/`에 두고 `/blog/images/...`로 참조합니다(`/blog`를 빼면 감사에서 오류로 잡힙니다).

`.mdx`에서 본문의 `{…}`는 JavaScript로 실행됩니다(`{1, 2, 3}`이 `3`으로 바뀜). 중괄호를 글자로 쓰려면 `\{ … \}`나 백틱을 쓰세요. 감사가 이를 오류로 잡습니다.

## 식과 그림을 번호로 가리키기

식과 그림은 번호로 가리킬 수 있습니다. `\tag{3.14}`를 붙인 식은 `#eq-3.14`, 캡션이 "그림 2."처럼 번호로 시작하는 `<Figure>`는 `#fig-2` 주소를 갖습니다. `align`처럼 여러 줄인 식은 줄마다 `\tag`를 붙이면 각각 주소가 생깁니다.

```md
비탄성 영역은 [식 (3.14)](#eq-3.14)를 따르고, 처짐 곡선은 [그림 2](#fig-2)와 같다.
```

없는 번호로 가는 링크나 두 번 쓴 번호는 감사와 admin 저장 전 점검에서 오류로 잡힙니다. 초안에서는 경고로만 알려 줍니다.

## 한국어 Markdown에서 주의할 점

- `**중요(important)**는`처럼 닫는 `**` 앞이 괄호·따옴표·`%`이고 뒤에 조사가 붙어도 굵게 표시됩니다(CommonMark 기본 규칙과 다르게, [CJK 친화 규칙](https://github.com/tats-u/markdown-cjk-friendly)을 씁니다). admin 미리보기도 같습니다.
- 주소 뒤에 조사를 바로 붙이면(`https://example.com를`) 조사까지 링크가 됩니다. 한 칸 띄우거나 `[글자](주소)`로 쓰세요. 감사가 잡습니다.
- `--force`처럼 쓴 하이픈 두 개는 그대로 나옵니다(em dash로 바뀌지 않음).
