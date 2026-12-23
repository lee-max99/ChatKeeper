// Template interpolation and Markdown rendering must agree on TeX boundaries.
export function mathSpan(source: string, start: number) {
  const opening = source.startsWith('\\(', start) ? '\\(' : source.startsWith('\\[', start) ? '\\[' : source.startsWith('$$', start) ? '$$' : source[start] === '$' ? '$' : '';
  if (!opening || (opening === '$' && /\s/.test(source[start + 1] || ' '))) return;
  const closing = opening === '\\(' ? '\\)' : opening === '\\[' ? '\\]' : opening;
  const from = start + opening.length;
  let end = source.indexOf(closing, from);
  while (end >= 0) {
    let escapes = 0;
    while (source[end - escapes - 1] === '\\') escapes++;
    if (escapes % 2 === 0) break;
    end = source.indexOf(closing, end + 1);
  }
  if (end <= from || (opening === '$' && /\s/.test(source[end - 1]))) return;
  const content = source.slice(from, end);
  if (content.includes('{@body') || (opening === '$' && content.includes('\n'))) return;
  return {content, end:end + closing.length, display:opening === '$$' || opening === '\\['};
}
