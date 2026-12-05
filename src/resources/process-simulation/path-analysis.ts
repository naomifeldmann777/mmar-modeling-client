/**
 * The path analysis: many runs of the process, with the system choosing every step, and
 * their results aggregated into paths (spec 9).
 *
 * Used by: the path-analysis panel (later), which passes the graph the transformer built and
 * the user's settings, and shows the result.
 *
 * How a run goes. It uses the same two operations as the stepper (firing.ts), and only who
 * picks a step differs (spec 9):
 * 1. The possible steps are listed (operation 1).
 * 2. The system picks one:
 *    - which node runs: the one that consumes the token placed most recently. So a branch is
 *      advanced until it waits at its join, and only then the next branch (decided for the
 *      path analysis, as in BEE-UP). The order does not change the result of a run (spec 7);
 *      fixing it keeps one way through the model from splitting into several paths that differ
 *      only in the order of parallel branches.
 *    - which values it draws: every random generator at the node draws one value with
 *      `sample`, discrete or continuous, the same function as the stepper's "Draw" (spec 6.2,
 *      9). The step with these values is taken; a continuous value is given to it with
 *      `fixValues` (spec 7: picking such a step means giving the value).
 * 3. The step is carried out (operation 2), and the run is at 1 again, until an End element
 *    has run ("finished"), no step is possible ("noStep"), or MAX_STEPS steps have been taken
 *    ("aborted": e.g. a loop that kept being entered).
 *
 * Times (spec 9.1), derived alongside the run, so the firing rule stays free of time:
 * - execution time: the sum of the execution times of all executed nodes;
 * - cycle time: every token carries the time from which it is available; a node starts at the
 *   latest time of the tokens it consumes and its tokens are available after its execution
 *   time; the cycle time is the time at which the End element finishes. A join thus waits for
 *   its longest branch.
 *
 * Transport (Plan3 step 6, "Spatial Process Simulation in MMAR" sections 5 and 6), only when
 * the graph has a space. Every token carries a second clock without transport, so the cycle time
 * with and without transport are both known, and the run sums up its distance (metres) and its
 * transport time (seconds), over every token, as the execution time sums the work. The Speed
 * belongs to the route (decided with Naomi, 1 Dec 2026): a route of `metres` at `speed` takes
 * metres ÷ speed seconds; a Speed of 0 means no transport along it: no time and no distance
 * (Plan3 D2).
 * - Case A (the model is its own floor plan): the flows are the routes, and a token walks along
 *   the flows it takes. Put on a flow, it arrives length × Scale ÷ Speed of that flow later. A
 *   join waits for the latest arrival: the tokens meet at the join, which is drawn.
 * - Case B (a separate floor plan): the routes are the lines of the floor plan. A token that
 *   leaves a node with a place remembers that place and the time (its origin). Nodes without a
 *   place (gateways, Start, End; every activity has one, check 33) pass the origin on. Where
 *   tokens meet (a join), the case goes on from where the work was done last: only the origin
 *   that left last is kept (decided with Naomi, 1 Dec 2026), so there is one way after a join,
 *   not one per branch. At the next node with a place it starts after the fastest way from that
 *   origin (fastestWays), and not before the process lets it (concept 6.2). If several origins
 *   left at the very same time, it takes the one it reaches first.
 * Every step keeps its window, start and end, for the conflicts and the path details.
 *
 * Conflicts (Plan3 step 7, concept section 6.4): more steps at a place at the same time than its
 * Capacity allows (added with Naomi, 5 Dec 2026); a place without a Capacity takes any number,
 * e.g. a building. Windows that only touch do not overlap, and a step that takes no time
 * overlaps nothing. Nobody waits: a conflict is reported, the times do not include waiting. In
 * case A every task is its own place, so conflicts come with a separate floor plan (case B).
 *
 * A path is a trace, the sequence of executed nodes (spec 9). Since execution times and the
 * layout are fixed, every run of a path has the same times, distance and transport time. The
 * values drawn do not make a path: with a continuous distribution almost every run draws other
 * numbers, but runs that execute the same nodes take the same path.
 *
 * Deliberately NOT here: no reading of the model, no display, no export. Nothing assumes a
 * user (plan 11). The random numbers come from a generator started with a seed, so the same
 * seed, graph and number of runs always give the same result.
 *
 * Source: spec 9 and 9.1 (path analysis, times), spec 7 (the two operations), spec 6.2 (drawing).
 */
import { sample, type Drawable } from "./distributions"; // draws every value, as the stepper's "Draw" does
import { executeStep, fixValues, initialState, possibleSteps, type Draw, type RunState, type Step } from "./firing"; // the two operations, shared with the stepper; fixValues gives a continuous value
import { alongRoute, fastestWays, type Way, type WayTable } from "./distances"; // case A: the way along a flow; case B: how long and how far between the places
import type { SimulationGraph } from "./graph"; // what the analysis works on
import { validateGraph, type ValidationProblem } from "./validator"; // checked before the first run, as for the stepper

export const DEFAULT_RUNS = 1000; // what the panel proposes (decided for the path analysis)
export const MAX_RUNS = 100000; // the most runs one analysis makes: enough to find a path of 0.01 % (about 10 runs of it), and about 10 s in the browser
export const MAX_STEPS = 1000; // the most steps one run takes; a run that reaches it is "aborted"

// ---------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------

/** What the user sets. */
export interface PathAnalysisOptions {
  runs: number; // how many runs; kept between 1 and MAX_RUNS
  seed?: number; // the start value of the random numbers; without one, a new one is chosen and reported
}

/** One executed step of a run: enough to show it, e.g. which flow a Decision took. */
export interface TraceEntry {
  node: string; // uuid of the executed node
  consumes: string[]; // flows it took its tokens from
  produces: string[]; // flows it put tokens on: at a Decision or OR-Split, the branches taken
  draws: Draw[]; // the values it drew; empty when nothing is drawn there
  start: number; // seconds after the start of the run at which it began, transport included
  end: number; // and at which it ended; start + its execution time
  walk?: Walk; // the way walked right before it, when one took time: shown as "after 46 s walk from …"
}

/**
 * A way walked right before a step, the same in both cases (decided with Naomi, 5 Dec 2026):
 * case A the flow into it (at a join, that of the token it waited for), case B the way from the
 * place where the work was done last. Example: { time: 46, from: Kommissionieren's uuid }.
 */
export interface Walk {
  time: number; // seconds
  from: string; // case A: uuid of the node the token came from; case B: uuid of the place
}

/** How a run ended. */
export type RunOutcome = "finished" | "noStep" | "aborted"; // an End ran / no step possible / MAX_STEPS reached

/** One run, kept whole (spec 9: the complete trace, not only counters). */
export interface AnalysedRun {
  outcome: RunOutcome; // how it ended
  trace: TraceEntry[]; // every executed step, in order
  executionTime: number; // seconds of work done, also for a run that did not finish
  cycleTime: number | null; // seconds until the End finished; null when no End ran
  cycleTimeWithoutTransport: number | null; // the same as if nothing had to be carried; equal to cycleTime without space
  transportTime: number; // seconds of transport, summed over every token; 0 without space
  distance: number; // metres carried, summed over every token; 0 without space
  conflicts: Conflict[]; // two steps at the same place at the same time; [] without space
  path: number | null; // index in PathAnalysisResult.paths; null for a run that did not finish
}

/** More steps at a place at the same time than its Capacity allows (concept 6.4). */
export interface Conflict {
  place: string; // uuid of the place
  nodes: string[]; // uuids of the steps there at that time, sorted, so the same group is always written alike; at Capacity 1 two
  from: number; // seconds: where the overlap begins
  to: number; // and where it ends
}

/** How often a group of steps collides at a place, over all runs. */
export interface ConflictShare {
  place: string; // uuid of the place
  nodes: string[]; // uuids of the steps, sorted
  runs: number; // runs in which they collide there
  share: number; // runs / all runs, as a path's probability
}

/** A distinct path: all finished runs with the same trace. */
export interface AnalysedPath {
  nodes: string[]; // the trace: uuids of the executed nodes, in order
  trace: TraceEntry[]; // the steps of its first run, for showing it
  count: number; // how many runs took it
  probability: number; // count / all runs, so aborted and stuck runs make the paths add up to less than 1
  executionTime: number; // seconds, the same in every run of the path
  cycleTime: number; // seconds, the same in every run of the path
  cycleTimeWithoutTransport: number; // likewise
  transportTime: number; // likewise
  distance: number; // metres, likewise
  conflicts: Conflict[]; // likewise: those of its first run
}

/** The result of an analysis: the aggregated paths and every run, or the validator's problems. */
export type PathAnalysisResult =
  | {
      ok: true; // the graph passed the validator and the runs were made
      runs: number; // how many runs were made
      seed: number; // the start value used, so the analysis can be repeated exactly
      paths: AnalysedPath[]; // most probable first
      allRuns: AnalysedRun[]; // every run, in the order made
      noStep: number; // runs that got stuck
      aborted: number; // runs that reached MAX_STEPS
      expectedExecutionTime: number | null; // mean over the finished runs = Σ path time × probability, scaled to the finished runs; null when none finished
      expectedCycleTime: number | null; // likewise
      expectedCycleTimeWithoutTransport: number | null; // likewise
      expectedTransportTime: number | null; // likewise
      expectedDistance: number | null; // likewise, in metres
      conflicts: ConflictShare[]; // every pair that collides somewhere, most frequent first
      nodeExecutions: Record<string, number>; // node uuid -> how often it ran, over all runs
    }
  | { ok: false; problems: ValidationProblem[] }; // spec 10: nothing runs when the validator finds a problem

// ---------------------------------------------------------------------------------
// The analysis
// ---------------------------------------------------------------------------------

/**
 * Runs the process `options.runs` times and aggregates the runs (spec 9).
 *
 * Example, test model A (lager drawn 0.8 ja / 0.2 nein), 1000 runs: two paths,
 * "Start, Check stock, lager?, End ja" with a probability near 0.8, and the "nein" path near 0.2.
 */
export function analysePaths(graph: SimulationGraph, options: PathAnalysisOptions): PathAnalysisResult {
  const problems = validateGraph(graph); // the same checks as before a stepper run (spec 10)
  if (problems.length > 0) return { ok: false, problems }; // nothing runs

  const { runs, seed, random } = prepare(options); // how many, and the random numbers
  const space = spaceOf(graph); // what the runs need of the space, worked out once
  const allRuns: AnalysedRun[] = []; // spec 9: every run is kept
  for (let i = 0; i < runs; i++) allRuns.push(analyseRun(graph, space, random)); // one run after the other, from the same random sequence
  return aggregate(allRuns, runs, seed);
}

/** How analysePathsInPortions reports and pauses; given by the caller, since only it knows the browser. */
export interface PortionControl {
  onProgress: (done: number, total: number) => void; // after every portion, and once at the end
  pause: () => Promise<void>; // between two portions: lets the browser draw the progress
  cancelled: () => boolean; // asked after every pause: true stops the analysis
}

export const PORTION_MS = 50; // how long one portion runs before the browser may draw: short enough for a moving bar, long enough to cost little

/**
 * The same analysis as analysePaths, in portions of about PORTION_MS: after each portion it
 * reports how many runs are done and pauses, so the browser can draw a progress bar. The runs
 * come from the same random sequence in the same order, so the result is exactly that of
 * analysePaths with the same options. null when it was cancelled; nothing of it is kept.
 *
 * Example: 100 000 runs of about 0.1 ms each: about 220 portions of some 450 runs, each
 * followed by onProgress(450, 100000), onProgress(900, 100000), …
 */
export async function analysePathsInPortions(graph: SimulationGraph, options: PathAnalysisOptions, control: PortionControl): Promise<PathAnalysisResult | null> {
  const problems = validateGraph(graph); // as in analysePaths
  if (problems.length > 0) return { ok: false, problems };

  const { runs, seed, random } = prepare(options);
  const space = spaceOf(graph); // as in analysePaths
  const allRuns: AnalysedRun[] = [];
  let portionStart = performance.now(); // when the current portion began
  for (let i = 0; i < runs; i++) {
    allRuns.push(analyseRun(graph, space, random)); // the same runs as analysePaths makes
    if (performance.now() - portionStart < PORTION_MS) continue; // the portion goes on
    control.onProgress(i + 1, runs); // runs done so far
    await control.pause(); // the browser draws
    if (control.cancelled()) return null; // "Cancel" was clicked in the meantime
    portionStart = performance.now(); // the next portion
  }
  control.onProgress(runs, runs); // all done
  return aggregate(allRuns, runs, seed);
}

/** The number of runs, kept in range, the seed, chosen when none is given, and the random numbers it starts. */
function prepare(options: PathAnalysisOptions): { runs: number; seed: number; random: () => number } {
  const runs = Math.min(MAX_RUNS, Math.max(1, Math.floor(options.runs))); // a whole number in the allowed range, whatever was typed
  const seed = options.seed ?? Math.floor(Math.random() * 2 ** 31); // a whole number the user can type in again to repeat the analysis
  return { runs, seed, random: seededRandom(seed) }; // every random number of the analysis comes from here
}

/** The runs, grouped into paths, with the expected times and the executions per node. */
function aggregate(allRuns: AnalysedRun[], runs: number, seed: number): PathAnalysisResult {
  // Group the finished runs by their trace. The key is the node uuids in order.
  const byTrace = new Map<string, AnalysedPath>(); // trace key -> its path
  for (const run of allRuns) {
    if (run.outcome !== "finished") continue; // only finished runs form paths
    const nodes = run.trace.map((entry) => entry.node); // the path
    const key = nodes.join(" "); // uuids contain no spaces, so the key is unambiguous
    const path = byTrace.get(key); // seen before?
    if (path) path.count++; // one more run of it
    else byTrace.set(key, { nodes, trace: run.trace, count: 1, probability: 0, executionTime: run.executionTime, cycleTime: run.cycleTime!, cycleTimeWithoutTransport: run.cycleTimeWithoutTransport!, transportTime: run.transportTime, distance: run.distance, conflicts: run.conflicts }); // first run of it; `!` because a finished run has its cycle times
  }
  const paths = [...byTrace.values()].sort((a, b) => b.count - a.count); // most probable first; sort keeps the order of first appearance among equals
  for (const path of paths) path.probability = path.count / runs; // the share of ALL runs
  const indexOf = new Map(paths.map((path, index) => [path.nodes.join(" "), index])); // trace key -> index in `paths`
  for (const run of allRuns) run.path = run.outcome === "finished" ? indexOf.get(run.trace.map((entry) => entry.node).join(" "))! : null; // each run points at its path

  const finished = allRuns.filter((run) => run.outcome === "finished"); // the runs the expected times are taken over
  const mean = (values: number[]) => (values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null); // null when there is nothing to average
  const nodeExecutions: Record<string, number> = {}; // filled below
  for (const run of allRuns) for (const entry of run.trace) nodeExecutions[entry.node] = (nodeExecutions[entry.node] ?? 0) + 1; // every execution counts, also in runs that did not finish
  const collisions = new Map<string, ConflictShare>(); // place and group of steps -> in how many runs they collide
  for (const run of allRuns) {
    for (const conflict of new Map(run.conflicts.map((c) => [`${c.place} ${c.nodes.join(" ")}`, c])).values()) { // a group that collides twice in one run counts once for it
      const key = `${conflict.place} ${conflict.nodes.join(" ")}`; // uuids contain no spaces
      const known = collisions.get(key) ?? { place: conflict.place, nodes: conflict.nodes, runs: 0, share: 0 };
      known.runs++;
      collisions.set(key, known);
    }
  }
  const conflicts = [...collisions.values()].sort((a, b) => b.runs - a.runs); // most frequent first
  for (const conflict of conflicts) conflict.share = conflict.runs / runs; // the share of ALL runs, as for a path

  return {
    ok: true,
    runs, // as made, after limiting
    seed, // as used
    paths,
    allRuns,
    noStep: allRuns.filter((run) => run.outcome === "noStep").length,
    aborted: allRuns.filter((run) => run.outcome === "aborted").length,
    expectedExecutionTime: mean(finished.map((run) => run.executionTime)), // spec 9.1
    expectedCycleTime: mean(finished.map((run) => run.cycleTime!)), // `!`: finished runs have one
    expectedCycleTimeWithoutTransport: mean(finished.map((run) => run.cycleTimeWithoutTransport!)), // likewise
    expectedTransportTime: mean(finished.map((run) => run.transportTime)),
    expectedDistance: mean(finished.map((run) => run.distance)),
    conflicts,
    nodeExecutions,
  };
}

// ---------------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------------

/** Case B: where a token's pending journey began: the place where its work was done last. */
interface Origin {
  place: string; // uuid of the place it left
  at: number; // seconds: when it left
}

/** A token as the analysis sees it. */
interface Stamp {
  placed: number; // the number of the step that placed it: higher is more recent (for the order of branches)
  available: number; // seconds after the start from which it can be consumed, transport included
  base: number; // the same without any transport, for the cycle time without transport
  origins: Origin[]; // case B: where it comes from, one origin (several only after a join, all left at the same time); [] in case A, without space and before the first place
  from: string; // uuid of the node that placed it
  walk: number; // case A: seconds it walked along its flow; 0 otherwise
}

/** What a run needs of the space, worked out once per analysis; null: the graph has no space. */
interface SpaceOfRuns {
  separate: boolean; // case B: the places are in a separate floor plan
  placeOf: Record<string, string>; // node uuid -> its place
  flowWays: Record<string, Way>; // case A: flow uuid -> the way along it; a flow that is no route is absent
  capacityOf: Record<string, number>; // place uuid -> how many steps it takes at once; Infinity: no limit
  ways: WayTable; // case B: place -> element -> the fastest way
}

/** No transport: what a flow without a route, or a way to the same place, takes. */
const NO_WAY: Way = { time: 0, metres: 0 };

/** The space of `graph` as the runs use it. Values the validator refuses (checks 28, 29) never get here; the fallbacks only satisfy TypeScript. */
function spaceOf(graph: SimulationGraph): SpaceOfRuns | null {
  const space = graph.space; // set only for the path analysis, when the language maps anything spatial
  if (!space) return null; // no transport at all
  const scale = space.scale ?? 1; // check 28 refuses null
  const separate = space.floorPlan !== null; // case B
  return {
    separate,
    placeOf: space.placeOf,
    capacityOf: Object.fromEntries(Object.values(space.places).map((place) => [place.id, place.capacity ?? Infinity])), // check 35 refuses null
    flowWays: separate ? {} : Object.fromEntries(Object.values(space.routes).map((route) => [route.id, alongRoute(route, scale)])), // case A: the flows are the routes
    ways: separate ? fastestWays(space.routes, scale, [...new Set(Object.values(space.placeOf))]) : {}, // case B: from every place used
  };
}

/**
 * Where tokens meet, the case goes on from where the work was done last (decided with Naomi,
 * 1 Dec 2026): of their origins, only those that left last; several only when they left at the
 * very same time. Example: Check Building 1 left at 30 s, Check Building 2 at 20 s → only
 * Building 1. One way after a join, not one per branch.
 */
function latestOrigins(origins: Origin[]): Origin[] {
  const last = Math.max(...origins.map((origin) => origin.at)); // -Infinity without origins: then none is kept
  return origins.filter((origin) => origin.at === last);
}

/** One run of the process, with the system choosing every step. */
function analyseRun(graph: SimulationGraph, space: SpaceOfRuns | null, random: () => number): AnalysedRun {
  let state = initialState(); // the token in front of the Start, nothing drawn (spec 8, step 1)
  const stamps: Record<string, Stamp[]> = {}; // flow uuid -> its tokens, oldest first, as executeStep counts them
  const trace: TraceEntry[] = []; // the steps of this run
  let executionTime = 0; // seconds of work so far
  let transportTime = 0; // seconds of transport so far, every token
  let distance = 0; // metres carried so far, every token
  const unfinished = (outcome: RunOutcome): AnalysedRun => ({ outcome, trace, executionTime, cycleTime: null, cycleTimeWithoutTransport: null, transportTime, distance, conflicts: conflictsOf(trace, space), path: null }); // a run that reached no End: its conflicts happened all the same

  for (let count = 0; count < MAX_STEPS; count++) { // count: the number of this step, also its `placed` stamp
    const steps = possibleSteps(graph, state); // operation 1
    if (steps.length === 0) return unfinished("noStep"); // stuck: refused by the validator in a sound model
    const step = chooseStep(graph, state, steps, stamps, random); // the system picks
    if (!step) return unfinished("noStep"); // a drawn value leads nowhere: ruled out by checks 20 to 22, so counted, not hidden

    const consumed = step.consumes.map((flowId) => stamps[flowId][0]); // the tokens it takes, the oldest on each flow
    for (const flowId of step.consumes) stamps[flowId].shift(); // those tokens are gone
    const node = graph.nodes[step.node]; // the node that runs
    let start = Math.max(0, ...consumed.map((stamp) => stamp.available)); // a node starts once all its tokens are available; the Start at 0
    const last = consumed.reduce<Stamp | undefined>((latest, stamp) => (!latest || stamp.available > latest.available ? stamp : latest), undefined); // the token it waited for
    let walk: Walk | undefined = last && last.walk > 0 ? { time: last.walk, from: last.from } : undefined; // case A: the way that token walked
    const startBase = Math.max(0, ...consumed.map((stamp) => stamp.base)); // the same without transport
    let origins = latestOrigins(consumed.flatMap((stamp) => stamp.origins)); // case B: where the work was done last; one origin except after a join of branches that ended at the same moment
    const place = space?.placeOf[node.id]; // where it happens, if anywhere
    if (space?.separate && place !== undefined && origins.length > 0) {
      const wayFrom = (origin: Origin) => space.ways[origin.place]?.[place] ?? NO_WAY; // the fastest way; check 32 makes sure there is one
      const [from, way] = origins.map((origin) => [origin, wayFrom(origin)] as const).reduce((best, next) => (next[1].time < best[1].time ? next : best)); // of origins that left at the same time, the one that arrives first
      start = Math.max(start, from.at + way.time); // it starts once the case has arrived, and not before the process lets it
      if (way.time > 0) walk = { time: way.time, from: from.place }; // case B: shown at this step, where the way ends
      transportTime += way.time;
      distance += way.metres;
      origins = []; // arrived
    }
    const duration = node.executionTime ?? 0; // null is refused by the validator (check 27); 0 only satisfies TypeScript
    executionTime += duration; // spec 9.1: every execution counts
    const end = start + duration; // its window ends here
    const endBase = startBase + duration;

    for (const flowId of step.produces) {
      const stamp: Stamp = { placed: count, available: end, base: endBase, origins: [], from: node.id, walk: 0 }; // a token on this flow
      if (space && !space.separate) {
        const carried = space.flowWays[flowId] ?? NO_WAY; // case A: it walks along the flow, at the flow's Speed
        stamp.available += carried.time;
        stamp.walk = carried.time; // shown at the step it reaches
        transportTime += carried.time;
        distance += carried.metres;
      } else if (space) {
        stamp.origins = place !== undefined ? [{ place, at: end }] : origins; // case B: from here on the case comes from this place, or the origin is passed on
      }
      (stamps[flowId] ??= []).push(stamp);
    }
    for (const flowId of step.skips) (stamps[flowId] ??= []).push({ placed: count, available: end, base: endBase, origins: [], from: node.id, walk: 0 }); // a skip token takes no time and carries nothing: the skipped branch is not executed

    state = executeStep(state, step); // operation 2
    trace.push({ node: step.node, consumes: step.consumes, produces: step.produces, draws: step.draws, start, end, ...(walk ? { walk } : {}) }); // what this step did, and when, and the way right before it
    if (node.concept === "End") return { outcome: "finished", trace, executionTime, cycleTime: end, cycleTimeWithoutTransport: endBase, transportTime, distance, conflicts: conflictsOf(trace, space), path: null }; // spec 8: the run is over once an End has run; `path` is set by analysePaths
  }
  return unfinished("aborted"); // MAX_STEPS reached
}

/**
 * The conflicts of a run: every stretch of time in which more steps are at a place than its
 * Capacity allows. Examples at the printer, Capacity 1: "Rechnung drucken" 10–25 s and
 * "Etikett drucken" 12–30 s → { printer, both, from: 12, to: 25 }; 10–25 s and 25–40 s only
 * touch: none. Capacity 2 with steps 0–30 s, 10–40 s and 20–50 s → 20–30 s, all three.
 * Without a Capacity: none.
 */
function conflictsOf(trace: TraceEntry[], space: SpaceOfRuns | null): Conflict[] {
  if (!space) return []; // no places
  const stepsAt = new Map<string, TraceEntry[]>(); // place uuid -> its steps that take time
  for (const entry of trace) {
    const place = space.placeOf[entry.node]; // where it happens, if anywhere
    if (place === undefined || entry.end <= entry.start) continue; // nowhere, or no time: it overlaps nothing
    stepsAt.set(place, [...(stepsAt.get(place) ?? []), entry]);
  }
  const conflicts: Conflict[] = [];
  for (const [place, steps] of stepsAt) {
    const capacity = space.capacityOf[place] ?? Infinity; // how many it takes at once
    if (steps.length <= capacity) continue; // never too many: e.g. a building without a Capacity
    const times = [...new Set(steps.flatMap((step) => [step.start, step.end]))].sort((a, b) => a - b); // the moments at which the number of steps there can change
    for (let i = 0; i + 1 < times.length; i++) {
      const [from, to] = [times[i], times[i + 1]]; // a stretch in which no step begins or ends
      const there = steps.filter((step) => step.start <= from && step.end >= to).map((step) => step.node).sort(); // the steps during the whole stretch
      if (there.length <= capacity) continue; // room for all of them
      const last = conflicts.at(-1); // the same steps right before: the same conflict goes on
      if (last && last.place === place && last.to === from && last.nodes.join(" ") === there.join(" ")) last.to = to;
      else conflicts.push({ place, nodes: there, from, to });
    }
  }
  return conflicts;
}

/**
 * The step the system takes, complete with its values:
 * 1. the node whose tokens were placed most recently, so one branch is advanced until it
 *    waits, then the next; among equals, the first in the list;
 * 2. every random generator at that node draws one value with `sample`;
 * 3. of that node's steps, the one with these discrete values; a continuous value, still open
 *    in it, is given with fixValues.
 * null when no step has the drawn values or no way out holds for them; checks 20 to 22 rule
 * that out.
 *
 * Example: Check stock draws lager (ja 0.8 / nein 0.2) and amount ~ Normal (100, 15).
 *   its steps    [lager = ja, amount open]   [lager = nein, amount open]
 *   drawn        { g1: "nein", g2: "87.31243" }
 *   taken        [lager = nein, amount = 87.31243]
 */
function chooseStep(graph: SimulationGraph, state: RunState, steps: Step[], stamps: Record<string, Stamp[]>, random: () => number): Step | null {
  const recency = (step: Step) => Math.max(-1, ...step.consumes.map((flowId) => stamps[flowId][0].placed)); // when its tokens were placed; -1 for the Start, which takes none
  const latest = Math.max(...steps.map(recency)); // the most recent of all
  const nodeId = steps.find((step) => recency(step) === latest)!.node; // the first node with it; `!` because some step has it
  const options = steps.filter((step) => step.node === nodeId); // its steps: one per combination of discrete values, each with the same generators

  const drawn = Object.fromEntries(options[0].draws.map((draw) => [draw.generator, sample(graph.generators[draw.generator].distribution as Drawable, random)])); // one value per generator, in the order of the steps' draws; `as`: an Unsupported type is refused by check 14
  const step = options.find((option) => option.draws.every((draw) => draw.value === null || draw.value === drawn[draw.generator])); // the step with the drawn discrete values; a node that draws nothing has one step
  if (!step) return null; // a drawn discrete value leads nowhere
  return step.draws.some((draw) => draw.value === null) ? fixValues(graph, state, step, drawn) : step; // a continuous value decides now where the token goes
}

// ---------------------------------------------------------------------------------
// Random numbers
// ---------------------------------------------------------------------------------

/**
 * A generator of random numbers between 0 and 1, started with `seed`: the same seed always
 * gives the same sequence, which `Math.random` cannot do. The algorithm is Mulberry32, a
 * small public-domain generator by Tommy Ettinger; it is good enough for a simulation and
 * needs no dependency.
 */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0; // the seed as a 32-bit whole number
  return () => {
    state = (state + 0x6d2b79f5) >>> 0; // step the state by a fixed odd constant
    let mixed = state; // mix its bits, so neighbouring states give unrelated numbers
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296; // a 32-bit number scaled into [0, 1)
  };
}
