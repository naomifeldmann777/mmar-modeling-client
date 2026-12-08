/**
 * The vocabulary of the generic process simulation: the simulation concepts a model
 * element can be mapped to, and the data concepts that are mapped together with them.
 *
 * Used by: the mapping (which concept an element has), the mapping dialog (which
 * concepts it offers), and the transformer, the validator and the firing rule (which
 * concepts are nodes, and which of those wait).
 *
 * Deliberately NOT here: any behaviour (what a concept does when executed lives in
 * firing.ts), any modelling language (no BPMN or Petri net names: the algorithm only
 * ever sees concepts), and any uuid (every uuid comes from the loaded model).
 *
 * Source: "A Generic Simulation Algorithm Described with Coloured Petri Nets",
 * section 2.1 (element concepts and their meaning) and 2.2 (data concepts), both
 * copied verbatim, with ExecutionTime added to 2.2 for the path analysis (spec 9.1);
 * section 5.3 (waiting depends on the concept alone); section 7
 * (nodes, sequence flows, variables and random generators play three different roles).
 * The spatial concepts (the data Speed, Location and Capacity, the scene data Scale and
 * FloorPlan, and the roles Place and Route) come from "Spatial Process Simulation in MMAR",
 * section 3 (Plan3, step 1); Capacity was added with Naomi on 5 Dec 2026.
 */

// ---------------------------------------------------------------------------------
// Concepts for elements (spec 2.1)
// ---------------------------------------------------------------------------------

/** Every concept a model element can be mapped to, in the order of spec 2.1. */
export const ELEMENT_CONCEPTS = [
  "Activity", // spelled exactly as in the spec, because exported mapping files store these strings
  "Start", // the run begins here, so the validator needs to find exactly one (spec 10, check 4)
  "End", // the run is over once a token reaches one of these (spec 8, step 5)
  "Decision", // listed separately from OR-Split because exactly one, not at least one, branch is taken
  "AND-Split", // the hyphen is part of the name in the spec and must survive a round trip through JSON
  "AND-Join", // one of the three concepts that wait (spec 5.3)
  "OR-Split", // at least one branch is taken, decided by the transition conditions
  "OR-Join", // one of the three concepts that wait (spec 5.3)
  "ForkActivity", // kept as its own concept so it counts as an executed activity, unlike an AND-Split
  "SynchronizedActivity", // the concept a Petri net transition is mapped to (spec 3), and it waits
  "RandomGenerator", // not a node: it only says that a value is drawn when a node executes (spec 7)
  "Variable", // not a node: it is one component of the value a token carries (spec 7)
  "SequenceFlow", // not a node: it carries the tokens, so the state of a run lives on it (spec 5.1)
] as const; // `as const` keeps each entry as its own literal type, so a typo elsewhere fails to compile

/** One of the element concepts above; anything else is not a concept. */
export type ElementConcept = (typeof ELEMENT_CONCEPTS)[number]; // derived from the list so the two can never drift apart

/** The meaning of each element concept, word for word from spec 2.1. */
export const ELEMENT_CONCEPT_MEANINGS: Readonly<Record<ElementConcept, string>> = {
  // Record over ElementConcept makes the compiler insist on one meaning per concept, no more, no less
  Activity: "An activity that is executed during the process.", // shown to the user when choosing a concept
  Start: "The element at which the process starts.", // verbatim, so the dialog and the thesis say the same thing
  End: "An element at which the process ends.", // "An", not "The": a model may have several End elements
  Decision: "Exactly one of the outgoing flows is taken.", // the word "exactly" is what separates it from OR-Split
  "AND-Split": "All outgoing flows are taken at once.", // quoted key because of the hyphen in the concept name
  "AND-Join": "Waits until all incoming flows have arrived, then continues on the outgoing flow.", // "waits" matches WAITING_CONCEPTS
  "OR-Split": "At least one of the outgoing flows is taken.", // quoted key because of the hyphen in the concept name
  "OR-Join": "Waits until all activated incoming flows have arrived, then continues on the outgoing flow.", // "activated" is the difference to AND-Join
  ForkActivity: "Acts as an Activity followed by an AND-Split.", // explains why it needs no AND-Split behind it
  SynchronizedActivity: "Acts as an AND-Join followed by an Activity.", // explains why it waits although it is an activity
  RandomGenerator: "Draws a value from a distribution and assigns it to a variable.", // the draw happens at the node it is attached to
  Variable: "Stores the value produced by a random generator.", // conditions read it, only random generators write it
  SequenceFlow: "Indicates the direction of the control flow between two elements.", // the only concept with a source and a target
};

// ---------------------------------------------------------------------------------
// The roles elements play in a run (spec 7, spec 5.3)
// ---------------------------------------------------------------------------------

/**
 * The node concepts: elements mapped to one of these are the ones that get executed
 * (spec 7). The other three element concepts are not nodes: SequenceFlow carries the
 * tokens, and Variable and RandomGenerator are neither.
 */
export const NODE_CONCEPTS = [
  "Activity", // executed, and passes each arriving token on its own
  "Start", // executed once, as the only possible step at the beginning of a run (spec 8, step 1)
  "End", // executed, and the token it produces stays in the sink place (spec 5.2)
  "Decision", // executed, and its outgoing flow follows from the transition conditions
  "AND-Split", // executed, and produces a token on every outgoing flow
  "AND-Join", // executed only once every incoming flow carries a token
  "OR-Split", // executed, and its outgoing flows follow from the transition conditions
  "OR-Join", // executed only once every incoming flow carries a token
  "ForkActivity", // executed, and counts as an activity in the trace
  "SynchronizedActivity", // executed only once every incoming flow carries a token
] as const satisfies readonly ElementConcept[]; // `satisfies` rejects any entry that is not an element concept

/** One of the node concepts above. */
export type NodeConcept = (typeof NODE_CONCEPTS)[number]; // derived so a concept added above cannot be forgotten in the type

/**
 * The node concepts that wait for a token on every incoming flow. Waiting depends on
 * the concept alone, never on how many flows lead into the element (spec 5.3); every
 * other node lets each arriving token pass on its own.
 */
export const WAITING_CONCEPTS = [
  "AND-Join", // waits for all incoming flows
  "OR-Join", // waits for all incoming flows too: skipped branches still deliver a token (spec 5.2)
  "SynchronizedActivity", // waits like an AND-Join, then counts as an executed activity
] as const satisfies readonly NodeConcept[]; // `satisfies` guarantees only nodes can wait

/** One of the waiting concepts above. */
export type WaitingConcept = (typeof WAITING_CONCEPTS)[number]; // lets later code require a waiting concept by type

// ---------------------------------------------------------------------------------
// Concepts for data (spec 2.2)
// ---------------------------------------------------------------------------------

/**
 * The data concepts: they name the attribute of an element that holds the data the
 * simulation has to read. A data concept is always mapped together with its element
 * concept, by naming which of the element's attributes holds it (spec 2.2).
 */
export const DATA_CONCEPTS = [
  "TransitionCondition", // stored as a key in the mapping file, so the spelling must match the spec
  "DistributionType", // which kind of distribution a generator draws from, and so which of the data below it reads
  "DiscreteDistribution", // the table of values and probabilities; named "Distribution" before continuous distributions
  "Mean", // Normal and Exponential
  "StandardDeviation", // Normal
  "Minimum", // Uniform
  "Maximum", // Uniform
  "VariableName", // stored as a key in the mapping file, so the spelling must match the spec
  "ExecutionTime", // added for the path analysis (spec 9.1): how long executing a node takes
  "Speed", // spatial simulation: how fast one moves along a route
  "Location", // spatial simulation, case B: the reference to the Place where an element happens
  "Capacity", // spatial simulation, case B: how many steps may happen at a Place at the same time
] as const; // `as const` keeps each entry as its own literal type

/** One of the data concepts above. */
export type DataConcept = (typeof DATA_CONCEPTS)[number]; // derived from the list so the two can never drift apart

/** A spatial role a class can play next to its concept: Place or Route (SPATIAL_ROLE_MEANINGS below). */
export type SpatialRole = "Place" | "Route";

/**
 * The element concepts or spatial roles each data concept belongs to (spec 2.2, column
 * "Belongs to"). A list, since ExecutionTime belongs to every concept that counts as an
 * executed activity. Speed and Capacity belong to a role (decided with Naomi, 8 Dec 2026):
 * they describe the way and the place, whatever concept the class that plays the role has.
 */
export const DATA_CONCEPT_OWNERS = {
  TransitionCondition: ["SequenceFlow"], // a condition only makes sense on a flow, where it decides whether the flow is taken
  DistributionType: ["RandomGenerator"], // a generator carries the data of every type; its type says which is read
  DiscreteDistribution: ["RandomGenerator"], // the values a generator can draw and how likely each is
  Mean: ["RandomGenerator"], // a parameter of the distribution, so it belongs where the value is drawn
  StandardDeviation: ["RandomGenerator"], // likewise
  Minimum: ["RandomGenerator"], // likewise
  Maximum: ["RandomGenerator"], // likewise
  VariableName: ["Variable"], // the name conditions use to refer to the variable
  ExecutionTime: ["Activity", "ForkActivity", "SynchronizedActivity"], // the executed activities take time; routing concepts, Start and End take none (spec 2.2)
  Speed: ["Route"], // how fast one moves along a way: data of the role Route (in BPMN a sequence flow), case A a flow of the process, case B a line of the floor plan
  Location: ["Activity", "ForkActivity", "SynchronizedActivity"], // the executed activities happen somewhere; routing concepts, Start and End do no work at a place
  Capacity: ["Place"], // how many steps a place takes at once: data of the role Place (in BPMN a task of the floor plan); on a task of the process it does nothing (check 36)
} as const satisfies Readonly<Record<DataConcept, readonly (ElementConcept | SpatialRole)[]>>; // owners per data concept, and each owner a real concept or role

/** The meaning of each data concept, word for word from spec 2.2. */
export const DATA_CONCEPT_MEANINGS: Readonly<Record<DataConcept, string>> = {
  // Record over DataConcept makes the compiler insist on one meaning per data concept
  TransitionCondition: "The condition under which this flow is taken.", // shown when choosing the condition attribute
  DistributionType: "The kind of distribution the value is drawn from: Discrete, Normal, Uniform or Exponential.", // as added to spec 2.2
  DiscreteDistribution: "For a discrete distribution, the values that can be drawn and their probabilities.", // as changed in spec 2.2
  Mean: "The mean of a Normal or an Exponential distribution.", // as added to spec 2.2
  StandardDeviation: "The standard deviation of a Normal distribution.", // as added to spec 2.2
  Minimum: "The smallest value of a Uniform distribution.", // as added to spec 2.2
  Maximum: "The largest value of a Uniform distribution.", // as added to spec 2.2
  VariableName: "The name by which the conditions refer to this variable.", // shown when choosing the name attribute
  ExecutionTime: "The time, in whole seconds, that executing this element takes.", // as added to spec 2.2
  Speed: "Metres per second at which one moves along this route (a corridor walked, a yard crossed by forklift); empty or 0: nothing is carried along it. Case A: a flow of the process model; case B: a line of the floor plan.", // spatial concept, section 3; empty and 0 decided with Naomi (Plan3 D2): the metamodel's default is 0
  Location: "In a separate floor plan (case B): the Place where this element happens, a reference to an element of the floor-plan model. Not used in case A, where an element is where it is drawn.", // spatial concept, section 3
  Capacity: "In a floor plan (case B): how many steps may happen at this place at the same time; more are reported as a conflict. Empty: no limit, e.g. a building where many people work at once; 1: one at a time, e.g. a printer.", // spatial concept, added with Naomi on 5 Dec 2026
};

// ---------------------------------------------------------------------------------
// Spatial concepts ("Spatial Process Simulation in MMAR", section 3)
// ---------------------------------------------------------------------------------

/**
 * The data a model as a whole carries for the spatial simulation, read from attributes of the
 * scene, not of an element. Mapped per scene type (SCENE_MAPPINGS in mappings.ts).
 */
export const SCENE_DATA_CONCEPTS = [
  "Scale", // how many metres one unit of the drawing is
  "FloorPlan", // which model holds the places and routes: this one, or another
] as const; // `as const` keeps each entry as its own literal type

/** One of the scene data concepts above. */
export type SceneDataConcept = (typeof SCENE_DATA_CONCEPTS)[number]; // derived from the list so the two can never drift apart

/** The meaning of each scene data concept. */
export const SCENE_DATA_CONCEPT_MEANINGS: Readonly<Record<SceneDataConcept, string>> = {
  Scale: "Metres per scene unit of the floor-plan model; 1 when not given, as in AR, where one unit is one metre.", // the floor plan's, since its positions are the ones measured (Plan3 D3)
  FloorPlan: "The model whose Places and Routes are used; empty: the model itself.", // case A when empty, case B when it refers to another model (Plan3 S1)
};

/**
 * The spatial roles a class can play next to its process concept (Plan3 D1). A role itself
 * reads no attribute: the element is the Place (its drawn position) or the Route (its drawn
 * line). Nor are the roles element concepts, because one class plays both: in case A a BPMN
 * task is an Activity and a Place, a sequence flow a SequenceFlow and a Route. Data can belong
 * to a role, though: a Place has a Capacity, a Route a Speed (DATA_CONCEPT_OWNERS). Location
 * says where an activity happens, so it belongs to the activity.
 */
export const SPATIAL_ROLE_MEANINGS = {
  Place: "An element with a real position, where a step happens.", // read only from the floor-plan model
  Route: "A drawn line between Places, walkable both ways; its length, including bendpoints, is the distance.", // read only from the floor-plan model
} as const satisfies Readonly<Record<SpatialRole, string>>; // one meaning per role

/**
 * The kinds of distribution a random generator can draw from (spec 2.2, check 14). The
 * DistributionType attribute of a generator holds one of these words, spelled exactly so.
 */
export const DISTRIBUTION_TYPES = ["Discrete", "Normal", "Uniform", "Exponential"] as const; // `as const` keeps each entry as its own literal type

/** One of the distribution types above. */
export type DistributionType = (typeof DISTRIBUTION_TYPES)[number]; // derived from the list so the two can never drift apart

/**
 * The data each distribution type reads (spec 2.2); a generator's other data is ignored.
 * Check 3 requires exactly these to be mapped.
 */
export const DISTRIBUTION_DATA = {
  Discrete: ["DiscreteDistribution"], // the table of values and probabilities
  Normal: ["Mean", "StandardDeviation"], // where the values lie, and how widely they spread
  Uniform: ["Minimum", "Maximum"], // the interval, every value in it equally likely
  Exponential: ["Mean"], // the mean alone fixes it
} as const satisfies Readonly<Record<DistributionType, readonly DataConcept[]>>; // one entry per type, and only real data concepts
