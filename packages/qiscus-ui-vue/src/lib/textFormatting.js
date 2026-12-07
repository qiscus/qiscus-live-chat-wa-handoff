/**
 * WhatsApp-style formatting for chat bubbles:
 *   inline: *bold*  _italic_  ~strikethrough~  ```monospace```
 *   blocks: "- item" / "* item" (bullets), "1. item" (numbering), "> quote"
 *   (a block marker only counts at the very start of a line, followed by a
 *   space; consecutive lines of one kind form one list / one quote)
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
 *   `snake_case_name`, `john_doe_x@mail.com` and `2*3*4` stay literal (`* a` at
 *   the start of a line is a bullet, as on WhatsApp).
 * - URLs are masked first so the underscores in `bit.ly/Promo_Apps_Android`
 *   are never read as italic (monorepo case #1208).
 * - Nothing is formatted inside ```monospace```.
 * - Block tags carry no attributes (an `<ol>` only gets a numeric `start`), so
 *   no formatting tag ever contains a quote character.
 *
 * No lookbehind on purpose: this bundle ships to whatever browser the
 * customer uses, and `(?<!…)` still breaks older Safari.
 */

const PUA = '\uE000';
const PUA_CODE = '\uE001';
const PUA_ANY = /[\uE000\uE001]/g;
// The URL scan is quadratic on long text without spaces; SDK comments cap at
// 4096 chars, so anything longer is not a chat message (extras.body): skip it.
const MAX_LENGTH = 8000;

const URL_PATTERN = /(?:(?:https?|ftp|file):\/\/|www\.)\S+|[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+\/\S*/g;
const URL_TRAILING_NOISE = /[*~`.,!?:;'")\]}]+$/;

const MONOSPACE = /```([^`]+)```/g;

// (^|outer boundary) MARK (non-space … non-space) MARK (outer boundary)
const BOLD = /(^|[^A-Za-z0-9*])\*(?!\s)([^*\n]*?[^*\s])\*(?![A-Za-z0-9*])/g;
const ITALIC = /(^|[^A-Za-z0-9_])_(?!\s)([^_\n]*?[^_\s])_(?![A-Za-z0-9_])/g;
const STRIKE = /(^|[^A-Za-z0-9~])~(?!\s)([^~\n]*?[^~\s])~(?![A-Za-z0-9~])/g;

const BULLET_LINE = /^[-*] +(\S.*)$/;
const NUMBER_LINE = /^(\d{1,3})\. +(\S.*)$/;
// The text is already HTML-escaped, so `>` is `&gt;` here.
const QUOTE_LINE = /^&gt; +(\S.*)$/;
const HAS_BLOCK = /^(?:[-*] +\S|\d{1,3}\. +\S|&gt; +\S)/m;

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

function applyInline(text) {
  return text
    .replace(BOLD, '$1<strong>$2</strong>')
    .replace(ITALIC, '$1<em>$2</em>')
    .replace(STRIKE, '$1<s>$2</s>');
}

/**
 * Lines -> blocks. Plain lines stay plain (joined by \n, which the caller turns
 * into <br>); a block (<ul>, <ol>, <blockquote>) ends its own line, so no \n is
 * kept next to it or it would add an empty line.
 */
function applyBlocks(text) {
  const lines = text.split(/\r\n|\r|\n/);
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if ((m = BULLET_LINE.exec(line))) {
      const items = [];
      while (i < lines.length && (m = BULLET_LINE.exec(lines[i]))) {
        items.push(`<li>${applyInline(m[1])}</li>`);
        i += 1;
      }
      out.push({ block: true, html: `<ul>${items.join('')}</ul>` });
    } else if ((m = NUMBER_LINE.exec(line))) {
      const start = Number(m[1]);
      const items = [];
      while (i < lines.length && (m = NUMBER_LINE.exec(lines[i]))) {
        items.push(`<li>${applyInline(m[2])}</li>`);
        i += 1;
      }
      out.push({ block: true, html: `<ol start=${start}>${items.join('')}</ol>` });
    } else if ((m = QUOTE_LINE.exec(line))) {
      const rows = [];
      while (i < lines.length && (m = QUOTE_LINE.exec(lines[i]))) {
        rows.push(applyInline(m[1]));
        i += 1;
      }
      out.push({ block: true, html: `<blockquote>${rows.join('<br>')}</blockquote>` });
    } else {
      out.push({ block: false, html: applyInline(line) });
      i += 1;
    }
  }
  return out.reduce((acc, part, index) => {
    const glue = index > 0 && !part.block && !out[index - 1].block ? '\n' : '';
    return acc + glue + part.html;
  }, '');
}

/**
 * Render WhatsApp markers (inline and block) in already-escaped text as HTML.
 * Returns the input untouched when it has no marker at all.
 */
function applyTextFormatting(escapedText) {
  if (!escapedText || escapedText.length > MAX_LENGTH) return escapedText;
  if (!/[*_~`]/.test(escapedText) && !HAS_BLOCK.test(escapedText)) return escapedText;

  const codes = [];
  const urls = [];

  // Placeholder characters typed by a user must not forge a mask.
  let out = maskWith(escapedText.replace(PUA_ANY, ''), MONOSPACE, PUA_CODE, codes);
  out = maskWith(out, URL_PATTERN, PUA, urls, match => match.replace(URL_TRAILING_NOISE, ''));

  out = applyBlocks(out);

  out = unmask(out, PUA, urls);
  return unmask(out, PUA_CODE, codes, code => `<code>${code}</code>`);
}

module.exports = { applyTextFormatting };
