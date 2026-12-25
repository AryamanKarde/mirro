import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { ZodType } from "zod";
import { BadRequestError } from "../lib/errors.js";

export interface ValidateRequestSchemas {
  body?: ZodType;
  params?: ZodType;
  query?: ZodType;
}

/**
 * Validates request body, params, and query against Zod schemas.
 * Stores validated results back on `req.params`, `req.body`, and `req.validatedQuery`
 * (avoiding mutation of Express 5's read-only `req.query` getter).
 */
export function validateRequest(schemas: ValidateRequestSchemas): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      if (schemas.params) {
        const result = schemas.params.safeParse(req.params);
        if (!result.success) {
          throw new BadRequestError(
            "Invalid route parameters",
            "VALIDATION_ERROR",
            result.error.flatten(),
          );
        }
        req.params = result.data as Request["params"];
      }

      if (schemas.query) {
        const result = schemas.query.safeParse(req.query);
        if (!result.success) {
          throw new BadRequestError(
            "Invalid query parameters",
            "VALIDATION_ERROR",
            result.error.flatten(),
          );
        }
        req.validatedQuery = result.data;
      }

      if (schemas.body) {
        const result = schemas.body.safeParse(req.body ?? {});
        if (!result.success) {
          throw new BadRequestError(
            "Invalid request body",
            "VALIDATION_ERROR",
            result.error.flatten(),
          );
        }
        req.body = result.data;
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}

export function getValidatedQuery<T>(req: Request): T {
  return req.validatedQuery as T;
}
