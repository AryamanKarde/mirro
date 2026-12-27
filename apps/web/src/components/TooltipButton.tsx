import type { ButtonHTMLAttributes, ReactNode } from "react";

export type TooltipPlacement = "right" | "top" | "bottom";

export interface TooltipButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  shortcut?: readonly string[];
  placement?: TooltipPlacement;
  children: ReactNode;
}

/**
 * Accessible icon button with a styled hover/focus tooltip displaying the tool
 * label and optional keyboard shortcut keycaps.
 */
export function TooltipButton({
  label,
  shortcut,
  placement = "right",
  className = "",
  type = "button",
  children,
  ...buttonProps
}: TooltipButtonProps) {
  const ariaLabel = shortcut && shortcut.length > 0 ? `${label} (${shortcut.join("+")})` : label;

  return (
    <button
      {...buttonProps}
      type={type}
      aria-label={ariaLabel}
      className={`tool-button has-tooltip ${className}`.trim()}
    >
      {children}
      <span
        className={`tool-tooltip tooltip-${placement}`}
        aria-hidden="true"
      >
        <span className="tool-tooltip-label">{label}</span>
        {shortcut && shortcut.length > 0 && (
          <span className="tool-tooltip-keys">
            {shortcut.map((key) => (
              <kbd key={key} className="tool-kbd">
                {key}
              </kbd>
            ))}
          </span>
        )}
      </span>
    </button>
  );
}
