/**
 * The mappings of the modelling languages onto the simulation concepts: for each
 * metamodel (scene type), which concept each of its classes plays, and which of its
 * attributes holds the data that concept needs.
 *
 * Used by: the stepper session, which picks the mapping of the open model's scene type
 * with `mappingFor`, and the transformer, which applies it to every element and settles
 * the role of a split-or-join class with `resolveConcept`.
 *
 * Deliberately NOT here:
 * - No uuid. Classes and attributes are named by their NAMES, which a person can read and
 *   check against the metamodeling client; uuids differ between installations.
 * - No access to MMAR or to the model. Whether a named class or attribute really exists is
 *   checked by the transformer against the open metamodel, which reports a missing one.
 * - No judgement about the model. Counting flows only settles the role of a gateway; whether
 *   the result is a sound process (e.g. a join with two outgoing flows) is the validator's.
 *
 * Why per class and not per element: the mapping
 * belongs to the modelling language, not to one model, so it is written once and holds for
 * every model of that language. This replaces the per-element popup of spec 3.
 *
 * Classes with two roles (Plan2 section 2, point 3): BPMN has one Parallel and one Inclusive
 * Gateway class, used both to split and to join the flow. BPMN 2.0, chapter 13 ("BPMN
 * Execution Semantics") tells the two uses apart by the sequence flows: a gateway is
 * "converging" when several flows lead into it and "diverging" when several lead out of it.
 * So the role is settled when a run starts, by counting the incoming sequence flows: more
 * than one makes it a join, otherwise it is a split. A gateway that is both (several in AND
 * several out) becomes a join, and the validator refuses it (spec 10, check 9: a join has
 * exactly one outgoing flow), naming the gateway; our concepts cannot express both in one node.
 *
 * The Exclusive Gateway needs no such rule: it is a Decision both ways (spec 3). Merging,
 * it lets every arriving token pass on its own (spec 5.3: a Decision does not wait), and its
 * single outgoing flow carries no condition, so it is always taken.
 *
 * Spatial roles (Plan3, "Spatial Process Simulation in MMAR" section 3): next to its process
 * concept a class may play roles: "Place" (its elements are Places, at their drawn position)
 * and "Route" (its lines are Routes, their drawn length is the distance), with the same names
 * as in the vocabulary (SpatialRole, DATA_CONCEPT_OWNERS). A role itself reads no
 * attribute, but data can belong to it: a Route's Speed, a Place's Capacity, mapped in `data`
 * of the class that plays the role. Location, the reference to a Place, belongs to the
 * activity. Places and Routes count only in the floor-plan model: the process model itself
 * when its "Floor plan" is empty (case A), another model when it refers to one (case B). So
 * the same BPMN mapping serves a process model and a second BPMN model used as floor plan. The
 * model-wide data (Scale, Floor plan) is mapped per scene type in SCENE_MAPPINGS, since it
 * belongs to no class.
 *
 * A language that only draws floor plans (decided with Naomi, 8 Dec 2026) maps its classes by
 * their role alone, without a concept, for example
 *   "Room":     { roles: ["Place"], data: { Capacity: "Capacity" } }
 *   "Corridor": { roles: ["Route"], data: { Speed: "Speed (m/s)" } }
 * with its Scale in SCENE_MAPPINGS. Its models can be the floor plan of a process in another
 * language (case B); they are no process themselves, since their elements are no nodes or
 * flows. A junction needs no mapping: every element a route connects is a stop on the way.
 *
 * Source: spec 2.1 and 2.2 (the concepts), spec 3 (the BPMN rows of the mapping table),
 * spec 5.3 (waiting depends on the concept alone), Plan2 A1 and A2.
 */
import type { DataConcept, ElementConcept, NodeConcept, SceneDataConcept, SpatialRole } from "./vocabulary"; // a mapping speaks only in concepts and roles

// ---------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------

/** A class whose elements split the flow in one place and join it in another (e.g. a BPMN Parallel Gateway). */
export interface SplitOrJoin {
  split: NodeConcept; // its concept where at most one sequence flow leads into it
  join: NodeConcept; // its concept where several sequence flows lead into it
}

/** What one class of a metamodel plays in the simulation. */
export interface ClassMapping {
  concept?: ElementConcept | SplitOrJoin; // one concept, or two to choose from by the flows; none for a class that only plays a spatial role, e.g. a room of a floor-plan language
  data?: Partial<Record<DataConcept, string>>; // data concept -> NAME of the class's attribute that holds it (spec 2.2)
  roles?: readonly SpatialRole[]; // the spatial roles it plays: "Place" (its elements are Places, at their drawn position), "Route" (its lines are Routes, their drawn length is the distance)
}

/** The model-wide data of one modelling language: scene data concept -> NAME of the scene type's attribute that holds it. */
export type SceneMapping = Readonly<Partial<Record<SceneDataConcept, string>>>;

/** The mapping of one modelling language: metaclass name -> its mapping. A class missing here is ignored by the simulation (spec 3). */
export type LanguageMapping = Readonly<Record<string, ClassMapping>>;

// ---------------------------------------------------------------------------------
// The mappings, one per scene type
// ---------------------------------------------------------------------------------

/*
 * The names come from NOTES.md (Phase 1). A name must match exactly, with the same
 * spaces and capital letters. A wrong CLASS name or ATTRIBUTE name is reported when the
 * stepper starts ("The simulation mapping names the class ..."), so a typo shows up at once.
 */
export const MAPPINGS: Readonly<Record<string, LanguageMapping>> = {
  "BPMN 2.0": { // CHECK: THE NAME OF THE SCENE TYPE (METAMODEL) AS THE METAMODELING CLIENT SHOWS IT
    "Start Event 2.0": { concept: "Start" }, // CHECK: CLASS NAME
    "End Event 2.0": { concept: "End" }, // CHECK: CLASS NAME
    "Task 2.0": {
      concept: "Activity", // CHECK: CLASS NAME (the key above)
      data: {
        ExecutionTime: "Execution Time (s) 2.0", // CHECK: ATTRIBUTE NAME of the time in whole seconds
        Location: "Location 2.0", // CHECK: ATTRIBUTE NAME of the reference to a task of the floor-plan model (case B)
        Capacity: "Capacity 2.0", // CHECK: ATTRIBUTE NAME; read where the task is a place of a floor plan (case B): how many steps at once, empty = no limit
      },
      roles: ["Place"], // a task drawn at its real position is a Place: in case A its own, in a second BPMN model used as floor plan one the process refers to
    },
    "Exclusive Gateway 2.0": { concept: "Decision" }, // CHECK: CLASS NAME. A Decision both to split and to merge, see the header
    "Parallel Gateway 2.0": { concept: { split: "AND-Split", join: "AND-Join" } }, // CHECK: CLASS NAME. Role by its incoming flows, see the header
    "Inclusive Gateway 2.0": { concept: { split: "OR-Split", join: "OR-Join" } }, // CHECK: CLASS NAME. Role by its incoming flows, see the header
    "Variable 2.0": {
      concept: "Variable", // CHECK: CLASS NAME (the key above)
      data: { VariableName: "Name" }, // CHECK: ATTRIBUTE NAME. The standard Name attribute holds the name conditions use
    },
    "Sequence Flow 2.0": {
      concept: "SequenceFlow", // CHECK: RELATION CLASS NAME (the key above)
      data: {
        TransitionCondition: "Transition Condition Table 2.0", // CHECK: ATTRIBUTE NAME of the condition table
        Speed: "Speed (m/s) 2.0", // CHECK: ATTRIBUTE NAME; how fast one moves along this route, read where the flow is a route (case A the process, case B the floor plan); empty or 0 (the metamodel's default) means no transport along it
      },
      roles: ["Route"], // a flow drawn between placed tasks is a Route: in case A the token walks along it, in a floor-plan model it is a way between places
    },
    "Random Generator 2.0": {
      concept: "RandomGenerator", // CHECK: RELATION CLASS NAME (the key above; the plan calls this relation "Triggers")
      data: {
        DistributionType: "Distribution Type 2.0", // its facets are the words of DISTRIBUTION_TYPES: Discrete|Normal|Uniform|Exponential
        DiscreteDistribution: "Discrete Distribution Table 2.0", // CHECK: ATTRIBUTE NAME of the distribution table
        Mean: "Mean 2.0", // Normal and Exponential
        StandardDeviation: "Standard Deviation 2.0", // Normal
        Minimum: "Minimum 2.0", // Uniform
        Maximum: "Maximum 2.0", // Uniform
      },
    },
  },
};

/** The model-wide data of each language, by scene type name. A language missing here has no Scale (1) and no Floor plan (case A). */
export const SCENE_MAPPINGS: Readonly<Record<string, SceneMapping>> = {
  "BPMN 2.0": {
    Scale: "Scale (m per unit) 2.0", // CHECK: ATTRIBUTE NAME of the scene type; metres per unit, default 1
    FloorPlan: "Floor plan 2.0", // CHECK: ATTRIBUTE NAME of the scene type; a reference to the floor-plan model, empty for the model itself
  },
};

// ---------------------------------------------------------------------------------
// Using a mapping
// ---------------------------------------------------------------------------------

/**
 * The mapping of a scene type, by its name, or null when there is none: then the model's
 * language is not supported yet, which the caller tells the user.
 */
export function mappingFor(sceneTypeName: string): LanguageMapping | null {
  return Object.hasOwn(MAPPINGS, sceneTypeName) ? MAPPINGS[sceneTypeName] : null; // hasOwn, so a name such as "toString" finds nothing
}

/** The model-wide data mapping of a scene type, by its name; empty when the language has none. */
export function sceneMappingFor(sceneTypeName: string): SceneMapping {
  return Object.hasOwn(SCENE_MAPPINGS, sceneTypeName) ? SCENE_MAPPINGS[sceneTypeName] : {}; // hasOwn, as in mappingFor; empty: Scale 1, no floor plan
}

/** Whether the class of `classMapping` plays `role`. Example: plays(BPMN "Task 2.0", "Place") → true. */
export function plays(classMapping: ClassMapping | undefined, role: SpatialRole): boolean {
  return classMapping?.roles?.includes(role) ?? false; // no mapping or no roles: it plays none
}

/**
 * The concept of one element of a class, given how many sequence flows lead into it.
 *
 * Examples with the Parallel Gateway { split: "AND-Split", join: "AND-Join" }:
 *   1 incoming flow   -> "AND-Split"   (diverging)
 *   2 incoming flows  -> "AND-Join"    (converging)
 *   0 incoming flows  -> "AND-Split"   (the validator reports the missing flow, check 6)
 * A class with a single concept keeps it, whatever the flows.
 */
export function resolveConcept(concept: NonNullable<ClassMapping["concept"]>, incomingFlows: number): ElementConcept {
  if (typeof concept === "string") return concept; // one role only
  return incomingFlows > 1 ? concept.join : concept.split; // BPMN 13: converging when several flows lead in
}
