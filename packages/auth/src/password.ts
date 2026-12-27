import argon2 from "argon2";

const ARGON2_OPTIONS: argon2.HashOptions & { raw: false } = {
  type: argon2.argon2id,
  memoryCost: 19456, // 19 MiB (OWASP minimum recommendation for Argon2id)
  timeCost: 2,
  parallelism: 1,
  raw: false,
};

let dummyHashPromise: Promise<string> | null = null;

/**
 * Hashes a plaintext password using Argon2id with OWASP-recommended parameters.
 */
export async function hashPassword(plaintext: string): Promise<string> {
  return argon2.hash(plaintext, ARGON2_OPTIONS);
}

/**
 * Verifies a plaintext password against a stored Argon2 hash.
 * Returns false on mismatch or malformed hash without throwing.
 */
export async function verifyPassword(hash: string, plaintext: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plaintext);
  } catch {
    return false;
  }
}

/**
 * Performs a constant-cost dummy password verification when an email lookup
 * misses, reducing timing-based account enumeration signals.
 */
export async function verifyDummyPassword(plaintext: string): Promise<void> {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword("mirro-dummy-password-never-matches");
  }
  const dummyHash = await dummyHashPromise;
  await verifyPassword(dummyHash, plaintext);
}
