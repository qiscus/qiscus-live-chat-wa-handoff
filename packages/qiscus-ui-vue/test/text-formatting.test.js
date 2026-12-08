// WhatsApp-style formatting in chat bubbles (src/lib/textFormatting.js):
// *bold* _italic_ ~strike~ ```mono``` and the block markers "- item",
// "1. item", "> quote" render as tags; literal text, URLs and HTML stay safe.
// Input is what textparser.escapeText() hands over.

const test = require('node:test');
const assert = require('node:assert');
const { loadSrc } = require('./helpers/esm');

const { applyTextFormatting: fmt } = loadSrc('lib/textFormatting.js');
const parser = loadSrc('lib/textparser.js');
const render = text => parser.parse(text, { formatting: true });

test('the four markers render', () => {
  assert.strictEqual(fmt('*bold*'), '<strong>bold</strong>');
  assert.strictEqual(fmt('_italic_'), '<em>italic</em>');
  assert.strictEqual(fmt('~gone~'), '<s>gone</s>');
  assert.strictEqual(fmt('```a_b *c*```'), '<code>a_b *c*</code>');
});

test('markers inside a sentence, several per line, and nested', () => {
  assert.strictEqual(
    fmt('Halo *Kak Rina*, promo _hari ini_ saja ~besok~'),
    'Halo <strong>Kak Rina</strong>, promo <em>hari ini</em> saja <s>besok</s>'
  );
  assert.strictEqual(fmt('*a* *b*'), '<strong>a</strong> <strong>b</strong>');
  assert.strictEqual(fmt('*_both_*'), '<strong><em>both</em></strong>');
  assert.strictEqual(fmt('(*x*).'), '(<strong>x</strong>).');
});

test('WhatsApp leaves these literal', () => {
  for (const text of [
    'snake_case_name',
    'john_doe_x@mail.com',
    '2*3*4',
    '*a *',
    '**',
    'price ~ 5 ~ 6',
    '*not\nclosed*',
    'plain text',
  ]) {
    assert.strictEqual(fmt(text), text, text);
  }
});

test('underscores and asterisks inside URLs are not markers', () => {
  assert.strictEqual(fmt('bit.ly/Promo_Apps_Android'), 'bit.ly/Promo_Apps_Android');
  assert.strictEqual(
    fmt('cek https://erha.co.id/a_b_c?x=*1*'),
    'cek https://erha.co.id/a_b_c?x=*1*'
  );
  // ...but a marker wrapped around a link still applies.
  assert.strictEqual(fmt('*https://x.com/a_b*'), '<strong>https://x.com/a_b</strong>');
  assert.strictEqual(fmt('_lihat www.x.com ya_'), '<em>lihat www.x.com ya</em>');
  // A trailing `_` glued to a URL belongs to the URL (same rule as the
  // monorepo's waMarkdown), so this one stays literal.
  assert.strictEqual(fmt('_lihat www.x.com_'), '_lihat www.x.com_');
});

test('nothing is formatted inside monospace', () => {
  assert.strictEqual(fmt('run ```rm *.log``` *now*'), 'run <code>rm *.log</code> <strong>now</strong>');
});

test('escaped HTML stays escaped (no injection through markers)', () => {
  assert.strictEqual(
    fmt('*&lt;img src=x onerror=alert(1)&gt;*'),
    '<strong>&lt;img src=x onerror=alert(1)&gt;</strong>'
  );
});

test('empty and marker-free input pass through', () => {
  assert.strictEqual(fmt(''), '');
  assert.strictEqual(fmt(null), null);
  assert.strictEqual(fmt(undefined), undefined);
});

test('bullets: "- " and "* " at the start of a line, one list per run', () => {
  assert.strictEqual(fmt('- satu\n- dua'), '<ul><li>satu</li><li>dua</li></ul>');
  assert.strictEqual(fmt('* satu\n* dua'), '<ul><li>satu</li><li>dua</li></ul>');
  assert.strictEqual(fmt('- *tebal* dan _miring_'), '<ul><li><strong>tebal</strong> dan <em>miring</em></li></ul>');
});

test('numbering keeps the first number and renders one ordered list per run', () => {
  assert.strictEqual(fmt('1. satu\n2. dua\n3. tiga'), '<ol start=1><li>satu</li><li>dua</li><li>tiga</li></ol>');
  assert.strictEqual(fmt('3. tiga\n4. empat'), '<ol start=3><li>tiga</li><li>empat</li></ol>');
});

test('quote: "> " lines merge into one blockquote', () => {
  assert.strictEqual(fmt('&gt; kutipan'), '<blockquote>kutipan</blockquote>');
  assert.strictEqual(fmt('&gt; baris 1\n&gt; baris *2*'), '<blockquote>baris 1<br>baris <strong>2</strong></blockquote>');
});

test('blocks mixed with plain lines: no extra line break around a block', () => {
  assert.strictEqual(fmt('Daftar:\n- a\n- b\nSelesai'), 'Daftar:<ul><li>a</li><li>b</li></ul>Selesai');
  assert.strictEqual(fmt('- a\n1. b\n&gt; c'), '<ul><li>a</li></ul><ol start=1><li>b</li></ol><blockquote>c</blockquote>');
  // a blank line between text and a list is kept
  assert.strictEqual(fmt('Halo\n\n- a'), 'Halo\n<ul><li>a</li></ul>');
  // CRLF input
  assert.strictEqual(fmt('- a\r\n- b'), '<ul><li>a</li><li>b</li></ul>');
});

test('block markers need the start of the line and a space after them', () => {
  for (const text of [
    'a - b',
    ' - indented',
    '-tanpa spasi',
    '*tanpa spasi',
    '1.tanpa spasi',
    '1) bukan',
    '2024. 1',
    '&gt;tanpa spasi',
    'x &gt; y',
    '- ',
    '-',
    '&gt; ',
  ]) {
    assert.strictEqual(fmt(text), text, text);
  }
});

test('blocks never reach into monospace or URLs', () => {
  assert.strictEqual(fmt('```\n- a\n1. b\n&gt; c\n```'), '<code>\n- a\n1. b\n&gt; c\n</code>');
  assert.strictEqual(fmt('- https://x.com/a_b_c?q=*1*'), '<ul><li>https://x.com/a_b_c?q=*1*</li></ul>');
});

test('block tags carry no quote character (only the numeric start)', () => {
  const html = fmt('- a\n1. b\n&gt; c');
  assert.ok(!html.includes('"'));
  assert.ok(!html.includes("'"));
});

test('escaped HTML inside a block stays escaped', () => {
  assert.strictEqual(
    fmt('- &lt;img src=x onerror=alert(1)&gt;'),
    '<ul><li>&lt;img src=x onerror=alert(1)&gt;</li></ul>'
  );
  assert.strictEqual(fmt('&gt; &lt;b&gt;x&lt;/b&gt;'), '<blockquote>&lt;b&gt;x&lt;/b&gt;</blockquote>');
});

// The whole pipeline: textFormatting runs first, then textparser linkifies. A
// link must never swallow the tag that closes its list item, quote or line.
test('URL inside a list item, numbered item or quote stops at the block tag', () => {
  assert.strictEqual(
    render('- Info: https://erha.co.id/promo\n- Hubungi kami'),
    '<ul><li>Info: <a href="https://erha.co.id/promo" target="_blank">https://erha.co.id/promo</a></li><li>Hubungi kami</li></ul>'
  );
  assert.strictEqual(
    render('1. Buka www.erha.co.id\n2. Login'),
    '<ol start=1><li>Buka <a href="https://www.erha.co.id" target="_blank">https://www.erha.co.id</a></li><li>Login</li></ol>'
  );
  assert.strictEqual(
    render('&gt; lihat https://a.com\n&gt; ya'.replace(/&gt;/g, '>')),
    '<blockquote>lihat <a href="https://a.com" target="_blank">https://a.com</a><br>ya</blockquote>'
  );
});

test('URL right before a list or inside inline markers keeps its own end', () => {
  assert.strictEqual(
    render('https://a.com\n- item'),
    '<a href="https://a.com" target="_blank">https://a.com</a><ul><li>item</li></ul>'
  );
  assert.strictEqual(
    render('*https://a.com/x*'),
    '<strong><a href="https://a.com/x" target="_blank">https://a.com/x</a></strong>'
  );
});

test('no generated link href ever contains a formatting tag', () => {
  for (const text of [
    '- a https://a.com\n- b',
    '1. https://a.com\n2. https://b.com',
    '> https://a.com\n> b',
    'https://a.com\n1. b\n> c',
    '- www.a.com\n- ftp.b.com\n- c',
  ]) {
    const hrefs = [...render(text).matchAll(/href="([^"]*)"/g)].map(m => m[1]);
    assert.ok(hrefs.length > 0, text);
    for (const href of hrefs) assert.ok(!/[<>]/.test(href), `${text} -> ${href}`);
  }
});

test('a YouTube watch URL cannot pick its v= from the next item or quote row', () => {
  const link = url => `<a href="${url}" target="_blank">${url}</a>`;
  assert.strictEqual(
    render('- https://youtube.com/watch\n- x?v=abcdefghijk'),
    `<ul><li>${link('https://youtube.com/watch')}</li><li>x?v=abcdefghijk</li></ul>`
  );
  assert.strictEqual(
    render('> https://m.youtube.com/x\n> &v=abcdefghijk'),
    `<blockquote>${link('https://m.youtube.com/x')}<br>&v=abcdefghijk</blockquote>`
  );
  assert.ok(render('https://www.youtube.com/watch?v=abcdefghijk').includes('/embed/abcdefghijk"'));
});

test('a WhatsApp OTP link in a list keeps the list tags', () => {
  assert.strictEqual(
    render('- a https://www.whatsapp.com/otp/code/?x=1\n- b c d'),
    '<ul><li>a Button</li><li>  </li></ul>'
  );
  assert.strictEqual(
    parser.parse('Kode 123 https://www.whatsapp.com/otp/code/?x=1 copy code lagi'),
    'Kode 123 Button   lagi'
  );
});

test('very long text is left alone (no quadratic URL scan)', () => {
  const long = `- ${'a'.repeat(9000)}`;
  assert.strictEqual(fmt(long), long);
  const start = Date.now();
  fmt(`*${'a'.repeat(7000)}`);
  assert.ok(Date.now() - start < 500);
});

test('private-use placeholder characters typed by a user cannot forge a mask', () => {
  assert.strictEqual(fmt('```x``` \uE0010\uE001'), '<code>x</code> 0');
  assert.strictEqual(fmt('*a* \uE0000\uE000'), '<strong>a</strong> 0');
});

// A double quote typed by a user must never end the href="..." of a generated
// link (attribute injection: onfocus/onmouseover on the <a>).
test('a double quote in a URL cannot break out of the href attribute', () => {
  for (const text of [
    'https://a.com/"autofocus/onfocus=alert(1)',
    'www.a.com/"onmouseover="alert(1)',
    '- https://a.com/"x"y\n- z',
    '> https://a.com/"autofocus\n> b',
    '*https://a.com/"onfocus=x*',
  ]) {
    const html = render(text);
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)];
    assert.ok(hrefs.length > 0, text);
    // every <a ...> tag holds exactly href + target and nothing else
    for (const tag of html.match(/<a [^>]*>/g) || []) {
      assert.match(tag, /^<a href="[^"]*" target="_blank">$/, `${text} -> ${tag}`);
    }
    assert.ok(!/<a [^>]*\s(on\w+|autofocus)=/i.test(html), `${text} -> ${html}`);
  }
});

test('plain text with quotes still reads as quotes', () => {
  assert.strictEqual(render('dia bilang "halo"'), 'dia bilang &quot;halo&quot;');
  assert.strictEqual(parser.parsePlainText('"x"'), '&quot;x&quot;');
});
