/**
 * Tests for transformer.ts. The main test is test model A of the OCPN Build Guide (draw
 * and decision); the others pin one rule each.
 *
 * Models and metamodels are plain objects in the shape of the gds classes, which is all
 * the transformer reads. The mapping is a small one of its own, with invented class names
 * ("Task", "XOR", ...), not the BPMN 2.0 mapping: it shows that the transformer knows no
 * modelling language. Every id is invented for the test (plan 3: no real uuids in code);
 * NAME_ATTRIBUTE_UUID is the client's own constant for the standard Name attribute.
 */
import { describe, expect, it } from "vitest";
import type { SceneInstance, SceneType } from "@gds";
import { NAME_ATTRIBUTE_UUID } from "@/constants";
import { transformModel } from "./transformer";
import type { LanguageMapping } from "./mappings";

// ---------------------------------------------------------------------------------
// A small metamodel: boxes, flows with a condition table, draws with a distribution table
// ---------------------------------------------------------------------------------

const column = (uuid: string, sequence: number) => ({ attribute: { uuid, name: uuid }, sequence }); // a table column as the metamodel defines it
const nameAttribute = { uuid: NAME_ATTRIBUTE_UUID, name: "Name", attribute_type: { has_table_attribute: [] } }; // the standard Name attribute, no table
const timeAttribute = { uuid: "m-time", name: "Time", attribute_type: { has_table_attribute: [] } }; // a task's execution time in seconds
const plainAttribute = (uuid: string, name: string) => ({ uuid, name, attribute_type: { has_table_attribute: [] } }); // an attribute that is no table
const DRAW_ATTRIBUTES = [["m-type", "Type"], ["m-mean", "Mean"], ["m-sd", "SD"], ["m-min", "Min"], ["m-max", "Max"]].map(([uuid, name]) => plainAttribute(uuid, name)); // a draw's distribution type and parameters
const CONDITION = ["c-variable", "c-operator", "c-value", "c-logical"]; // the condition columns, in the order of the format rule
const DISTRIBUTION = ["d-value", "d-probability"]; // the distribution columns, in the order of the format rule

const BOX_CLASSES = ["Start", "Task", "XOR", "AND", "End", "Var", "Note", "Kink"]; // one metaclass per kind of box; "Note" and "Kink" are not mapped
const sceneType = {
  name: "Test language", // named in messages about the mapping
  classes: BOX_CLASSES.map((name) => ({ uuid: `m-${name}`, name, attributes: name === "Task" ? [nameAttribute, timeAttribute] : [nameAttribute] })), // e.g. { uuid: "m-Task", name: "Task" }; only a Task has a time
  relationclasses: [
    {
      uuid: "m-flow", // the line mapped to SequenceFlow
      name: "Flow",
      attributes: [nameAttribute, { uuid: "m-condition", name: "Condition", attribute_type: { has_table_attribute: CONDITION.map((id, i) => column(id, i + 1)) } }],
    },
    {
      uuid: "m-draw", // the line mapped to RandomGenerator
      name: "Draw",
      attributes: [nameAttribute, { uuid: "m-distribution", name: "Distribution", attribute_type: { has_table_attribute: DISTRIBUTION.map((id, i) => column(id, i + 1)) } }, ...DRAW_ATTRIBUTES],
    },
  ],
} as unknown as SceneType; // only the fields the transformer reads

/** The mapping of the test language, by class name, as mappings.ts writes one. */
const MAPPING: LanguageMapping = {
  Start: { concept: "Start" },
  Task: { concept: "Activity", data: { ExecutionTime: "Time" } },
  XOR: { concept: "Decision" },
  AND: { concept: { split: "AND-Split", join: "AND-Join" } }, // the role follows from the incoming flows
  End: { concept: "End" },
  Var: { concept: "Variable", data: { VariableName: "Name" } },
  Flow: { concept: "SequenceFlow", data: { TransitionCondition: "Condition" } },
  Draw: { concept: "RandomGenerator", data: { DistributionType: "Type", DiscreteDistribution: "Distribution", Mean: "Mean", StandardDeviation: "SD", Minimum: "Min", Maximum: "Max" } },
};

// ---------------------------------------------------------------------------------
// Builders for model elements
// ---------------------------------------------------------------------------------

const name = (id: string, value: string) => ({ uuid: `${id}-name`, uuid_attribute: NAME_ATTRIBUTE_UUID, value, table_attributes: [] }); // an element's Name attribute instance
const plain = (id: string, uuidAttribute: string, value: string) => ({ uuid: `${id}-${uuidAttribute}`, uuid_attribute: uuidAttribute, value, table_attributes: [] }); // an instance of an attribute that is no table

/** A table attribute instance holding `rows`. Its cells are stored in reverse, so the test proves the column order comes from the metamodel. */
const table = (uuid: string, uuidAttribute: string, columns: string[], rows: string[][]) => ({
  uuid, // the table's own uuid
  uuid_attribute: uuidAttribute, // its meta attribute, which lists the columns and which the mapping names
  value: "", // a table has no value of its own
  table_attributes: rows
    .flatMap((row, r) => row.map((value, c) => ({ uuid: `${uuid}-${r}-${c}`, uuid_attribute: columns[c], table_row: r, table_attribute_reference: uuid, value }))) // one cell per position
    .reverse(), // stored out of order on purpose
});

/** A box of metaclass `className` ("Task", "XOR", ...), with the text of its time attribute if `time` is given. */
const box = (id: string, className: string, label: string, time?: string) => ({
  uuid: id, // the element's uuid
  uuid_class: `m-${className}`, // its metaclass, which the mapping names
  attribute_instance: [name(id, label), ...(time === undefined ? [] : [{ uuid: `${id}-time`, uuid_attribute: "m-time", value: time, table_attributes: [] }])], // its Name, and its time if it has one
});

/** A line from `from` to `to`, with its tables. */
const line = (id: string, metaclass: string, from: string, to: string, tables: object[] = []) => ({
  uuid: id, // the line's uuid
  uuid_class: metaclass, // a relation instance carries its metaclass here too
  uuid_relationclass: metaclass, // and here
  attribute_instance: [name(id, "Name"), ...tables], // the default name MMAR gives new elements
  role_instance_from: { uuid_has_reference_class_instance: from }, // source end
  role_instance_to: { uuid_has_reference_class_instance: to }, // target end
});

const EMPTY_ROW = ["", "==", "", "-"]; // the row MMAR puts into every new condition table
const condition = (id: string, ...rows: string[][]) => table(`${id}-cond`, "m-condition", CONDITION, rows); // a flow's condition table
const flow = (id: string, from: string, to: string, ...rows: string[][]) => line(id, "m-flow", from, to, [condition(id, ...rows)]); // a flow with its condition table

/** Turns the variable cell of `row` in the condition table of `flowLine` into a reference to `variableId`, as the reference dialog does. */
const refer = (flowLine: ReturnType<typeof flow>, row: number, variableId: string) => {
  const cell = (flowLine.attribute_instance[1] as ReturnType<typeof table>).table_attributes.find((c) => c.table_row === row && c.uuid_attribute === "c-variable"); // the condition table follows the Name attribute
  Object.assign(cell!, { role_instance_from: { uuid_has_reference_class_instance: variableId } }); // the role instance that records the reference; the cell keeps its text
};

const scene = (classInstances: object[], relations: object[]) =>
  ({ uuid: "scene-1", class_instances: classInstances, relationclasses_instances: relations }) as unknown as SceneInstance; // only the fields the transformer reads

// ---------------------------------------------------------------------------------
// Test model A: draw and decision
// ---------------------------------------------------------------------------------

describe("transformModel: test model A (draw and decision)", () => {
  // Start → Check stock → lager? → End ja | End nein, with lager drawn at Check stock.
  const model = scene(
    [
      box("start", "Start", "Start"),
      box("check", "Task", "Check stock"),
      box("dec", "XOR", "lager?"),
      box("endja", "End", "End ja"),
      box("endnein", "End", "End nein"),
      box("lager", "Var", "lager"),
      box("kink", "Kink", ""), // a bendpoint: its class is not mapped, so it is skipped
    ],
    [
      flow("f1", "start", "check", EMPTY_ROW), // unconditional: only the default row
      flow("f2", "check", "dec", EMPTY_ROW), // unconditional
      flow("f3", "dec", "endja", ["lager", "==", "ja", "-"]), // lager = ja
      flow("f4", "dec", "endnein", ["lager", "==", "nein", "-"]), // lager = nein
      line("g", "m-draw", "check", "lager", [plain("g", "m-type", "Discrete"), table("g-dist", "m-distribution", DISTRIBUTION, [["ja", "0,8"], ["nein", "0.2"], ["", ""]])]), // 80/20, with a comma and a dot
    ],
  );

  it("builds the expected graph", () => {
    expect(transformModel(sceneType, model, MAPPING)).toEqual({
      nodes: {
        start: { id: "start", label: "Start", concept: "Start", executionTime: 0, incoming: [], outgoing: ["f1"] },
        check: { id: "check", label: "Check stock", concept: "Activity", executionTime: 0, incoming: ["f1"], outgoing: ["f2"] },
        dec: { id: "dec", label: "lager?", concept: "Decision", executionTime: 0, incoming: ["f2"], outgoing: ["f3", "f4"] },
        endja: { id: "endja", label: "End ja", concept: "End", executionTime: 0, incoming: ["f3"], outgoing: [] },
        endnein: { id: "endnein", label: "End nein", concept: "End", executionTime: 0, incoming: ["f4"], outgoing: [] },
      },
      flows: {
        f1: { id: "f1", label: "Name", source: "start", target: "check", condition: [] }, // the default row is skipped
        f2: { id: "f2", label: "Name", source: "check", target: "dec", condition: [] },
        f3: { id: "f3", label: "Name", source: "dec", target: "endja", condition: [{ variableName: "lager", operator: "==", value: "ja", logicalOperator: null }] },
        f4: { id: "f4", label: "Name", source: "dec", target: "endnein", condition: [{ variableName: "lager", operator: "==", value: "nein", logicalOperator: null }] },
      },
      generators: {
        g: {
          id: "g", // the draw
          label: "Name", // its default name
          node: "check", // drawn at Check stock
          variable: "lager", // into lager
          distribution: { type: "Discrete", entries: [{ value: "ja", probability: 0.8 }, { value: "nein", probability: 0.2 }] }, // "0,8" read like "0.2"; the empty row skipped
          unmapped: [], // the test language maps every data a draw needs
        },
      },
      variables: { lager: { id: "lager", label: "lager", name: "lager" } },
      issues: [], // everything could be translated
    });
  });
});

// ---------------------------------------------------------------------------------
// One rule per test
// ---------------------------------------------------------------------------------

describe("transformModel: concepts from the classes", () => {
  it("skips elements of a class the mapping does not name", () => {
    const graph = transformModel(sceneType, scene([box("a", "Task", "A"), box("note", "Note", "Note")], [flow("f", "a", "note")]), MAPPING); // "Note" is not mapped
    expect(Object.keys(graph.nodes)).toEqual(["a"]); // spec 3: unmapped elements are ignored
    expect(graph.flows.f.target).toBe("note"); // the flow still names its end; the validator reports it (spec 10, check 1)
  });

  it("makes a split-or-join element a join where several sequence flows lead into it, a split otherwise", () => {
    const model = scene(
      [box("s", "Task", "S"), box("split", "AND", "Split"), box("a", "Task", "A"), box("b", "Task", "B"), box("join", "AND", "Join"), box("v", "Var", "v")],
      [
        flow("f0", "s", "split"), // one flow in: diverging
        flow("fa", "split", "a"),
        flow("fb", "split", "b"),
        flow("fa2", "a", "join"), // two flows in: converging
        flow("fb2", "b", "join"),
        line("g", "m-draw", "v", "split"), // a draw drawn towards the split is no sequence flow, so it does not count
      ],
    );
    const graph = transformModel(sceneType, model, MAPPING);
    expect(graph.nodes.split.concept).toBe("AND-Split");
    expect(graph.nodes.join.concept).toBe("AND-Join");
  });

  it("reports a class or an attribute the mapping names but the metamodel lacks, once and on no element", () => {
    const mapping: LanguageMapping = { ...MAPPING, Gateway: { concept: "Decision" }, Flow: { concept: "SequenceFlow", data: { TransitionCondition: "Guard" } } }; // a class and an attribute that do not exist
    const graph = transformModel(sceneType, scene([], [flow("f1", "a", "b"), flow("f2", "a", "b")]), mapping); // two flows, still one message
    expect(graph.issues).toEqual([
      { elementId: null, message: 'The simulation mapping names the attribute "Guard" of "Flow" as its TransitionCondition, but the class has no such attribute.' },
      { elementId: null, message: 'The simulation mapping names the class "Gateway", which the metamodel "Test language" does not have.' },
    ]);
    expect(graph.flows.f1.condition).toBeNull(); // read as not mapped; the validator adds check 3 where it matters
  });
});

describe("transformModel: data", () => {
  it("reads a task's execution time in whole seconds: empty is 0, anything else unreadable is null", () => {
    const model = scene([box("a", "Task", "A", "30"), box("b", "Task", "B", ""), box("c", "Task", "C"), box("d", "Task", "D", "2.5"), box("e", "Task", "E", "-3")], []);
    const times = Object.fromEntries(Object.values(transformModel(sceneType, model, MAPPING).nodes).map((node) => [node.id, node.executionTime]));
    expect(times).toEqual({ a: 30, b: 0, c: 0, d: null, e: null }); // c has no instance of the attribute; d and e are reported by check 27
  });

  it("gives a concept that takes no time 0, whatever its class holds", () => {
    const mapping: LanguageMapping = { ...MAPPING, Task: { concept: "Decision", data: { ExecutionTime: "Time" } } }; // a time named on a routing concept by mistake
    const graph = transformModel(sceneType, scene([box("t", "Task", "T", "30")], []), mapping);
    expect(graph.nodes.t.executionTime).toBe(0); // routing takes no time (spec 2.2)
  });

  it("gives a flow the condition null when the mapping names no condition attribute", () => {
    const mapping: LanguageMapping = { ...MAPPING, Flow: { concept: "SequenceFlow" } }; // no TransitionCondition named
    const graph = transformModel(sceneType, scene([box("a", "Task", "A"), box("b", "Task", "B")], [flow("f", "a", "b", ["x", "==", "1", "-"])]), mapping);
    expect(graph.flows.f.condition).toBeNull(); // null, not []: the validator can tell "not mapped" from "no condition"
  });

  it("reads a missing instance of the condition table as an empty table", () => {
    const graph = transformModel(sceneType, scene([], [line("f", "m-flow", "a", "b")]), MAPPING); // a flow drawn before the table was added to the metamodel
    expect(graph.flows.f.condition).toEqual([]); // no condition: always taken
  });

  it("keeps a half-filled row, and the logical operators after the first row", () => {
    const rows = [["lager", "==", "ja", "-"], ["kunde", "==", "", "AND"]]; // the second row lacks its value
    const graph = transformModel(sceneType, scene([], [flow("f", "a", "b", ...rows)]), MAPPING);
    expect(graph.flows.f.condition).toEqual([
      { variableName: "lager", operator: "==", value: "ja", logicalOperator: null }, // the first row's "-" means nothing
      { variableName: "kunde", operator: "==", value: "", logicalOperator: "AND" }, // kept, so the validator can report it (spec 10, check 17)
    ]);
  });

  it("reports a condition attribute that is not a table of the format rule", () => {
    const mapping: LanguageMapping = { ...MAPPING, Flow: { concept: "SequenceFlow", data: { TransitionCondition: "Name" } } }; // the Name attribute named by mistake
    const graph = transformModel(sceneType, scene([], [flow("f", "a", "b")]), mapping);
    expect(graph.flows.f.condition).toBeNull(); // unreadable
    expect(graph.issues[0].message).toContain("must be a table with the columns variable, operator, value, logical operator"); // says what is expected
  });

  it("reads a variable's name from its mapped attribute, and null when the mapping names none", () => {
    const withName = transformModel(sceneType, scene([box("v", "Var", "  lager  ")], []), MAPPING); // a name with spaces around it
    expect(withName.variables.v.name).toBe("lager"); // trimmed, so " lager" in a condition is not a different variable
    const withoutName = transformModel(sceneType, scene([box("v", "Var", "lager")], []), { ...MAPPING, Var: { concept: "Variable" } });
    expect(withoutName.variables.v.name).toBeNull(); // spec 10, check 3 reports it
  });

  it("reads a reference cell as the current name of the variable it points at", () => {
    const f = flow("f", "a", "b", ["Lager", "==", "ja", "-"], ["kunde", "==", "premium", "AND"]); // row 0 picked when the variable was still called "Lager"; row 1 typed
    refer(f, 0, "v"); // row 0's variable cell is a reference to v
    const graph = transformModel(sceneType, scene([box("v", "Var", "lager")], [f]), MAPPING); // v has been renamed to "lager" since
    expect(graph.flows.f.condition?.map((row) => row.variableName)).toEqual(["lager", "kunde"]); // the current name, not the stale "Lager"; typed text as before
    expect(graph.issues).toEqual([]); // nothing to report
  });

  it("reports a reference cell that points at an element of another model", () => {
    const f = flow("f", "a", "b", ["lager", "==", "ja", "-"]); // picked from the variables of another model
    refer(f, 0, "elsewhere"); // an element this model does not contain
    const graph = transformModel(sceneType, scene([], [f]), MAPPING);
    expect(graph.flows.f.condition?.[0].variableName).toBe("lager"); // the stored text is kept
    expect(graph.issues).toEqual([{ elementId: "f", message: 'A row of the TransitionCondition of "Name" refers to "lager", which belongs to another model.' }]); // reported on the flow (spec 10, check 2)
  });

  // A draw of type `type` with the given parameter texts and a filled distribution table, which only Discrete reads.
  const typedDraw = (type: string, parameters: Record<string, string> = {}) =>
    line("g", "m-draw", "check", "lager", [plain("g", "m-type", type), ...Object.entries(parameters).map(([uuid, value]) => plain("g", uuid, value)), table("g-dist", "m-distribution", DISTRIBUTION, [["ja", "1"]])]);
  const distributionOf = (draw: object, mapping = MAPPING) => transformModel(sceneType, scene([box("check", "Task", "Check"), box("lager", "Var", "lager")], [draw]), mapping).generators.g;

  it("reads only the parameters of the generator's distribution type", () => {
    expect(distributionOf(typedDraw("Normal", { "m-mean": "100", "m-sd": "15,5", "m-min": "1" })).distribution).toEqual({ type: "Normal", mean: 100, standardDeviation: 15.5 }); // a comma like a dot; Min and the table are ignored
    expect(distributionOf(typedDraw("Uniform", { "m-min": "10", "m-max": "20" })).distribution).toEqual({ type: "Uniform", minimum: 10, maximum: 20 });
    expect(distributionOf(typedDraw("Exponential", { "m-mean": " 30 " })).distribution).toEqual({ type: "Exponential", mean: 30 }); // trimmed
  });

  it("reads an empty or unreadable parameter as null", () => {
    expect(distributionOf(typedDraw("Uniform", { "m-min": "", "m-max": "abc" })).distribution).toEqual({ type: "Uniform", minimum: null, maximum: null }); // reported by check 12
  });

  it("keeps a distribution type it does not know as written", () => {
    expect(distributionOf(typedDraw("Poisson")).distribution).toEqual({ type: "Unsupported", written: "Poisson" }); // reported by check 14
    expect(distributionOf(typedDraw("not defined")).distribution).toEqual({ type: "Unsupported", written: "" }); // never set: no type chosen
  });

  it("lists the data the type needs that the mapping names no attribute for", () => {
    const withoutMean: LanguageMapping = { ...MAPPING, Draw: { concept: "RandomGenerator", data: { DistributionType: "Type", StandardDeviation: "SD" } } };
    expect(distributionOf(typedDraw("Normal", { "m-sd": "15" }), withoutMean).unmapped).toEqual(["Mean"]); // StandardDeviation is mapped
    expect(distributionOf(typedDraw("Discrete"), withoutMean).unmapped).toEqual(["DiscreteDistribution"]); // the table is needed now
    expect(distributionOf(typedDraw("Normal"), { ...MAPPING, Draw: { concept: "RandomGenerator" } }).unmapped).toEqual(["DistributionType"]); // without a type, nothing else is known to be needed
  });
});

describe("transformModel: elements that cannot carry their concept", () => {
  it("finds node and variable of a draw by their concepts, in either direction", () => {
    const reversed = line("g", "m-draw", "lager", "check", [plain("g", "m-type", "Discrete")]); // drawn from the variable to the node, without a distribution table
    const graph = transformModel(sceneType, scene([box("check", "Task", "Check"), box("lager", "Var", "lager")], [reversed]), MAPPING);
    expect(graph.generators.g).toMatchObject({ node: "check", variable: "lager", distribution: { type: "Discrete", entries: [] } }); // direction does not matter; a missing table reads as empty
    expect(graph.issues).toEqual([]); // nothing to report
  });

  it("reports a draw that is not a line between a node and a variable", () => {
    const mapping: LanguageMapping = { ...MAPPING, Note: { concept: "RandomGenerator" } }; // a generator drawn as a box
    const graph = transformModel(sceneType, scene([box("a", "Task", "A"), box("b", "Task", "B"), box("box", "Note", "Generator box")], [line("g", "m-draw", "a", "b")]), mapping);
    expect(graph.generators.g).toMatchObject({ node: "a", variable: null }); // no end is a variable
    expect(graph.generators.box).toMatchObject({ node: null, variable: null }); // a box has no ends
    expect(graph.issues.map((issue) => issue.elementId).sort()).toEqual(["box", "g"]); // both reported (spec 10, check 2)
  });

  it("reports a line mapped to a node concept and leaves it out", () => {
    const mapping: LanguageMapping = { ...MAPPING, Flow: { concept: "Activity" } }; // flows mapped as activities
    const graph = transformModel(sceneType, scene([], [flow("f", "a", "b")]), mapping);
    expect(graph.nodes).toEqual({}); // a line cannot be executed
    expect(graph.issues).toHaveLength(1); // spec 10, check 2
  });
});

// ---------------------------------------------------------------------------------
// Space (Plan3, step 2)
// ---------------------------------------------------------------------------------

describe("transformModel: space", () => {
  // A small spatial language: tasks are Places with a Location and a Capacity, flows are Routes
  // with a Speed; the model has a Scale and a Floor plan.
  const spatialType = {
    name: "Spatial test language",
    classes: ["Start", "Task", "End", "Kink"].map((className) => ({ uuid: `s-${className}`, name: className, attributes: className === "Task" ? [nameAttribute, plainAttribute("s-loc", "Loc"), plainAttribute("s-cap", "Cap")] : [nameAttribute] })), // only a task has a Location and a Capacity
    relationclasses: [{ uuid: "s-flow", name: "Flow", attributes: [nameAttribute, plainAttribute("s-speed", "Speed")] }],
    attributes: [plainAttribute("s-scale", "Scale"), plainAttribute("s-plan", "Plan")], // the model's own attributes
  } as unknown as SceneType;
  const SPATIAL: LanguageMapping = {
    Start: { concept: "Start" },
    Task: { concept: "Activity", data: { Location: "Loc", Capacity: "Cap" }, roles: ["Place"] }, // a task is a place; in case B it refers to one
    End: { concept: "End" },
    Flow: { concept: "SequenceFlow", data: { Speed: "Speed" }, roles: ["Route"] }, // a flow is a way
  };
  const MODEL_DATA = { Scale: "Scale", FloorPlan: "Plan" }; // where the model-wide data is

  /** A box at (x, y, z), with its Location referring to `location` and its Capacity text `capacity` if given. */
  const at = (id: string, className: string, [x, y, z]: number[], location?: string, capacity?: string) => ({
    uuid: id,
    uuid_class: `s-${className}`,
    coordinates_2d: { x, y, z }, // where it is drawn
    attribute_instance: [
      name(id, id),
      ...(location ? [{ uuid: `${id}-loc`, uuid_attribute: "s-loc", value: location, table_attributes: [], role_instance_from: { uuid_has_reference_class_instance: location } }] : []),
      ...(capacity !== undefined ? [plain(id, "s-cap", capacity)] : []),
    ],
  });
  /** A flow through the points `via` (element uuids, source first, target last) with the Speed text `speed`. */
  const way = (id: string, via: string[], speed: string) => ({
    uuid: id,
    uuid_class: "s-flow",
    uuid_relationclass: "s-flow",
    attribute_instance: [name(id, id), plain(id, "s-speed", speed)],
    role_instance_from: { uuid_has_reference_class_instance: via[0] },
    role_instance_to: { uuid_has_reference_class_instance: via[via.length - 1] },
    line_points: via.map((UUID) => ({ UUID, Point: { x: 99, y: 99, z: 99 } })), // the stored points are stale on purpose: the elements' positions count
  });
  /** A model with its Scale text and, if given, its Floor plan referring to the model `plan`. */
  const model = (uuid: string, boxes: object[], lines: object[], scale: string, plan?: string) =>
    ({
      uuid,
      class_instances: boxes,
      relationclasses_instances: lines,
      attribute_instances: [plain(uuid, "s-scale", scale), { uuid: `${uuid}-plan`, uuid_attribute: "s-plan", value: plan ?? "", table_attributes: [], ...(plan ? { role_instance_from: { uuid_has_reference_scene_instance: plan } } : {}) }],
    }) as unknown as SceneInstance;

  it("case A: reads the tasks as their own places and the flows' drawn lengths, Speed and Scale", () => {
    const process = model(
      "process",
      [at("start", "Start", [-10, 0, 0]), at("a", "Task", [0, 0, 0], undefined, "1"), at("kink", "Kink", [3, 0, 0]), at("b", "Task", [3, 4, 0]), at("end", "End", [3, 4, 2])], // a's Capacity does not matter: no other task shares its place
      [way("f1", ["start", "a"], ""), way("f2", ["a", "kink", "b"], "1,5"), way("f3", ["b", "end"], "abc")],
      "0,5",
    );
    expect(transformModel(spatialType, process, SPATIAL, { sceneMapping: MODEL_DATA, floorPlan: null }).space).toEqual({
      floorPlan: null, // its own floor plan
      scale: 0.5,
      places: { a: { id: "a", label: "a", position: { x: 0, y: 0, z: 0 }, capacity: Infinity }, b: { id: "b", label: "b", position: { x: 3, y: 4, z: 0 }, capacity: Infinity } }, // Start and End are no places
      routes: { // case A: the process flows are the routes
        f1: { id: "f1", label: "f1", from: "start", to: "a", length: 10, speed: 0 }, // empty: no transport
        f2: { id: "f2", label: "f2", from: "a", to: "b", length: 7, speed: 1.5 }, // around its bendpoint, 3 + 4; a comma
        f3: { id: "f3", label: "f3", from: "b", to: "end", length: 2, speed: null }, // only in height; text for the validator
      },
      placeOf: { a: "a", b: "b" }, // each task is its own place
      locationOf: {},
      processSpeeds: [], // the flows are the routes: their Speed is the routes'
      processCapacities: [], // the tasks are the places
    });
  });

  it("case B: reads only the places and routes of the floor plan, and each task's place from its Location", () => {
    const plan = model(
      "plan-1",
      [at("warehouse", "Task", [0, 0, 0], undefined, ""), at("ramp", "Task", [30, 0, 0], undefined, "2"), at("printer", "Task", [30, 40, 0], undefined, "zwei"), at("junction", "Kink", [0, 40, 0])],
      [way("r1", ["warehouse", "ramp"], "1,4"), way("r2", ["ramp", "printer"], ""), way("r3", ["warehouse", "junction", "printer"], "3")],
      "2",
    );
    const process = model(
      "process",
      [at("start", "Start", [0, 0, 0]), at("a", "Task", [100, 0, 0], "warehouse", "1"), at("b", "Task", [200, 0, 0], "nowhere", ""), at("end", "End", [300, 0, 0])], // drawn anywhere: their positions do not count
      [way("f1", ["start", "a"], "0"), way("f2", ["a", "b"], "1"), way("f3", ["b", "end"], "")],
      "",
      "plan-1",
    );
    const space = transformModel(spatialType, process, SPATIAL, { sceneMapping: MODEL_DATA, floorPlan: { sceneType: spatialType, sceneInstance: plan, mapping: SPATIAL, sceneMapping: MODEL_DATA } }).space!;
    expect(space.floorPlan).toBe("plan-1");
    expect(space.scale).toBe(2); // the floor plan's, not the process model's
    expect(Object.keys(space.places)).toEqual(["warehouse", "ramp", "printer"]); // the junction is no place
    expect(space.routes.r3).toEqual({ id: "r3", label: "r3", from: "warehouse", to: "printer", length: 70, speed: 3 }); // 40 up to the junction, 30 across; its own Speed
    expect([space.routes.r1.speed, space.routes.r2.speed]).toEqual([1.4, 0]); // a comma; empty: no transport along it
    expect(space.placeOf).toEqual({ a: "warehouse" }); // "nowhere" is no place of the floor plan
    expect(space.locationOf).toEqual({ a: "warehouse", b: "nowhere" }); // as given, for the validator
    expect(Object.keys(space.routes)).toEqual(["r1", "r2", "r3"]); // only the floor plan's lines: the process flows are no ways in case B
    expect(space.processSpeeds).toEqual(["f2"]); // a Speed on a process flow does nothing here: listed for check 34; 0 and empty are fine
    expect(Object.values(space.places).map((place) => place.capacity)).toEqual([Infinity, 2, null]); // empty: no limit; a whole number; text for check 35
    expect(space.processCapacities).toEqual(["a"]); // likewise a Capacity on a process task, for check 36; empty is fine
  });

  it("skips a point of a line that names no element, as only damaged data can have", () => {
    const process = model("process", [at("start", "Start", [0, 0, 0]), at("a", "Task", [3, 4, 0])], [way("f1", ["start", "gone", "a"], "1")], ""); // the bendpoint "gone" does not exist
    expect(transformModel(spatialType, process, SPATIAL, { sceneMapping: MODEL_DATA, floorPlan: null }).space?.routes.f1.length).toBe(5); // straight from start to a
  });

  it("reads no space, and so reports no floor plan, when the caller asks for none (the stepper)", () => {
    const process = model("process", [at("start", "Start", [0, 0, 0]), at("end", "End", [1, 0, 0])], [way("f1", ["start", "end"], "abc")], "", "plan-1"); // a floor plan that is not loaded, and a Speed that is no number
    const graph = transformModel(spatialType, process, SPATIAL); // no space asked for
    expect(graph.space).toBeUndefined();
    expect(graph.issues).toEqual([]); // nothing of the space can stop the stepper
  });

  it("case B: says so when the floor-plan model is not loaded", () => {
    const process = model("process", [at("start", "Start", [0, 0, 0]), at("end", "End", [1, 0, 0])], [way("f1", ["start", "end"], "0")], "", "plan-1");
    const graph = transformModel(spatialType, process, SPATIAL, { sceneMapping: MODEL_DATA, floorPlan: null }); // the floor plan could not be loaded
    expect(graph.space?.places).toEqual({});
    expect(graph.issues.map((issue) => issue.message)).toEqual(["The floor plan of this model could not be read: the model it refers to could not be loaded, or its language has no simulation mapping."]);
  });

  it("reports a model attribute the mapping names but the metamodel lacks", () => {
    const process = model("process", [at("start", "Start", [0, 0, 0]), at("end", "End", [1, 0, 0])], [way("f1", ["start", "end"], "0")], "");
    const graph = transformModel(spatialType, process, SPATIAL, { sceneMapping: { Scale: "Scale (m per unit)", FloorPlan: "Plan" }, floorPlan: null });
    expect(graph.issues.map((issue) => issue.message)).toEqual(['The simulation mapping names the model attribute "Scale (m per unit)" as its Scale, but the metamodel "Spatial test language" has no such attribute.']);
  });

  it("adds no space when the language maps nothing spatial", () => {
    const process = model("process", [at("start", "Start", [0, 0, 0]), at("end", "End", [1, 0, 0])], [way("f1", ["start", "end"], "1")], "");
    const plain = { ...SPATIAL, Task: { concept: "Activity" as const }, Flow: { concept: "SequenceFlow" as const } }; // no place, no route, no Location, no Speed
    expect(transformModel(spatialType, process, plain, { sceneMapping: {}, floorPlan: null }).space).toBeUndefined(); // the graph is as it was before space
  });

  // A floor-plan language of its own: rooms are Places with a Capacity, corridors are Routes
  // with a Speed, junctions are drawn but not mapped; no class has a process concept.
  const planType = {
    name: "Floor plan language",
    classes: [
      { uuid: "p-room", name: "Room", attributes: [nameAttribute, plainAttribute("p-cap", "Capacity")] },
      { uuid: "p-junction", name: "Junction", attributes: [nameAttribute] },
    ],
    relationclasses: [{ uuid: "p-corridor", name: "Corridor", attributes: [nameAttribute, plainAttribute("p-speed", "Speed (m/s)")] }],
    attributes: [plainAttribute("p-scale", "Massstab")],
  } as unknown as SceneType;
  const PLAN: LanguageMapping = { Room: { roles: ["Place"], data: { Capacity: "Capacity" } }, Corridor: { roles: ["Route"], data: { Speed: "Speed (m/s)" } } }; // roles only, no concepts
  const box = (id: string, className: string, [x, y, z]: number[], capacity?: string) => ({ uuid: id, uuid_class: `p-${className}`, coordinates_2d: { x, y, z }, attribute_instance: [name(id, id), ...(capacity !== undefined ? [plain(id, "p-cap", capacity)] : [])] });
  const corridor = (id: string, via: string[], speed: string) => ({
    uuid: id, uuid_class: "p-corridor", uuid_relationclass: "p-corridor", attribute_instance: [name(id, id), plain(id, "p-speed", speed)],
    role_instance_from: { uuid_has_reference_class_instance: via[0] }, role_instance_to: { uuid_has_reference_class_instance: via[via.length - 1] }, line_points: via.map((UUID) => ({ UUID })),
  });
  const hall = {
    uuid: "hall", // rooms 30 and 50 units from a junction
    class_instances: [box("office", "room", [0, 0, 0], "1"), box("store", "room", [30, 40, 0], ""), box("cross", "junction", [0, 40, 0])],
    relationclasses_instances: [corridor("c1", ["office", "cross"], "1,5"), corridor("c2", ["cross", "store"], "3")],
    attribute_instances: [plain("hall", "p-scale", "2")],
  } as unknown as SceneInstance;

  it("case B: reads a floor plan drawn in a language of its own, whose classes only play roles", () => {
    const process = model("process", [at("start", "Start", [0, 0, 0]), at("a", "Task", [5, 0, 0], "office"), at("b", "Task", [9, 0, 0], "store"), at("end", "End", [12, 0, 0])], [way("f1", ["start", "a"], ""), way("f2", ["a", "b"], ""), way("f3", ["b", "end"], "")], "", "hall");
    const graph = transformModel(spatialType, process, SPATIAL, { sceneMapping: MODEL_DATA, floorPlan: { sceneType: planType, sceneInstance: hall, mapping: PLAN, sceneMapping: { Scale: "Massstab" } } });
    expect(graph.issues).toEqual([]);
    const space = graph.space!;
    expect(space.scale).toBe(2); // the floor plan language's own Scale attribute
    expect(space.places).toEqual({
      office: { id: "office", label: "office", position: { x: 0, y: 0, z: 0 }, capacity: 1 },
      store: { id: "store", label: "store", position: { x: 30, y: 40, z: 0 }, capacity: Infinity }, // empty: no limit
    }); // the junction is no place, but a stop on the way
    expect(space.routes).toEqual({
      c1: { id: "c1", label: "c1", from: "office", to: "cross", length: 40, speed: 1.5 },
      c2: { id: "c2", label: "c2", from: "cross", to: "store", length: 30, speed: 3 },
    });
    expect(space.placeOf).toEqual({ a: "office", b: "store" });
  });

  it("makes no process of a floor-plan language: its classes have no concepts", () => {
    const graph = transformModel(planType, hall, PLAN); // as if someone analysed the floor plan itself
    expect([Object.keys(graph.nodes), Object.keys(graph.flows), graph.issues]).toEqual([[], [], []]); // the validator then says there is no Start (check 4)
  });

  it("reports a mistake in the mapping of the floor plan's language instead of reading the value as empty", () => {
    const process = model("process", [at("start", "Start", [0, 0, 0]), at("a", "Task", [5, 0, 0], "office"), at("end", "End", [12, 0, 0])], [way("f1", ["start", "a"], ""), way("f2", ["a", "end"], "")], "", "hall");
    const wrong: LanguageMapping = { Room: { roles: ["Place"], data: { Capacity: "Kapazität" } }, Corridor: { roles: ["Route"], data: { Speed: "Speed (m/s)" } }, Door: { roles: ["Route"] } }; // a typo, and a class the metamodel lacks
    const graph = transformModel(spatialType, process, SPATIAL, { sceneMapping: MODEL_DATA, floorPlan: { sceneType: planType, sceneInstance: hall, mapping: wrong, sceneMapping: {} } });
    expect(graph.issues.map((issue) => issue.message)).toEqual([
      'The simulation mapping names the attribute "Kapazität" of "Room" as its Capacity, but the class of the floor plan\'s metamodel "Floor plan language" has no such attribute.',
      'The simulation mapping names the class "Door", which the metamodel "Floor plan language" of the floor plan does not have.',
    ]);
  });

  it("adds space for a language without places of its own that refers to a floor plan in another language", () => {
    const plan = model("plan-1", [at("printer", "Task", [0, 0, 0])], [], "1");
    const process = model("process", [at("start", "Start", [0, 0, 0]), at("a", "Task", [5, 0, 0], "printer"), at("end", "End", [9, 0, 0])], [way("f1", ["start", "a"], "1"), way("f2", ["a", "end"], "0")], "", "plan-1");
    const referring = { ...SPATIAL, Task: { concept: "Activity" as const, data: { Location: "Loc" } }, Flow: { concept: "SequenceFlow" as const, data: { Speed: "Speed" } } }; // no place, no route: only Location, Speed and the model data
    const space = transformModel(spatialType, process, referring, { sceneMapping: MODEL_DATA, floorPlan: { sceneType: spatialType, sceneInstance: plan, mapping: SPATIAL, sceneMapping: MODEL_DATA } }).space;
    expect(space?.placeOf).toEqual({ a: "printer" }); // its place comes from the floor plan's language
  });
});
