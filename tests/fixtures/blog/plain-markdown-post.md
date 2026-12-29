---
title: "Markdown 파일도 같은 파이프라인을 탄다"
description: "MDX가 아닌 일반 .md 파일이 같은 스키마 검증과 렌더링을 거치는지 확인하는 픽스처 글이다."
pubDate: 2026-01-20T08:00:00+09:00
updatedDate: 2026-01-21T08:00:00+09:00
tags: ["인공지능"]
draft: false
verified: true
featured: false
math: false
---

이 글은 테스트 픽스처다. 일반 Markdown 파일이 MDX와 같은 경로로 처리되는지 확인한다. 본문에는 의도적으로 수식이 없고, 내부 링크와 외부 링크가 하나씩 있다.

## 내부 링크

같은 블로그의 다른 글로 가는 링크는 base 경로를 포함해야 한다. 예를 들어 [단순보 처짐 글](/blog/structural-analysis-notes/)과 [그 글의 결과 비교 절](/blog/structural-analysis-notes/#결과-비교)로 이동할 수 있다. 링크 검사기는 이 두 링크가 실제로 존재하는 페이지와 앵커를 가리키는지 확인한다.

## 외부 링크

외부 링크는 [Astro 문서](https://docs.astro.build/)처럼 새 창을 강제하지 않고, rel 속성만 덧붙인다. 독자가 새 탭으로 열지 말지는 스스로 정할 수 있어야 한다.

## 긴 문단

글의 최소 분량을 맞추기 위해 이 문단은 조금 길게 쓴다. 블로그의 감사 스크립트는 발행되는 글이 일정 분량 이상이고, 세 개 이상의 절로 나뉘어 있는지 확인한다. 이는 짧은 메모가 실수로 발행되는 일을 막기 위한 장치다. 초안 상태에서는 이 규칙이 적용되지 않으므로, 작성 중인 글은 얼마든지 짧아도 된다. 한편 날짜에는 시간대 오프셋을 함께 적는다. 오프셋이 없으면 YAML이 시각을 협정 세계시로 읽기 때문에, 한국 시간 저녁에 쓴 글이 다음 날 아침으로 밀릴 수 있다. 이런 문제는 빌드 서버의 시간대에 따라 달라지므로, 처음부터 오프셋을 명시하는 편이 안전하다.

## 강조와 기호

한국어 조사가 바로 붙어도 **중요(important)**는 굵게, *기울임(italic)*은 기울임으로, ~~취소(strike)~~는 취소선으로 보여야 한다. 값은 **12.5%**이다. 명령행 옵션 --force 는 그대로 두 개의 하이픈으로 남아야 한다.

## 목록과 인용

- 첫 번째 항목은 순서가 없는 목록이다.
- 두 번째 항목에는 `inline code`가 들어 있다.

1. 순서가 있는 목록의 첫 항목
2. 두 번째 항목

> 인용문은 본문과 같은 글꼴로 표시된다. 이 문장은 인용 블록이 일반 마크다운 파일에서도 같은 스타일을 받는지 확인한다.

<h3>HTML로 쓴 제목의 쐐기말뚝</h3>

마크다운이 아니라 HTML로 쓴 제목의 글자도 제목 글꼴에 들어가야 한다.

## 코드와 영상

흔히 쓰는 코드 블록 언어 이름이 Shiki의 이름과 달라도 색이 입혀져야 한다.

```fortran
program beam
  implicit none
  real :: w, L
  w = 10.0
  L = 6.0
  print *, w * L**2 / 8.0
end program beam
```

글에 보여 주는 HTML은 코드일 뿐이다. `<img src="/images/x.png">`, `<a href="/posts/">`, `<div id="app">`과 `<div id="app">`은 빌드 검사에서 진짜 태그로 읽히면 안 된다.

```html
<h1 id="app">제목</h1>
<a href="/foo/bar.html"><img src="x.png"></a>
```

YouTube의 기본 퍼가기 코드는 너비가 560px로 고정되어 있지만, 휴대전화에서도 본문 폭을 넘으면 안 된다.

<iframe width="560" height="315" src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" title="예시 영상" allowfullscreen></iframe>

