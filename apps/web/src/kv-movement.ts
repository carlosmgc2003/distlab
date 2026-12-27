import type { Observation } from "@distlab/contracts";
import { storeEffect } from "./kv-card.ts";
import type { StoreEffect } from "./kv-card.ts";
import { orderObservations } from "./records.ts";

export type KvCue = { readonly observationId: string } & (
  | { readonly kind: "kv"; readonly from: string; readonly to: string; readonly operation?: string; readonly conditionFailed: boolean }
  | { readonly kind: "effect"; readonly node: string; readonly effect: StoreEffect }
  | { readonly kind: "no-caller"; readonly node: string }
);

/** Pass the owners identified by isSharedStore so this reader needs no model catalog. */
export function kvMovements(observations: readonly Observation[], sharedOwners: ReadonlySet<string>): readonly KvCue[] {
  const cues: KvCue[] = [];
  const byId = new Map<string, Observation>();
  for (const record of orderObservations(observations)) {
    byId.set(record.id, record);
    const { source, type, id: observationId } = record;
    if (source === "simulation" || !type.startsWith("kv.")) continue;
    const shared = sharedOwners.has(source);
    const node = shared ? source : `resource:kv:${source}`;
    if (type === "kv.expired") {
      cues.push({ observationId, kind: "no-caller", node });
    } else if (shared) {
      cues.push({ observationId, kind: "effect", node, effect: storeEffect(record, byId) });
    } else {
      const { operation } = storeEffect(record, byId);
      cues.push({ observationId, kind: "kv", from: source, to: node, conditionFailed: type === "kv.condition.failed",
        ...(operation === undefined ? {} : { operation }) });
    }
  }
  return cues;
}
