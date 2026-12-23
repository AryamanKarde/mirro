import type { PropsWithChildren } from "react";

export interface CardProps extends PropsWithChildren {
  title?: string;
}

export function Card({ title, children }: CardProps) {
  return (
    <section
      style={{
        backgroundColor: "#ffffff",
        border: "1px solid #e2e8f0",
        borderRadius: "12px",
        padding: "20px",
        boxShadow: "0 1px 2px rgba(15, 23, 42, 0.04)",
      }}
    >
      {title ? (
        <h2
          style={{
            margin: "0 0 8px",
            fontSize: "15px",
            fontWeight: 600,
            color: "#0f172a",
          }}
        >
          {title}
        </h2>
      ) : null}
      <div style={{ fontSize: "14px", color: "#475569", lineHeight: 1.5 }}>{children}</div>
    </section>
  );
}
