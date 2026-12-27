import assert from "node:assert/strict";
import type { KeyValueDefinition, RuntimeProjectionSet, SimulationTime } from "@distlab/contracts";
import { simulationTime } from "@distlab/contracts";
import { scenarios } from "../src/scenarios.ts";
import { WorkerAdapter } from "../src/worker/adapter.ts";

type Choice = (typeof scenarios)[number];

export function document(choice: Choice): { readonly startTime: SimulationTime; readonly stores: readonly KeyValueDefinition[] } {
  const scenario = choice.scenario as unknown as { startTime: number; architecture: { stores: readonly KeyValueDefinition[] } };
  return { startTime: simulationTime(scenario.startTime), stores: scenario.architecture.stores };
}

export async function run(id: string): Promise<RuntimeProjectionSet> {
  const events: { type: string; projection?: RuntimeProjectionSet }[] = [];
  const adapter = new WorkerAdapter(event => events.push(event as { type: string; projection?: RuntimeProjectionSet }));
  const choice = scenarios.find(item => item.id === id)!;
  await adapter.receive({ version: 1, requestId: "load", type: "load", scenario: choice.scenario });
  await adapter.receive({ version: 1, requestId: "run", type: "run" });
  const last = events.filter(event => event.type === "projection.updated").at(-1);
  assert.ok(last?.projection);
  return last.projection;
}
