import rehypeParse from 'rehype-parse';
import rehypeRemark from 'rehype-remark';
import remarkGfm from 'remark-gfm';
import remarkStringify from 'remark-stringify';
import { unified } from 'unified';
import { resolveUrl } from './convert';

const STRIP_TAGS = new Set(['script', 'style', 'noscript', 'template']);

const URL_ATTR: Record<string, string> = {
  a: 'href',
  img: 'src',
  source: 'src',
  video: 'src',
  audio: 'src',
};

interface HastNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function cleanTree(node: HastNode, pageUrl: string): void {
  if (!node.children) return;
  const kept: HastNode[] = [];
  for (const child of node.children) {
    if (child.type === 'element' && child.tagName && STRIP_TAGS.has(child.tagName.toLowerCase())) {
      continue;
    }
    if (child.type === 'element' && child.tagName && child.properties && pageUrl) {
      const attr = URL_ATTR[child.tagName.toLowerCase()];
      const raw = attr ? child.properties[attr] : undefined;
      if (attr && typeof raw === 'string') {
        const resolved = resolveUrl(raw, pageUrl);
        if (resolved !== null) child.properties[attr] = resolved;
      }
    }
    cleanTree(child, pageUrl);
    kept.push(child);
  }
  node.children = kept;
}

function stripAndResolve() {
  return (tree: HastNode, file: { data: Record<string, unknown> }) => {
    const pageUrl = typeof file.data.pageUrl === 'string' ? file.data.pageUrl : '';
    cleanTree(tree, pageUrl);
  };
}

const processor = unified()
  .use(rehypeParse, { fragment: true })
  .use(stripAndResolve)
  .use(rehypeRemark)
  .use(remarkGfm)
  .use(remarkStringify, { bullet: '-' })
  .freeze();

/** Convert an HTML fragment to GitHub-flavored Markdown, resolving relative URLs against `pageUrl`. */
export function htmlToMarkdown(html: string, pageUrl: string): string {
  const result = processor.processSync({ value: html, data: { pageUrl } });
  return String(result).trim();
}
