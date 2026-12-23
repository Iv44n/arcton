import { ImageResponse } from "next/og";
import { appName } from "./shared";

export const ogSize = { width: 1200, height: 630 };

// Markdown in a frontmatter description would be drawn as is.
const plain = (text: string) => text.replaceAll("`", "");

export function ogImage(title: string, description?: string): ImageResponse {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 72,
        background: "#0a141f",
        color: "#e4ebf2",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
        <svg width="52" height="52" viewBox="14 14 72 72" aria-hidden>
          <path
            fillRule="evenodd"
            fill="#f0622f"
            d="M50 14 A36 36 0 1 1 50 86 A36 36 0 1 1 50 14 Z M56 24 A20 20 0 1 1 56 64 A20 20 0 1 1 56 24 Z"
          />
        </svg>
        <div style={{ fontSize: 40 }}>{appName}</div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
        <div
          style={{
            fontSize: title.length > 40 ? 72 : 92,
            lineHeight: 1.05,
            letterSpacing: "-0.03em",
          }}
        >
          {title}
        </div>
        {description && (
          <div style={{ fontSize: 32, lineHeight: 1.4, color: "#9aabbc" }}>
            {plain(description)}
          </div>
        )}
      </div>
    </div>,
    ogSize,
  );
}
