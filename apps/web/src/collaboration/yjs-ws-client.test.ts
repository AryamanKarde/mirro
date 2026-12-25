import { describe, expect, it } from "vitest";
import { computeReconnectDelayMs, deriveWsUrl } from "./yjs-ws-client.js";

describe("yjs-ws-client helpers", () => {
  it("derives same-port /ws URL from http and https API base URLs", () => {
    expect(deriveWsUrl("http://localhost:4000")).toBe("ws://localhost:4000/ws");
    expect(deriveWsUrl("https://mirro.example.com:8443")).toBe("wss://mirro.example.com:8443/ws");
    expect(deriveWsUrl("http://127.0.0.1:51234/api")).toBe("ws://127.0.0.1:51234/ws");
  });

  it("computes bounded exponential reconnect backoff with jitter", () => {
    expect(computeReconnectDelayMs(0, 0)).toBe(500);
    expect(computeReconnectDelayMs(1, 0)).toBe(1000);
    expect(computeReconnectDelayMs(2, 0.5)).toBe(2200);
    expect(computeReconnectDelayMs(20, 1)).toBe(15_000);
  });
});
