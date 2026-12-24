// How well an OSM trail's name fits a WTA hike's name. Used to confirm that
// a route found by shape is the hike's own trail, and to prefer that trail
// when two routes reach the same place (Mailbox Peak's new and old trails).

/** Words that say nothing about which trail it is */
const STOP = new Set([
  'trail',
  'trailhead',
  'tr',
  'route',
  'via',
  'the',
  'to',
  'and',
  'of',
  'no',
  'winter',
  'snowshoe'
]);

/**
 * Words many trails share: a hike isn't confirmed by "lake" alone, and an
 * OSM name may add them ("Dickerman Mountain Trail" for "Mount Dickerman").
 */
const GENERIC = new Set([
  'lake',
  'lakes',
  'mount',
  'mountain',
  'peak',
  'falls',
  'ridge',
  'loop',
  'pond',
  'creek',
  'river',
  'basin',
  'hill',
  'ice',
  'caves',
  'point',
  'pass',
  'park',
  'ledge',
  'way',
  'road',
  'forest',
  'national'
]);

/** OSM spells out some numbers WTA writes as digits ("Lake Twenty Two") */
const NUMBERS: Record<string, string> = { '22': 'twenty two', '4': 'four' };

export function nameWords(name: string | undefined): string[] {
  return (name || '')
    .toLowerCase()
    .replace(/#\s*\d+/g, ' ') // trail numbers: "Trail #700"
    .replace(/\b(22|4)\b/g, (n) => NUMBERS[n])
    .replace(/\bmt\b\.?/g, 'mount')
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w));
}

/** The words of a hike's name that pick out its trail ("si", "annette") */
export const distinctiveWords = (name: string): string[] =>
  nameWords(name).filter((w) => !GENERIC.has(w));

/**
 * - own: shares a distinctive word and adds none ("Mount Si Trail" for
 *   "Mount Si")
 * - other-branch: shares one but adds its own ("Old Si Trail" for "Mount
 *   Si", "Mailbox Peak Old Trail" for "Mailbox Peak"): the hike's name, but
 *   probably another way up
 * - none: no distinctive word in common, or no name
 */
export type NameFit = 'own' | 'other-branch' | 'none';

export function nameFit(hikeName: string, wayName?: string): NameFit {
  const want = new Set(distinctiveWords(hikeName));
  const hike = new Set(nameWords(hikeName));
  const words = nameWords(wayName);
  if (!words.some((w) => want.has(w))) return 'none';
  const extra = words.some((w) => !hike.has(w) && !GENERIC.has(w));
  return extra ? 'other-branch' : 'own';
}

/** A WTA page for a snow-season route ("Snow Lake (snowshoe)") */
export const isWinterRoute = (slug: string, name: string): boolean =>
  /snowshoe|winter|ski\b/i.test(`${slug} ${name}`);
