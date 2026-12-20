import { memo } from 'react';
import Markdown, { type Options } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';

// Adapted from Orca's MarkdownPreviewBody and markdown-preview-plugins.
// See markdown-orca.LICENSE for the upstream revision and license.
const MARKDOWN_REMARK_PLUGINS: Options['remarkPlugins'] = [remarkGfm];
const MARKDOWN_REHYPE_PLUGINS: Options['rehypePlugins'] = [
  [rehypeHighlight, { detect: false }],
];

type MarkdownContentProps = Pick<Options, 'children' | 'components' | 'disallowedElements'>;

export const MarkdownContent = memo(function MarkdownContent({
  children, components, disallowedElements,
}: MarkdownContentProps) {
  return <div className="markdown-content">
    <Markdown skipHtml components={components} disallowedElements={disallowedElements}
      remarkPlugins={MARKDOWN_REMARK_PLUGINS} rehypePlugins={MARKDOWN_REHYPE_PLUGINS}>
      {children}
    </Markdown>
  </div>;
});
