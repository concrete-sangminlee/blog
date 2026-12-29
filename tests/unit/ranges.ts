/**
 * Ranges the way Korean text writes them, one body per place they turn up
 * in. Every "~" stays as typed: GFM's own rule crosses out what stands
 * between two of them. Used for the build's parser and the admin preview.
 */
export const RANGES = [
  "강도는 24~30 MPa이고 두께는 150~200 mm이다.",
  "1~3층과 4~6층을 나눈다.",
  "하중 (5~10)%와 (20~30)%",
  "오전 9시~오후 6시, 월~금",
  "2010년~2020년(약 1~2%)",
  "A~B~C",
  "약 ~5~ 정도",
  "**24~30** MPa, 40~50 MPa, `a~b`, 5~6",
  "[1~3층](/blog/posts/)과 4~6층, 7~9층",
  "24~30 MPa는\n150~200 mm와 다르다.",
  "## 1~3층과 4~6층",
  "- 1~3층, 4~6층\n- (5~10)%와 (20~30)%",
  "1. 24~30 MPa, 150~200 mm",
  "> 24~30 MPa, 150~200 mm",
  "| 층 | 강도 |\n| --- | --- |\n| 1~3층, 4~6층 | 24~30 MPa, 150~200 mm |",
] as const;
