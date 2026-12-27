import { createElement, Fragment, type ReactNode } from "react";

/**
 * A tiny, SAFE inline renderer for model-written chat text: **bold**, *italic* / _italic_ and line breaks.
 * It returns React nodes only. There is no HTML parsing and no dangerouslySetInnerHTML: everything that is not one of
 * the three markers is a plain string, and React escapes plain strings, so "<script>" or "<img onerror=...>" stay inert text.
 * Unbalanced or unknown markers are left exactly as written.
 */
const INLINE = /\*\*([^*\n]+?)\*\*|\*([^*\s][^*\n]*?)\*|(?<![A-Za-z0-9_])_([^_\s][^_\n]*?)_(?![A-Za-z0-9_])/g;

function renderLine(line: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of line.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(line.slice(last, at));
    const key = `${keyBase}-${n++}`;
    if (m[1] !== undefined) out.push(createElement("strong", { key }, m[1]));
    else out.push(createElement("em", { key }, m[2] ?? m[3]));
    last = at + m[0].length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

export function renderInline(text: string): ReactNode[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: ReactNode[] = [];
  lines.forEach((line, i) => {
    if (i > 0) out.push(createElement("br", { key: `br-${i}` }));
    out.push(createElement(Fragment, { key: `l-${i}` }, ...renderLine(line, `l${i}`)));
  });
  return out;
}
