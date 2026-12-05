/**
 * Tests for path-analysis.ts, on test models of the OCPN Build Guide extended by execution
 * times. Random numbers come from a fixed seed, so every result is reproducible. Graphs are
 * built directly, with ids invented for the test.
 */
import { describe, expect, it } from "vitest";
import type { ConditionRow, GraphFlow, GraphGenerator, GraphNode, SimulationGraph } from "./graph";
import { analysePaths, analysePathsInPortions, MAX_STEPS, seededRandom, type PathAnalysisResult } from "./path-analysis";
import type { NodeConcept } from "./vocabulary";

// ---------------------------------------------------------------------------------
// Builders (as in firing.test.ts), with an execution time per node
// ---------------------------------------------------------------------------------

const node = (id: string, concept: NodeConcept, executionTime = 0): GraphNode => ({ id, label: id, concept, executionTime, incoming: [], outgoing: [] }); // wired by graph()
const is = (variableName: string, value: string): ConditionRow => ({ variableName, operator: "==", value, logicalOperator: null }); // "variable == value"
const flow = (id: string, source: string, target: string, ...rows: ConditionRow[]): GraphFlow => ({ id, label: id, source, target, condition: rows });
const draw = (id: string, at: string, variable: string, entries: [string, number][]): GraphGenerator => ({
  id, label: id, node: at, variable, distribution: { type: "Discrete", entries: entries.map(([value, probability]) => ({ value, probability })) }, unmapped: [],
});

function graph(nodes: GraphNode[], flows: GraphFlow[], generators: GraphGenerator[] = []): SimulationGraph {
  const result: SimulationGraph = {
    nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
    flows: Object.fromEntries(flows.map((f) => [f.id, f])),
    generators: Object.fromEntries(generators.map((g) => [g.id, g])),
    variables: Object.fromEntries(generators.map((g) => [g.variable!, { id: g.variable!, label: g.variable!, name: g.variable! }])), // variables named like their ids
    issues: [],
  };
  for (const f of flows) {
    result.nodes[f.source!].outgoing.push(f.id); // as the transformer wires them
    result.nodes[f.target!].incoming.push(f.id);
  }
  return result;
}

/** The result of a successful analysis; fails the test when the validator refused the graph. */
function analysed(g: SimulationGraph, runs: number, seed = 42): Extract<PathAnalysisResult, { ok: true }> {
  const result = analysePaths(g, { runs, seed });
  if (!result.ok) throw new Error(`refused: ${result.problems.map((p) => p.message).join(" | ")}`);
  return result;
}

// Test model A: Start → Check stock (draws lager 0.8 / 0.2) → Decision → End ja | End nein.
const modelA = graph(
  [node("start", "Start"), node("check", "Activity", 5), node("dec", "Decision"), node("endja", "End"), node("endnein", "End")],
  [flow("f1", "start", "check"), flow("f2", "check", "dec"), flow("f3", "dec", "endja", is("lager", "ja")), flow("f4", "dec", "endnein", is("lager", "nein"))],
  [draw("g", "check", "lager", [["ja", 0.8], ["nein", 0.2]])],
);

// ---------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------

describe("analysePaths: paths and their probabilities", () => {
  it("A: finds both paths, the more probable first, with shares near the distribution", () => {
    const result = analysed(modelA, 10000); // many runs, so the shares settle
    expect(result.paths.map((path) => path.nodes)).toEqual([["start", "check", "dec", "endja"], ["start", "check", "dec", "endnein"]]);
    expect(result.paths[0].probability).toBeCloseTo(0.8, 1); // within 0.05
    expect(result.paths[0].count + result.paths[1].count).toBe(10000); // every run finished on one of them
    expect(result.paths[0].trace[1].draws.map((d) => d.value)).toEqual(["ja"]); // the trace shows what was drawn
    expect(result.paths[0].trace[2].produces).toEqual(["f3"]); // and which flow the Decision took
  });

  it("keeps every run and points it at its path, and counts the executions per node", () => {
    const result = analysed(modelA, 50);
    expect(result.allRuns).toHaveLength(50); // spec 9: every run is kept
    for (const run of result.allRuns) expect(result.paths[run.path!].nodes).toEqual(run.trace.map((entry) => entry.node));
    expect(result.nodeExecutions.start).toBe(50); // once per run
    expect(result.nodeExecutions.endja + result.nodeExecutions.endnein).toBe(50); // one End per run
  });

  it("refuses a graph the validator rejects, without making a run", () => {
    const noStart = graph([node("a", "Activity"), node("end", "End")], [flow("f", "a", "end")]); // no Start
    const result = analysePaths(noStart, { runs: 10, seed: 1 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems.map((p) => p.check)).toContain(4); // spec 10, check 4
  });

  it("makes at least one run, whatever number is given", () => {
    expect(analysed(modelA, 0).runs).toBe(1);
    expect(analysed(modelA, 2.7).runs).toBe(2); // whole runs only
  });
});

describe("analysePaths: the seed", () => {
  it("gives exactly the same result for the same seed", () => {
    expect(analysed(modelA, 200, 7)).toEqual(analysed(modelA, 200, 7));
  });

  it("chooses a seed when none is given and reports it, so the analysis can be repeated", () => {
    const first = analysePaths(modelA, { runs: 200 }); // no seed
    if (!first.ok) throw new Error("refused");
    expect(Number.isInteger(first.seed)).toBe(true); // a number the user can type in again
    expect(analysed(modelA, 200, first.seed)).toEqual(first); // typed in again: the same result
  });

  it("produces numbers between 0 and 1, the same sequence for the same seed", () => {
    const a = seededRandom(3), b = seededRandom(3); // two generators with one seed
    const numbers = Array.from({ length: 1000 }, () => a()); // a sequence from the first
    expect(numbers.every((n) => n >= 0 && n < 1)).toBe(true);
    expect(Array.from({ length: 1000 }, () => b())).toEqual(numbers); // the second repeats it
  });
});

describe("analysePaths: times (spec 9.1)", () => {
  // Parallel branches: Start → AND-Split → (A1 10 s → A2 5 s) and (B1 30 s → B2 0 s) → AND-Join → End.
  const parallel = graph(
    [node("start", "Start"), node("split", "AND-Split"), node("a1", "Activity", 10), node("a2", "Activity", 5), node("b1", "Activity", 30), node("b2", "Activity"), node("join", "AND-Join"), node("end", "End")],
    [
      flow("f0", "start", "split"),
      flow("fa1", "split", "a1"), flow("fa2", "a1", "a2"), flow("fa3", "a2", "join"),
      flow("fb1", "split", "b1"), flow("fb2", "b1", "b2"), flow("fb3", "b2", "join"),
      flow("f9", "join", "end"),
    ],
  );

  it("advances one branch until it waits at the join, then the next", () => {
    expect(analysed(parallel, 1).paths[0].nodes).toEqual(["start", "split", "a1", "a2", "b1", "b2", "join", "end"]); // not a1, b1, a2, b2
  });

  it("adds up all work as execution time, and waits for the longest branch in the cycle time", () => {
    const [path] = analysed(parallel, 1).paths;
    expect(path.executionTime).toBe(45); // 10 + 5 + 30
    expect(path.cycleTime).toBe(30); // branch A takes 15 s, branch B 30 s: the join waits for B
  });

  it("counts no time for a skipped OR branch, and every pass through a loop", () => {
    // OR-Split with branch 1 always entered (10 s) and branch 2 always skipped (50 s).
    const inclusive = graph(
      [node("start", "Start"), node("d", "Activity"), node("or", "OR-Split"), node("t1", "Activity", 10), node("t2", "Activity", 50), node("join", "OR-Join"), node("end", "End")],
      [
        flow("f0", "start", "d"), flow("f1", "d", "or"),
        flow("e1", "or", "t1", is("lager", "ja")), flow("x1", "t1", "join"),
        flow("e2", "or", "t2", is("lager", "nein")), flow("x2", "t2", "join"),
        flow("f9", "join", "end"),
      ],
      [draw("g", "d", "lager", [["ja", 1], ["nein", 0]])],
    );
    const [path] = analysed(inclusive, 20).paths;
    expect(path.nodes).toEqual(["start", "d", "or", "t1", "join", "end"]); // t2 is skipped, not executed (spec 5.2)
    expect([path.executionTime, path.cycleTime]).toEqual([10, 10]);
    expect(path.probability).toBe(1);
  });

  it("A: gives the expected times as the mean over the finished runs", () => {
    const result = analysed(modelA, 100);
    expect(result.expectedExecutionTime).toBe(5); // Check stock takes 5 s on every path
    expect(result.expectedCycleTime).toBe(5);
  });
});

describe("analysePaths: runs that do not finish", () => {
  it("F: aborts a run after MAX_STEPS when the loop is never left, and makes no path of it", () => {
    // Test model F, with "ja" never drawn: Start → Check stock → (ja: End | nein: Check again → Check stock).
    const loop = graph(
      [node("start", "Start"), node("check", "Activity", 1), node("dec", "Decision"), node("again", "Activity", 2), node("end", "End")],
      [flow("f1", "start", "check"), flow("f2", "check", "dec"), flow("fja", "dec", "end", is("lager", "ja")), flow("fnein", "dec", "again", is("lager", "nein")), flow("fback", "again", "check")],
      [draw("g1", "check", "lager", [["ja", 0], ["nein", 1]]), draw("g2", "again", "lager", [["ja", 0], ["nein", 1]])],
    );
    const result = analysed(loop, 3);
    expect([result.aborted, result.noStep, result.paths.length]).toEqual([3, 0, 0]); // all aborted
    expect(result.allRuns[0].trace).toHaveLength(MAX_STEPS); // kept whole all the same
    expect(result.expectedCycleTime).toBeNull(); // no run finished
    expect(result.allRuns[0].executionTime).toBeGreaterThan(0); // the work done is still counted
  });
});

// ---------------------------------------------------------------------------------
// Continuous distributions (Phase 13)
// ---------------------------------------------------------------------------------

/** Start → check (draws amount from `distribution`, and lager when `withLager`) → dec: amount < `limit` → small, otherwise → large. */
function amountModel(distribution: GraphGenerator["distribution"], limit: string, withLager = false) {
  const below: ConditionRow = { variableName: "amount", operator: "<", value: limit, logicalOperator: null };
  const notBelow: ConditionRow = { ...below, operator: ">=" };
  const generators = [{ ...draw("g", "check", "amount", []), distribution }, ...(withLager ? [draw("g2", "check", "lager", [["ja", 0.8], ["nein", 0.2]])] : [])];
  return graph(
    [node("start", "Start"), node("check", "Activity", 5), node("dec", "Decision"), node("small", "End"), node("large", "End")],
    [flow("f1", "start", "check"), flow("f2", "check", "dec"), flow("f3", "dec", "small", below), flow("f4", "dec", "large", notBelow)],
    generators,
  );
}
const shareOf = (result: ReturnType<typeof analysed>, end: string) => result.paths.find((path) => path.nodes.at(-1) === end)!.probability; // the share of the path that ends there

describe("analysePaths: continuous distributions", () => {
  it("draws every continuous value and sends the token by it: Normal 50 %, Uniform 50 %, Exponential 36.8 % above the limit", () => {
    expect(shareOf(analysed(amountModel({ type: "Normal", mean: 100, standardDeviation: 15 }, "100"), 10000), "large")).toBeCloseTo(0.5, 1); // half of a normal distribution lies above its mean
    expect(shareOf(analysed(amountModel({ type: "Uniform", minimum: 10, maximum: 20 }, "15"), 10000), "large")).toBeCloseTo(0.5, 1); // the upper half of the interval
    expect(shareOf(analysed(amountModel({ type: "Exponential", mean: 30 }, "30"), 10000), "large")).toBeCloseTo(Math.exp(-1), 1); // P(X ≥ mean) = e^-1 = 0.368
  });

  it("forms paths from the nodes only, not from the drawn numbers", () => {
    const result = analysed(amountModel({ type: "Normal", mean: 100, standardDeviation: 15 }, "100"), 1000);
    expect(result.paths).toHaveLength(2); // not one per drawn number
    expect(result.noStep + result.aborted).toBe(0); // every drawn value leads somewhere
    const drawn = result.allRuns.map((run) => run.trace[1].draws[0].value!); // what Check stock drew in each run
    expect(new Set(drawn).size).toBe(1000); // a new number in every run
    expect(drawn.every((value) => !value.includes("e"))).toBe(true); // written so that conditions read it (writeDecimal)
  });

  it("draws a discrete and a continuous value at the same node", () => {
    const result = analysed(amountModel({ type: "Uniform", minimum: 10, maximum: 20 }, "15", true), 2000);
    const draws = result.allRuns[0].trace[1].draws; // both values of the first run
    expect(draws.map((d) => d.variableName)).toEqual(["amount", "lager"]);
    expect(draws.every((d) => d.value !== null)).toBe(true); // nothing stays open in a run
    expect(result.allRuns.filter((run) => run.trace[1].draws[1].value === "ja").length / 2000).toBeCloseTo(0.8, 1); // the discrete probabilities still hold
  });

  it("repeats exactly with the same seed", () => {
    const g = amountModel({ type: "Normal", mean: 100, standardDeviation: 15 }, "100");
    expect(analysed(g, 200, 7).allRuns).toEqual(analysed(g, 200, 7).allRuns);
  });
});

describe("analysePathsInPortions", () => {
  /** Pausing without waiting, as a test needs no browser to draw. */
  const control = (cancelAfter = Infinity) => {
    const progress: number[] = [];
    return { progress, onProgress: (done: number) => progress.push(done), pause: async () => undefined, cancelled: () => progress.length > cancelAfter };
  };

  it("gives exactly the result of analysePaths, and reports its progress", async () => {
    const reporting = control();
    const result = await analysePathsInPortions(modelA, { runs: 20000, seed: 9 }, reporting);
    expect(result).toEqual(analysePaths(modelA, { runs: 20000, seed: 9 })); // the same runs from the same random numbers
    expect(reporting.progress.at(-1)).toBe(20000); // done
    expect(reporting.progress).toEqual([...reporting.progress].sort((a, b) => a - b)); // only ever forward
  });

  it("stops when cancelled, and keeps nothing", async () => {
    const cancelling = control(0); // cancelled after the first portion
    expect(await analysePathsInPortions(modelA, { runs: 100000, seed: 9 }, cancelling)).toBeNull();
    expect(cancelling.progress).toHaveLength(1); // one portion ran
  });

  it("refuses a model the validator refuses, without running", async () => {
    const reporting = control();
    const noEnd = graph([node("start", "Start"), node("a", "Activity")], [flow("f1", "start", "a")]);
    const result = await analysePathsInPortions(noEnd, { runs: 10 }, reporting);
    expect(result?.ok).toBe(false);
    expect(reporting.progress).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------
// Transport (Plan3 step 6)
// ---------------------------------------------------------------------------------

describe("analysePaths: transport", () => {
  /** A place, by its id. */
  const place = (id: string, capacity = Infinity) => ({ id, label: id, position: { x: 0, y: 0, z: 0 }, capacity }); // no Capacity: any number of steps at once
  /** A route `id` from `from` to `to`, `length` scene units long, walked at `speed` m/s. */
  const route = (id: string, from: string, to: string, length: number, speed = 1) => ({ id, label: id, from, to, length, speed });
  /** The single path of a model without a decision. */
  const onlyPath = (g: SimulationGraph) => {
    const result = analysed(g, 1);
    expect(result.paths).toHaveLength(1);
    return result.paths[0];
  };

  // Start → A (10 s) → AND-Split → B (20 s) | C (30 s) → AND-Join → D (15 s) → End: Plan3's worked example.
  const parallel = () =>
    graph(
      [node("start", "Start"), node("A", "Activity", 10), node("split", "AND-Split"), node("B", "Activity", 20), node("C", "Activity", 30), node("join", "AND-Join"), node("D", "Activity", 15), node("end", "End")],
      [flow("f0", "start", "A"), flow("f1", "A", "split"), flow("f2", "split", "B"), flow("f3", "split", "C"), flow("f4", "B", "join"), flow("f5", "C", "join"), flow("f6", "join", "D"), flow("f7", "D", "end")],
    );

  it("case A: carries the tokens along the flows they take, and a join waits for the latest arrival", () => {
    const g = parallel();
    const lengths: Record<string, number> = { f0: 0, f1: 4, f2: 36, f3: 4, f4: 16, f5: 40, f6: 4, f7: 0 }; // scene units
    g.space = {
      floorPlan: null, // its own floor plan
      scale: 0.5,
      places: { A: place("A"), B: place("B"), C: place("C"), D: place("D") },
      routes: Object.fromEntries(Object.entries(lengths).map(([id, length]) => [id, route(id, g.flows[id].source!, g.flows[id].target!, length)])),
      placeOf: { A: "A", B: "B", C: "C", D: "D" },
      locationOf: {},
      processSpeeds: [], processCapacities: [], // case A: the flows are the routes, each walked at 1 m/s
    };
    const path = onlyPath(g);
    const window = (id: string) => path.trace.filter((entry) => entry.node === id).map((entry) => [entry.start, entry.end])[0];
    expect([window("A"), window("B"), window("C"), window("D")]).toEqual([[0, 10], [30, 50], [14, 44], [66, 81]]); // B after 2 + 18 s of walking, C after 2 + 2 s
    const walkTo = (id: string) => path.trace.find((entry) => entry.node === id)!.walk; // the way right before a step
    expect([walkTo("A"), walkTo("B"), walkTo("join")]).toEqual([undefined, { time: 18, from: "split" }, { time: 20, from: "C" }]); // none to A (Speed 0 from the Start would be 0 too: f0 has length 0); at the join the way of C's token, which it waited for
    expect(path.cycleTime).toBe(81); // the join waits for max(50 + 8, 44 + 20) = 64, D starts 2 s later
    expect(path.cycleTimeWithoutTransport).toBe(55); // A 0–10, B 10–30, C 10–40, D 40–55
    expect(path.executionTime).toBe(75); // walking is no work
    expect(path.distance).toBe(52); // (4 + 36 + 4 + 16 + 40 + 4) × 0.5
    expect(path.transportTime).toBe(52); // at 1 m/s; more than CT − CT without transport = 26, since B and C walk at the same time
  });

  it("case A: a Speed of 0 carries nothing, whatever the flow's length", () => {
    const g = parallel();
    g.space = { floorPlan: null, scale: 1, places: {}, routes: { f2: route("f2", "split", "B", 1000, 0) }, placeOf: {}, locationOf: {}, processSpeeds: [], processCapacities: [] }; // a long flow, but no transport on it
    const path = onlyPath(g);
    expect([path.cycleTime, path.cycleTimeWithoutTransport, path.distance, path.transportTime]).toEqual([55, 55, 0, 0]);
  });

  it("without space: nothing is carried, and both cycle times are the same", () => {
    const path = onlyPath(parallel());
    expect([path.cycleTime, path.cycleTimeWithoutTransport, path.distance, path.transportTime]).toEqual([55, 55, 0, 0]);
  });

  // Start → AND-Split → TA (`ta` s, in the warehouse) | TB (`tb` s, in the office) → AND-Join → TR (5 s, at the ramp) → End,
  // after the concept's example (section 6.2). The floor plan: warehouse ─10─ ramp ─100─ office, the office's route walked at `officeSpeed`.
  const concept = (ta = 65, tb = 60, officeSpeed = 1) => {
    const g = graph(
      [node("start", "Start"), node("split", "AND-Split"), node("TA", "Activity", ta), node("TB", "Activity", tb), node("join", "AND-Join"), node("TR", "Activity", 5), node("end", "End")],
      [flow("s0", "start", "split"), flow("s1", "split", "TA"), flow("s2", "split", "TB"), flow("a", "TA", "join"), flow("b", "TB", "join"), flow("r", "join", "TR"), flow("e", "TR", "end")],
    );
    g.space = {
      floorPlan: "hall", // a separate floor plan
      scale: 1,
      places: { warehouse: place("warehouse"), office: place("office"), ramp: place("ramp") },
      routes: { r1: route("r1", "warehouse", "ramp", 10), r2: route("r2", "ramp", "office", 100, officeSpeed) }, // the Speed is on the routes
      placeOf: { TA: "warehouse", TB: "office", TR: "ramp" },
      locationOf: { TA: "warehouse", TB: "office", TR: "ramp" },
      processSpeeds: [], processCapacities: [],
    };
    return g;
  };
  const ramp = (path: { trace: { node: string; start: number; end: number }[] }) => path.trace.find((entry) => entry.node === "TR")!; // the step after the join

  it("case B: after a join the case goes on from where the work was done last, one way only", () => {
    const path = onlyPath(concept()); // TA in the warehouse ends last, at 65 s
    expect([ramp(path).start, ramp(path).end]).toEqual([75, 80]); // 65 + 10 from the warehouse; the office's 100 m are not walked
    expect(path.trace.find((entry) => entry.node === "TR")!.walk).toEqual({ time: 10, from: "warehouse" }); // shown at the step where the way ends, from the place
    expect([path.cycleTime, path.cycleTimeWithoutTransport]).toEqual([80, 70]); // without transport max(65, 60) + 5
    expect([path.distance, path.transportTime]).toEqual([10, 10]); // one way, not one per branch
  });

  it("case B: the place of the branch that ends last decides, even when another one is nearer", () => {
    const path = onlyPath(concept(65, 70)); // now TB in the office ends last
    expect(ramp(path).start).toBe(170); // 70 + 100, although the warehouse is only 10 away
    expect(path.transportTime).toBe(100);
  });

  it("case B: each route is walked at its own Speed, and the fastest way is taken", () => {
    expect(ramp(onlyPath(concept(65, 70, 4))).start).toBe(95); // 70 + 100 / 4: the office's route by forklift
    const g = concept(65, 70);
    g.space!.routes.r3 = route("r3", "office", "ramp", 150, 10); // a longer road, driven at 10 m/s: 15 s
    const path = onlyPath(g);
    expect([ramp(path).start, path.distance]).toEqual([85, 150]); // 70 + 15: the longer way is the faster one
  });

  it("case B: of branches that end at the very same time, the case goes on from the one that arrives first", () => {
    expect(ramp(onlyPath(concept(60, 60))).start).toBe(70); // both end at 60 s: from the warehouse, 10 away, not the office, 100 away
  });

  it("case B: one journey that splits and meets again is counted once", () => {
    // Start → TA (10 s, warehouse) → AND-Split → AND-Join → TR (ramp) → End: both branches carry the same origin, the warehouse.
    const g = graph(
      [node("start", "Start"), node("TA", "Activity", 10), node("split", "AND-Split"), node("join", "AND-Join"), node("TR", "Activity", 5), node("end", "End")],
      [flow("s", "start", "TA"), flow("a", "TA", "split"), flow("x", "split", "join"), flow("y", "split", "join"), flow("r", "join", "TR"), flow("e", "TR", "end")],
    );
    g.space = { floorPlan: "hall", scale: 1, places: { warehouse: place("warehouse"), ramp: place("ramp") }, routes: { r1: route("r1", "warehouse", "ramp", 10) }, placeOf: { TA: "warehouse", TR: "ramp" }, locationOf: { TA: "warehouse", TR: "ramp" }, processSpeeds: [], processCapacities: [] };
    const path = onlyPath(g);
    expect([path.distance, path.transportTime, path.cycleTime]).toEqual([10, 10, 25]); // not 20: one way from the warehouse
  });

  it("reports the expected transport time, distance and cycle time without transport over the runs", () => {
    const result = analysed(concept(), 5);
    expect([result.expectedCycleTime, result.expectedCycleTimeWithoutTransport, result.expectedTransportTime, result.expectedDistance]).toEqual([80, 70, 10, 10]);
  });
});

describe("analysePaths: conflicts", () => {
  const place = (id: string, capacity = Infinity) => ({ id, label: id, position: { x: 0, y: 0, z: 0 }, capacity }); // no Capacity: any number of steps at once

  /** Start → AND-Split → print invoice (`invoice` s) | wait (`wait` s) → print label (15 s) → AND-Join → End; both printing steps at the printer, which takes `capacity` at once. */
  const printing = (invoice: number, wait: number, capacity = 1) => {
    const g = graph(
      [node("start", "Start"), node("split", "AND-Split"), node("invoice", "Activity", invoice), node("wait", "Activity", wait), node("label", "Activity", 15), node("join", "AND-Join"), node("end", "End")],
      [flow("s0", "start", "split"), flow("s1", "split", "invoice"), flow("s2", "split", "wait"), flow("w", "wait", "label"), flow("i", "invoice", "join"), flow("l", "label", "join"), flow("e", "join", "end")],
    );
    g.space = { floorPlan: "hall", scale: 1, places: { printer: place("printer", capacity), desk: place("desk") }, routes: { r: { id: "r", label: "r", from: "printer", to: "desk", length: 5, speed: 0 } }, placeOf: { invoice: "printer", label: "printer", wait: "desk" }, locationOf: { invoice: "printer", label: "printer", wait: "desk" }, processSpeeds: [], processCapacities: [] }; // no transport: only the windows matter
    return g;
  };

  it("finds two steps at the same place whose windows overlap, and how often they collide", () => {
    const result = analysed(printing(25, 10), 4); // invoice 0–25 s, label 10–25 s at the same printer
    expect(result.paths[0].conflicts).toEqual([{ place: "printer", nodes: ["invoice", "label"], from: 10, to: 25 }]);
    expect(result.conflicts).toEqual([{ place: "printer", nodes: ["invoice", "label"], runs: 4, share: 1 }]); // in every run
  });

  it("finds none when the windows only touch, or one step takes no time", () => {
    expect(analysed(printing(10, 10), 1).conflicts).toEqual([]); // invoice 0–10 s, label 10–25 s
    expect(analysed(printing(0, 0), 1).conflicts).toEqual([]); // invoice takes no time
  });

  it("takes as many steps at once as the place's Capacity, and any number without one", () => {
    expect(analysed(printing(25, 10, 2), 1).conflicts).toEqual([]); // two printers
    expect(analysed(printing(25, 10, Infinity), 1).conflicts).toEqual([]); // no Capacity given, e.g. a building
  });

  it("names every step there while there are more than the Capacity allows", () => {
    // Start → AND-Split → A (30 s) | W1 (10 s, desk) → B (30 s) | W2 (20 s, desk) → C (30 s) → AND-Join → End; A, B and C at the printer: 0–30, 10–40, 20–50 s.
    const three = (capacity: number) => {
      const g = graph(
        [node("start", "Start"), node("split", "AND-Split"), node("A", "Activity", 30), node("W1", "Activity", 10), node("B", "Activity", 30), node("W2", "Activity", 20), node("C", "Activity", 30), node("join", "AND-Join"), node("end", "End")],
        [flow("s0", "start", "split"), flow("s1", "split", "A"), flow("s2", "split", "W1"), flow("s3", "split", "W2"), flow("w1", "W1", "B"), flow("w2", "W2", "C"), flow("a", "A", "join"), flow("b", "B", "join"), flow("c", "C", "join"), flow("e", "join", "end")],
      );
      const at = { A: "printer", B: "printer", C: "printer", W1: "desk", W2: "desk" };
      g.space = { floorPlan: "hall", scale: 1, places: { printer: place("printer", capacity), desk: place("desk") }, routes: { r: { id: "r", label: "r", from: "printer", to: "desk", length: 5, speed: 0 } }, placeOf: at, locationOf: at, processSpeeds: [], processCapacities: [] };
      return analysed(g, 1).paths[0].conflicts;
    };
    expect(three(2)).toEqual([{ place: "printer", nodes: ["A", "B", "C"], from: 20, to: 30 }]); // only then are there three
    expect(three(1)).toEqual([
      { place: "printer", nodes: ["A", "B"], from: 10, to: 20 },
      { place: "printer", nodes: ["A", "B", "C"], from: 20, to: 30 },
      { place: "printer", nodes: ["B", "C"], from: 30, to: 40 },
    ]); // W1 and W2 overlap at the desk too, but the desk has no Capacity
  });

  it("finds none without space", () => {
    const g = printing(25, 10);
    delete g.space;
    expect(analysed(g, 1).conflicts).toEqual([]);
  });
});
