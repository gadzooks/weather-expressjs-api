// Finds a WTA hike's route in OpenStreetMap's path network, for the terrain
// job (weather-react docs/AVALANCHE-TERRAIN-PLAN.md). Only a "good" match is
// used: a wrong route would give wrong slopes, and no answer is better.
//
// From the paths near WTA's trailhead, a shortest-path search (trails named
// for the hike cost less, so it follows them) reaches every point within
// 1.5 × WTA's one-way length. The route's end is the point whose route best
// fits WTA's high point and length. Then:
//   - the route must use a trail named for the hike (nameFit), or it is
//     "unconfirmed": shape alone picked the wrong trail for 9 of 39 hikes.
//   - a winter route (WTA's snowshoe pages) must use a way named or tagged
//     for winter: the summer trail may not be the way in snow. Other pages
//     describe the summer route, so for them a way named for winter costs as
//     much as another branch's trail (Mount Ellinor's winter chute). Not
//     ski tags: summer trails near ski areas carry them (Kendall Katwalk).
//   - "good": close to WTA's trailhead, high point and length.

import { distanceM, LatLon, M_PER_MI } from './geo';
import { isWinterRoute, NameFit, nameFit } from './names';

/** A way from Overpass (`out body geom`) */
export interface OsmWay {
  id: number;
  tags?: Record<string, string>;
  nodes: number[];
  geometry: LatLon[];
}

/** What the job knows about a hike (Trail, with its one-way length) */
export interface HikeFacts {
  slug: string;
  name: string;
  lat: number;
  lon: number;
  topFt: number;
  oneWayMi?: number;
}

export type Verdict =
  'good' | 'fair' | 'poor' | 'unconfirmed' | 'winter' | 'no-path' | 'no-length';

export interface RouteMatch {
  verdict: Verdict;
  /** Trailhead to the nearest path */
  startM: number;
  /** One way, along the route */
  lengthMi?: number;
  /** The route's highest point (from the elevation tiles) */
  topFt?: number;
  /** Trail names along the route, longest first ("(unnamed path)") */
  along?: { name: string; mi: number }[];
  /** OSM ways used, trailhead first */
  wayIds?: number[];
  /** Trailhead to end */
  route?: LatLon[];
}

export type ElevationFt = (p: LatLon) => Promise<number>;

/** OSM highway kinds a hike can follow */
export const ROUTE_KINDS = [
  'path',
  'footway',
  'track',
  'steps',
  'bridleway',
  'unclassified'
];

/** Start the search at paths this close to WTA's trailhead */
const START_M = 300;
/** No path this close: the trail isn't mapped there */
const MAX_START_M = 500;
/** Search up to this × WTA's one-way length */
const REACH = 1.5;
/** Cost per metre, by how the way's name fits the hike's */
const COST: Record<NameFit, number> = {
  own: 0.5,
  none: 1,
  'other-branch': 1.5
};

/** How close is close enough */
const GOOD = { startM: 250, topFt: 300, length: 0.25 };
/**
 * Also good: a trail named for the hike that ends at WTA's high point,
 * when WTA's length is further off (Tolmie Peak: WTA 3.75 mi, OSM 2.7 mi).
 */
const SUMMIT = { startM: 250, topFt: 150, length: 0.4, endBelowTopFt: 50 };
const FAIR = { startM: 500, topFt: 600, length: 0.5 };

/** Radius for the Overpass query around a hike's trailhead */
export const searchRadiusM = (h: HikeFacts): number =>
  Math.min(Math.max((h.oneWayMi || 0) * M_PER_MI * 1.1, 1500), 12000);

interface Edge {
  to: number;
  m: number;
  way: number;
}

/** A binary min-heap of [cost, node] */
class Queue {
  private items: [number, number][] = [];

  get size() {
    return this.items.length;
  }

  push(item: [number, number]) {
    const a = this.items;
    a.push(item);
    for (let i = a.length - 1; i > 0;) {
      const parent = (i - 1) >> 1;
      if (a[parent][0] <= a[i][0]) break;
      [a[parent], a[i]] = [a[i], a[parent]];
      i = parent;
    }
  }

  pop(): [number, number] {
    const a = this.items;
    const top = a[0];
    const last = a.pop() as [number, number];
    if (a.length) {
      a[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let min = i;
        if (l < a.length && a[l][0] < a[min][0]) min = l;
        if (r < a.length && a[r][0] < a[min][0]) min = r;
        if (min === i) break;
        [a[min], a[i]] = [a[i], a[min]];
        i = min;
      }
    }
    return top;
  }
}

const winterNamed = (w: OsmWay) => /winter|snowshoe/i.test(w.tags?.name || '');
const isWinterWay = (w: OsmWay) => winterNamed(w) || !!w.tags?.['piste:type'];

export async function matchHike(
  hike: HikeFacts,
  ways: OsmWay[],
  elevationFt: ElevationFt
): Promise<RouteMatch> {
  const radius = searchRadiusM(hike) * 1.05;
  const near = ways.filter((w) =>
    w.geometry.some((p) => distanceM(hike, p) < radius)
  );

  // The path network: node → edges, node → position
  const edges = new Map<number, Edge[]>();
  const pos = new Map<number, LatLon>();
  const link = (from: number, edge: Edge) => {
    const list = edges.get(from);
    if (list) list.push(edge);
    else edges.set(from, [edge]);
  };
  near.forEach((w, way) => {
    w.nodes.forEach((node, i) => {
      pos.set(node, w.geometry[i]);
      if (i === 0) return;
      const m = distanceM(w.geometry[i - 1], w.geometry[i]);
      link(w.nodes[i - 1], { to: node, m, way });
      link(node, { to: w.nodes[i - 1], m, way });
    });
  });

  // Start from every path node near the trailhead
  let nearestM = Infinity;
  let nearest: number | undefined;
  const starts: [number, number][] = [];
  pos.forEach((p, node) => {
    const d = distanceM(hike, p);
    if (d < nearestM) {
      nearestM = d;
      nearest = node;
    }
    if (d <= START_M) starts.push([node, d]);
  });
  const startM = Math.round(nearestM);
  if (nearest === undefined || nearestM > MAX_START_M) {
    return { verdict: 'no-path', startM };
  }
  if (!hike.oneWayMi) return { verdict: 'no-length', startM };
  if (!starts.length) starts.push([nearest, nearestM]);

  // Shortest paths by cost; `dist` is the real length along them
  const summer = !isWinterRoute(hike.slug, hike.name);
  const fits = near.map((w): NameFit =>
    summer && winterNamed(w) ? 'other-branch' : nameFit(hike.name, w.tags?.name)
  );
  const limitM = hike.oneWayMi * M_PER_MI * REACH;
  const cost = new Map<number, number>();
  const dist = new Map<number, number>();
  const prev = new Map<number, { from: number; way: number; m: number }>();
  const done: number[] = [];
  const reached = new Set<number>();
  const queue = new Queue();
  for (const [node, d] of starts) {
    cost.set(node, d);
    dist.set(node, d);
    queue.push([d, node]);
  }
  while (queue.size) {
    const [c, node] = queue.pop();
    if (reached.has(node)) continue;
    reached.add(node);
    done.push(node);
    for (const { to, m, way } of edges.get(node) || []) {
      const nd = (dist.get(node) as number) + m;
      const nc = c + m * COST[fits[way]];
      if (nd < limitM && nc < (cost.get(to) ?? Infinity)) {
        cost.set(to, nc);
        dist.set(to, nd);
        prev.set(to, { from: node, way, m });
        queue.push([nc, to]);
      }
    }
  }

  // Along each path: its highest point, and whether it uses the hike's trail
  // (`done` is in search order, so a node's predecessor comes first)
  const elev = new Map<number, number>();
  for (const node of done)
    elev.set(node, await elevationFt(pos.get(node) as LatLon));
  const maxFt = new Map<number, number>();
  const named = new Map<number, boolean>();
  for (const node of done) {
    const p = prev.get(node);
    const here = elev.get(node) as number;
    maxFt.set(node, p ? Math.max(here, maxFt.get(p.from) as number) : here);
    named.set(node, p ? !!named.get(p.from) || fits[p.way] !== 'none' : false);
  }
  const anyNamed = done.some((n) => named.get(n));

  // The end: the best fit to WTA's high point and length
  let end = done[0];
  let bestScore = Infinity;
  for (const node of done) {
    if (anyNamed && !named.get(node)) continue;
    const mi = (dist.get(node) as number) / M_PER_MI;
    const score =
      Math.abs((maxFt.get(node) as number) - hike.topFt) / 250 +
      Math.abs(mi - hike.oneWayMi) / (0.25 * hike.oneWayMi);
    if (score < bestScore) {
      bestScore = score;
      end = node;
    }
  }

  // The route, trailhead first
  const route: LatLon[] = [];
  const wayIds: number[] = [];
  const byName = new Map<string, number>();
  for (let node: number | undefined = end; node !== undefined;) {
    route.push(pos.get(node) as LatLon);
    const p = prev.get(node);
    node = p?.from;
    if (!p) break;
    const w = near[p.way];
    if (wayIds[wayIds.length - 1] !== w.id) wayIds.push(w.id);
    const label = w.tags?.name || `(unnamed ${w.tags?.highway || 'way'})`;
    byName.set(label, (byName.get(label) || 0) + p.m);
  }
  route.reverse();
  wayIds.reverse();

  const lengthMi = (dist.get(end) as number) / M_PER_MI;
  const topFt = maxFt.get(end) as number;
  const topErr = Math.abs(topFt - hike.topFt);
  const lengthErr = Math.abs(lengthMi - hike.oneWayMi) / hike.oneWayMi;
  const endsOnTop = topFt - (elev.get(end) as number) <= SUMMIT.endBelowTopFt;
  const winterOk =
    summer ||
    wayIds.some((id) => isWinterWay(near.find((w) => w.id === id) as OsmWay));

  let verdict: Verdict;
  if (!anyNamed) verdict = 'unconfirmed';
  else if (!winterOk) verdict = 'winter';
  else if (
    (nearestM <= GOOD.startM &&
      topErr <= GOOD.topFt &&
      lengthErr <= GOOD.length) ||
    (nearestM <= SUMMIT.startM &&
      topErr <= SUMMIT.topFt &&
      lengthErr <= SUMMIT.length &&
      endsOnTop)
  )
    verdict = 'good';
  else if (
    nearestM <= FAIR.startM &&
    topErr <= FAIR.topFt &&
    lengthErr <= FAIR.length
  )
    verdict = 'fair';
  else verdict = 'poor';

  return {
    verdict,
    startM,
    lengthMi: Math.round(lengthMi * 100) / 100,
    topFt: Math.round(topFt),
    along: [...byName.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, m]) => ({ name, mi: Math.round((m / M_PER_MI) * 10) / 10 })),
    wayIds,
    route
  };
}
