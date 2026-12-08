/**
 * The transformer: turns an MMAR model and the mapping of its modelling language into the
 * simulation graph (graph.ts), the plain data every later step works on.
 *
 * Used by: the stepper (and later the path analysis), once per run, before the validator.
 * It is the MMAR adapter of the simulation: the one place that knows how MMAR stores a
 * model (instances, metaclasses, attribute instances, table cells, relations with roles).
 * So when a run starts: mappingFor(scene type name) → transformModel → startRun.
 *
 * How an element gets its concept (Plan2 A3): from the mapping of its METACLASS, looked up
 * by the metaclass's name (mappings.ts). A class with two roles (e.g. a Parallel Gateway)
 * becomes a join where several sequence flows lead into the element, a split otherwise
 * (resolveConcept). A data concept is the element's attribute instance of the meta
 * attribute the mapping names for its class.
 *
 * Deliberately NOT here:
 * - Nothing of a modelling language. No metaclass name, no attribute name and no uuid of a
 *   metamodel appears in this file: they all come from the mapping, so BPMN and Petri net
 *   models go through the same code.
 * - No judgement about the process. Missing names, empty conditions or an unreadable
 *   probability are written into the graph as they are; the validator decides whether
 *   they prevent a run (plan 4). Only what cannot be translated at all becomes an issue.
 * - Elements of a class the mapping does not name are skipped (spec 3), bendpoints included.
 *
 * The format rule for data held in tables (decided in Phase 4): the attribute mapped as
 *   TransitionCondition is a table whose columns are, in this order:
 *     1 variable, 2 operator, 3 value, 4 logical operator (links a row to the previous one);
 *   the attribute mapped as DiscreteDistribution is a table whose columns are, in this order:
 *     1 value, 2 probability.
 * The order is the column order defined in the metamodel; further columns are ignored. A
 * row whose variable and value (or value and probability) are both empty is skipped: MMAR
 * gives every new table one such row. A half-filled row is kept, so the validator can
 * report it (spec 10, check 17).
 *
 * A cell may be a reference instead of typed text (in the BPMN 2.0 metamodel, the variable
 * column of a condition has the attribute type "Variable Reference 2.0"). Such a cell is
 * read as the CURRENT name of the element it points at, provided that element is mapped to
 * Variable; the text MMAR stored in the cell is the name at the time it was chosen and goes
 * stale when the variable is renamed. A reference to an element of another model (the
 * reference dialog offers the variables of every loaded model) becomes an issue. So
 * conditions still refer to variables by name (spec 2.2), and nothing after the transformer
 * knows whether a name was typed or picked.
 *
 * A random generator's DistributionType is read as one of the words Discrete, Normal, Uniform
 * and Exponential, spelled exactly so (DISTRIBUTION_TYPES); then only the data of that type
 * is read (spec 2.2), the parameters as numbers with a comma or a dot. Any other word is kept
 * for the validator (check 14).
 *
 * An ExecutionTime is read as a whole number of seconds; an empty one is 0, anything else
 * that is not a whole number of 0 or more is kept as null for the validator (check 27).
 *
 * Space (Plan3, steps 2 and 3), only when the caller asks for it (`space`: the path analysis,
 * which measures transport; the stepper knows no time and asks for none, so a mistake in the
 * space never stops it) and the language maps anything spatial (a Place or Route class, a
 * Location or Speed, a Scale or Floor plan), so also a language without places of its own
 * that refers to the places of a floor plan in another language: the result's `space`
 * (graph.ts). The process model's "Floor plan" (a model attribute, SCENE_MAPPINGS) says where
 * the places are. Empty (case A): this model; its Place elements are places at their drawn
 * position, its Route flows are the routes, with their drawn length. A reference (case B): that model, which
 * the caller loads and passes as `floorPlan`; only its Place elements and Route lines are read,
 * never its process, and a node's place is the one its Location refers to. A length is taken
 * centre to centre through the line's points (source, bendpoints, target), in 3D (Plan3 D4).
 * The Speed belongs to the route (decided with Naomi, 1 Dec 2026): case A the Speed of each
 * process flow, case B the Speed of each line of the floor plan; a process flow with a Speed in
 * case B is listed in processSpeeds for the validator (check 34). Likewise the Capacity belongs
 * to the place: read from the places of the floor plan in case B (in case A no two tasks share a
 * place, so none is read); a process node with a Capacity in case B is listed in
 * processCapacities (check 36). Speed: empty or 0 is 0 (no transport, D2), a number as read,
 * other text null. Capacity: empty is Infinity (no limit), a whole number of 1 or more as read,
 * other text null. Scale: empty is 1, a number as read, other text null. The validator judges
 * all of these.
 *
 * Source: spec 3 (unmapped elements are ignored), spec 6.2 (a draw belongs to the node at
 * which it occurs, whatever the metamodel looks like), spec 7 (nodes, flows, variables and
 * random generators), plan 4, Plan2 A3 (mapping per class).
 */
import { table_rows, type Attribute, type AttributeInstance, type ClassInstance, type RelationclassInstance, type SceneInstance, type SceneType } from "@gds";
import { NAME_ATTRIBUTE_UUID } from "@/constants";
import type { ConditionRow, Distribution, DistributionEntry, GraphPlace, GraphRoute, GraphSpace, SimulationGraph } from "./graph";
import { plays, resolveConcept, sceneMappingFor, type LanguageMapping, type SceneMapping } from "./mappings"; // the mapping of the model's language, the split-or-join rule, the model-wide data
import { parseDecimal } from "./numbers"; // probabilities and parameters may be written with a comma or a dot
import { DATA_CONCEPT_OWNERS, DISTRIBUTION_DATA, DISTRIBUTION_TYPES, NODE_CONCEPTS, type DataConcept, type DistributionType, type ElementConcept, type NodeConcept } from "./vocabulary";

const CONDITION_COLUMNS = ["variable", "operator", "value", "logical operator"]; // the format rule for a TransitionCondition table
const DISTRIBUTION_COLUMNS = ["value", "probability"]; // the format rule for a DiscreteDistribution table
const UNSET_VALUES = ["not defined", "undefined"]; // what older MMAR models hold in an attribute that was never set (NOTES.md, section 4)

/** What the mapping makes of one element of the model. */
interface MappedElement {
  concept: ElementConcept; // its concept, with the role of a split-or-join class already settled
  data: Partial<Record<DataConcept, string>>; // data concept -> uuid of the META attribute that holds it, found by the name the mapping gives
}

/** What the transformer needs to read a model's space. */
export interface SpaceInput {
  sceneMapping: SceneMapping; // where the model's Scale and Floor plan are (sceneMappingFor)
  floorPlan: FloorPlanModel | null; // case B: the model "Floor plan" refers to, loaded by the caller; null in case A or when it could not be loaded
}

/** A separate floor-plan model (case B) as the caller loaded it, with the mappings of its language. */
export interface FloorPlanModel {
  sceneType: SceneType; // its metamodel
  sceneInstance: SceneInstance; // the model
  mapping: LanguageMapping; // which of its classes play Place and Route
  sceneMapping: SceneMapping; // where its Scale is
}

/**
 * Builds the simulation graph of a model.
 *
 * `sceneType` is the model's metamodel: it gives every element's metaclass and its name, the
 * meta attributes the mapping names, and the order of a table's columns, which a cell does
 * not know itself. `mapping` is the mapping of that metamodel (mappingFor in mappings.ts).
 * `space` asks for the model's space (the path analysis): its model-wide mapping and, in case
 * B, the floor-plan model (floorPlanReference tells which). Without it, the graph has no space.
 */
export function transformModel(
  sceneType: SceneType, // the metamodel
  sceneInstance: SceneInstance, // the model
  mapping: LanguageMapping, // which class plays which concept
  space: SpaceInput | null = null, // null: no space is read (the stepper)
): SimulationGraph {
  const graph: SimulationGraph = { nodes: {}, flows: {}, generators: {}, variables: {}, issues: [] }; // filled below
  const issue = (elementId: string | null, message: string) => graph.issues.push({ elementId, message }); // one way to record a problem

  // Lookup tables, built once: element uuid -> element, relation uuid -> relation, meta attribute uuid -> meta attribute.
  const relations = new Map(sceneInstance.relationclasses_instances.map((relation) => [relation.uuid, relation])); // the lines of the model
  const elements = new Map<string, ClassInstance>([
    ...sceneInstance.class_instances.map((instance) => [instance.uuid, instance] as const), // boxes
    ...relations, // and lines: a relation instance is a class instance too
  ]);
  const metaclasses = [...sceneType.classes, ...sceneType.relationclasses]; // boxes and lines of the metamodel alike: the mapping names both
  const metaAttributes = new Map<string, Attribute>(
    metaclasses.flatMap((metaclass) => metaclass.attributes.map((attribute) => [attribute.uuid, attribute] as const)), // a table's columns are on its meta attribute
  );

  // Step 1: the mapping of every metaclass, by uuid, with the data attributes found by name.
  // Example: "Sequence Flow 2.0" maps TransitionCondition to "Transition Condition Table 2.0";
  // its meta attribute of that name has the uuid "m-condition", so a flow's condition is its
  // attribute instance of "m-condition". A name the metamodel lacks is a mistake in the
  // mapping (e.g. a typo, or a class renamed since), reported once, not per element.
  const classMappings = new Map<string, { concept?: LanguageMapping[string]["concept"]; data: Partial<Record<DataConcept, string>>; place: boolean; route: boolean }>(); // metaclass uuid -> its mapping
  for (const [className, classMapping] of Object.entries(mapping)) {
    const metaclass = metaclasses.find((candidate) => candidate.name === className); // the class the mapping means
    if (!metaclass) {
      issue(null, `The simulation mapping names the class "${className}", which the metamodel "${sceneType.name}" does not have.`); // spec 10, check 2
      continue; // no element can be of a class that does not exist
    }
    const data: Partial<Record<DataConcept, string>> = {}; // the data attributes of this class that exist
    for (const [dataConcept, attributeName] of Object.entries(classMapping.data ?? {}) as [DataConcept, string][]) {
      const attribute = metaclass.attributes.find((candidate) => candidate.name === attributeName); // the meta attribute the mapping means
      if (attribute) data[dataConcept] = attribute.uuid; // found: read from every element of the class
      else issue(null, `The simulation mapping names the attribute "${attributeName}" of "${className}" as its ${dataConcept}, but the class has no such attribute.`); // spec 10, check 2
    }
    classMappings.set(metaclass.uuid, { concept: classMapping.concept, data, place: plays(classMapping, "Place"), route: plays(classMapping, "Route") }); // relation instances carry their relation class in uuid_class too; the spatial roles for the space below
  }

  // Step 2: how many sequence flows lead into each element, which settles the role of a
  // split-or-join class. A line's own concept never depends on flows, so it is known here.
  const incomingFlows = new Map<string, number>(); // element uuid -> number of incoming sequence flows
  for (const relation of relations.values()) {
    const target = relation.role_instance_to?.uuid_has_reference_class_instance; // the element the line leads to
    if (target && classMappings.get(relation.uuid_class)?.concept === "SequenceFlow") incomingFlows.set(target, (incomingFlows.get(target) ?? 0) + 1); // count only sequence flows, not e.g. random generators
  }

  // Step 3: the concept and data of every element whose class is mapped. Example: a
  // Parallel Gateway with two incoming sequence flows -> { concept: "AND-Join", data: {} }.
  const mapped = new Map<string, MappedElement>(); // element uuid -> what it plays
  for (const element of elements.values()) {
    const classMapping = classMappings.get(element.uuid_class); // undefined for a class the mapping does not name, e.g. a bendpoint
    if (classMapping?.concept) mapped.set(element.uuid, { concept: resolveConcept(classMapping.concept, incomingFlows.get(element.uuid) ?? 0), data: classMapping.data }); // a class without a concept only plays a spatial role (a room of a floor-plan language): no node, flow, variable or generator
  }
  const conceptOf = (id: string | null) => (id ? mapped.get(id)?.concept : undefined); // the concept of a connected element, if it has one

  // The element's attribute instance holding `dataConcept`. undefined: the mapping names no
  // attribute for it (spec 10, check 3 decides whether that matters). null: the mapping
  // names one, but this element has no instance of it, e.g. it was drawn before the
  // attribute was added to the metamodel; it is then read as empty.
  const dataOf = (elementId: string, dataConcept: DataConcept): AttributeInstance | null | undefined => {
    const metaAttributeId = mapped.get(elementId)?.data[dataConcept]; // which meta attribute holds it
    if (metaAttributeId === undefined) return undefined; // not mapped
    return elements.get(elementId)?.attribute_instance?.find((candidate) => candidate.uuid_attribute === metaAttributeId) ?? null; // the element's own instance of it
  };

  // The name conditions use for a variable: the text of its VariableName attribute, trimmed
  // so " lager" and "lager" are the same name. null when the mapping names no such attribute
  // (spec 10, check 3 reports that). Read from the model, not from graph.variables, so it
  // does not matter whether pass 1 has reached the variable yet.
  const variableNameOf = (variableId: string): string | null => {
    const attribute = dataOf(variableId, "VariableName"); // the attribute holding the name
    return attribute === undefined ? null : (attribute?.value ?? "").trim(); // "" is reported by the validator (spec 10, check 10)
  };

  // The text of a plain (not a table) attribute, trimmed; "" when the mapping names none,
  // the element has none, or it was never set. Example: the DistributionType "Normal".
  const textOf = (elementId: string, dataConcept: DataConcept): string => {
    const text = (dataOf(elementId, dataConcept)?.value ?? "").trim(); // " Normal" and "Normal" are the same
    return UNSET_VALUES.includes(text) ? "" : text; // what older models hold in an attribute never set
  };

  // How long a node takes, in whole seconds (spec 9.1). Examples of the attribute's text:
  //   "30" -> 30     "" -> 0 (not given)     "2.5", "-3", "abc" -> null (check 27 reports it)
  // A concept that takes no time (a gateway, Start, End) has 0, whatever its class holds.
  const executionTimeOf = (nodeId: string, concept: NodeConcept): number | null => {
    if (!(DATA_CONCEPT_OWNERS.ExecutionTime as readonly ElementConcept[]).includes(concept)) return 0; // e.g. a Decision: routing takes no time
    const text = (dataOf(nodeId, "ExecutionTime")?.value ?? "").trim(); // "" when the mapping names no time, or the element has none
    if (text === "" || UNSET_VALUES.includes(text)) return 0; // not given: zero seconds, no error (decided for the path analysis)
    return /^\d+$/.test(text) ? Number(text) : null; // digits only: a whole number of 0 or more
  };

  // Pass 1: one graph entry per mapped element, chosen by its concept alone.
  for (const [id, entry] of mapped) {
    const element = elements.get(id)!; // `mapped` was built from `elements`, so it is there
    const label = nameOf(element); // for messages and the trace
    const relation = relations.get(id); // undefined when the element is a box, not a line
    const ends = relation
      ? [relation.role_instance_from?.uuid_has_reference_class_instance ?? null, relation.role_instance_to?.uuid_has_reference_class_instance ?? null] // a line's two ends, through its roles; null for an end that is no element (e.g. a port)
      : null; // a box has no ends

    // Reads the table attribute the mapping names as `dataConcept` (TransitionCondition or
    // DiscreteDistribution) and returns its content as plain text: one array per row, holding the
    // cell texts in column order. Example, a condition table with two rows:
    //
    //   [ ["lager", "==", "ja",      "-"  ],
    //     ["kunde", "==", "premium", "AND"] ]
    //
    // Returns null when the mapping names no attribute for this data concept (not an error
    // here: the validator decides whether it is needed, spec 10, check 3), and null with an
    // issue when the named attribute is not a table with enough columns.
    const readTable = (dataConcept: DataConcept, columnNames: string[]): string[][] | null => {
      const attribute = dataOf(id, dataConcept); // the element's table, null if it has none yet
      if (attribute === undefined) return null; // the mapping names nothing

      // MMAR stores a table as ONE flat list of cells (attribute.table_attributes), in no fixed
      // order. A cell only knows its row (`table_row`), its column (`uuid_attribute`, the uuid of
      // the column's meta attribute) and its text (`value`). The ORDER of the columns is not in
      // the cells but in the metamodel: the table's meta attribute lists its columns, each with
      // a `sequence` number (1, 2, 3, ...).
      const columns = metaAttributes.get(entry.data[dataConcept]!)?.attribute_type?.has_table_attribute ?? []; // the columns, from the metamodel; `!` because dataOf found the data concept mapped
      if (columns.length < columnNames.length) {
        issue(id, `${dataConcept} of "${label}" must be a table with the columns ${columnNames.join(", ")}, in this order.`); // the format rule
        return null; // unreadable
      }
      if (attribute === null) return []; // no instance of the table yet: read as an empty table

      // table_rows (a helper of the shared data structure, Instance_tables.ts) sorts the
      // columns by `sequence` and puts every cell at its place, which turns the flat list into
      // a grid: one array per row, holding the CELL OBJECTS in column order, and `undefined`
      // where a row has no cell for a column. Rows come out in order 0, 1, 2, ...
      const grid = table_rows(attribute, columns);

      // From cell objects to plain text, row by row: slice keeps only the columns the format
      // rule knows (4 for a condition, 2 for a distribution); a metamodel may add further
      // columns, they are ignored. cellText turns each remaining cell into its text.
      return grid.map((row) => row.slice(0, columnNames.length).map((cell) => cellText(cell, dataConcept)));
    };

    // The text of one table cell. Example, a condition row whose variable cell points at the
    // variable "v-1", which was called "Lager" when it was picked and is now called "lager":
    //   cell { value: "Lager", role_instance_from: { uuid_has_reference_class_instance: "v-1" } }  ->  "lager"
    const cellText = (cell: AttributeInstance | undefined, dataConcept: DataConcept): string => {
      const text = (cell?.value ?? "").trim(); // the cell's text, "" where the row has no cell; trimmed so " lager" and "lager" are the same name
      const target = cell?.role_instance_from?.uuid_has_reference_class_instance; // set only when the cell is a reference to an element
      if (!target) return text; // every cell that is no reference (operator, value, probability, ...), or a reference that was cleared (MMAR then empties the text too)
      if (!elements.has(target)) {
        issue(id, `A row of the ${dataConcept} of "${label}" refers to "${text}", which belongs to another model.`); // the reference dialog offers the variables of every loaded model
        return text; // kept, so the message and the row show what was picked
      }
      return variableNameOf(target) ?? text; // its current name; without a mapped VariableName the text (spec 10, check 3 reports the variable)
    };

    if (isNodeConcept(entry.concept)) {
      if (relation) {
        issue(id, `"${label}" is a line, so it cannot be executed as ${entry.concept}.`); // spec 10, check 2: nodes are what flows connect
        continue; // a line as a node could never be reached by a flow
      }
      graph.nodes[id] = { id, label, concept: entry.concept, executionTime: executionTimeOf(id, entry.concept), incoming: [], outgoing: [] }; // flows are wired in pass 2
    } else if (entry.concept === "SequenceFlow") {
      if (!ends) issue(id, `"${label}" is mapped to SequenceFlow but is not a line, so it has no source and target.`); // spec 10, check 2
      const rows = readTable("TransitionCondition", CONDITION_COLUMNS); // null: no condition attribute mapped, or unreadable
      graph.flows[id] = {
        id, // the flow's uuid
        label, // its name
        source: ends?.[0] ?? null, // the element it comes from
        target: ends?.[1] ?? null, // the element it leads to
        condition: rows ? conditionRows(rows) : null, // [] when the table holds no filled row: no condition
      };
    } else if (entry.concept === "RandomGenerator") {
      // Which end is the node and which the variable follows from their concepts, not from the
      // direction of the line (decided in Phase 4), so either direction works.
      const variable = ends?.find((end) => conceptOf(end) === "Variable") ?? null; // the end mapped to Variable
      const node = ends?.find((end) => isNodeConcept(conceptOf(end))) ?? null; // the end mapped to a node concept
      if (!ends) {
        issue(id, `"${label}" is mapped to RandomGenerator but is not a line between a node and a variable. Random generators drawn as elements of their own are not read yet.`); // spec 10, check 2
      } else if (!variable || !node) {
        issue(id, `"${label}" must connect an element mapped to a node concept with an element mapped to Variable.`); // spec 10, check 2
      }
      const written = textOf(id, "DistributionType"); // e.g. "Normal"; "" when no type is chosen
      const type = (DISTRIBUTION_TYPES as readonly string[]).includes(written) ? (written as DistributionType) : null; // null: no type the simulation knows (check 14)
      const needed: DataConcept[] = ["DistributionType", ...(type ? DISTRIBUTION_DATA[type] : [])]; // the type, and the data that type reads (spec 2.2)
      graph.generators[id] = {
        id, // the generator's uuid
        label, // its name
        node, // where the value is drawn
        variable, // where it is written to
        distribution: readDistribution(written, (dataConcept) => parseDecimal(textOf(id, dataConcept)), () => readTable("DiscreteDistribution", DISTRIBUTION_COLUMNS)), // only the data of its own type is read
        unmapped: needed.filter((dataConcept) => dataOf(id, dataConcept) === undefined), // check 3 reports these
      };
    } else if (entry.concept === "Variable") {
      graph.variables[id] = { id, label, name: variableNameOf(id) }; // the same name a reference cell reads, so both always agree
    }
  }

  // Pass 2: tell every node which flows lead into and out of it. A flow end that is not a
  // node (unmapped, or not a node concept) is left for the validator (spec 10, check 1).
  for (const flow of Object.values(graph.flows)) {
    if (flow.source && graph.nodes[flow.source]) graph.nodes[flow.source].outgoing.push(flow.id); // a token can leave the source on this flow
    if (flow.target && graph.nodes[flow.target]) graph.nodes[flow.target].incoming.push(flow.id); // and arrive at the target on it
  }

  // Pass 3, space (see the top of the file): only when asked for and the language maps anything spatial.
  const sceneMapping = space?.sceneMapping ?? {}; // where Scale and Floor plan are
  const floorPlan = space?.floorPlan ?? null; // case B: the floor-plan model
  const spatial = Object.values(mapping).some((classMapping) => plays(classMapping, "Place") || plays(classMapping, "Route") || classMapping.data?.Location || classMapping.data?.Speed) || Object.keys(sceneMapping).length > 0; // e.g. BPMN 2.0: tasks are places; a language may also only refer to another language's places
  if (space && spatial) {
    for (const [concept, attributeName] of Object.entries(sceneMapping) as [string, string][]) {
      if (!sceneType.attributes?.some((attribute) => attribute.name === attributeName)) issue(null, `The simulation mapping names the model attribute "${attributeName}" as its ${concept}, but the metamodel "${sceneType.name}" has no such attribute.`); // spec 10, check 2, as for a class attribute
    }
    const floorPlanId = floorPlanReference(sceneType, sceneInstance, sceneMapping); // case B when set
    const result: GraphSpace = { floorPlan: floorPlanId, scale: 1, places: {}, routes: {}, placeOf: {}, locationOf: {}, processSpeeds: [], processCapacities: [] }; // filled below
    for (const nodeId of Object.keys(graph.nodes)) {
      const target = dataOf(nodeId, "Location")?.role_instance_from?.uuid_has_reference_class_instance; // the element the Location refers to, in whichever model
      if (target) result.locationOf[nodeId] = target; // also in case A, so the validator can say it is not used there
    }

    if (floorPlanId === null) {
      // Case A: this model is its own floor plan.
      result.scale = scaleOf(sceneType, sceneInstance, sceneMapping); // its own Scale
      for (const nodeId of Object.keys(graph.nodes)) {
        const element = elements.get(nodeId)!; // every node comes from an element of this model
        if (!classMappings.get(element.uuid_class)?.place) continue; // e.g. a gateway: no place, it only passes tokens on
        result.places[nodeId] = { id: nodeId, label: graph.nodes[nodeId].label, position: positionOf(element), capacity: Infinity }; // where it is drawn; it shares its place with no other task, so a Capacity would not matter
        result.placeOf[nodeId] = nodeId; // it is its own place
      }
      for (const flow of Object.values(graph.flows)) {
        if (!classMappings.get(elements.get(flow.id)!.uuid_class)?.route) continue; // `!`: a flow comes from a line of this model; a class that plays no Route is no way
        result.routes[flow.id] = { id: flow.id, label: flow.label, from: flow.source, to: flow.target, length: lineLength(relations.get(flow.id)!, elements), speed: speedOf(textOf(flow.id, "Speed")) } satisfies GraphRoute; // the token walks along it, by its own uuid, at its own Speed
      }
    } else if (floorPlan === null || floorPlan.sceneInstance.uuid !== floorPlanId) {
      issue(null, `The floor plan of this model could not be read: the model it refers to could not be loaded, or its language has no simulation mapping.`); // spec 10, check 2: without it no place is known
    } else {
      // Case B: the places and routes of the floor-plan model; nothing else of it is read.
      for (const flowId of Object.keys(graph.flows)) {
        if (speedOf(textOf(flowId, "Speed")) !== 0) result.processSpeeds.push(flowId); // a Speed here does nothing: the floor plan's routes carry it (check 34)
      }
      for (const nodeId of Object.keys(graph.nodes)) {
        if (textOf(nodeId, "Capacity") !== "") result.processCapacities.push(nodeId); // likewise a Capacity: the floor plan's places carry it (check 36)
      }
      const ownLanguage = floorPlan.sceneType.name === sceneType.name; // e.g. a second BPMN model: its mapping was checked above already
      const planRoles = rolesOf(floorPlan.sceneType, floorPlan.mapping, ownLanguage ? () => undefined : (message) => issue(null, message)); // its metaclass uuid -> its spatial roles; a mistake in another language's mapping is reported (check 2), not silently read as empty
      const planElements = new Map<string, ClassInstance>([...floorPlan.sceneInstance.class_instances.map((instance) => [instance.uuid, instance] as const), ...floorPlan.sceneInstance.relationclasses_instances.map((relation) => [relation.uuid, relation] as const)]); // boxes, bendpoints and lines of the floor plan
      result.scale = scaleOf(floorPlan.sceneType, floorPlan.sceneInstance, floorPlan.sceneMapping); // its positions are the ones measured (D3)
      for (const element of floorPlan.sceneInstance.class_instances) {
        if (planRoles.get(element.uuid_class)?.place) result.places[element.uuid] = { id: element.uuid, label: nameOf(element), position: positionOf(element), capacity: capacityOf(attributeText(element, planRoles.get(element.uuid_class)?.capacity)) } satisfies GraphPlace; // a place of the floor plan, with how many steps it takes at once
      }
      for (const relation of floorPlan.sceneInstance.relationclasses_instances) {
        if (!planRoles.get(relation.uuid_class)?.route) continue; // e.g. a random generator: no way to walk
        result.routes[relation.uuid] = {
          id: relation.uuid, // the line
          label: nameOf(relation), // its name
          from: relation.role_instance_from?.uuid_has_reference_class_instance ?? null, // one end
          to: relation.role_instance_to?.uuid_has_reference_class_instance ?? null, // the other
          length: lineLength(relation, planElements), // through its bendpoints
          speed: speedOf(attributeText(relation, planRoles.get(relation.uuid_class)?.speed)), // how fast one moves along it
        } satisfies GraphRoute;
      }
      for (const [nodeId, target] of Object.entries(result.locationOf)) {
        if (result.places[target]) result.placeOf[nodeId] = target; // a Location that names no place of the floor plan gives no place; the validator reports it
      }
    }
    graph.space = result; // the process part of the graph stays as it was
  }

  return graph; // plain data from here on
}

/**
 * The uuid of the model the "Floor plan" of `sceneInstance` refers to, or null when it is
 * empty, not mapped or not a reference to a model (case A). The session calls it to know which
 * model to load before transformModel.
 */
export function floorPlanReference(sceneType: SceneType, sceneInstance: SceneInstance, sceneMapping: SceneMapping = sceneMappingFor(sceneType.name)): string | null {
  if (!sceneMapping.FloorPlan) return null; // the language has no floor-plan attribute
  return sceneAttribute(sceneType, sceneInstance, sceneMapping.FloorPlan)?.role_instance_from?.uuid_has_reference_scene_instance ?? null; // a reference to a whole model is stored in its role instance
}

/** The model's own instance of its attribute `attributeName`; undefined when the metamodel has no such attribute, null when the model has no instance of it. */
function sceneAttribute(sceneType: SceneType, sceneInstance: SceneInstance, attributeName: string): AttributeInstance | null | undefined {
  const meta = sceneType.attributes?.find((attribute) => attribute.name === attributeName); // the meta attribute, by name as the mapping gives it
  if (!meta) return undefined; // reported by transformModel for the process model
  return sceneInstance.attribute_instances?.find((instance) => instance.uuid_attribute === meta.uuid) ?? null; // the client adds missing model attributes when a model is opened
}

/** Metres per scene unit of a model: 1 when not given (as in AR), the number as read, null when it is no number (the validator reports it). */
function scaleOf(sceneType: SceneType, sceneInstance: SceneInstance, sceneMapping: SceneMapping): number | null {
  if (!sceneMapping.Scale) return 1; // the language has no Scale
  const text = (sceneAttribute(sceneType, sceneInstance, sceneMapping.Scale)?.value ?? "").trim(); // e.g. "0,5"
  return text === "" || UNSET_VALUES.includes(text) ? 1 : parseDecimal(text); // not given: one unit is one metre
}

/**
 * The spatial roles of each metaclass of `sceneType`, by uuid, as `mapping` gives them by name,
 * with the uuids of its Speed attribute (for a Route) and its Capacity attribute (for a Place);
 * classes without a role are absent. `report` hears of a class with a role, or one of these
 * attributes, that the metamodel lacks. Example, a floor-plan language mapping
 *   "Room": { roles: ["Place"], data: { Capacity: "Capacity" } }
 * gives { place: true, route: false, capacity: <uuid of its attribute "Capacity"> } for the class Room.
 * Used only in case B, for the floor-plan model; in case A the roles come from the process's
 * own mapping (step 1), whose mistakes step 1 already reports.
 */
function rolesOf(sceneType: SceneType, mapping: LanguageMapping, report: (message: string) => void): Map<string, { place: boolean; route: boolean; speed?: string; capacity?: string }> {
  const roles = new Map<string, { place: boolean; route: boolean; speed?: string; capacity?: string }>(); // metaclass uuid -> its roles
  const metaclasses = [...sceneType.classes, ...sceneType.relationclasses]; // boxes and lines
  for (const [className, classMapping] of Object.entries(mapping)) {
    const place = plays(classMapping, "Place"); // e.g. a BPMN task, a room
    const route = plays(classMapping, "Route"); // e.g. a BPMN sequence flow, a corridor
    if (!place && !route) continue; // plays no spatial role: not read from a floor plan
    const metaclass = metaclasses.find((candidate) => candidate.name === className); // the class the mapping means
    if (!metaclass) {
      report(`The simulation mapping names the class "${className}", which the metamodel "${sceneType.name}" of the floor plan does not have.`); // spec 10, check 2
      continue;
    }
    const uuidOf = (dataConcept: "Speed" | "Capacity") => {
      const attributeName = classMapping.data?.[dataConcept]; // e.g. "Capacity"
      if (attributeName === undefined) return undefined; // not mapped: every element of the class is read as empty
      const uuid = metaclass.attributes.find((attribute) => attribute.name === attributeName)?.uuid;
      if (!uuid) report(`The simulation mapping names the attribute "${attributeName}" of "${className}" as its ${dataConcept}, but the class of the floor plan's metamodel "${sceneType.name}" has no such attribute.`); // spec 10, check 2
      return uuid;
    };
    roles.set(metaclass.uuid, { place, route, speed: uuidOf("Speed"), capacity: uuidOf("Capacity") }); // e.g. the uuids of "Speed (m/s) 2.0" and "Capacity 2.0"
  }
  return roles;
}

/** A Speed as written: empty is 0 (no transport, Plan3 D2), a number as read with a comma or a dot, other text null (check 29). Example: "1,5" -> 1.5. */
function speedOf(text: string): number | null {
  return text === "" ? 0 : parseDecimal(text);
}

/** A Capacity as written: empty is Infinity (no limit), a whole number of 1 or more as read, other text null (check 35). Example: "1" -> 1, "" -> Infinity, "0" -> null. */
function capacityOf(text: string): number | null {
  if (text === "") return Infinity; // not given: any number of steps at once
  return /^\d+$/.test(text) && Number(text) >= 1 ? Number(text) : null; // digits only, and at least one step
}

/** The trimmed text of `element`'s instance of the meta attribute `metaAttributeId`; "" when there is none or it was never set. */
function attributeText(element: ClassInstance, metaAttributeId: string | undefined): string {
  const text = (element.attribute_instance?.find((attribute) => attribute.uuid_attribute === metaAttributeId)?.value ?? "").trim(); // no instance: drawn before the attribute existed
  return UNSET_VALUES.includes(text) ? "" : text; // as textOf does for the process model
}

/** An element's drawn position, in scene units; 0 where MMAR stores no coordinate. */
function positionOf(element: ClassInstance): { x: number; y: number; z: number } {
  const point = element.coordinates_2d; // x, y and z, despite its name
  return { x: point?.x ?? 0, y: point?.y ?? 0, z: point?.z ?? 0 };
}

/**
 * The drawn length of a line in scene units: centre to centre through its points in order
 * (source, bendpoints, target), each piece a straight segment in 3D (Plan3 D4). The positions
 * are the current ones of the elements the points name, since the points' own coordinates can
 * be stale. A point that names no element (only in damaged data) is skipped; a line with fewer
 * than two readable points has length 0. Not checked by the validator: decided with Naomi, as
 * it does not occur when modelling.
 * Example: (0,0,0) → bendpoint (3,0,0) → (3,4,0): 3 + 4 = 7.
 */
function lineLength(relation: RelationclassInstance, elements: Map<string, ClassInstance>): number {
  const points = ((relation.line_points ?? []) as { UUID?: string }[]).map((point) => elements.get(point.UUID ?? "")).filter((element): element is ClassInstance => !!element); // the elements in the order the line passes them
  let length = 0; // summed segment by segment; 0 for fewer than two points
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [positionOf(points[i - 1]), positionOf(points[i])]; // two neighbouring points
    length += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z); // one straight piece
  }
  return length;
}

/**
 * Turns the plain-text rows of a condition table (from readTable) into ConditionRow objects,
 * i.e. gives the four positions their names. Example:
 *
 *   in:  [ ["",      "==", "",        "-"  ],     <- the empty row every new table starts with
 *          ["lager", "==", "ja",      "-"  ],
 *          ["kunde", "==", "premium", "AND"] ]
 *
 *   out: [ { variableName: "lager", operator: "==", value: "ja",      logicalOperator: null  },
 *          { variableName: "kunde", operator: "==", value: "premium", logicalOperator: "AND" } ]
 *
 * The brackets in `([variableName, , value]) => ...` unpack a row by position: the first
 * text is called variableName, the second is skipped (the empty slot between the commas),
 * the third is called value. Position = column of the format rule.
 */
function conditionRows(rows: string[][]): ConditionRow[] {
  return rows
    // Step 1: drop rows whose variable AND value are both empty, such as the default row
    // above (decided in Phase 4). A half-filled row stays, so the validator can report it.
    .filter(([variableName, , value]) => variableName !== "" || value !== "")
    // Step 2: name the four positions. `index` counts the rows that are left after step 1,
    // so the first real row gets index 0, even if an empty row stood before it.
    .map(([variableName, operator, value, logicalOperator], index) => ({
      variableName, // column 1: the variable's name, as typed
      operator, // column 2: ==, !=, <, <=, > or >=, as typed; the validator checks it
      value, // column 3: what the variable is compared with, as typed
      logicalOperator: index === 0 ? null : logicalOperator, // column 4: AND / OR to the previous row; the first row has no previous row (plan 1)
    }));
}

/**
 * Turns the plain-text rows of a distribution table (from readTable) into DistributionEntry
 * objects, the same way conditionRows does for conditions. Example:
 *
 *   in:  [ ["ja",   "0,8"],
 *          ["nein", "0.2"],
 *          ["",     ""   ] ]     <- the empty row every new table starts with
 *
 *   out: [ { value: "ja",   probability: 0.8 },
 *          { value: "nein", probability: 0.2 } ]
 */
function distributionEntries(rows: string[][]): DistributionEntry[] {
  return rows
    // Step 1: drop rows whose value AND probability are both empty, like the default row.
    .filter(([value, probability]) => value !== "" || probability !== "")
    // Step 2: name the two positions; the probability becomes a number, with a comma or a
    // dot as decimal separator (null when it is not a number, which the validator reports).
    .map(([value, probability]) => ({ value, probability: parseDecimal(probability) }));
}

/**
 * The distribution of a generator, from the text of its DistributionType. Only the data of
 * that type is read (spec 2.2): `number` reads a parameter, `table` the DiscreteDistribution.
 * Examples:
 *   "Normal", Mean "100", Standard Deviation "15"   -> { type: "Normal", mean: 100, standardDeviation: 15 }
 *   "Uniform", Minimum "", Maximum "abc"           -> { type: "Uniform", minimum: null, maximum: null }   (check 12)
 *   ""                                             -> { type: "Unsupported", written: "" }                (check 14)
 */
function readDistribution(written: string, number: (dataConcept: DataConcept) => number | null, table: () => string[][] | null): Distribution {
  switch (written) {
    case "Discrete": return { type: "Discrete", entries: distributionEntries(table() ?? []) }; // a table not mapped is check 3, an unreadable one an issue: both read as no rows
    case "Normal": return { type: "Normal", mean: number("Mean"), standardDeviation: number("StandardDeviation") }; // spec 2.2: Normal reads Mean and StandardDeviation
    case "Uniform": return { type: "Uniform", minimum: number("Minimum"), maximum: number("Maximum") }; // Uniform reads Minimum and Maximum
    case "Exponential": return { type: "Exponential", mean: number("Mean") }; // Exponential reads Mean
    default: return { type: "Unsupported", written }; // kept as written, so check 14 can name it
  }
}

/** True for the node concepts (spec 7); the list in vocabulary.ts is the only authority. */
function isNodeConcept(concept: ElementConcept | undefined): concept is NodeConcept {
  return (NODE_CONCEPTS as readonly (ElementConcept | undefined)[]).includes(concept); // widened so undefined can be looked up
}

/** An element's name: its standard Name attribute, as in the model tree. */
function nameOf(element: ClassInstance): string {
  return element.attribute_instance?.find((attribute) => attribute.uuid_attribute === NAME_ATTRIBUTE_UUID)?.value || "(unnamed)"; // never blank in a message
}
