/**
 * Tests for floor-plan-loader.ts: no floor plan in case A; the open tab's copy of the floor
 * plan before the saved one; the saved one fetched by uuid; nothing for a floor plan that is gone
 * or whose language has no mapping. The services are mocked: they need the 3D engine and the
 * server. Every id is invented for the test.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SceneInstance, SceneType } from "@gds";

const mocks = vi.hoisted(() => ({
  globalObject: { tabContext: [] as { sceneInstance: unknown }[] }, // the open tabs
  sceneInstancesGET: vi.fn(async (): Promise<unknown> => undefined), // the server
  getSceneTypeByUUID: vi.fn(async (): Promise<unknown> => undefined), // the metamodels loaded at sign-in
}));
vi.mock("@/engine", () => ({ globalObject: mocks.globalObject }));
vi.mock("@/resources/services/backend-service", () => ({ backendService: { sceneInstancesGET: mocks.sceneInstancesGET } }));
vi.mock("@/resources/services/meta-utility", () => ({ metaUtility: { getSceneTypeByUUID: mocks.getSceneTypeByUUID } }));

import { loadFloorPlan } from "./floor-plan-loader";

/** The BPMN 2.0 scene type with its "Floor plan 2.0" attribute, as the real mapping names it. */
const bpmn = { uuid: "st-bpmn", name: "BPMN 2.0", classes: [], relationclasses: [], attributes: [{ uuid: "a-plan", name: "Floor plan 2.0" }] } as unknown as SceneType;
/** A process model whose "Floor plan 2.0" refers to the model `plan`, or to none. */
const process = (plan?: string) =>
  ({ uuid: "process", uuid_scene_type: "st-bpmn", attribute_instances: [{ uuid: "process-plan", uuid_attribute: "a-plan", value: "", ...(plan ? { role_instance_from: { uuid_has_reference_scene_instance: plan } } : {}) }] }) as unknown as SceneInstance;
const hall = { uuid: "hall", uuid_scene_type: "st-bpmn", class_instances: [], relationclasses_instances: [] }; // the floor plan "Lagerhalle"

beforeEach(() => {
  vi.clearAllMocks();
  mocks.globalObject.tabContext = [];
  mocks.getSceneTypeByUUID.mockResolvedValue(bpmn); // the floor plan is a BPMN model too
  mocks.sceneInstancesGET.mockResolvedValue(undefined); // the server knows no model until a test says so; clearAllMocks keeps return values
});

describe("loadFloorPlan", () => {
  it("loads nothing when the model is its own floor plan (case A)", async () => {
    expect(await loadFloorPlan(bpmn, process())).toBeNull();
    expect(mocks.sceneInstancesGET).not.toHaveBeenCalled();
  });

  it("takes the open tab's copy of the floor plan, which holds edits not saved yet", async () => {
    const openCopy = { ...hall, name: "open copy" };
    mocks.globalObject.tabContext = [{ sceneInstance: process("hall") }, { sceneInstance: openCopy }];
    const floorPlan = await loadFloorPlan(bpmn, process("hall"));
    expect(floorPlan?.sceneInstance).toBe(openCopy);
    expect(floorPlan?.sceneType).toBe(bpmn);
    expect(floorPlan?.mapping["Task 2.0"]).toMatchObject({ roles: ["Place"] }); // the BPMN mapping: its tasks are the places
    expect(mocks.sceneInstancesGET).not.toHaveBeenCalled();
  });

  it("fetches the saved floor plan by its uuid when it is not open", async () => {
    mocks.sceneInstancesGET.mockResolvedValue(hall);
    expect((await loadFloorPlan(bpmn, process("hall")))?.sceneInstance).toBe(hall);
    expect(mocks.sceneInstancesGET).toHaveBeenCalledWith("hall");
  });

  it("gives nothing for a floor plan that is gone, or whose language has no mapping", async () => {
    expect(await loadFloorPlan(bpmn, process("gone"))).toBeNull(); // the server knows no such model
    mocks.sceneInstancesGET.mockResolvedValue(hall);
    mocks.getSceneTypeByUUID.mockResolvedValue({ ...bpmn, name: "Robotic System" }); // a language the simulation does not know
    expect(await loadFloorPlan(bpmn, process("hall"))).toBeNull();
  });
});
