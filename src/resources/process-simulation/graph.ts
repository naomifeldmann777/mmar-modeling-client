/**
 * The simulation graph: a model reduced to its simulation concepts, as plain data.
 *
 * Used by: the transformer, which builds it from an MMAR model and its mapping, and
 * everything after it (validator, firing rule, stepper, path analysis), which reads
 * only this graph and never the model.
 *
 * Deliberately NOT here:
 * - No behaviour. This file only describes the shape of the data.
 * - Nothing of MMAR or of a modelling language: no gds classes, no metaclass names. A
 *   graph from a BPMN model and one from a Petri net model look alike. This file and
 *   vocabulary.ts are therefore what a later library takes along, and another platform
 *   could feed the library by building the same graph (plan 1.5).
 * - No judgement. The graph records what the model says, also where it is incomplete
 *   (a missing name, an unreadable probability); whether that prevents a run is the
 *   validator's decision (plan 6, spec 10).
 *
 * Every id is the uuid of the model element it comes from, so results and problems can
 * be shown on the element in the model.
 *
 * Source: spec 7 (nodes are executed, sequence flows carry the tokens, variables and
 * random generators are neither), spec 6 (variables, draws, conditions), spec 5.2 (a
 * TransitionCondition becomes a guard, a distribution determines the values to draw).
 * The optional `space` comes from "Spatial Process Simulation in MMAR" (Plan3, step 2).
 */
import type { DataConcept, NodeConcept } from "./vocabulary"; // the graph only ever speaks in concepts

/** The whole graph of one model. Each part is keyed by element uuid, for direct lookup. */
export interface SimulationGraph {
  nodes: Record<string, GraphNode>; // the elements that are executed (spec 7)
  flows: Record<string, GraphFlow>; // the elements that carry the tokens (spec 5.1)
  generators: Record<string, GraphGenerator>; // where a value is drawn, from what, into which variable (spec 6.2)
  variables: Record<string, GraphVariable>; // the values a token carries (spec 6.1)
  issues: GraphIssue[]; // what could not be translated; the validator reports these (plan 6)
  // Where things are, for the spatial simulation. Present only when the language maps anything
  // spatial (transformer.ts); a model without space has exactly the graph it had before.
  space?: GraphSpace;
}

/**
 * The space of a model: its places, and the routes between them with their length and Speed.
 * The Speed belongs to the route (decided with Naomi, 1 Dec 2026): how fast one moves along
 * this way, e.g. a corridor walked at 1.4 m/s or a yard crossed by forklift at 3 m/s.
 * Kept apart from nodes and flows, so the process part of the graph is the same with or
 * without space.
 *
 * Which model the places and routes come from depends on the process model's "Floor plan":
 * - empty (case A): the process model itself. Every node whose class plays Place is its own
 *   place, at its drawn position; every flow whose class plays Route is a route, with its drawn
 *   length. A token walks along exactly the flows it takes, looked up by the flow's uuid.
 * - another model (case B): the places and routes of that model; a node's place is the one
 *   its Location refers to. The routes form a network: between two places the fastest way.
 *   The process's own flows carry no Speed then; one that has one is listed in processSpeeds,
 *   so the validator can say where it belongs.
 *
 * Examples:
 *   case A   placeOf { lager: "lager" }       routes { f1: { from: "check", to: "lager", length: 7, speed: 1.4 } }
 *   case B   placeOf { lager: "warehouse" }   routes { r1: { from: "warehouse", to: "ramp", length: 40, speed: 3 } }
 *
 * `locationOf` is what the model says, `placeOf` what the analysis uses: a Location that
 * names no place of the floor plan stays in locationOf, so the validator can report it, but
 * gives no place.
 */
export interface GraphSpace {
  floorPlan: string | null; // uuid of the floor-plan model (case B); null: the process model is its own floor plan (case A)
  scale: number | null; // metres per scene unit of the floor-plan model; 1 when not given; null when given but not a number (the validator reports it)
  places: Record<string, GraphPlace>; // the Places of the floor-plan model, by uuid
  routes: Record<string, GraphRoute>; // the Routes of the floor-plan model, by uuid: case A the process flows, case B the lines of the floor plan
  placeOf: Record<string, string>; // node uuid -> uuid of its Place, the one the analysis uses; a node without a place is absent
  locationOf: Record<string, string>; // node uuid -> uuid its Location refers to, as given, also a wrong one, so the validator can report it
  processSpeeds: string[]; // case B: uuids of the process flows that have a Speed other than empty or 0; it belongs on the floor plan's routes (check 34). [] in case A
  processCapacities: string[]; // case B: uuids of the process nodes that have a Capacity; it belongs on the floor plan's places (check 36). [] in case A
}

/** A place: an element with a real position. */
export interface GraphPlace {
  id: string; // uuid of the element
  label: string; // its name, for messages and conflicts
  position: { x: number; y: number; z: number }; // its drawn position, in scene units of its model
  capacity: number | null; // how many steps may be here at the same time: Infinity when empty (no limit, and always in case A, where no two tasks share a place); null when not a whole number of 1 or more (check 35)
}

/** A route: a drawn line between places, walkable both ways (case A a process flow, case B a line of the floor plan). */
export interface GraphRoute {
  id: string; // uuid of the line
  label: string; // its name, for messages
  from: string | null; // uuid of one end; null when that end is no element
  to: string | null; // uuid of the other end
  length: number; // drawn length in scene units, through its bendpoints
  speed: number | null; // metres per second along it; 0 when empty or 0 (it takes no time and counts no distance); null when not a number (check 29)
}

/** An element mapped to a node concept: Activity, Start, Decision, AND-Join, … */
export interface GraphNode {
  id: string; // uuid of the element
  label: string; // its name, so messages and the trace can name it
  concept: NodeConcept; // decides how it is executed, and whether it waits (spec 5.3)
  // How long executing it takes, in whole seconds (ExecutionTime, spec 9.1). 0 when no time is
  // given or its concept takes none; null when one is given but is not a whole number of 0 or
  // more, which the validator reports (check 27).
  executionTime: number | null;
  incoming: string[]; // ids of the flows leading into it: the tokens it can consume
  outgoing: string[]; // ids of the flows leading out of it: where it can produce tokens
}

/** An element mapped to SequenceFlow. */
export interface GraphFlow {
  id: string; // uuid of the element
  label: string; // its name, so messages can name it
  source: string | null; // uuid of the element it comes from; null when that end is not an element (e.g. a port)
  target: string | null; // uuid of the element it leads to; null likewise
  // The rows of its TransitionCondition. null: no TransitionCondition attribute is mapped
  // (spec 10, check 3, decides whether that matters). An empty array: one is mapped but
  // holds no rows, so the flow has no condition.
  condition: ConditionRow[] | null;
}

/**
 * One row of a condition table: "variable operator value", linked to the previous row
 * by its logical operator. The rows are evaluated with AND before OR (plan 6), so the
 * rows A, B (AND), C (OR), D (AND) mean (A and B) or (C and D).
 */
export interface ConditionRow {
  variableName: string; // the variable's name as typed in the condition, not a uuid; matched against GraphVariable.name
  operator: string; // as written; the validator checks it is one of ==, !=, <, <=, >, >=
  value: string; // as written; compared as text, or as a number by <, <=, >, >= (spec 10, check 19)
  logicalOperator: string | null; // links this row to the previous one ("AND" / "OR"); null in the first row, where it means nothing
}

/** An element mapped to RandomGenerator: a draw at a node into a variable (spec 6.2). */
export interface GraphGenerator {
  id: string; // uuid of the element
  label: string; // its name, so messages can name it
  node: string | null; // uuid of the node at which the value is drawn; null when it cannot be determined
  variable: string | null; // uuid of the variable the value is written to; null likewise
  distribution: Distribution; // what the value is drawn from, as its DistributionType says
  // The data this generator needs for which the mapping of its class names no attribute:
  // DistributionType, and the data its type reads (spec 2.2). Reported by check 3.
  unmapped: DataConcept[];
}

/**
 * What a generator draws from: one variant per distribution type, each with only the data
 * that type reads (spec 2.2). A parameter is null when it is empty or not a number (check 12).
 *
 * Examples:
 *   { type: "Discrete", entries: [{ value: "ja", probability: 0.8 }, { value: "nein", probability: 0.2 }] }
 *   { type: "Normal", mean: 100, standardDeviation: 15 }
 *   { type: "Unsupported", written: "Poisson" }     (check 14; written is "" when no type is chosen)
 */
export type Distribution =
  | { type: "Discrete"; entries: DistributionEntry[] } // [] when the table holds no filled row
  | { type: "Normal"; mean: number | null; standardDeviation: number | null } // reads Mean and StandardDeviation
  | { type: "Uniform"; minimum: number | null; maximum: number | null } // reads Minimum and Maximum
  | { type: "Exponential"; mean: number | null } // reads Mean
  | { type: "Unsupported"; written: string }; // the DistributionType names no type of DISTRIBUTION_TYPES (vocabulary.ts)

/** One value of a discrete distribution. */
export interface DistributionEntry {
  value: string; // the value as written; it becomes the variable's value when drawn
  probability: number | null; // read with a comma or a dot as decimal separator; null when it is not a number
}

/** An element mapped to Variable: one component of the value every token carries (spec 6.1). */
export interface GraphVariable {
  id: string; // uuid of the element
  label: string; // its element name, so messages can name it
  // The name conditions use to refer to it: the value of its VariableName attribute.
  // null when no VariableName attribute is mapped (spec 10, checks 3 and 10).
  name: string | null;
}

/** Something the transformer could not translate, reported against the element it concerns. */
export interface GraphIssue {
  elementId: string | null; // uuid of the element, so the problem can be shown on it; null when it concerns no element, e.g. a class the mapping names but the metamodel lacks
  message: string; // for the user: names what is wrong, not a structure of this code
}
