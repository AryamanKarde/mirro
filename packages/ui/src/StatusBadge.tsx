export interface StatusBadgeProps {
  label: string;
  tone?: "neutral" | "success" | "warning";
}

const TONE_STYLES: Record<
  NonNullable<StatusBadgeProps["tone"]>,
  { backgroundColor: string; color: string; borderColor: string }
> = {
  neutral: { backgroundColor: "#f1f5f9", color: "#334155", borderColor: "#cbd5e1" },
  success: { backgroundColor: "#ecfdf5", color: "#065f46", borderColor: "#a7f3d0" },
  warning: { backgroundColor: "#fffbeb", color: "#92400e", borderColor: "#fde68a" },
};

export function StatusBadge({ label, tone = "neutral" }: StatusBadgeProps) {
  const style = TONE_STYLES[tone];

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        padding: "2px 10px",
        fontSize: "12px",
        fontWeight: 500,
        borderRadius: "9999px",
        border: `1px solid ${style.borderColor}`,
        backgroundColor: style.backgroundColor,
        color: style.color,
      }}
    >
      {label}
    </span>
  );
}
