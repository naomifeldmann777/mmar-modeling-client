/**
 * Loading the floor plan of a process model (Plan3, step 3): the model its "Floor plan" refers
 * to (case B), with its metamodel and the mappings of its language, so that the transformer can
 * read its places and routes.
 *
 * Used by: path-analysis-session, right before transformModel. Only the path analysis measures
 * transport; the stepper knows no time, builds its graph without space and loads nothing.
 *
 * Where the floor plan comes from: when it is open in a tab, that tab's copy, which holds edits
 * not saved yet, as the reference dialog does for the open model; otherwise the saved model,
 * fetched from the server by its uuid.
 *
 * Deliberately NOT here: no reading of places or routes (transformer.ts) and no judgement. A
 * floor plan that cannot be found, or whose language has no mapping, gives null; the
 * transformer then reports that the floor plan could not be read (check 2).
 */
import type { SceneInstance, SceneType } from "@gds";
import { globalObject } from "@/engine"; // the open tabs
import { mappingFor, sceneMappingFor } from "@/resources/process-simulation/mappings"; // the floor plan's language decides which of its classes are places and routes
import { floorPlanReference, type FloorPlanModel } from "@/resources/process-simulation/transformer"; // which model the process model refers to, and what the transformer needs of it
import { backendService } from "@/resources/services/backend-service"; // a saved model, by its uuid
import { metaUtility } from "@/resources/services/meta-utility"; // a model's metamodel, by its uuid

/**
 * The floor-plan model of the process model `sceneInstance`, or null when it has none (case A)
 * or it cannot be loaded. Example: a process whose "Floor plan" refers to "Lagerhalle" →
 * { sceneType: BPMN 2.0, sceneInstance: Lagerhalle, mapping: BPMN 2.0's, sceneMapping: BPMN 2.0's }.
 */
export async function loadFloorPlan(sceneType: SceneType, sceneInstance: SceneInstance): Promise<FloorPlanModel | null> {
  const uuid = floorPlanReference(sceneType, sceneInstance); // null: the model is its own floor plan
  if (!uuid) return null; // case A: nothing to load

  const open = globalObject.tabContext.find((tab) => tab?.sceneInstance?.uuid === uuid)?.sceneInstance; // open in a tab: its live copy
  const plan = open ?? (await backendService.sceneInstancesGET(uuid)); // otherwise the saved model; undefined when it does not exist (any more)
  if (!plan) return null; // the transformer reports it

  const planType = await metaUtility.getSceneTypeByUUID(plan.uuid_scene_type); // its metamodel, among those the client loaded at sign-in
  const mapping = planType ? mappingFor(planType.name) : null; // which of its classes are places and routes
  if (!planType || !mapping) return null; // a language the simulation does not know: the transformer reports it
  return { sceneType: planType, sceneInstance: plan, mapping, sceneMapping: sceneMappingFor(planType.name) };
}
