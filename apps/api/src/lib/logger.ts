export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY_PATTERN =
  /(password|secret|token|authorization|cookie|ticket|apikey|api_key|set-cookie)/i;

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return value.length > 500 ? `${value.slice(0, 500)}…[truncated]` : value;
  }
  if (typeof value !== "object") {
    return value;
  }
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactValue(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = "[REDACTED]";
    } else {
      out[key] = redactValue(entry, depth + 1);
    }
  }
  return out;
}

export interface StructuredLogger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export function createLogger(options: {
  level?: LogLevel;
  json?: boolean;
  service?: string;
} = {}): StructuredLogger {
  const minWeight = LEVEL_WEIGHT[options.level ?? "info"];
  const useJson = options.json ?? process.env.NODE_ENV === "production";
  const service = options.service ?? "api";

  const emit = (level: LogLevel, message: string, meta?: Record<string, unknown>) => {
    if (LEVEL_WEIGHT[level] < minWeight) {
      return;
    }
    const safeMeta = meta ? (redactValue(meta) as Record<string, unknown>) : undefined;
    if (useJson) {
      const payload = {
        ts: new Date().toISOString(),
        level,
        service,
        msg: message,
        ...(safeMeta ? { meta: safeMeta } : {}),
      };
      const line = JSON.stringify(payload);
      if (level === "error") console.error(line);
      else if (level === "warn") console.warn(line);
      else console.log(line);
      return;
    }
    if (level === "error") {
      if (safeMeta) console.error(message, safeMeta);
      else console.error(message);
    } else if (level === "warn") {
      if (safeMeta) console.warn(message, safeMeta);
      else console.warn(message);
    } else {
      if (safeMeta) console.info(message, safeMeta);
      else console.info(message);
    }
  };

  return {
    debug: (message, meta) => emit("debug", message, meta),
    info: (message, meta) => emit("info", message, meta),
    warn: (message, meta) => emit("warn", message, meta),
    error: (message, meta) => emit("error", message, meta),
  };
}
