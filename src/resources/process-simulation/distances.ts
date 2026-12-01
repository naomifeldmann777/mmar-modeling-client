/**
 * Distances between the places of a floor plan (Plan3, step 5): the shortest way over its drawn
 * routes, walkable both ways. Only drawn routes count: no way is searched around walls, and
 * there is no straight line between places a route does not connect (check 32 refuses that).
 *
 * Used by: the path analysis in case B (a separate floor plan), once per analysis, to know how
 * far a token is carried from its last place to the next. In case A the token walks along the
 * flows it takes, so no shortest way is needed.
 *
 * Deliberately NOT here: no metres and no seconds. Distances are in scene units of the floor
 * plan; the caller multiplies by its Scale and divides by a Speed. No MMAR: routes in, numbers
 * out.
 *
 * How: Dijkstra's method from every place, over the elements the routes connect. The elements
 * between places (e.g. a junction drawn as a gateway) count as stops on the way.
 *
 * Source: "Spatial Process Simulation in MMAR", section 5 (distance), Plan3 S4.
 */
import type { GraphRoute } from "./graph"; // the drawn ways of a floor plan

/** from place uuid -> (to element uuid -> shortest distance in scene units); an element that cannot be reached is absent. */
export type DistanceTable = Record<string, Record<string, number>>;

/**
 * The shortest distance from each of `places` to every element the routes reach.
 *
 * Example: Lager ─40─ Kreuzung ─30─ Drucker, and Lager ─100─ Drucker drawn directly:
 *   from Lager:  { Lager: 0, Kreuzung: 40, Drucker: 70 }      (70 over the junction beats 100)
 *   from Büro (no route touches it):  { Büro: 0 }
 */
export function shortestDistances(routes: Record<string, GraphRoute>, places: string[]): DistanceTable {
  // The routes as neighbours, both ways: element uuid -> [neighbour, length of the route].
  const neighbours = new Map<string, [string, number][]>(); // a route from A to B can be walked from B to A
  for (const route of Object.values(routes)) {
    if (!route.from || !route.to) continue; // a route with an end that is no element leads nowhere
    neighbours.set(route.from, [...(neighbours.get(route.from) ?? []), [route.to, route.length]]);
    neighbours.set(route.to, [...(neighbours.get(route.to) ?? []), [route.from, route.length]]);
  }

  const table: DistanceTable = {}; // filled place by place
  for (const start of places) {
    const distance = new Map<string, number>([[start, 0]]); // the best distance found so far to each element
    const done = new Set<string>(); // elements whose shortest distance is final
    for (;;) {
      // The nearest element not done yet: its distance cannot get shorter, since every route is 0 or longer.
      let nearest: string | null = null;
      for (const [element, d] of distance) if (!done.has(element) && (nearest === null || d < distance.get(nearest)!)) nearest = element; // a plain search: a floor plan has few elements
      if (nearest === null) break; // every reachable element is done
      done.add(nearest);
      for (const [next, length] of neighbours.get(nearest) ?? []) {
        const through = distance.get(nearest)! + length; // to `next` by way of `nearest`
        if (through < (distance.get(next) ?? Infinity)) distance.set(next, through); // a shorter way
      }
    }
    table[start] = Object.fromEntries(distance); // every element reachable from this place
  }
  return table;
}
