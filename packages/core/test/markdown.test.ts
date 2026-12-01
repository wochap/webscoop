import { describe, expect, it } from 'vitest';
import { htmlToMarkdown } from '../src/markdown';

describe('htmlToMarkdown', () => {
  it('keeps structure and resolves relative links on the root element itself', () => {
    expect(htmlToMarkdown('<a href="/p/42"><b>Blue</b> shirt</a>', 'https://shop.test/c/shoes')).toBe(
      '[**Blue** shirt](https://shop.test/p/42)',
    );
  });

  it('resolves image src and drops script, style, noscript, and template content', () => {
    const md = htmlToMarkdown(
      '<div><h2>Shoe</h2><img src="img.png" alt="Shoe"><script>track()</script><style>.x{color:red}</style><noscript>nojs</noscript><template><p>tpl</p></template></div>',
      'https://shop.test/p/1',
    );
    expect(md).toBe('## Shoe\n\n![Shoe](https://shop.test/p/img.png)');
    expect(md).not.toContain('track()');
    expect(md).not.toContain('color:red');
    expect(md).not.toContain('nojs');
    expect(md).not.toContain('tpl');
  });

  it('converts tables to GitHub-flavored Markdown', () => {
    const md = htmlToMarkdown(
      '<table><thead><tr><th>Size</th><th>Stock</th></tr></thead><tbody><tr><td>42</td><td>3</td></tr></tbody></table>',
      'https://shop.test/p/1',
    );
    expect(md).toBe('| Size | Stock |\n| ---- | ----- |\n| 42   | 3     |');
  });

  it('uses dash bullets for unordered lists', () => {
    const md = htmlToMarkdown('<ul><li>One</li><li>Two</li></ul>', 'https://shop.test/');
    expect(md).toBe('- One\n- Two');
  });

  it('returns an empty string for script-only or blank fragments', () => {
    expect(htmlToMarkdown('<div><script>x()</script></div>', 'https://shop.test/')).toBe('');
    expect(htmlToMarkdown('   ', 'https://shop.test/')).toBe('');
  });
});
