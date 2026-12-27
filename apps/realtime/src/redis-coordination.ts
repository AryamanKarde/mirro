import type { AccessRevocationEvent } from "@mirro/shared";
import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";
import type {
  RealtimeBoardEvent,
  RealtimeCoordinationAdapter,
  RealtimeLogger,
  UserNotificationCoordinationEvent,
} from "./types.js";

const CHANNEL_BOARD_EVENTS = "mirro:board-events";
const CHANNEL_ACCESS_REVOCATIONS = "mirro:access-revocations";
const CHANNEL_NOTIFICATIONS = "mirro:notifications";

interface Envelope<T> {
  instanceId: string;
  payload: T;
}

/**
 * Optional Redis pub/sub coordination adapter for horizontal scaling across
 * multiple API/realtime instances. Never stores authoritative Yjs document
 * state or WebSocket tickets in Redis.
 */
export async function createRedisCoordinationAdapter(
  redisUrl: string,
  logger: RealtimeLogger,
): Promise<RealtimeCoordinationAdapter> {
  const instanceId = randomUUID();
  const publisher = new Redis(redisUrl, {
    maxRetriesPerRequest: 2,
    lazyConnect: true,
    enableReadyCheck: true,
  });
  const subscriber = new Redis(redisUrl, {
    maxRetriesPerRequest: 2,
    lazyConnect: true,
    enableReadyCheck: true,
  });

  publisher.on("error", (err: Error) => {
    logger.warn("[realtime:redis] publisher error", { error: err.message });
  });
  subscriber.on("error", (err: Error) => {
    logger.warn("[realtime:redis] subscriber error", { error: err.message });
  });

  await Promise.all([publisher.connect(), subscriber.connect()]);

  const boardHandlers = new Set<(event: RealtimeBoardEvent) => void>();
  const revocationHandlers = new Set<(event: AccessRevocationEvent) => void>();
  const notificationHandlers = new Set<(event: UserNotificationCoordinationEvent) => void>();

  subscriber.on("message", (channel: string, raw: string) => {
    try {
      const parsed = JSON.parse(raw) as Envelope<unknown>;
      if (!parsed || parsed.instanceId === instanceId) {
        return;
      }
      if (channel === CHANNEL_BOARD_EVENTS) {
        for (const handler of boardHandlers) {
          handler(parsed.payload as RealtimeBoardEvent);
        }
      } else if (channel === CHANNEL_ACCESS_REVOCATIONS) {
        for (const handler of revocationHandlers) {
          handler(parsed.payload as AccessRevocationEvent);
        }
      } else if (channel === CHANNEL_NOTIFICATIONS) {
        for (const handler of notificationHandlers) {
          handler(parsed.payload as UserNotificationCoordinationEvent);
        }
      }
    } catch {
      logger.warn("[realtime:redis] failed to parse pub/sub message", { channel });
    }
  });

  await subscriber.subscribe(
    CHANNEL_BOARD_EVENTS,
    CHANNEL_ACCESS_REVOCATIONS,
    CHANNEL_NOTIFICATIONS,
  );

  return {
    async publishBoardEvent(event: RealtimeBoardEvent): Promise<void> {
      const envelope: Envelope<RealtimeBoardEvent> = { instanceId, payload: event };
      await publisher.publish(CHANNEL_BOARD_EVENTS, JSON.stringify(envelope));
    },

    async subscribeBoardEvents(
      handler: (event: RealtimeBoardEvent) => void,
    ): Promise<() => Promise<void>> {
      boardHandlers.add(handler);
      return async () => {
        boardHandlers.delete(handler);
      };
    },

    async publishRevocation(event: AccessRevocationEvent): Promise<void> {
      const envelope: Envelope<AccessRevocationEvent> = { instanceId, payload: event };
      await publisher.publish(CHANNEL_ACCESS_REVOCATIONS, JSON.stringify(envelope));
    },

    async subscribeRevocations(
      handler: (event: AccessRevocationEvent) => void,
    ): Promise<() => Promise<void>> {
      revocationHandlers.add(handler);
      return async () => {
        revocationHandlers.delete(handler);
      };
    },

    async publishUserNotification(event: UserNotificationCoordinationEvent): Promise<void> {
      const envelope: Envelope<UserNotificationCoordinationEvent> = { instanceId, payload: event };
      await publisher.publish(CHANNEL_NOTIFICATIONS, JSON.stringify(envelope));
    },

    async subscribeUserNotifications(
      handler: (event: UserNotificationCoordinationEvent) => void,
    ): Promise<() => Promise<void>> {
      notificationHandlers.add(handler);
      return async () => {
        notificationHandlers.delete(handler);
      };
    },

    async close(): Promise<void> {
      boardHandlers.clear();
      revocationHandlers.clear();
      notificationHandlers.clear();
      await Promise.allSettled([subscriber.quit(), publisher.quit()]);
    },
  };
}
