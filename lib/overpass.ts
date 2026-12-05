import { Asset, ASSET_TYPE_MAP, LINE_TYPES } from './types';

const OVERPASS_APIS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter'
];

const TIMEOUT_MS = 30000;
const USER_AGENT = 'Sightline/1.0 (+https://github.com/ni5arga/sightline)';

interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  bounds?: { minlat: number; minlon: number; maxlat: number; maxlon: number };
  geometry?: ({ lat: number; lon: number } | null)[];
  timestamp?: string;
  tags?: Record<string, string>;
}

const MAX_LINE_POINTS = 120;

function escapeValue(value: string): string {
  return value.replace(/[\\"]/g, '').replace(/[.*+?^${}()|[\]]/g, '\\\\$&');
}

function thin(points: [number, number][]): [number, number][] {
  if (points.length <= MAX_LINE_POINTS) return points;
  const step = (points.length - 1) / (MAX_LINE_POINTS - 1);
  const out: [number, number][] = [];
  for (let i = 0; i < MAX_LINE_POINTS; i++) out.push(points[Math.round(i * step)]);
  return out;
}

function round(n: number): number {
  return Math.round(n * 1e5) / 1e5;
}

interface OverpassResponse {
  elements: OverpassElement[];
}

function buildTagFilter(osmTags: Record<string, string | string[]>): string {
  const filters: string[] = [];
  
  for (const [key, value] of Object.entries(osmTags)) {
    if (Array.isArray(value)) {
      const regex = value.join('|');
      filters.push(`["${key}"~"${regex}",i]`);
    } else {
      filters.push(`["${key}"="${value}"]`);
    }
  }
  
  return filters.join('');
}

export function buildOverpassQuery(
  assetType: string,
  bbox: [number, number, number, number],
  operator?: string | null,
  areaId?: number | null
): string {
  const keys = assetType.split(',');
  const configs = keys.map((key) => {
    const config = ASSET_TYPE_MAP[key];
    if (!config) throw new Error(`Unknown asset type: ${key}`);
    return config;
  });

  const bboxStr = `${bbox[0]},${bbox[2]},${bbox[1]},${bbox[3]}`;
  const operatorFilter = operator ? `["operator"~"${escapeValue(operator)}",i]` : '';
  const locationFilter = areaId ? `(area:${areaId})` : `(${bboxStr})`;

  const unionParts: string[] = [];
  for (const config of configs) {
    const tagSets = Array.isArray(config.osmTags) ? config.osmTags : [config.osmTags];
    for (const osmTags of tagSets) {
      const tagFilter = buildTagFilter(osmTags);
      for (const kind of ['node', 'way', 'relation']) {
        unionParts.push(`  ${kind}${tagFilter}${operatorFilter}${locationFilter};`);
      }
    }
  }

  const wantsGeometry = keys.some((key) => LINE_TYPES.has(key));

  return `
[out:json][timeout:25][maxsize:50000000];
(
${unionParts.join('\n')}
);
${wantsGeometry ? 'out geom meta;' : 'out center meta;'}
`.trim();
}

export function buildMultiTypeQuery(
  bbox: [number, number, number, number],
  operator: string,
  areaId?: number | null
): string {
  const bboxStr = `${bbox[0]},${bbox[2]},${bbox[1]},${bbox[3]}`;
  
  let locationFilter = '';
  if (areaId) {
    locationFilter = `(area:${areaId})`;
  } else {
    locationFilter = `(${bboxStr})`;
  }
  
  const op = escapeValue(operator);
  const query = `
[out:json][timeout:25][maxsize:50000000];
(
  node["operator"~"${op}",i]${locationFilter};
  way["operator"~"${op}",i]${locationFilter};
  relation["operator"~"${op}",i]${locationFilter};
);
out center meta;
`.trim();

  return query;
}

async function fetchWithTimeout(url: string, options: RequestInit, timeout: number): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeout);
  
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    return response;
  } catch (error) {
    clearTimeout(timeoutId);
    throw error;
  }
}

export async function executeQuery(query: string, typeKeys: string[] = []): Promise<Asset[]> {
  let lastError: Error | null = null;

  for (let i = 0; i < OVERPASS_APIS.length; i++) {
    const apiEndpoint = OVERPASS_APIS[i];
    
    try {
      const response = await fetchWithTimeout(apiEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': USER_AGENT
        },
        body: `data=${encodeURIComponent(query)}`
      }, TIMEOUT_MS);

      if (!response.ok) {
        if (response.status === 429) {
          lastError = new Error(`Rate limited by ${apiEndpoint}`);
          if (i < OVERPASS_APIS.length - 1) {
            console.warn(`Rate limited by API ${i + 1}, trying next endpoint...`);
            continue;
          }
        } else {
          lastError = new Error(`Overpass busy: status ${response.status}`);
          if (i < OVERPASS_APIS.length - 1) {
            console.warn(`API ${i + 1} failed (${response.status}), trying next endpoint...`);
            continue;
          }
        }
        throw lastError;
      }

      const text = await response.text();
      let data: OverpassResponse;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error(`Overpass busy: ${apiEndpoint} sent a non-JSON reply`);
      }
      
      if (i > 0) {
        console.log(`Successfully fetched data from backup API endpoint ${i + 1}`);
      }
      
      return data.elements
        .map((el) => toAsset(el, typeKeys))
        .filter((a): a is Asset => a !== null);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      
      if (i < OVERPASS_APIS.length - 1) {
        console.warn(`API ${i + 1} failed: ${lastError.message}, trying next endpoint...`);
        continue;
      }
      
      throw lastError;
    }
  }

  throw lastError || new Error('All Overpass API endpoints failed');
}

function tagsMatch(tags: Record<string, string>, wanted: Record<string, string | string[]>): boolean {
  return Object.entries(wanted).every(([k, v]) => {
    const have = tags[k];
    if (have === undefined) return false;
    return Array.isArray(v) ? v.some((x) => x.toLowerCase() === have.toLowerCase()) : v === have;
  });
}

function matchType(tags: Record<string, string>, keys: string[]): string | null {
  for (const key of keys) {
    const config = ASSET_TYPE_MAP[key];
    if (!config) continue;
    const sets = Array.isArray(config.osmTags) ? config.osmTags : [config.osmTags];
    if (sets.some((set) => tagsMatch(tags, set))) return key;
  }
  return null;
}

function toAsset(el: OverpassElement, typeKeys: string[]): Asset | null {
  const tags = el.tags || {};
  let geometry: [number, number][] | undefined;

  if (el.geometry?.length) {
    const pts = el.geometry
      .filter((p): p is { lat: number; lon: number } => p !== null)
      .map((p) => [round(p.lat), round(p.lon)] as [number, number]);
    if (pts.length > 1) geometry = thin(pts);
  }

  let lat = el.lat ?? el.center?.lat;
  let lon = el.lon ?? el.center?.lon;

  if ((lat === undefined || lon === undefined) && geometry) {
    [lat, lon] = geometry[Math.floor(geometry.length / 2)];
  }
  if ((lat === undefined || lon === undefined) && el.bounds) {
    lat = (el.bounds.minlat + el.bounds.maxlat) / 2;
    lon = (el.bounds.minlon + el.bounds.maxlon) / 2;
  }
  if (lat === undefined || lon === undefined) return null;

  return {
    id: `${el.type}/${el.id}`,
    name: extractName(tags),
    type: pickType(tags, typeKeys),
    operator: tags.operator || null,
    lat,
    lon,
    tags,
    geometry,
    edited: el.timestamp,
  };
}

function pickType(tags: Record<string, string>, typeKeys: string[]): string {
  const guessed = extractType(tags);
  if (guessed !== 'infrastructure' && guessed !== 'building' && !guessed.startsWith('tower:')) return guessed;
  return matchType(tags, typeKeys) ?? guessed;
}

function extractName(tags: Record<string, string>): string {
  return tags.name || 
         tags['name:en'] || 
         tags.ref || 
         tags.description ||
         tags.operator ||
         'Unnamed';
}

function extractType(tags: Record<string, string>): string {
  if (tags['tower:type']) return `tower:${tags['tower:type']}`;
  if (tags.building === 'data_centre') return 'data_center';
  if (tags.power === 'plant') return 'power_plant';
  if (tags.power === 'substation') return 'substation';
  if (tags.power === 'generator') {
    if (tags['generator:source']) return tags['generator:source'];
    return 'generator';
  }
  if (tags.aeroway === 'aerodrome') return 'airport';
  if (tags.aeroway === 'helipad') return 'helipad';
  if (tags.man_made === 'tower') return 'tower';
  if (tags.man_made === 'communications_tower') return 'cell_tower';
  if (tags.man_made === 'surveillance' && tags['surveillance:type'] === 'camera') return 'surveillance_camera';
  if (tags.man_made === 'surveillance') return 'surveillance';
  if (tags.man_made === 'antenna') return 'antenna';
  if (tags.man_made === 'mast') return 'mast';
  if (tags.man_made === 'pipeline') return 'pipeline';
  if (tags.power === 'line') return 'power_line';
  if (tags.aeroway === 'runway') return 'runway';
  if (tags.aeroway === 'taxiway') return 'taxiway';
  if (tags.aerialway) return tags.aerialway;
  if (tags.landuse === 'port') return 'port';
  if (tags.harbour) return 'harbour';
  if (tags.building === 'warehouse') return 'warehouse';
  if (tags.landuse === 'railway') return 'railyard';
  if (tags.landuse === 'military') return 'military';
  if (tags.landuse === 'industrial') return 'industrial';
  if (tags.amenity === 'prison') return 'prison';
  if (tags.amenity === 'hospital') return 'hospital';
  if (tags.amenity === 'embassy') return 'embassy';
  if (tags.waterway === 'dam') return 'dam';
  if (tags.building === 'industrial') return 'factory';
  if (tags.building) return 'building';
  
  return 'infrastructure';
}

export function calculateStats(assets: Asset[]): { 
  total: number; 
  operators: Record<string, number>; 
  types: Record<string, number> 
} {
  const operators: Record<string, number> = {};
  const types: Record<string, number> = {};

  for (const asset of assets) {
    const op = asset.operator || 'Unknown';
    operators[op] = (operators[op] || 0) + 1;
    
    types[asset.type] = (types[asset.type] || 0) + 1;
  }

  return {
    total: assets.length,
    operators,
    types
  };
}
