import { Component, memo, type ReactNode } from "react";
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

// Константы вне компонента: стабильные ссылки, ReactMarkdown не пересоздаёт конфигурацию на каждый рендер.
const REMARK = [remarkGfm];
const DISALLOWED = ["img"];
const COMPONENTS = {
  a: ({ href, children }: { href?: string; children?: ReactNode }) => (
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
};

/** Markdown без сырого HTML и картинок; ссылки открываются во внешнем браузере.
 *  memo: готовые сообщения не разбираются заново, пока идёт стрим другого ответа или набирается текст. */
const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <Safe text={text}>
        <ReactMarkdown remarkPlugins={REMARK} disallowedElements={DISALLOWED} components={COMPONENTS}>
          {text}
        </ReactMarkdown>
      </Safe>
    </div>
  );
});
export default Markdown;
