const xmlEntities = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
} as const;

export function xml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (character) => xmlEntities[character as keyof typeof xmlEntities],
  );
}

export function plainText(value: string) {
  return new Response(value, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

export function markdownText(value: string) {
  return value.replace(/\s+/g, ' ').replace(/[\\`*_{}\[\]()<>!#]/g, '\\$&');
}
