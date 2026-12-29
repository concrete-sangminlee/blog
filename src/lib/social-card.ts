/** Size of the generated cards; og:image declares it too. */
export const SOCIAL_IMAGE_WIDTH = 1200;
export const SOCIAL_IMAGE_HEIGHT = 630;

/** Padding on the card's sides, in px. */
export const CARD_MARGIN = 80;

/**
 * Let satori wrap long code identifiers (torch.nn.functional.scaled_dot_…,
 * sklearn.model_selection.TimeSeriesSplit): word-break: keep-all never
 * breaks inside them, so they ran off the card. A zero-width space after
 * . _ / - : in ASCII runs longer than 20 characters is a break chance.
 */
export function breakableTitle(title: string): string {
  return title.replace(/[\x21-\x7E]{21,}/g, (run) => run.replace(/([._/\-:])(?=[\x21-\x7E])/g, "$1\u200B"));
}

/** Rough width in ems: a Hangul syllable fills one, a Latin letter about half. */
const units = (text: string) =>
  Array.from(text).reduce((n, c) => n + (c === "\u200B" ? 0 : /[\x00-\x7F]/.test(c) ? 0.55 : 1), 0);

/** Lines the title takes at a size, broken where satori may break it. */
function lineCount(title: string, size: number): number {
  // The card's negative letter spacing takes about 5% off.
  const room = (SOCIAL_IMAGE_WIDTH - 2 * CARD_MARGIN) / (size * 0.95);
  let lines = 1;
  let used = 0;
  for (const word of breakableTitle(title).split(/(?<=[\s\u200B])/)) {
    if (used > 0 && used + units(word.trimEnd()) > room) {
      lines++;
      used = 0;
    }
    used += units(word);
  }
  return lines;
}

/**
 * Title size in px: smaller for long titles, and for a long unbreakable
 * word so it fits the line. Three lines above a two-line description reach
 * the rule at the bottom of the card unless they are 60px or smaller.
 */
export function titleSize(title: string): number {
  const total = units(title);
  const longest = Math.max(...breakableTitle(title).split(/[\s\u200B]+/).map(units));
  const byTotal = total <= 24 ? 78 : total <= 34 ? 70 : total <= 46 ? 60 : 52;
  const byWord = longest <= 12 ? 78 : longest <= 14 ? 70 : longest <= 16 ? 60 : 48;
  const size = Math.min(byTotal, byWord);
  return size > 60 && lineCount(title, size) > 2 ? 60 : size;
}
