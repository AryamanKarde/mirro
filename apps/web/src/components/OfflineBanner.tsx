import type { NetworkStatusResult } from "../collaboration/useNetworkStatus.js";

export interface OfflineBannerProps {
  networkStatus: NetworkStatusResult;
  onRetry?: () => void;
}

export function OfflineBanner({ networkStatus, onRetry }: OfflineBannerProps) {
  if (networkStatus.status === "online") {
    return null;
  }

  return (
    <div
      className={`offline-banner is-${networkStatus.status}`}
      role="status"
      aria-live="polite"
    >
      <span className="offline-banner-dot" aria-hidden="true" />
      <span className="offline-banner-text">{networkStatus.detail}</span>
      {onRetry && networkStatus.browserOnline && (
        <button type="button" className="offline-banner-retry" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}
