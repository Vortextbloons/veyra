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

it("renders backslash-delimited inline and multiline display LaTeX during streaming", () => {
  const content = String.raw`The value is \(x_{ij} = \frac{1}{2}\).

\[
\begin{aligned}
y &= x + 1 \\
z &= y + 1
\end{aligned}
\]`;
  const html = renderToStaticMarkup(<MarkdownRenderer isStreaming>{content}</MarkdownRenderer>);
  expect(html.match(/class="katex"/g)).toHaveLength(2);
  expect(html.match(/class="katex-display"/g)).toHaveLength(1);
  expect(html).toContain(String.raw`x_{ij} = \frac{1}{2}`);
  expect(html).toContain(String.raw`\begin{aligned}`);
});

it("keeps backslash delimiters inside code and escaped openers literal", () => {
  const content = [
    "`\\(x\\)`",
    "```tex\n\\[x\\]\n```",
    String.raw`\\(x\)`,
  ].join("\n\n");
  const html = renderToStaticMarkup(<MarkdownRenderer>{content}</MarkdownRenderer>);
  expect(html).not.toContain('class="katex"');
  expect(html).toContain(String.raw`\(x\)`);
  expect(html).toContain(String.raw`\[x\]`);
  expect(html).toContain(String.raw`\(x)</p>`);
});

it("waits for a closing delimiter and still renders the next complete formula", () => {
  const partial = renderToStaticMarkup(
    <MarkdownRenderer isStreaming>{String.raw`\(\frac{`}</MarkdownRenderer>,
  );
  expect(partial).not.toContain('class="katex"');
  expect(partial).toContain(String.raw`\frac{`);

  const next = renderToStaticMarkup(
    <MarkdownRenderer isStreaming>{String.raw`\(unfinished \(x^2\)`}</MarkdownRenderer>,
  );
  expect(next).toContain("unfinished");
  expect(next).toContain('class="katex"');
});

it("formats streaming replies with the same Markdown and HTML handling as completed replies", () => {
  const content = "## Heading\n\n**Hello** and $x^2$\n\n<script>unsafe</script>";
  const live = renderToStaticMarkup(<MarkdownRenderer isStreaming>{content}</MarkdownRenderer>);
  expect(live).toContain(">Heading</h2>");
  expect(live).toContain(">Hello</strong>");
  expect(live).toContain('class="katex"');
  expect(live).toContain("&lt;script&gt;");
  expect(live).not.toContain("<script>");

  const complete = renderToStaticMarkup(<MarkdownRenderer>{content}</MarkdownRenderer>);
  expect(live).toBe(complete);
});
