import type { AccessRevocationEvent } from "@mirro/shared";

/**
 * Abstraction for broadcasting authorization and session revocations to
 * realtime WebSocket connections (both in-process and cross-instance via Redis).
 */
export interface AccessRevocationNotifier {
  notify(event: AccessRevocationEvent): Promise<void>;
}

export class NoopAccessRevocationNotifier implements AccessRevocationNotifier {
  async notify(_event: AccessRevocationEvent): Promise<void> {
    // Default no-op when no realtime WebSocket handler is attached (e.g. REST-only unit tests).
  }
}

export class CompositeAccessRevocationNotifier implements AccessRevocationNotifier {
  private readonly handlers: ((event: AccessRevocationEvent) => Promise<void>)[] = [];

  addHandler(handler: (event: AccessRevocationEvent) => Promise<void>): void {
    this.handlers.push(handler);
  }

  async notify(event: AccessRevocationEvent): Promise<void> {
    await Promise.allSettled(this.handlers.map((handler) => handler(event)));
  }
}
