import type { CanonicalValue, ComponentNodeProjection, Observation, SimulationTime } from "@distlab/contracts";
import { keyRole } from "../../../packages/catalogs/src/commerce/key-roles.ts";
import type { KeyRole, ModelKeyRoles } from "../../../packages/catalogs/src/commerce/key-roles.ts";
import { canonical } from "./kv-compare.ts";
import type { KeyHistoryReading, KeySegment } from "./kv-history.ts";
import { isRecord, orderObservations, payloadVisibility } from "./records.ts";

interface Interval {
  readonly start: SimulationTime;
  readonly end: SimulationTime;
}

export type KeyLens = { readonly owner: string; readonly segment: KeySegment } & (
  | { readonly role: "lease"; readonly outside: readonly string[] }
  | { readonly role: "cached-copy"; readonly stale: readonly Interval[] }
  | { readonly role: "breaker-state"; readonly state: CanonicalValue } & Interval
);

/** RFC 0003 K6. The K1 reading supplies both the segments and the inclusive record cutoff. */
export function keyLenses(
  reading: KeyHistoryReading,
  observations: readonly Observation[],
  components: readonly ComponentNodeProjection[],
  roles?: readonly ModelKeyRoles[],
): readonly KeyLens[] {
  const ordered = orderObservations(observations);
  const records = ordered.slice(0, ordered.findIndex(record => record.id === reading.positionId) + 1);
  const byId = new Map(records.map(record => [record.id, record]));
  function lookup(id: string, key: string): KeyRole | undefined {
    const component = components.find(item => item.id === id);
    return component?.model && component.version ? keyRole(component.model, component.version, key, roles) : undefined;
  }
  const result: KeyLens[] = [];
  for (const { owner, keys } of reading.stores) for (const { segments } of keys) for (const segment of segments) {
    // K1 credits the request sender even for a local cache fill. The owner
    // chooses that key when the caller has no matching declaration.
    const role = lookup(segment.writer, segment.key) ?? lookup(owner, segment.key);
    const end = segment.end?.time ?? reading.time;
    if (role?.role === "lease") {
      const trace = segment.startId === null ? undefined : byId.get(segment.startId)?.traceId;
      const closed = segment.end;
      const outside: string[] = [];
      if (trace !== undefined && closed) {
        // Expiry takes effect before any record at that time. Other endings are ordered by record.
        const index = records.findIndex(record => record.id === closed.recordId);
        records.forEach((record, i) => {
          const later = closed.cause === "expired" ? record.time >= closed.time : index >= 0 && i > index;
          if (later && record.traceId === trace && record.id !== closed.recordId) outside.push(record.id);
        });
      }
      result.push({ owner, segment, role: role.role, outside });
    } else if (role?.role === "cached-copy") {
      result.push({ owner, segment, role: role.role, stale: staleIntervals(records, owner, segment, end, role) });
    } else if (role?.role === "breaker-state" && segment.visible && isRecord(segment.value) && Object.hasOwn(segment.value, role.field)) {
      result.push({ owner, segment, role: role.role, start: segment.start, end, state: segment.value[role.field]! });
    }
  }
  return result;
}

/** Include earlier commits so a copy can already be stale when written. */
function staleIntervals(
  records: readonly Observation[], owner: string, segment: KeySegment, end: SimulationTime,
  role: Extract<KeyRole, { role: "cached-copy" }>,
): Interval[] {
  const cached = segment.value;
  if (!segment.visible || !isRecord(cached)) return [];
  const rowKey = segment.key.slice(role.pattern.replace(/\*$/, "").length);
  const intervals: Interval[] = [];
  let start: SimulationTime | undefined;
  function close(time: SimulationTime): void {
    if (start !== undefined && start < time) intervals.push({ start, end: time });
    start = undefined;
  }
  for (const record of records) {
    if (record.time >= end) break;
    if (record.source !== owner || record.type !== "database.transaction.committed") continue;
    const data = record.data;
    if (payloadVisibility(record) !== "visible" || !isRecord(data) || !Array.isArray(data.changes)) {
      close(record.time);
      continue;
    }
    for (const change of data.changes) {
      if (!isRecord(change) || change.table !== role.table || change.key !== rowKey) continue;
      const row = isRecord(change.after) && change.after.present === true ? change.after.value : undefined;
      const differs = isRecord(row) && role.compare.some(field =>
        Object.hasOwn(cached, field) && Object.hasOwn(row, field) && canonical(cached[field]!) !== canonical(row[field]!));
      if (differs) start ??= record.time < segment.start ? segment.start : record.time;
      else close(record.time);
    }
  }
  close(end);
  return intervals;
}
