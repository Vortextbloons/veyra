import { memo, useEffect, useEffectEvent, useState } from "react";
import Markdown from "react-markdown";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import remarkGfm from "remark-gfm";
import { MARKDOWN_COMPONENTS } from "@/components/markdown-components";
import { remarkLatexDelimiters } from "@/components/remark-latex-delimiters";

interface MarkdownRendererProps {
  children: string;
  className?: string;
  isStreaming?: boolean;
}

const remarkPlugins = [remarkGfm, remarkMath, remarkLatexDelimiters];
const rehypePlugins = [rehypeKatex];

const MarkdownContent = memo(function MarkdownContent({ source }: { source: string }) {
  return (
    <Markdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      components={MARKDOWN_COMPONENTS}
    >
      {source}
    </Markdown>
  );
});

export const MarkdownRenderer = memo(function MarkdownRenderer({
  children,
  className,
  isStreaming = false,
}: MarkdownRendererProps) {
  const [snapshot, setSnapshot] = useState<string | null>(isStreaming ? children : null);

  // Show the first and final content immediately and release the streaming snapshot on completion.
  if (isStreaming !== (snapshot !== null)) {
    setSnapshot(isStreaming ? children : null);
  }

  const source = isStreaming ? snapshot ?? children : children;
  const pending = isStreaming && source !== children;
  const flush = useEffectEvent(() => {
    if (isStreaming) setSnapshot(children);
  });

  useEffect(() => {
    if (!pending || snapshot === null) return;

    // Each parse processes the whole snapshot. Give longer replies more time to batch tokens.
    const delayMs = Math.min(500, 80 + snapshot.length / 50);
    const timer = setTimeout(() => flush(), delayMs);
    return () => clearTimeout(timer);
  }, [pending, snapshot]);

  return (
    <div className={className ? `markdown-rendered ${className}` : "markdown-rendered"}>
      <MarkdownContent source={source} />
    </div>
  );
});
