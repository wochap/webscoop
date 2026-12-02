import { collapseWhitespace, parseDate, parseNumber, resolveUrl } from './convert';
import { htmlToMarkdown } from './markdown';
import type { FieldType } from './recipe/schema';

/** Convert a raw string read from the page into the row value for the field type. */
export function convertValue(type: FieldType, raw: string, pageUrl: string): string | number | null {
  switch (type) {
    case 'text':
      return collapseWhitespace(raw);
    case 'number':
      return parseNumber(raw);
    case 'url':
    case 'image':
    case 'recipe':
      return resolveUrl(raw, pageUrl);
    case 'date':
      return parseDate(raw) ?? collapseWhitespace(raw);
    case 'html':
      return raw.trim();
    case 'markdown': {
      const md = htmlToMarkdown(raw, pageUrl);
      return md === '' ? null : md;
    }
  }
}
