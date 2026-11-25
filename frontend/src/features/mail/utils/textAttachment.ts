const languages = new Map<string, string>();
for (const [language, extensions] of Object.entries({
  plaintext: 'txt text log csv tsv', markdown: 'md markdown mdx',
  javascript: 'js jsx cjs mjs', typescript: 'ts tsx mts cts', python: 'py pyi',
  xml: 'xml html htm xhtml vue svelte', json: 'json jsonl geojson', yaml: 'yaml yml',
  css: 'css', scss: 'scss', less: 'less', ini: 'ini toml properties',
  bash: 'sh bash zsh', makefile: 'makefile mk', sql: 'sql', diff: 'diff patch',
  java: 'java', kotlin: 'kt kts', rust: 'rs', go: 'go', c: 'c h',
  cpp: 'cpp cxx cc hpp hh', csharp: 'cs', swift: 'swift', php: 'php',
  lua: 'lua', ruby: 'rb', perl: 'pl pm', r: 'r', graphql: 'graphql gql',
})) {
  for (const extension of extensions.split(' ')) languages.set(extension, language);
}

export function textAttachmentLanguage(name: string, contentType: string) {
  const mime = contentType.split(';')[0].trim().toLowerCase();
  if (mime.startsWith('image/') || mime.includes('pdf') || /\.pdf$/i.test(name)) return null;
  const extension = name.toLowerCase().split('.').pop()!;
  const fromName = (name.includes('.') || extension === 'makefile') && languages.get(extension);
  if (fromName && fromName !== 'plaintext') return fromName;
  const subtype = mime.split('/')[1]?.replace(/^x-/, '');
  if (subtype) {
    if (subtype.endsWith('+json')) return 'json';
    if (subtype.endsWith('+xml')) return 'xml';
    if (subtype === 'ecmascript') return 'javascript';
    if (subtype === 'shellscript') return 'bash';
    const language = languages.get(subtype) ?? (['javascript', 'typescript', 'python', 'ruby'].includes(subtype) ? subtype : null);
    if (language) return language;
  }
  return fromName || (mime.startsWith('text/') ? 'plaintext' : null);
}

export function supportsInlinePreview(name: string, type: string) {
  return type.startsWith('image/') || type.includes('pdf') || /\.pdf$/i.test(name) || !!textAttachmentLanguage(name, type);
}
