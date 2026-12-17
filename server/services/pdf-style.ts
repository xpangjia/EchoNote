const margin = { top: 18, side: 19, bottom: 22 };

export const pdfStyle = `
@page {
  size: A4;
  margin: ${margin.top}mm ${margin.side}mm ${margin.bottom}mm;
  @top-left {
    font: 9pt Arial, "PingFang SC", "Noto Sans CJK SC", sans-serif;
    color: #58718e;
  }
  @top-right {
    content: "EchoNote";
    font: bold 9pt Arial, sans-serif;
    color: #145da9;
  }
  @bottom-left {
    content: "EchoNote    /    声迹笔记";
    width: 65%;
    font: 500 8.5pt Arial, "PingFang SC", "Noto Sans CJK SC", sans-serif;
    letter-spacing: .45pt;
    color: #526984;
    border-top: .65pt solid #cbd7e4;
  }
  @bottom-right {
    content: counter(page) "   /   " counter(pages);
    width: 35%;
    font: 9pt "SFMono-Regular", Consolas, monospace;
    color: #455d78;
    border-top: .65pt solid #cbd7e4;
  }
}
@page :first {
  @top-left { content: none; }
  @top-right { content: none; }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font: 11pt/1.74 "Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  print-color-adjust: exact;
  color: #24364d;
  line-break: strict;
  overflow-wrap: anywhere;
  orphans: 2;
  widows: 2;
}
h1,h2,h3,h4,h5,h6 { margin: 0; color: #10253e; line-height: 1.4; break-after: avoid; }
p, ul, ol, pre, blockquote, table { margin: 0 0 7pt; }
a { color: #0b5abe; text-underline-offset: .14em; }
header { padding-bottom: 15pt; border-bottom: 1.2pt solid #152e49; break-after: avoid; }
.brand, .meta, .section-title { display: flex; align-items: center; }
.brand { margin-bottom: 17pt; color: #0c56bb; font: bold 13pt Arial, sans-serif; letter-spacing: -.45pt; }
.brand svg:first-child { margin-right: 6pt; }
.brand svg:last-child { margin-left: auto; }
header h1 { font-size: 23pt; letter-spacing: -.55pt; line-height: 1.34; text-wrap: pretty; }
.meta { margin-top: 9pt; flex-wrap: wrap; color: #4e657e; font-size: 10pt; }
.meta span:first-child { color: #075abf; font-weight: 600; }
.meta span + span::before { content: "·"; margin: 0 7pt; color: #7187a2; }
section + section { border-top: .7pt solid #d2dce8; margin-top: 15pt; }
.section-title { padding: 14pt 0 9pt; gap: 9pt; break-inside: avoid; break-after: avoid; }
.section-title h2 { font-size: 15pt; letter-spacing: .25pt; }
.index { color: #0564ce; font: bold 11pt "SFMono-Regular", Consolas, monospace; }
.detail { margin-left: auto; max-width: 60%; font-size: 9pt; color: #536b84; text-align: right; }
.note { color: #8e511c; font-size: 9.5pt; break-after: avoid; }
.intro { background: #f1f6fd; border-left: 2.5pt solid #3481d4; padding: 10pt 14pt; }
.intro p { white-space: pre-wrap; }
.prose :is(h1,h2,h3,h4,h5,h6) { font-size: 12pt; margin: 10pt 0 5pt; }
.prose :is(h1,h2) { font-size: 13pt; }
.prose :first-child { margin-top: 0; }
.prose :last-child, .intro :last-child { margin-bottom: 0; }
.prose strong { color: #132d50; }
ul,ol { padding-left: 17pt; }
li { margin-bottom: 3pt; }
li::marker { color: #1262bb; font-weight: 600; }
li > ul, li > ol { margin-top: 3pt; }
blockquote { padding: 6pt 12pt; border-left: 2pt solid #679bd9; color: #38536f; background: #f4f8fc; }
hr { border: 0; border-top: .6pt solid #d2dce8; }
pre,code { white-space: pre-wrap; font: 9.5pt/1.6 "SFMono-Regular", Consolas, monospace; background: #f0f4f9; }
pre { padding: 9pt; }
table { border-collapse: collapse; width: 100%; table-layout: fixed; font-size: 10pt; line-height: 1.55; }
th, td { text-align: left; vertical-align: top; padding: 5pt 7pt; border: .5pt solid #d9e2ed; }
th { background: #ebf2fc; color: #103766; }
tr { break-inside: avoid; }
.cue { position: relative; padding: 7pt 0 7pt 55pt; break-inside: avoid; }
/* Measure against one printable A4 page before printing. Never clip printed text. */
@media screen {
  body { width: ${210 - margin.side * 2}mm; }
  .cue { max-height: ${297 - margin.top - margin.bottom}mm; overflow: hidden; }
}
.cue.continued { break-inside: auto; orphans: 3; widows: 3; }
.cue + .cue { border-top: .5pt solid #e1e8f1; }
.cue time {
  position: absolute;
  top: 9.4pt;
  left: 0;
  color: #145da9;
  font: 500 9pt/1.6 "SFMono-Regular", Consolas, monospace;
  white-space: nowrap;
}
.cue p { margin: 0; white-space: pre-wrap; }
.cue p + p { margin-top: 3pt; }
.original { font-size: 10pt; color: #53677e; line-height: 1.55; }
.missing { font-size: 9pt; color: #88531b; margin-right: 6pt; }
`;

export function runningTitle(title: string) {
  const letters = Array.from(title.replace(/\s+/g, " ").trim());
  const short = letters.length > 34 ? [...letters.slice(0, 33), "…"] : letters;
  const escaped = short.map((letter) => "\\" + letter.codePointAt(0)!.toString(16) + " ").join("");
  return '@page { @top-left { content: "' + escaped + '"; } }';
}
