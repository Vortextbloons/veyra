export const HTML_PREVIEW_TOOL_NAME = "preview_html";

const MAX_HTML_BYTES = 512 * 1024;

export type HtmlPreview = {
  id: string;
  title: string;
  html: string;
  height: number;
};

export function normalizeHtmlPreview(args: Record<string, unknown>, id: string): HtmlPreview {
  const title = typeof args.title === "string" ? args.title.trim() : "";
  if (!title || title.length > 120) throw new Error("Use a preview title of 1–120 characters.");

  const html = args.html;
  if (typeof html !== "string" || !html.trim()) throw new Error("Provide self-contained HTML.");
  if (new TextEncoder().encode(html).byteLength > MAX_HTML_BYTES) {
    throw new Error("HTML previews can be up to 512 KiB.");
  }

  const height = args.height ?? 360;
  if (typeof height !== "number" || !Number.isInteger(height) || height < 120 || height > 720) {
    throw new Error("Preview height must be a whole number between 120 and 720 pixels.");
  }

  return { id, title, html, height };
}
