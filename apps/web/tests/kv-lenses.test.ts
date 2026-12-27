import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import type { ComponentNodeProjection, KeyValueDefinition, Observation, RuntimeProjectionSet } from "@distlab/contracts";
import { simulationTime } from "@distlab/contracts";
import { keyHistory } from "../src/kv-history.ts";
import { keyRole } from "../../../packages/catalogs/src/commerce/key-roles.ts";
import { keyLenses } from "../src/kv-lenses.ts";
import { scenarios } from "../src/scenarios.ts";
import { WorkerAdapter } from "../src/worker/adapter.ts";

async function lesson(id: string) {
  const events: { type: string; projection?: RuntimeProjectionSet }[] = [];
  const adapter = new WorkerAdapter(event => events.push(event as { type: string; projection?: RuntimeProjectionSet }));
  const choice = scenarios.find(item => item.id === id)!;
  await adapter.receive({ version: 1, requestId: "load", type: "load", scenario: choice.scenario });
  await adapter.receive({ version: 1, requestId: "run", type: "run" });
  const projection = events.filter(event => event.type === "projection.updated").at(-1)?.projection;
  assert.ok(projection);
  const scenario = choice.scenario as unknown as { startTime: number; architecture: { stores: readonly KeyValueDefinition[] } };
  const records = projection.history.observations;
  const lenses = (position?: string) => keyLenses(
    keyHistory(records, scenario.architecture.stores, simulationTime(scenario.startTime), position),
    records, projection.architecture.components,
  );
  return { records, lenses };
}

test("the module is pure: it names no DOM node, host timer, clock, catalog, React, or worker command", () => {
  const source = fileURLToPath(new URL("../src/kv-lenses.ts", import.meta.url));
  const forbidden = /\b(?:Date\.now|performance\.now|setTimeout|setInterval|Math\.random|fetch|document|window|localStorage|sessionStorage|Worker|react|i18n|Messages)\b/;
  const body = readFileSync(source, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(body, forbidden);
});

test("roles match the exact model version and first matching key pattern", () => {
  const match = (key: string) => keyRole("commerce.lease-worker", "1.0.0", key)?.role;
  assert.equal(match("lock:report:token"), "fencing-counter");
  assert.equal(match("lock:report:token:other"), "lease");
  assert.equal(match("other:lock:report"), undefined);
  assert.equal(keyRole("commerce.lease-worker", "2.0.0", "lock:report"), undefined);
  assert.equal(keyRole("commerce.cache-cart", "1.0.0", "cart:1")?.role, "session");
  assert.equal(keyRole("commerce.dependency", "1.0.0", "dependency:1"), undefined);
});

test("lease-unfenced identifies the worker's storage commit only once reached", async () => {
  const { records, lenses } = await lesson("lease-unfenced");
  const commit = records.find(r => r.type === "database.transaction.committed" && r.source === "storage" && r.time === 36)!;
  const lease = lenses().find(item => item.segment.writer === "worker-1");
  assert.ok(lease?.role === "lease");
  assert.equal(lease.segment.start, 2);
  assert.equal(lease.segment.end?.time, 12);
  assert.ok(commit.traceId);
  assert.equal(records.find(r => r.id === lease.segment.startId)?.traceId, commit.traceId);
  assert.ok(lease.outside.includes(commit.id));
  assert.ok(!lenses(records[records.indexOf(commit) - 1]!.id).some(item => item.role === "lease" && item.outside.includes(commit.id)));
});

test("cache-stale-price covers the hit until expiry and cache-invalidated closes at the commit", async () => {
  const { records, lenses } = await lesson("cache-stale-price");
  assert.ok(records.some(r => r.type === "kv.read" && r.time === 24 && r.source === "catalog"));
  const price = lenses().find(item => item.segment.key === "price:sku-1");
  assert.ok(price?.role === "cached-copy");
  assert.deepEqual(price.stale, [{ start: 11, end: 101 }]);
  const fixed = await lesson("cache-invalidated");
  assert.deepEqual(fixed.lenses().flatMap(item => item.role === "cached-copy" ? item.stale : []), []);
});

test("cascade-breaker reads payments states in segment order", async () => {
  const { lenses } = await lesson("cascade-breaker");
  const states = lenses().flatMap(item => item.role === "breaker-state" && item.owner === "payments" && item.segment.key === "dependency" ? [item.state] : []);
  assert.deepEqual([...new Set(states)], ["CLOSED", "OPEN", "HALF_OPEN"]);
});

function record(sequence: number, time: number, type: string, data: Observation["data"]): Observation {
  return { schemaVersion: 1, id: String(sequence), sequence, time: simulationTime(time), type, source: "owner", data } as Observation;
}

function synthetic(records: Observation[], model: string, position?: string) {
  const components = [{ id: "owner", label: "owner", kind: "service", model, version: "1.0.0" }] as ComponentNodeProjection[];
  return keyLenses(keyHistory(records, [], simulationTime(0), position), records, components);
}

test("unknown keys and hidden state fields produce no lens", () => {
  const records = [
    record(1, 1, "kv.changed", { key: "dependency", after: { present: true } }),
    record(2, 2, "kv.changed", { key: "other", after: { present: true, value: { state: "OPEN" } } }),
  ];
  assert.deepEqual(synthetic(records, "commerce.dependency"), []);
});

test("only visible matching commits count and stale intervals stop at hidden evidence or the position", () => {
  const commit = (sequence: number, price: number, key = "a") => record(sequence, sequence, "database.transaction.committed", {
    changes: [{ table: "prices", key, after: { present: true, value: { price } } }],
  });
  const records = [
    commit(1, 2),
    record(2, 2, "kv.changed", { key: "price:a", after: { present: true, value: { price: 1 } } }),
    commit(3, 1, "b"),
    record(4, 4, "database.transaction.committed", { redacted: true }),
    commit(5, 3), commit(6, 1),
  ];
  const original = structuredClone(records);
  const stale = (position?: string) => synthetic(records, "commerce.cache-catalog", position)
    .flatMap(item => item.role === "cached-copy" ? item.stale : []);
  assert.deepEqual(stale("3"), [{ start: 2, end: 3 }]);
  const result = stale();
  assert.deepEqual(result, [{ start: 2, end: 4 }, { start: 5, end: 6 }]);
  assert.deepEqual(stale(), result);
  assert.deepEqual(records, original);
});

test("lease endings respect record order within a timestamp and require a stored trace", () => {
  const records = [
    record(1, 1, "kv.changed", { key: "lock:x", operation: "set" }),
    record(2, 2, "kv.read", { key: "lock:x" }),
    record(3, 2, "kv.changed", { key: "lock:x", operation: "delete" }),
    record(4, 2, "kv.read", { key: "lock:x" }),
  ];
  const outside = (items: Observation[], position?: string) => synthetic(items, "commerce.lease-worker", position)
    .flatMap(item => item.role === "lease" ? item.outside : []);
  assert.deepEqual(outside(records), []);
  const traced = records.map(item => ({ ...item, traceId: "trace" } as Observation));
  assert.deepEqual(outside(traced, "3"), []);
  assert.deepEqual(outside(traced), ["4"]);
});
