// Builds public/avalanche-regions.json: the outlines of the avalanche bulletin regions of Slovenia (SI-1 … SI-16)
// and, of the bordering services, Carinthia (AT-02), Styria (AT-06) and Friuli Venezia Giulia (IT-36), only the
// regions on the Slovenian border; with names (Slovenian where EAWS has one), from the EAWS region set (CC0).
// Outlines are simplified to ~50 m, plenty at the map's zoom levels. The regions change rarely (Slovenia's last
// on 2025-08-01). Run when they do: node scripts/avalanche-regions.mjs
import { writeFile } from 'node:fs/promises';

const base = 'https://regions.avalanches.org';
const providers = ['SI', 'AT-02', 'AT-06', 'IT-36'];
// A neighbour region is on the border when its outline comes within ~1 km of a Slovenian region's.
const touching = 0.012;
const get = async url => {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.json();
};
const [names, english, ...sets] = await Promise.all([
  get(`${base}/micro-regions_names/sl.json`), get(`${base}/micro-regions_names/en.json`),
  ...providers.map(id => get(`${base}/micro-regions/${id}_micro-regions.geojson.json`)),
]);
// Douglas–Peucker on one ring, tolerance in degrees; rings keep at least 4 points.
function simplify(ring, tolerance) {
  if (ring.length <= 4) return ring;
  const keep = new Uint8Array(ring.length); keep[0] = keep[ring.length - 1] = 1;
  const stack = [[0, ring.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); const [x1, y1] = ring[a], [x2, y2] = ring[b];
    let far = -1, distance = tolerance;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = ring[i], dx = x2 - x1, dy = y2 - y1, length = Math.hypot(dx, dy);
      const d = length ? Math.abs(dy * x - dx * y + x2 * y1 - y2 * x1) / length : Math.hypot(x - x1, y - y1);
      if (d > distance) { far = i; distance = d; }
    }
    if (far >= 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  const out = ring.filter((_, i) => keep[i]);
  return out.length >= 4 ? out : ring;
}
const round = point => point.map(n => +n.toFixed(4));
const polygons = geometry => geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
const today = new Date().toISOString().slice(0, 10);
const current = ({ properties: p }) => (!p.start_date || p.start_date <= today) && (!p.end_date || p.end_date > today);
// Slovenia's outline points, in ~1 km grid cells, for a quick nearness test.
const cell = ([x, y]) => `${Math.floor(x / touching)},${Math.floor(y / touching)}`;
const near = new Set(sets[0].features.filter(current).flatMap(({ geometry }) => polygons(geometry).flat(2).map(cell)));
const onBorder = ({ geometry }) => polygons(geometry).flat(2).some(([x, y]) =>
  [-1, 0, 1].some(dx => [-1, 0, 1].some(dy => near.has(cell([x + dx * touching, y + dy * touching])))));
const features = sets.flatMap(({ features }, i) => features
  .filter(current)
  .filter(feature => i === 0 || onBorder(feature))
  .map(({ properties: { id }, geometry }) => {
    const name = names[id] ?? english[id];
    if (!name) throw new Error(`No name for ${id}`);
    const coordinates = polygons(geometry).map(polygon => polygon.map(ring => simplify(ring, 0.0005).map(round)));
    return { type: 'Feature', properties: { id, name, provider: providers[i] }, geometry: { type: 'MultiPolygon', coordinates } };
  }));
for (const provider of providers) if (!features.some(f => f.properties.provider === provider)) throw new Error(`No regions for ${provider}`);
features.sort((a, b) => a.properties.id.localeCompare(b.properties.id, 'en', { numeric: true }));
await writeFile(new URL('../public/avalanche-regions.json', import.meta.url), JSON.stringify({ type: 'FeatureCollection', features }));
for (const p of providers) console.log(`${p}: ${features.filter(f => f.properties.provider === p).map(f => f.properties.name).join(', ')}`);
