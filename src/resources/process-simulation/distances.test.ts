/**
 * Tests for distances.ts: the fastest way over drawn routes at their own Speed, both ways,
 * through elements that are no places, routes with Speed 0, and nothing for a place no route
 * reaches. Ids are invented.
 */
import { describe, expect, it } from "vitest";
import type { GraphRoute } from "./graph";
import { fastestWays } from "./distances";

/** A route from `from` to `to`, `length` scene units long, walked at `speed` m/s. */
const route = (id: string, from: string | null, to: string | null, length: number, speed: number | null = 1): GraphRoute => ({ id, label: id, from, to, length, speed });

describe("fastestWays", () => {
  // Lager ─40─ Kreuzung ─30─ Drucker, Lager ─100─ Drucker directly, Drucker ─20─ Rampe; the Büro is reached by no route.
  const routes = {
    r1: route("r1", "lager", "kreuzung", 40),
    r2: route("r2", "kreuzung", "drucker", 30),
    r3: route("r3", "lager", "drucker", 100),
    r4: route("r4", "rampe", "drucker", 20), // drawn from the ramp: walked the other way below
  };

  it("takes the fastest way over the drawn routes, also through elements that are no places", () => {
    expect(fastestWays(routes, 1, ["lager"]).lager).toEqual({
      lager: { time: 0, metres: 0 },
      kreuzung: { time: 40, metres: 40 },
      drucker: { time: 70, metres: 70 }, // 40 + 30 beats 100
      rampe: { time: 90, metres: 90 },
    });
  });

  it("times each route at its own Speed, so a longer way can be the faster one, and applies the Scale", () => {
    const fast = { ...routes, r3: route("r3", "lager", "drucker", 100, 4) }; // the direct route by forklift: 25 s
    expect(fastestWays(fast, 1, ["lager"]).lager.drucker).toEqual({ time: 25, metres: 100 }); // beats 70 s over the junction
    expect(fastestWays(routes, 2, ["lager"]).lager.drucker).toEqual({ time: 140, metres: 140 }); // 2 m per unit
  });

  it("walks every route both ways", () => {
    const table = fastestWays(routes, 1, ["rampe", "drucker"]);
    expect(table.rampe.lager).toEqual({ time: 90, metres: 90 }); // the same way back
    expect(table.drucker.rampe).toEqual({ time: 20, metres: 20 }); // r4 is drawn from the ramp to the printer
  });

  it("carries nothing along a route with Speed 0 or empty, as a flow in case A", () => {
    const free = { r1: route("r1", "lager", "kreuzung", 40, 0), r2: route("r2", "kreuzung", "drucker", 30) }; // the first stretch is not carried
    expect(fastestWays(free, 1, ["lager"]).lager.drucker).toEqual({ time: 30, metres: 30 });
  });

  it("reaches nothing from a place no route touches, and ignores a route with a loose end", () => {
    const table = fastestWays({ ...routes, r5: route("r5", "büro", null, 5) }, 1, ["büro"]);
    expect(table.büro).toEqual({ büro: { time: 0, metres: 0 } }); // only itself: check 32 reports that the way is missing
  });
});
