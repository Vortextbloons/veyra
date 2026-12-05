import { memo } from "react";
import Markdown from "react-markdown";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import remarkGfm from "remark-gfm";
import { MARKDOWN_COMPONENTS } from "@/components/markdown-components";

interface MarkdownRendererProps {
  children: string;
  className?: string;
  isStreaming?: boolean;
}

const remarkPlugins = [remarkGfm, remarkMath];
const rehypePlugins = [rehypeKatex];

export const MarkdownRenderer = memo(function MarkdownRenderer({
  children,
  className,
  isStreaming = false,
}: MarkdownRendererProps) {
  // Keep the growing text in one DOM node until the reply settles.
  if (isStreaming) {
    return <div className={`whitespace-pre-wrap break-words ${className ?? ""}`}>{children}</div>;
  }
  return (
    <div className={className ? `markdown-rendered ${className}` : "markdown-rendered"}>
      <Markdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={MARKDOWN_COMPONENTS}
      >
        {children}
      </Markdown>
    </div>
  );
});
