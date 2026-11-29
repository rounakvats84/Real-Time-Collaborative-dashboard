import { forwardRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';

const MarkdownPreview = forwardRef(function MarkdownPreview({ content }, ref) {
  return (
    <div className="h-full overflow-y-auto bg-white px-6 py-6 sm:px-8">
      <div ref={ref} className="prose prose-slate max-w-none prose-headings:scroll-mt-16">
        {content?.trim() ? (
          <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]}>
            {content}
          </ReactMarkdown>
        ) : (
          <p className="italic text-slate-400">
            Nothing to preview yet. Start writing Markdown in the editor pane.
          </p>
        )}
      </div>
    </div>
  );
});

export default MarkdownPreview;
