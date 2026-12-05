/**
 * Ways between the places of a floor plan (Plan3, step 5): the fastest way over its drawn
 * routes, walkable both ways, each route at its own Speed. Only drawn routes count: no way is
 * searched around walls, and there is no straight line between places a route does not connect
 * (check 32 refuses that).
 *
 * Used by: the path analysis in case B (a separate floor plan), once per analysis, to know how
 * long a token takes from the place where the work was done last to the next one, and how far
 * it goes. In case A the token walks along the flows it takes, so no way is searched.
 *
 * Deliberately NOT here: no MMAR, and no judgement of the Speeds (check 29). Routes in,
 * seconds and metres out.
 *
 * How: Dijkstra's method from every place, over the elements the routes connect, by time; of
 * two ways equally fast the shorter one. The elements between places (e.g. a junction drawn as
 * a gateway) count as stops on the way. A route with Speed 0 (or empty) takes no time and
 * counts no distance, as a flow with Speed 0 does in case A (Plan3 D2): nothing is carried
 * along it.
 *
 * Source: "Spatial Process Simulation in MMAR", section 5 (distance), Plan3 S4; the Speed on
 * the route decided with Naomi, 1 Dec 2026.
 */
import type { GraphRoute } from "./graph"; // the drawn ways of a floor plan, with their Speed

/** One way: how long it takes and how far it goes. */
export interface Way {
  time: number; // seconds
  metres: number; // metres carried; routes with Speed 0 add none
}

/** from place uuid -> (to element uuid -> the fastest way); an element that cannot be reached is absent. */
export type WayTable = Record<string, Record<string, Way>>;

/**
 * The way along one route, with `scale` metres per scene unit. Speed 0 or empty: nothing is
 * carried, no time and no distance (Plan3 D2). Example: 4 units at Scale 2 and 1 m/s → 8 s, 8 m.
 * Also used for case A, where a token walks along a flow.
 */
export function alongRoute(route: GraphRoute, scale: number): Way {
  const speed = route.speed ?? 0; // check 29 refuses a Speed that is no number
  return speed > 0 ? { time: (route.length * scale) / speed, metres: route.length * scale } : { time: 0, metres: 0 };
}

/**
 * The fastest way from each of `places` to every element the routes reach, with `scale` metres
 * per scene unit.
 *
 * Example, Scale 1: Lager ─40 m at 1 m/s─ Kreuzung ─30 m at 1 m/s─ Drucker, and Lager ─100 m
 * at 2 m/s─ Drucker drawn directly:
 *   from Lager:  { Lager: 0 s 0 m, Kreuzung: 40 s 40 m, Drucker: 50 s 100 m }
 *   (the direct route takes 50 s, over the junction 70 s: the longer way is the faster one)
 *   from Büro (no route touches it):  { Büro: 0 s 0 m }
 */
export function fastestWays(routes: Record<string, GraphRoute>, scale: number, places: string[]): WayTable {
  // The routes as neighbours, both ways: element uuid -> [neighbour, the way along the route].
  const neighbours = new Map<string, [string, Way][]>(); // a route from A to B can be walked from B to A
  for (const route of Object.values(routes)) {
    if (!route.from || !route.to) continue; // a route with an end that is no element leads nowhere
    const along = alongRoute(route, scale); // how long and how far along this route
    neighbours.set(route.from, [...(neighbours.get(route.from) ?? []), [route.to, along]]);
    neighbours.set(route.to, [...(neighbours.get(route.to) ?? []), [route.from, along]]);
  }
  const faster = (a: Way, b: Way) => a.time < b.time || (a.time === b.time && a.metres < b.metres); // by time; of two equally fast ways the shorter

  const table: WayTable = {}; // filled place by place
  for (const start of places) {
    const best = new Map<string, Way>([[start, { time: 0, metres: 0 }]]); // the fastest way found so far to each element
    const done = new Set<string>(); // elements whose fastest way is final
    for (;;) {
      // The nearest element not done yet: its way cannot get faster, since every route takes 0 s or more.
      let nearest: string | null = null;
      for (const [element, way] of best) if (!done.has(element) && (nearest === null || faster(way, best.get(nearest)!))) nearest = element; // a plain search: a floor plan has few elements
      if (nearest === null) break; // every reachable element is done
      done.add(nearest);
      const here = best.get(nearest)!; // the way to `nearest`
      for (const [next, along] of neighbours.get(nearest) ?? []) {
        const through = { time: here.time + along.time, metres: here.metres + along.metres }; // to `next` by way of `nearest`
        if (!best.has(next) || faster(through, best.get(next)!)) best.set(next, through); // a faster way
      }
    }
    table[start] = Object.fromEntries(best); // every element reachable from this place
  }
  return table;
}
