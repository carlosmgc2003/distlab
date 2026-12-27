import type { Observation, SimulationTime } from "@distlab/contracts";
import { writerOf } from "./kv-history.ts";
import type { KeyHistoryReading, KeySegment, StoreEntry } from "./kv-history.ts";
import { storedText } from "./records.ts";

export interface StoreEffect {
  readonly key?: string;
  readonly operation?: string;
  readonly writer?: string;
  readonly conditionFailed?: boolean;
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

/** A full history index may include causes beyond the reading position. */
export function storeEffect(record: Observation, byId: ReadonlyMap<string, Observation>): StoreEffect {
  const key = storedText(record, "key");
  const cause = record.causationId === undefined ? undefined : byId.get(record.causationId);
  const operation = record.type === "kv.read" ? "get" : record.type === "kv.expired" ? "expired" : storedText(record, "operation");
  return {
    ...(key === undefined ? {} : { key }),
    ...(operation === undefined ? {} : { operation }),
    ...(record.type === "kv.condition.failed" ? { conditionFailed: true } : {}),
    ...(record.type === "kv.expired" ? {} : {
      writer: cause && cause.sequence <= record.sequence ? writerOf(record, byId, record.source) : record.source,
    }),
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
        if (expiresAt === undefined) {
          shown.push(entry(segment));
        } else {
          const span = expiresAt - start;
          const remaining = span <= 0 ? 0 : Math.min(1, Math.max(0, (expiresAt - reading.time) / span));
          shown.push({ ...entry(segment), remaining });
        }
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
