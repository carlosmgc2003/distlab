import assert from "node:assert/strict";
import test from "node:test";
import { simulationTime } from "@distlab/contracts";
import type { Observation } from "@distlab/contracts";
import { storeCards } from "../src/kv-card.ts";
import { keyHistory, storeAt } from "../src/kv-history.ts";
import { scenarios } from "../src/scenarios.ts";
import { document, run } from "./kv-fixtures.ts";

test("cards agree with key history at every record of all six store lessons", async () => {
  const choices = scenarios.filter(choice => document(choice).stores.length);
  assert.equal(choices.length, 6);
  for (const choice of choices) {
    const { stores, startTime } = document(choice);
    const { observations } = (await run(choice.id)).history;
    const byId = new Map<string, Observation>();
    for (const record of observations) {
      byId.set(record.id, record);
      const reading = keyHistory(observations, stores, startTime, record.id);
      const cards = storeCards(reading, byId);
      assert.deepEqual(cards, storeCards(reading, byId));
      assert.deepEqual(cards.map(({ owner, hiddenChanges, shown, more }) => ({
        owner, hiddenChanges, entries: shown.map(({ remaining, ...entry }) => entry), more,
      })), storeAt(reading).map(({ entries, ...store }) => ({
        ...store, entries: entries.slice(0, 4), more: Math.max(0, entries.length - 4),
      })));
    }
  }
});

test("lease-unfenced shows the expired lock only at its expiry record", async () => {
  const { observations } = (await run("lease-unfenced")).history;
  const byId = new Map(observations.map(record => [record.id, record]));
  const at = (time: number, type?: string) => {
    // The run jumps from t=12 to t=15. Use the last record through t=14 as in K1.
    const record = observations.filter(item => item.time <= time && (!type || item.type === type)).at(-1)!;
    return storeCards(keyHistory(observations, [], simulationTime(0), record.id), byId).find(card => card.owner === "kv")!;
  };
  assert.deepEqual(at(2, "kv.changed").effect, { key: "lock:report", operation: "set", writer: "worker-1" });
  assert.equal(at(4).shown[0]!.remaining, 0.8);
  assert.deepEqual(at(12, "kv.expired").ended.map(item => [item.key, item.cause, item.time]), [["lock:report", "expired", 12]]);
  assert.deepEqual(at(14).shown.map(item => [item.key, item.value]), [["lock:report:token", 1]]);
  assert.deepEqual(at(14).ended, []);
});

test("cards cap sorted keys, omit invisible values and distinguish removal from overwrite", () => {
  const records = ["z", "d", "c", "b", "a", "e", "a", "a", "b"].map((key, sequence) => ({
    schemaVersion: 1, source: "owner", type: "kv.changed", time: simulationTime(1), sequence, id: String(sequence),
    data: { key, operation: sequence === 7 ? "delete" : sequence === 8 ? "compareAndDelete" : "set", after: { present: true } },
  } as Observation));
  const at = (id: string) => storeCards(keyHistory(records, [], simulationTime(0), id), new Map(records.map(r => [r.id, r])))[0]!;
  const card = at("6");
  assert.deepEqual(card.shown.map(item => item.key), ["a", "b", "c", "d"]);
  assert.equal(card.more, 2);
  assert.ok(card.shown.every(item => !item.visible && !("value" in item) && !("remaining" in item)));
  assert.deepEqual(card.ended, []);
  assert.deepEqual(at("7").ended.map(item => item.cause), ["deleted"]);
  assert.deepEqual(at("8").ended.map(item => item.cause), ["compareAndDelete"]);
});
