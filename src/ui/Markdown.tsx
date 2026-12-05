import { Component, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openUrl } from "@tauri-apps/plugin-opener";

/** Если разбор Markdown упал, показываем сообщение обычным текстом, а не роняем чат. */
class Safe extends Component<{ text: string; children: ReactNode }, { bad: boolean }> {
  state = { bad: false };
  static getDerivedStateFromError() {
    return { bad: true };
  }
  render() {
    return this.state.bad ? <div className="plain">{this.props.text}</div> : this.props.children;
  }
}

/** Markdown без сырого HTML и картинок; ссылки открываются во внешнем браузере. */
export default function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <Safe text={text}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          disallowedElements={["img"]}
          components={{
            a: ({ href, children }) => (
              <a
                href={href}
                onClick={(e) => {
                  e.preventDefault();
                  if (href && /^(https?:|mailto:)/i.test(href)) openUrl(href).catch(() => {});
                }}
              >
                {children}
              </a>
            ),
          }}
        >
          {text}
        </ReactMarkdown>
      </Safe>
    </div>
  );
}
