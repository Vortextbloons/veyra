import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownRenderer } from "@/components/markdown-renderer";

it("renders inline and display LaTeX with local KaTeX markup", () => {
  const html = renderToStaticMarkup(<MarkdownRenderer>{"$$\nx^2 + y^2 = 1\n$$\n\nEvery point $(x, y)$ lies on the circle."}</MarkdownRenderer>);
  expect(html).toContain('katex-display');
  expect(html).toContain('class="katex"');
  expect(html).toContain('<math');
});

it("keeps math inside code literal and tolerates incomplete streaming formulas", () => {
  const code = renderToStaticMarkup(<MarkdownRenderer>{"`$x^2$`"}</MarkdownRenderer>);
  expect(code).not.toContain('class="katex"');
  expect(code).toContain('$x^2$');
  expect(() => renderToStaticMarkup(<MarkdownRenderer isStreaming>{"$\\frac{"}</MarkdownRenderer>)).not.toThrow();
});

it("renders short streaming replies as text and formats the completed reply", () => {
  const content = "**Hello**\n\n<script>unsafe</script>";
  const live = renderToStaticMarkup(<MarkdownRenderer isStreaming>{content}</MarkdownRenderer>);
  expect(live).toContain("**Hello**");
  expect(live).toContain("&lt;script&gt;");
  expect(live).not.toContain("<strong");
  const complete = renderToStaticMarkup(<MarkdownRenderer>{content}</MarkdownRenderer>);
  expect(complete).toContain(">Hello</strong>");
  expect(complete).not.toContain("<script>");
});
