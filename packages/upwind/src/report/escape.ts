import { printable } from '../printable.ts';

export function escapeHtml(value: string): string {
  return printable(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function escapeMarkdown(value: string): string {
  return value
    .replaceAll(/\s+/gu, ' ')
    .replaceAll(/[^\p{L}\p{N} ./-]/gu, (character) => `&#${String(character.codePointAt(0))};`);
}
