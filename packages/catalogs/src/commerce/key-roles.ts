import type { ModelDescriptor } from "@distlab/contracts";

/** Presentation metadata for the model that writes a key (RFC 0003 K6). */
export type KeyRole = { readonly pattern: string } & (
  | { readonly role: "lease" | "fencing-counter" | "session" | "dedup-marker" | "counter" }
  | { readonly role: "cached-copy"; readonly table: string; readonly rowKey: "suffix"; readonly compare: readonly string[] }
  | { readonly role: "breaker-state"; readonly field: string }
);

export type ModelKeyRoles = Pick<ModelDescriptor, "model" | "version"> & { readonly roles: readonly KeyRole[] };

export const commerceKeyRoles: readonly ModelKeyRoles[] = [
  { model: "commerce.lease-worker", version: "1.0.0", roles: [
    { pattern: "lock:report:token", role: "fencing-counter" },
    { pattern: "lock:*", role: "lease" },
  ] },
  { model: "commerce.cache-catalog", version: "1.0.0", roles: [
    { pattern: "price:*", role: "cached-copy", table: "prices", rowKey: "suffix", compare: ["price", "version"] },
  ] },
  { model: "commerce.cache-cart", version: "1.0.0", roles: [
    { pattern: "cart:*", role: "session" },
  ] },
  { model: "commerce.dependency", version: "1.0.0", roles: [
    { pattern: "dependency", role: "breaker-state", field: "state" },
  ] },
];

/** First match wins, including exact exceptions before a broader prefix. */
export function keyRole(model: string, version: string, key: string, declarations = commerceKeyRoles): KeyRole | undefined {
  const entry = declarations.find(item => item.model === model && item.version === version);
  return entry?.roles.find(({ pattern }) => pattern.endsWith("*") ? key.startsWith(pattern.slice(0, -1)) : key === pattern);
}
