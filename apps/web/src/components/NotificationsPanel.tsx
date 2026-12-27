import type { NotificationSummary, NotificationType } from "@mirro/shared";
import type { NotificationFilter } from "../notifications/useNotifications.js";
import { CloseIcon } from "./Icons.js";

const NOTIFICATION_TYPE_LABELS: Record<NotificationType, string> = {
  INVITATION_RECEIVED: "Invitation",
  INVITATION_ACCEPTED: "Invite accepted",
  COMMENT_MENTION: "Mention",
  COMMENT_REPLY: "Reply",
  BOARD_SHARING_CHANGED: "Sharing",
  BOARD_ACCESS_GRANTED: "Access",
  BOARD_ACCESS_REVOKED: "Revoked",
  ROLE_CHANGED: "Role",
};

function formatNotificationTime(iso: string): string {
  const date = new Date(iso);
  const diffMs = Date.now() - date.getTime();
  const diffMinutes = Math.floor(diffMs / 60_000);
  if (diffMinutes < 1) {
    return "Just now";
  }
  if (diffMinutes < 60) {
    return `${diffMinutes}m ago`;
  }
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }
  return `${date.toLocaleDateString()} ${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

export interface NotificationsListViewProps {
  isAuthenticated: boolean;
  notifications: readonly NotificationSummary[];
  unreadCount: number;
  filter: NotificationFilter;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  hasMore: boolean;
  onFilterChange: (filter: NotificationFilter) => void;
  onMarkRead: (notificationId: string) => void;
  onMarkAllRead: () => void;
  onSelectNotification: (notification: NotificationSummary) => void;
  onLoadMore: () => void;
  onOpenSignIn: () => void;
}

export function NotificationsListView({
  isAuthenticated,
  notifications,
  unreadCount,
  filter,
  loading,
  loadingMore,
  error,
  hasMore,
  onFilterChange,
  onMarkRead,
  onMarkAllRead,
  onSelectNotification,
  onLoadMore,
  onOpenSignIn,
}: NotificationsListViewProps) {
  if (!isAuthenticated) {
    return (
      <div className="history-local-card">
        <p className="side-drawer-muted">
          Sign in to receive notifications for comment mentions, replies, invitations, and board
          access changes.
        </p>
        <button type="button" className="server-btn-primary" onClick={onOpenSignIn}>
          Sign in / Boards
        </button>
      </div>
    );
  }

  return (
    <>
      <div className="notification-toolbar-row">
        <div className="side-drawer-tabs notification-tabs">
          <button
            type="button"
            className={`server-tab ${filter === "all" ? "is-active" : ""}`}
            onClick={() => onFilterChange("all")}
          >
            All
          </button>
          <button
            type="button"
            className={`server-tab ${filter === "unread" ? "is-active" : ""}`}
            onClick={() => onFilterChange("unread")}
          >
            Unread{unreadCount > 0 ? ` (${unreadCount})` : ""}
          </button>
        </div>
        <button
          type="button"
          className="server-btn-link notification-mark-all"
          disabled={unreadCount === 0}
          onClick={onMarkAllRead}
        >
          Mark all read
        </button>
      </div>

      {error && (
        <div className="server-error-banner" role="alert">
          {error}
        </div>
      )}

      {loading && notifications.length === 0 ? (
        <p className="side-drawer-muted">Loading notifications…</p>
      ) : notifications.length === 0 ? (
        <p className="side-drawer-muted">
          {filter === "unread"
            ? "You're all caught up! No unread notifications."
            : "No notifications yet. Mentions, replies, and invitations will show up here."}
        </p>
      ) : (
        <>
          <ul className="history-list notification-list">
            {notifications.map((notification) => {
              const isUnread = notification.readAt === null;
              return (
                <li key={notification.id}>
                  <div
                    className={`notification-card ${isUnread ? "is-unread" : ""}`}
                  >
                    <button
                      type="button"
                      className="notification-card-main"
                      onClick={() => onSelectNotification(notification)}
                    >
                      <div className="notification-card-head">
                        <span className="notification-head-left">
                          {isUnread && (
                            <span
                              className="notification-unread-dot"
                              aria-label="Unread"
                            />
                          )}
                          <span className="notification-type-pill">
                            {NOTIFICATION_TYPE_LABELS[notification.type]}
                          </span>
                        </span>
                        <span className="comment-time">
                          {formatNotificationTime(notification.createdAt)}
                        </span>
                      </div>
                      <strong className="notification-title">{notification.title}</strong>
                      {notification.body && (
                        <p className="notification-body">{notification.body}</p>
                      )}
                      {notification.actor && (
                        <span className="notification-actor">
                          From {notification.actor.displayName}
                        </span>
                      )}
                    </button>
                    {isUnread && (
                      <div className="notification-card-actions">
                        <button
                          type="button"
                          className="server-btn-link"
                          onClick={() => onMarkRead(notification.id)}
                        >
                          Mark read
                        </button>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {hasMore && (
            <button
              type="button"
              className="server-btn-secondary notification-load-more"
              disabled={loadingMore}
              onClick={onLoadMore}
            >
              {loadingMore ? "Loading…" : "Load more"}
            </button>
          )}
        </>
      )}
    </>
  );
}

export interface NotificationsPanelProps extends NotificationsListViewProps {
  isOpen: boolean;
  onClose: () => void;
}

export function NotificationsPanel({
  isOpen,
  onClose,
  ...listProps
}: NotificationsPanelProps) {
  if (!isOpen) {
    return null;
  }

  return (
    <aside className="side-drawer" aria-label="Notifications">
      <div className="side-drawer-header">
        <div>
          <h2 className="side-drawer-title">Notifications</h2>
          <p className="side-drawer-subtitle">
            {listProps.unreadCount > 0
              ? `${listProps.unreadCount} unread`
              : "Mentions, replies, and invitations"}
          </p>
        </div>
        <button
          type="button"
          className="minimap-close-btn"
          aria-label="Close notifications panel"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <div className="side-drawer-body">
        <NotificationsListView {...listProps} />
      </div>
    </aside>
  );
}
