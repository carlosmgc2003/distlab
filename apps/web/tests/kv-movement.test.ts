import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Observation } from "@distlab/contracts";
import test from "node:test";
import { isSharedStore } from "../src/architecture-view.ts";
import { kvMovements } from "../src/kv-movement.ts";
import { run } from "./kv-fixtures.ts";

test("shared stores show effects and callerless expiries without a second movement", async () => {
  for (const id of ["lease-unfenced", "lease-fenced"]) {
    const { architecture, history: { observations } } = await run(id);
    const shared = new Set(architecture.components.filter(c => isSharedStore(c.model, c.version)).map(c => c.id));
    const cues = kvMovements(observations, shared);
    assert.deepEqual(cues, kvMovements(observations, shared));
    assert.equal(cues.length, observations.filter(r => r.type.startsWith("kv.")).length);
    assert.ok(cues.every(cue => cue.kind !== "kv" && cue.node === "kv"));
    const change = observations.find(r => r.time === 2 && r.type === "kv.changed")!;
    assert.deepEqual(cues.find(cue => cue.observationId === change.id), {
      observationId: change.id, kind: "effect", node: "kv", effect: { key: "lock:report", operation: "set", writer: "worker-1" },
    });
    assert.ok(cues.some(cue => cue.kind === "no-caller"));
  }
});

test("Catalog deletes on its ownership link and failed conditions remain distinct", async () => {
  const { observations } = (await run("cache-invalidated")).history;
  const cues = kvMovements(observations, new Set());
  const change = observations.find(r => r.time === 11 && r.type === "kv.changed" && r.source === "catalog")!;
  assert.deepEqual(cues.find(cue => cue.observationId === change.id), {
    observationId: change.id, kind: "kv", from: "catalog", to: "resource:kv:catalog", operation: "delete", conditionFailed: false,
  });
  assert.ok(cues.some(cue => cue.kind === "kv" && cue.operation === "get"));
  const [failed] = kvMovements([{ ...change, type: "kv.condition.failed", data: { key: "x", operation: "compareAndSet" } }], new Set());
  assert.ok(failed?.kind === "kv" && failed.conditionFailed && failed.operation === "compareAndSet");
});

test("both Cart expiries at t=31 have no caller", async () => {
  const { observations } = (await run("cache-stale-price")).history;
  const cues = kvMovements(observations.filter(r => r.time === 31), new Set());
  assert.deepEqual(cues.map(cue => [cue.kind, "node" in cue && cue.node]), [
    ["no-caller", "resource:kv:cart"], ["no-caller", "resource:kv:cart"],
  ]);
});

test("cues follow sequence, skip simulation and keep hidden operations absent", () => {
  const change = { id: "a", sequence: 1, source: "shared", type: "kv.condition.failed" } as Observation;
  const records: Observation[] = [
    { ...change, id: "c", sequence: 3, source: "simulation" },
    { ...change, id: "b", sequence: 2, source: "local", data: { redacted: true } },
    change,
  ];
  assert.deepEqual(kvMovements(records, new Set(["shared"])), [
    { observationId: "a", kind: "effect", node: "shared", effect: { writer: "shared", conditionFailed: true } },
    { observationId: "b", kind: "kv", from: "local", to: "resource:kv:local", conditionFailed: true },
  ]);
});

test("the module is pure: it names no DOM node, host timer, clock, or worker command", () => {
  const source = fileURLToPath(new URL("../src/kv-movement.ts", import.meta.url));
  const forbidden = /\b(?:Date\.now|performance\.now|setTimeout|setInterval|Math\.random|fetch|document|window|localStorage|sessionStorage|Worker|react|i18n|Messages)\b/;
  const body = readFileSync(source, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(body, forbidden);
});
