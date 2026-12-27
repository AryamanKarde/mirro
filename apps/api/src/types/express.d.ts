import type { AuthenticatedContext, BoardPrincipal } from "@mirro/auth";

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedContext;
      boardPrincipal?: BoardPrincipal;
      validatedQuery?: unknown;
    }
  }
}

export {};
