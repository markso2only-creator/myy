import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Role } from "../api";

export default function Message({ role, content }: { role: Role; content: string }) {
  if (role === "user") {
    return <div className="msg user"><p className="plain">{content}</p></div>;
  }
  return (
    <div className="msg assistant">
      <div className="md">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            a: ({ href, children }) => (
              <a
                href={href}
                onClick={(e) => {
                  e.preventDefault(); // не уводим webview со страницы
                  if (href && /^(https?:|mailto:)/i.test(href)) openUrl(href).catch(() => {});
                }}
              >
                {children}
              </a>
            ),
            img: ({ alt }) => <span>{alt}</span>, // без загрузки внешних изображений
          }}
        >
          {content}
        </ReactMarkdown>
      </div>
    </div>
  );
}
