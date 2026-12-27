const DURATION_BUCKETS_MS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000] as const;

export interface MetricsSnapshotInput {
  readonly activeWsRooms: number;
  readonly activeWsConnections: number;
  readonly dbHealthy: boolean;
  readonly dbLatencyMs: number;
  readonly redisEnabled: boolean;
}

/**
 * Lightweight, dependency-free Prometheus metrics registry tracking HTTP
 * request counts, latency histograms, and live WebSocket / DB gauges.
 */
export class ApiMetricsRegistry {
  private readonly requestCounts = new Map<string, number>();
  private readonly bucketCounts = new Array<number>(DURATION_BUCKETS_MS.length).fill(0);
  private totalRequests = 0;
  private totalErrors = 0;
  private durationSumMs = 0;

  recordHttpRequest(method: string, route: string, statusCode: number, durationMs: number): void {
    const safeMethod = method.toUpperCase().replace(/[^A-Z]/g, "");
    const safeRoute = route.replace(/"/g, "");
    const statusClass = `${Math.floor(statusCode / 100)}xx`;
    const key = `${safeMethod}|${safeRoute}|${statusClass}`;
    this.requestCounts.set(key, (this.requestCounts.get(key) ?? 0) + 1);
    this.totalRequests += 1;
    if (statusCode >= 500) {
      this.totalErrors += 1;
    }
    this.durationSumMs += durationMs;
    for (let i = 0; i < DURATION_BUCKETS_MS.length; i += 1) {
      if (durationMs <= DURATION_BUCKETS_MS[i]!) {
        this.bucketCounts[i] = (this.bucketCounts[i] ?? 0) + 1;
      }
    }
  }

  renderPrometheus(snapshot: MetricsSnapshotInput): string {
    const lines: string[] = [
      "# HELP mirro_http_requests_total Total HTTP requests processed by the API server.",
      "# TYPE mirro_http_requests_total counter",
    ];

    for (const [key, count] of this.requestCounts.entries()) {
      const [method, route, statusClass] = key.split("|");
      lines.push(
        `mirro_http_requests_total{method="${method}",route="${route}",status_class="${statusClass}"} ${count}`,
      );
    }

    lines.push(
      "# HELP mirro_http_errors_total Total HTTP 5xx error responses.",
      "# TYPE mirro_http_errors_total counter",
      `mirro_http_errors_total ${this.totalErrors}`,
      "# HELP mirro_http_request_duration_ms HTTP request duration histogram in milliseconds.",
      "# TYPE mirro_http_request_duration_ms histogram",
    );

    for (let i = 0; i < DURATION_BUCKETS_MS.length; i += 1) {
      lines.push(
        `mirro_http_request_duration_ms_bucket{le="${DURATION_BUCKETS_MS[i]}"} ${this.bucketCounts[i] ?? 0}`,
      );
    }
    lines.push(
      `mirro_http_request_duration_ms_bucket{le="+Inf"} ${this.totalRequests}`,
      `mirro_http_request_duration_ms_sum ${this.durationSumMs.toFixed(2)}`,
      `mirro_http_request_duration_ms_count ${this.totalRequests}`,
      "# HELP mirro_ws_active_rooms Active collaborative Yjs board rooms in memory.",
      "# TYPE mirro_ws_active_rooms gauge",
      `mirro_ws_active_rooms ${snapshot.activeWsRooms}`,
      "# HELP mirro_ws_active_connections Active WebSocket client connections.",
      "# TYPE mirro_ws_active_connections gauge",
      `mirro_ws_active_connections ${snapshot.activeWsConnections}`,
      "# HELP mirro_db_up Database connectivity check (1 = healthy, 0 = unhealthy).",
      "# TYPE mirro_db_up gauge",
      `mirro_db_up ${snapshot.dbHealthy ? 1 : 0}`,
      "# HELP mirro_db_ping_latency_ms Most recent database health ping latency in ms.",
      "# TYPE mirro_db_ping_latency_ms gauge",
      `mirro_db_ping_latency_ms ${snapshot.dbLatencyMs.toFixed(2)}`,
      "# HELP mirro_redis_coordination_enabled Whether Redis pub/sub coordination is active.",
      "# TYPE mirro_redis_coordination_enabled gauge",
      `mirro_redis_coordination_enabled ${snapshot.redisEnabled ? 1 : 0}`,
      "# HELP mirro_process_uptime_seconds Process uptime in seconds.",
      "# TYPE mirro_process_uptime_seconds gauge",
      `mirro_process_uptime_seconds ${Math.floor(process.uptime())}`,
      "# HELP mirro_process_rss_bytes Resident set memory usage in bytes.",
      "# TYPE mirro_process_rss_bytes gauge",
      `mirro_process_rss_bytes ${process.memoryUsage().rss}`,
    );

    return `${lines.join("\n")}\n`;
  }
}
