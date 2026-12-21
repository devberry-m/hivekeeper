import MarkdownIt from "markdown-it";
import { useMemo } from "preact/hooks";

// html stays off: this text comes from agents and is shown on a page that can change tickets.
const markdown = new MarkdownIt({ html: false, linkify: true });

export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => markdown.render(text), [text]);
  return <div class="markdown" dangerouslySetInnerHTML={{ __html: html }} />;
}

export function InlineMarkdown({ text }: { text: string }) {
  return <span dangerouslySetInnerHTML={{ __html: markdown.renderInline(text) }} />;
}
