/**
 * Tests for distances.ts: the shortest way over drawn routes, both ways, through elements that
 * are no places, and nothing for a place no route reaches. Ids are invented.
 */
import { describe, expect, it } from "vitest";
import type { GraphRoute } from "./graph";
import { shortestDistances } from "./distances";

/** A route from `from` to `to`, `length` scene units long. */
const route = (id: string, from: string | null, to: string | null, length: number): GraphRoute => ({ id, label: id, from, to, length });

describe("shortestDistances", () => {
  // Lager ─40─ Kreuzung ─30─ Drucker, Lager ─100─ Drucker directly, Drucker ─20─ Rampe; the Büro is reached by no route.
  const routes = {
    r1: route("r1", "lager", "kreuzung", 40),
    r2: route("r2", "kreuzung", "drucker", 30),
    r3: route("r3", "lager", "drucker", 100),
    r4: route("r4", "rampe", "drucker", 20), // drawn from the ramp: walked the other way below
  };

  it("takes the shortest way over the drawn routes, also through elements that are no places", () => {
    expect(shortestDistances(routes, ["lager"]).lager).toEqual({ lager: 0, kreuzung: 40, drucker: 70, rampe: 90 }); // 40 + 30 beats 100; 70 + 20 to the ramp
  });

  it("walks every route both ways", () => {
    const table = shortestDistances(routes, ["rampe", "drucker"]);
    expect(table.rampe.lager).toBe(90); // the same way back
    expect(table.drucker.rampe).toBe(20); // r4 is drawn from the ramp to the printer
  });

  it("reaches nothing from a place no route touches, and ignores a route with a loose end", () => {
    const table = shortestDistances({ ...routes, r5: route("r5", "büro", null, 5) }, ["büro"]);
    expect(table.büro).toEqual({ büro: 0 }); // only itself: check 32 reports that the way is missing
  });
});
