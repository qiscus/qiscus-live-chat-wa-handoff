/**
 * WhatsApp-style inline formatting for chat bubbles:
 *   *bold*  _italic_  ~strikethrough~  ```monospace```
 *
 * Agents already type these markers (they are what WhatsApp renders), so a
 * live chat customer now sees the same emphasis instead of raw asterisks.
 * Same marker set as omnichannel-fe-monorepo
 * `packages/features/inbox/src/lib/utils/waMarkdown.ts`.
 *
 * Input MUST already be HTML-escaped (textparser `escapeText`): the tags added
 * here are literals, so escaping afterwards would mangle them, and escaping
 * first is what keeps user text from injecting HTML.
 *
 * Differences from a naive `*(.+)*`:
 * - A marker must sit on a word boundary (not glued to a letter or digit on
 *   the outside) and hug non-space text on the inside, like WhatsApp:
 *   `snake_case_name`, `john_doe_x@mail.com`, `2*3*4` and `* a *` stay literal.
 * - URLs are masked first so the underscores in `bit.ly/Promo_Apps_Android`
 *   are never read as italic (monorepo case #1208).
 * - Nothing is formatted inside ```monospace```.
 *
 * No lookbehind on purpose: this bundle ships to whatever browser the
 * customer uses, and `(?<!…)` still breaks older Safari.
 */

const PUA = '\uE000';
const PUA_CODE = '\uE001';

const URL_PATTERN = /(?:(?:https?|ftp|file):\/\/|www\.)\S+|[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+\/\S*/g;
const URL_TRAILING_NOISE = /[*~`.,!?:;'")\]}]+$/;

const MONOSPACE = /```([^`]+)```/g;

// (^|outer boundary) MARK (non-space … non-space) MARK (outer boundary)
const BOLD = /(^|[^A-Za-z0-9*])\*(?!\s)([^*\n]*?[^*\s])\*(?![A-Za-z0-9*])/g;
const ITALIC = /(^|[^A-Za-z0-9_])_(?!\s)([^_\n]*?[^_\s])_(?![A-Za-z0-9_])/g;
const STRIKE = /(^|[^A-Za-z0-9~])~(?!\s)([^~\n]*?[^~\s])~(?![A-Za-z0-9~])/g;

function maskWith(text, pattern, marker, store, trim) {
  return text.replace(pattern, (match, ...groups) => {
    const kept = trim ? trim(match) : match;
    if (!kept) return match;
    store.push(trim ? kept : groups[0]);
    return `${marker}${store.length - 1}${marker}${match.slice(kept.length)}`;
  });
}

function unmask(text, marker, store, wrap) {
  const pattern = new RegExp(`${marker}(\\d+)${marker}`, 'g');
  return text.replace(pattern, (placeholder, index) => {
    const value = store[Number(index)];
    if (value === undefined) return placeholder;
    return wrap ? wrap(value) : value;
  });
}

/**
 * Render WhatsApp inline markers in already-escaped text as HTML.
 * Returns the input untouched when it has no marker characters.
 */
function applyTextFormatting(escapedText) {
  if (!escapedText || !/[*_~`]/.test(escapedText)) return escapedText;

  const codes = [];
  const urls = [];

  let out = maskWith(escapedText, MONOSPACE, PUA_CODE, codes);
  out = maskWith(out, URL_PATTERN, PUA, urls, match => match.replace(URL_TRAILING_NOISE, ''));

  out = out
    .replace(BOLD, '$1<strong>$2</strong>')
    .replace(ITALIC, '$1<em>$2</em>')
    .replace(STRIKE, '$1<s>$2</s>');

  out = unmask(out, PUA, urls);
  return unmask(out, PUA_CODE, codes, code => `<code>${code}</code>`);
}

module.exports = { applyTextFormatting };
