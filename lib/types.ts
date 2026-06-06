export interface ParsedQuery {
  type: string | null;
  operator: string | null;
  region: string | null;
  country: string | null;
  near: string | null;
  radius: number;
  raw: string;
}

export interface GeoResult {
  displayName: string;
  lat: number;
  lon: number;
  boundingBox: [number, number, number, number];
  type: string;
  importance: number;
  osmType?: string;
  osmId?: number;
  addressComponents: {
    country?: string;
    state?: string;
    city?: string;
  };
}

export interface Asset {
  id: string;
  name: string;
  type: string;
  operator: string | null;
  lat: number;
  lon: number;
  tags: Record<string, string>;
}

export interface SearchResult {
  results: Asset[];
  stats: {
    total: number;
    operators: Record<string, number>;
    types: Record<string, number>;
  };
  bounds: [number, number, number, number] | null;
  query: ParsedQuery;
}

export interface SearchError {
  error: string;
  code: string;
}


export { ASSET_TYPE_MAP, OPERATOR_ALIASES, type AssetTypeConfig } from './asset-types';
