import { useRef, useState } from "react";

export interface OneTimeTokenBannerProps {
  readonly label: string;
  readonly url: string;
  readonly onDismiss: () => void;
}

/**
 * Displays a freshly generated share-link or invitation URL exactly once
 * with a copy button and explicit warning that the secret token is never
 * stored in plaintext or shown again.
 */
export function OneTimeTokenBanner({ label, url, onDismiss }: OneTimeTokenBannerProps) {
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
        return;
      }
    } catch {
      // Fallback below selects the input so the user can copy manually.
    }
    inputRef.current?.focus();
    inputRef.current?.select();
    setCopied(false);
  };

  return (
    <div className="one-time-token-banner" role="status" aria-live="polite">
      <div className="one-time-token-head">
        <strong>{label}</strong>
        <button type="button" className="server-btn-link" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
      <p className="one-time-token-note">
        Copy and share this link now — for security, the token is shown only once and no email is
        sent automatically.
      </p>
      <div className="one-time-token-row">
        <input
          ref={inputRef}
          type="text"
          readOnly
          className="server-input one-time-token-input"
          value={url}
          aria-label={label}
          onFocus={(e) => e.currentTarget.select()}
        />
        <button type="button" className="server-btn-primary" onClick={() => void handleCopy()}>
          {copied ? "Copied!" : "Copy link"}
        </button>
      </div>
    </div>
  );
}
