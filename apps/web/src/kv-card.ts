import type { Observation, SimulationTime } from "@distlab/contracts";
import { writerOf } from "./kv-history.ts";
import type { KeyHistoryReading, KeySegment, StoreEntry } from "./kv-history.ts";
import { storedText } from "./records.ts";

export interface StoreEffect {
  readonly key?: string;
  readonly operation?: string;
  readonly writer: string;
}

export interface StoreCard {
  readonly owner: string;
  readonly hiddenChanges: number;
  readonly shown: readonly (StoreEntry & { readonly remaining?: number })[];
  readonly more: number;
  readonly ended: readonly (StoreEntry & {
    readonly cause: "expired" | "deleted" | "compareAndDelete";
    readonly time: SimulationTime;
  })[];
  readonly effect?: StoreEffect;
}

/** The caller supplies only records through this observation. */
export function storeEffect(record: Observation, byId: ReadonlyMap<string, Observation>): StoreEffect {
  const key = storedText(record, "key");
  const operation = record.type === "kv.read" ? "get" : record.type === "kv.expired" ? "expired" : storedText(record, "operation");
  return {
    ...(key === undefined ? {} : { key }),
    ...(operation === undefined ? {} : { operation }),
    writer: writerOf(record, byId, record.source),
  };
}

function entry(segment: KeySegment): StoreEntry {
  const { key, visible, value, writer, startId, expiresAt } = segment;
  return { key, visible, writer, startId, ...(visible ? { value } : {}), ...(expiresAt === undefined ? {} : { expiresAt }) };
}

/** K1 already orders keys and closes segments at their stored expiry. */
export function storeCards(reading: KeyHistoryReading, byId: ReadonlyMap<string, Observation>): readonly StoreCard[] {
  const record = reading.positionId === null ? undefined : byId.get(reading.positionId);
  return reading.stores.map(({ owner, keys, hiddenChanges }) => {
    const shown: StoreCard["shown"][number][] = [];
    const ended: StoreCard["ended"][number][] = [];
    let more = 0;
    for (const { segments } of keys) for (const segment of segments) {
      const { end, expiresAt, start } = segment;
      if (end) {
        if (end.recordId !== null && end.recordId === reading.positionId && end.cause !== "overwrite") {
          ended.push({ ...entry(segment), cause: end.cause === "delete" ? "deleted" : end.cause, time: end.time });
        }
      } else if (shown.length < 4) {
        shown.push({ ...entry(segment), ...(expiresAt === undefined ? {} : { remaining: (expiresAt - reading.time) / (expiresAt - start) }) });
      } else {
        more++;
      }
    }
    return {
      owner, hiddenChanges, shown, more, ended,
      ...(record?.source === owner && record.type.startsWith("kv.") ? { effect: storeEffect(record, byId) } : {}),
    };
  });
}
