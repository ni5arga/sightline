"use client";

/**
 * MapView Component
 *
 * Interactive map display with marker clustering optimized for large datasets (10K+ markers).
 * Uses Leaflet with leaflet.markercluster for performance. Features adaptive configuration
 * based on dataset size, lazy popup rendering, and graceful degradation for tile failures.
 */

import { useEffect, useRef, useCallback, useMemo, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "leaflet.markercluster";
import "leaflet.markercluster/dist/MarkerCluster.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";
import { HeatLayer } from "leaflet.heat";
import type { Asset } from "@/lib/types";
import AssetInfoModal from "./AssetInfoModal";
import { formatKm, haversine } from "@/lib/format";

interface MapViewProps {
  results: Asset[];
  bounds: [number, number, number, number] | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  filterOperator: string | null;
  filterType: string | null;
  fitToBounds?: boolean;
  onAreaSearch?: ((bbox: [number, number, number, number]) => void) | null;
}

type MapTool = "box" | "measure" | null;

function escapeHtml(text: string): string {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

interface LayerConfig {
  readonly url: string;
  readonly attribution: string;
  readonly name: string;
  readonly maxZoom: number;
  readonly label: string;
  readonly fallbackUrl?: string;
  readonly subdomains?: string;
}

const LAYERS: Readonly<Record<string, LayerConfig>> = Object.freeze({
  osm: {
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    name: "osm",
    label: "Street",
    maxZoom: 19,
  },
  satellite: {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution:
      '&copy; <a href="https://www.esri.com/">Esri</a> &mdash; Esri, Maxar, Earthstar Geographics',
    name: "satellite",
    label: "Satellite",
    maxZoom: 19,
    fallbackUrl:
      "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}",
  },
  terrain: {
    url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
    attribution:
      '&copy; <a href="https://opentopomap.org">OpenTopoMap</a> (<a href="https://creativecommons.org/licenses/by-sa/3.0/">CC-BY-SA</a>)',
    name: "terrain",
    label: "Terrain",
    maxZoom: 17,
    subdomains: "abc",
    fallbackUrl:
      "https://tiles.stadiamaps.com/tiles/stamen_terrain/{z}/{x}/{y}.png",
  },
});

const DEFAULT_LAYER_KEY = "osm" as const;
const LAYER_STORAGE_KEY = "sightline-map-layer" as const;
const TRANSPARENT_TILE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const TILE_ERROR_THRESHOLD = 5;

function getStoredLayerPreference(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = localStorage.getItem(LAYER_STORAGE_KEY);
    if (stored && stored in LAYERS) {
      return stored;
    }
    return null;
  } catch {
    return null;
  }
}

function setStoredLayerPreference(layerKey: string): void {
  if (typeof window === "undefined") return;
  if (!(layerKey in LAYERS)) return;
  try {
    localStorage.setItem(LAYER_STORAGE_KEY, layerKey);
  } catch {}
}

const DEFAULT_CENTER: L.LatLngExpression = [20, 0];
const DEFAULT_ZOOM = 2;
const SELECTED_ZOOM = 14;

const CLUSTER_THRESHOLDS = {
  SMALL: 100,
  MEDIUM: 1000,
  LARGE: 10000,
  MASSIVE: 50000,
} as const;

interface ClusterConfig {
  readonly chunkInterval: number;
  readonly chunkDelay: number;
  readonly maxClusterRadius: number;
  readonly disableClusteringAtZoom: number;
  readonly animate: boolean;
  readonly animateAddingMarkers: boolean;
  readonly spiderfyDistanceMultiplier: number;
}

const CLUSTER_CONFIGS: Readonly<Record<string, ClusterConfig>> = Object.freeze({
  small: {
    chunkInterval: 100,
    chunkDelay: 25,
    maxClusterRadius: 40,
    disableClusteringAtZoom: 17,
    animate: true,
    animateAddingMarkers: true,
    spiderfyDistanceMultiplier: 1.5,
  },
  medium: {
    chunkInterval: 150,
    chunkDelay: 50,
    maxClusterRadius: 50,
    disableClusteringAtZoom: 18,
    animate: true,
    animateAddingMarkers: false,
    spiderfyDistanceMultiplier: 1.2,
  },
  large: {
    chunkInterval: 200,
    chunkDelay: 75,
    maxClusterRadius: 60,
    disableClusteringAtZoom: 19,
    animate: true,
    animateAddingMarkers: false,
    spiderfyDistanceMultiplier: 1,
  },
  massive: {
    chunkInterval: 300,
    chunkDelay: 100,
    maxClusterRadius: 80,
    disableClusteringAtZoom: 19,
    animate: false,
    animateAddingMarkers: false,
    spiderfyDistanceMultiplier: 0.8,
  },
});

function getClusterConfig(markerCount: number): ClusterConfig {
  if (markerCount < CLUSTER_THRESHOLDS.SMALL) {
    return CLUSTER_CONFIGS.small;
  } else if (markerCount < CLUSTER_THRESHOLDS.MEDIUM) {
    return CLUSTER_CONFIGS.medium;
  } else if (markerCount < CLUSTER_THRESHOLDS.LARGE) {
    return CLUSTER_CONFIGS.large;
  }
  return CLUSTER_CONFIGS.massive;
}

function isValidCoordinate(lat: number, lon: number): boolean {
  return (
    typeof lat === "number" &&
    typeof lon === "number" &&
    !Number.isNaN(lat) &&
    !Number.isNaN(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

function formatClusterCount(count: number): string {
  if (count < 1000) {
    return String(count);
  } else if (count < 10000) {
    return `${(count / 1000).toFixed(1)}K`;
  } else if (count < 1000000) {
    return `${Math.round(count / 1000)}K`;
  } else {
    return `${(count / 1000000).toFixed(1)}M`;
  }
}

type ClusterSize = "small" | "medium" | "large" | "xlarge";

function getClusterSize(count: number): ClusterSize {
  if (count < 10) return "small";
  if (count < 100) return "medium";
  if (count < 1000) return "large";
  return "xlarge";
}

const CLUSTER_DIMENSIONS: Readonly<Record<ClusterSize, number>> = Object.freeze(
  {
    small: 30,
    medium: 40,
    large: 50,
    xlarge: 60,
  },
);

const defaultIcon = L.divIcon({
  className: "marker-default",
  html: '<div class="marker-pin"></div>',
  iconSize: [12, 12],
  iconAnchor: [6, 6],
  popupAnchor: [0, -6],
});

const selectedIcon = L.divIcon({
  className: "marker-selected",
  html: '<div class="marker-pin selected"></div>',
  iconSize: [16, 16],
  iconAnchor: [8, 8],
  popupAnchor: [0, -8],
});

const blueDotIcon = L.divIcon({
  className: "marker-bluedot",
  html: '<div style="background:#2196f3;border-radius:50%;width:12px;height:12px;border:2px solid #111;"></div>',
  iconSize: [16, 16],
  iconAnchor: [8, 8],
  popupAnchor: [0, -8],
});

export default function MapView({
  results,
  bounds,
  selectedId,
  onSelect,
  filterOperator,
  filterType,
  fitToBounds = true,
  onAreaSearch = null,
}: MapViewProps) {
  const [showClusters, setShowClusters] = useState(true);
  const [showHeat, setShowHeat] = useState(false);
  const [tool, setTool] = useState<MapTool>(null);
  const [measurePoints, setMeasurePoints] = useState<[number, number][]>([]);
  const [showAreaButton, setShowAreaButton] = useState(false);
  const linesRef = useRef<Map<string, L.Polyline>>(new Map());
  const linesLayerRef = useRef<L.LayerGroup | null>(null);
  const heatLayerRef = useRef<L.Layer | null>(null);
  const measureLayerRef = useRef<L.LayerGroup | null>(null);
  const userMovedRef = useRef(false);
  const [modalAsset, setModalAsset] = useState<Asset | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const prevShowClustersRef = useRef<boolean>(true);
  const mapRef = useRef<L.Map | null>(null);
  const markersRef = useRef<Map<string, L.Marker>>(new Map());
  const markerClusterRef = useRef<L.MarkerClusterGroup | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const layerControlRef = useRef<L.Control.Layers | null>(null);
  const tileLayersRef = useRef<Map<string, L.TileLayer>>(new Map());
  const activeLayerRef = useRef<string>("osm");
  const isMapMountedRef = useRef<boolean>(true);
  const selectionSourceRef = useRef<"marker" | "external" | null>(null);
  const prevSelectedIdRef = useRef<string | null>(null);
  const hasNavigatedToSelectionRef = useRef<boolean>(false);
  const userInteractingRef = useRef<boolean>(false);
  const resultsRef = useRef<Asset[]>(results);

  useEffect(() => {
    resultsRef.current = results;
  }, [results]);

  const filteredResults = useMemo(() => {
    let filtered = results;

    if (filterOperator) {
      filtered = filtered.filter((r) => r.operator === filterOperator);
    }

    if (filterType) {
      filtered = filtered.filter((r) => r.type === filterType);
    }

    return filtered;
  }, [results, filterOperator, filterType]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    isMapMountedRef.current = true;

    const map = L.map(containerRef.current, {
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      zoomControl: true,
      attributionControl: true,
    });

    const createTileLayer = (key: string, config: LayerConfig): L.TileLayer => {
      const layer = L.tileLayer(config.url, {
        attribution: config.attribution,
        maxZoom: config.maxZoom,
        subdomains: config.subdomains ?? "abc",
        errorTileUrl: TRANSPARENT_TILE,
        crossOrigin: "anonymous",
      });

      let errorCount = 0;
      let hasSwitchedToFallback = false;

      layer.on("tileerror", () => {
        errorCount++;
        if (errorCount >= TILE_ERROR_THRESHOLD && config.fallbackUrl && !hasSwitchedToFallback) {
          hasSwitchedToFallback = true;
          layer.setUrl(config.fallbackUrl);
          errorCount = 0;
        }
      });

      layer.on("tileload", () => {
        errorCount = 0;
      });

      return layer;
    };

    const tileLayers = new Map<string, L.TileLayer>();
    const baseLayers: Record<string, L.TileLayer> = {};

    Object.entries(LAYERS).forEach(([key, config]) => {
      const layer = createTileLayer(key, config);
      tileLayers.set(key, layer);
      baseLayers[config.label] = layer;
    });

    tileLayersRef.current = tileLayers;

    const storedLayer = getStoredLayerPreference();
    const initialLayerKey =
      storedLayer && tileLayers.has(storedLayer)
        ? storedLayer
        : DEFAULT_LAYER_KEY;
    const initialLayer = tileLayers.get(initialLayerKey);

    if (initialLayer) {
      initialLayer.addTo(map);
      activeLayerRef.current = initialLayerKey;
    }

    const layerControl = L.control.layers(
      baseLayers,
      {},
      {
        position: "topleft",
        collapsed: true,
      },
    );

    layerControl.addTo(map);
    layerControlRef.current = layerControl;

    const handleBaseLayerChange = (e: L.LayersControlEvent) => {
      for (const [key, config] of Object.entries(LAYERS)) {
        if (e.name === config.label) {
          activeLayerRef.current = key;
          setStoredLayerPreference(key);
          break;
        }
      }
    };

    map.on("baselayerchange", handleBaseLayerChange);

    map.zoomControl.setPosition("topright");

    const handleInteractionStart = () => {
      userInteractingRef.current = true;
    };
    const handleInteractionEnd = () => {
      setTimeout(() => {
        userInteractingRef.current = false;
      }, 100);
    };

    const handleMoveEnd = () => {
      handleInteractionEnd();
      const openPopup = map.getPane("popupPane")?.querySelector(".leaflet-popup");
      if (openPopup) {
        const currentMarkers = markersRef.current;
        for (const [, marker] of currentMarkers) {
          if (marker.isPopupOpen()) {
            const markerLatLng = marker.getLatLng();
            const bounds = map.getBounds();
            if (!bounds.contains(markerLatLng)) {
              marker.closePopup();
            }
            break;
          }
        }
      }
    };

    linesLayerRef.current = L.layerGroup().addTo(map);
    measureLayerRef.current = L.layerGroup().addTo(map);

    const markUserMoved = () => {
      userMovedRef.current = true;
    };
    const handleUserMoveEnd = () => {
      if (userMovedRef.current) setShowAreaButton(true);
    };
    map.on("dragstart", markUserMoved);
    map.getContainer().addEventListener("wheel", markUserMoved, { passive: true });
    map.on("moveend", handleUserMoveEnd);

    map.on("dragstart", handleInteractionStart);
    map.on("zoomstart", handleInteractionStart);
    map.on("dragend", handleMoveEnd);
    map.on("zoomend", handleMoveEnd);

    const handlePopupClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      const button = target.closest(".popup-more-info-btn") as HTMLButtonElement;
      if (button) {
        const assetId = button.getAttribute("data-asset-id");
        if (assetId) {
          const asset = resultsRef.current.find((r) => r.id === assetId);
          if (asset) {
            setModalAsset(asset);
            setIsModalOpen(true);
          }
        }
      }
    };

    document.addEventListener("click", handlePopupClick);

    mapRef.current = map;

    return () => {
      isMapMountedRef.current = false;
      document.removeEventListener("click", handlePopupClick);
      map.off("baselayerchange", handleBaseLayerChange);
      map.off("dragstart", handleInteractionStart);
      map.off("zoomstart", handleInteractionStart);
      map.off("dragend", handleMoveEnd);
      map.off("zoomend", handleMoveEnd);
      map.off("dragstart", markUserMoved);
      map.off("moveend", handleUserMoveEnd);
      map.getContainer().removeEventListener("wheel", markUserMoved);
      tileLayersRef.current.forEach((layer) => {
        layer.off();
        layer.remove();
      });
      tileLayersRef.current.clear();
      if (markerClusterRef.current) {
        markerClusterRef.current.clearLayers();
        markerClusterRef.current = null;
      }
      map.remove();
      mapRef.current = null;
      layerControlRef.current = null;
    };
  }, []);

  const createPopupContent = useCallback((asset: Asset): string => {
    const safeName = escapeHtml(asset.name);
    const safeType = escapeHtml(asset.type);
    const safeOperator = asset.operator ? escapeHtml(asset.operator) : null;

    const isMobile = typeof window !== 'undefined' && window.innerWidth <= 768;
    const maxTags = isMobile ? 3 : 5;
    
    const tags = Object.entries(asset.tags)
      .slice(0, maxTags)
      .map(
        ([k, v]) =>
          `<tr><td class="popup-key">${escapeHtml(k)}</td><td class="popup-value">${escapeHtml(String(v))}</td></tr>`,
      )
      .join("");

    return `
      <div class="map-popup">
        <div class="popup-title">${safeName}</div>
        <div class="popup-type">${safeType}</div>
        ${safeOperator ? `<div class="popup-operator">${safeOperator}</div>` : ""}
        <div class="popup-coords">${asset.lat.toFixed(5)}, ${asset.lon.toFixed(5)}</div>
        ${tags ? `<table class="popup-tags">${tags}</table>` : ""}
        <div class="popup-links">
          <button class="popup-more-info-btn" data-asset-id="${escapeHtml(asset.id)}">More Info</button>
          <a class="popup-osm-link" href="https://www.openstreetmap.org/${asset.id}" target="_blank" rel="noopener noreferrer">View on OSM</a>
          <a class="popup-osm-link" href="https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${asset.lat},${asset.lon}" target="_blank" rel="noopener noreferrer">Street View</a>
        </div>
      </div>
    `;
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const currentMarkers = markersRef.current;

    if (markerClusterRef.current) {
      try {
        markerClusterRef.current.clearLayers();
        if (map.hasLayer(markerClusterRef.current)) {
          map.removeLayer(markerClusterRef.current);
        }
      } catch {}
      markerClusterRef.current = null;
    }

    currentMarkers.forEach((marker) => {
      try {
        marker.off();
        if (map.hasLayer(marker)) map.removeLayer(marker);
      } catch {}
    });
    currentMarkers.clear();
    linesLayerRef.current?.clearLayers();
    linesRef.current.clear();
    if (heatLayerRef.current) {
      map.removeLayer(heatLayerRef.current);
      heatLayerRef.current = null;
    }

    const validResults = filteredResults.filter((asset) =>
      isValidCoordinate(asset.lat, asset.lon),
    );

    if (validResults.length === 0) {
      return;
    }

    const popupOptions = (): L.PopupOptions => ({
      maxWidth: window.innerWidth < 768 ? Math.min(window.innerWidth - 60, 280) : 300,
      minWidth: window.innerWidth < 768 ? Math.min(window.innerWidth - 60, 250) : 200,
      maxHeight: window.innerWidth < 768 ? Math.floor(window.innerHeight * 0.5) : 400,
      className: "dark-popup",
      autoPan: true,
      autoPanPadding: [30, 80],
      keepInView: false,
    });

    const lineAssets = showHeat ? [] : validResults.filter((a) => a.geometry);
    for (const asset of lineAssets) {
      const line = L.polyline(asset.geometry!, {
        color: "#58a6ff",
        weight: 3,
        opacity: 0.85,
      });
      line.bindPopup(() => createPopupContent(asset), popupOptions());
      line.on("click", () => {
        if (!isMapMountedRef.current) return;
        selectionSourceRef.current = "marker";
        onSelect(asset.id);
      });
      linesLayerRef.current?.addLayer(line);
      linesRef.current.set(asset.id, line);
    }
    const pointResults = showHeat ? validResults : validResults.filter((a) => !a.geometry);

    if (showHeat) {
      const heat = new HeatLayer(
        pointResults.map((a) => [a.lat, a.lon, 0.6] as [number, number, number]),
        {
          radius: pointResults.length > 5000 ? 12 : 18,
          blur: 15,
          minOpacity: 0.3,
          gradient: { 0.3: "#1f6feb", 0.6: "#58a6ff", 0.8: "#d29922", 1: "#f85149" },
        },
      ) as unknown as L.Layer;
      heat.addTo(map);
      heatLayerRef.current = heat;
    } else if (showClusters) {
      const config = getClusterConfig(validResults.length);
      const markerCluster = L.markerClusterGroup({
        chunkedLoading: true,
        chunkInterval: config.chunkInterval,
        chunkDelay: config.chunkDelay,
        showCoverageOnHover: false,
        spiderfyOnMaxZoom: true,
        spiderfyDistanceMultiplier: config.spiderfyDistanceMultiplier,
        disableClusteringAtZoom: config.disableClusteringAtZoom,
        maxClusterRadius: config.maxClusterRadius,
        animate: config.animate,
        animateAddingMarkers: config.animateAddingMarkers,
        removeOutsideVisibleBounds: true,
        spiderLegPolylineOptions: {
          weight: 1.5,
          color: "#30363d",
          opacity: 0.6,
        },
        iconCreateFunction: (cluster) => {
          const count = cluster.getChildCount();
          const size = getClusterSize(count);
          const dimensions = CLUSTER_DIMENSIONS[size];
          const formattedCount = formatClusterCount(count);
          return L.divIcon({
            html: `<div class=\"cluster-icon\" role=\"img\" aria-label=\"${count} markers in this cluster\"><span>${formattedCount}</span></div>`,
            className: `marker-cluster marker-cluster-${size}`,
            iconSize: L.point(dimensions, dimensions),
          });
        },
      });
      markerClusterRef.current = markerCluster;
      const markersToAdd: L.Marker[] = [];
      for (const asset of pointResults) {
        try {
          const marker = L.marker([asset.lat, asset.lon], {
            icon: defaultIcon,
            keyboard: true,
          });
          marker.bindPopup(() => createPopupContent(asset), {
            maxWidth:
              typeof window !== "undefined" && window.innerWidth < 768
                ? Math.min(window.innerWidth - 60, 280)
                : 300,
            minWidth:
              typeof window !== "undefined" && window.innerWidth < 768
                ? Math.min(window.innerWidth - 60, 250)
                : 200,
            maxHeight:
              typeof window !== "undefined" && window.innerWidth < 768
                ? Math.floor(window.innerHeight * 0.5)
                : 400,
            className: "dark-popup",
            autoPan: true,
            autoPanPadding: [30, 80],
            keepInView: false,
          });
          marker.on("click", () => {
            if (!isMapMountedRef.current) return;
            selectionSourceRef.current = "marker";
            hasNavigatedToSelectionRef.current = true;
            onSelect(asset.id);
          });
          markersToAdd.push(marker);
          currentMarkers.set(asset.id, marker);
        } catch {
          if (process.env.NODE_ENV === "development") {
            console.warn(`Failed to create marker for asset: ${asset.id}`);
          }
        }
      }
      if (markersToAdd.length > 0) {
        try {
          markerCluster.addLayers(markersToAdd);
        } catch {
          markersToAdd.forEach((marker) => {
            try {
              markerCluster.addLayer(marker);
            } catch {}
          });
        }
      }
      if (markerCluster && isMapMountedRef.current) {
        map.addLayer(markerCluster);
      }
    } else {
      for (const asset of pointResults) {
        try {
          const marker = L.marker([asset.lat, asset.lon], {
            icon: blueDotIcon,
            keyboard: true,
          });
          marker.bindPopup(() => createPopupContent(asset), {
            maxWidth:
              typeof window !== "undefined" && window.innerWidth < 768
                ? Math.min(window.innerWidth - 60, 280)
                : 300,
            minWidth:
              typeof window !== "undefined" && window.innerWidth < 768
                ? Math.min(window.innerWidth - 60, 250)
                : 200,
            maxHeight:
              typeof window !== "undefined" && window.innerWidth < 768
                ? Math.floor(window.innerHeight * 0.5)
                : 400,
            className: "dark-popup",
            autoPan: true,
            autoPanPadding: [30, 80],
            keepInView: false,
          });
          marker.on("click", () => {
            if (!isMapMountedRef.current) return;
            selectionSourceRef.current = "marker";
            hasNavigatedToSelectionRef.current = true;
            onSelect(asset.id);
          });
          marker.addTo(map);
          currentMarkers.set(asset.id, marker);
        } catch {
          if (process.env.NODE_ENV === "development") {
            console.warn(`Failed to create marker for asset: ${asset.id}`);
          }
        }
      }
    }

    const isJustTogglingClusters = prevShowClustersRef.current !== showClusters && filteredResults.length === validResults.length;
    prevShowClustersRef.current = showClusters;

    if (bounds && validResults.length > 0 && !isJustTogglingClusters && fitToBounds) {
      try {
        const latLngBounds = L.latLngBounds(
          [bounds[0], bounds[2]],
          [bounds[1], bounds[3]],
        );
        if (latLngBounds.isValid()) {
          map.fitBounds(latLngBounds, {
            padding: [50, 50],
            maxZoom: 12,
            animate: validResults.length < CLUSTER_THRESHOLDS.LARGE,
          });
          map.once("moveend", () => {
            userMovedRef.current = false;
            setShowAreaButton(false);
          });
        }
      } catch {}
    }

    return () => {
      currentMarkers.forEach((marker) => {
        try {
          marker.off();
          if (map.hasLayer(marker)) map.removeLayer(marker);
        } catch {}
      });
      if (markerClusterRef.current) {
        try {
          markerClusterRef.current.clearLayers();
          if (map.hasLayer(markerClusterRef.current)) {
            map.removeLayer(markerClusterRef.current);
          }
        } catch {}
      }
    };
  }, [filteredResults, bounds, onSelect, createPopupContent, showClusters, showHeat, fitToBounds]);

  useEffect(() => {
    setShowAreaButton(false);
    userMovedRef.current = false;
  }, [bounds]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !isMapMountedRef.current) return;

    const prevSelectedId = prevSelectedIdRef.current;
    const selectionSource = selectionSourceRef.current;
    const isNewSelection = prevSelectedId !== selectedId;

    if (isNewSelection) {
      hasNavigatedToSelectionRef.current = false;
    }

    linesRef.current.forEach((line, id) => {
      line.setStyle(id === selectedId ? { color: "#f0f6fc", weight: 5 } : { color: "#58a6ff", weight: 3 });
    });
    if (selectedId && isNewSelection && linesRef.current.has(selectedId)) {
      const line = linesRef.current.get(selectedId)!;
      line.bringToFront();
      if (selectionSourceRef.current === "marker") {
        selectionSourceRef.current = null;
      } else {
        map.fitBounds(line.getBounds(), { padding: [60, 60], maxZoom: 15 });
        map.once("moveend", () => {
          if (isMapMountedRef.current) line.openPopup(line.getCenter());
        });
      }
      markersRef.current.forEach((marker) => {
        try {
          marker.setIcon(showClusters ? defaultIcon : blueDotIcon);
        } catch {}
      });
      prevSelectedIdRef.current = selectedId;
      return;
    }

    const currentMarkers = markersRef.current;

    currentMarkers.forEach((marker, id) => {
      try {
        if (id === selectedId) {
          marker.setIcon(selectedIcon);
        } else {
          marker.setIcon(showClusters ? defaultIcon : blueDotIcon);
        }
      } catch {}
    });

    if (prevSelectedId && isNewSelection) {
      const prevMarker = currentMarkers.get(prevSelectedId);
      if (prevMarker?.isPopupOpen()) {
        prevMarker.closePopup();
      }
    }

    if (selectedId && isNewSelection) {
      const selectedMarker = currentMarkers.get(selectedId);
      const isMarkerClick = selectionSource === "marker";
      const isMobile = window.innerWidth <= 768;

      if (selectedMarker) {
        if (isMarkerClick) {
          selectionSourceRef.current = null;
        }
        
        if (isMarkerClick) {
          hasNavigatedToSelectionRef.current = true;
        } else if (!userInteractingRef.current || isMobile) {
          const latLng = selectedMarker.getLatLng();
          hasNavigatedToSelectionRef.current = true;

          const markerCluster = markerClusterRef.current;
          
          if (markerCluster && map.hasLayer(markerCluster) && showClusters) {
            const visibleLayer = markerCluster.getVisibleParent(selectedMarker);
            const isInCollapsedCluster = visibleLayer !== selectedMarker;
            const isInViewport = map.getBounds().contains(latLng);
            
            if (isInCollapsedCluster || !isInViewport) {
              markerCluster.zoomToShowLayer(selectedMarker, () => {
                setTimeout(() => {
                  if (isMapMountedRef.current && selectedMarker) {
                    selectedMarker.openPopup();
                  }
                }, isMobile ? 200 : 100);
              });
            } else {
              const currentZoom = map.getZoom();
              const targetZoom = Math.max(currentZoom, SELECTED_ZOOM);
              const containerSize = map.getSize();
              const offsetY = isMobile ? containerSize.y * 0.35 : containerSize.y * 0.2;
              const targetPoint = map.project(latLng, targetZoom);
              const offsetPoint = L.point(
                targetPoint.x,
                targetPoint.y - offsetY,
              );
              const offsetLatLng = map.unproject(offsetPoint, targetZoom);

              map.flyTo(offsetLatLng, targetZoom, {
                animate: true,
                duration: isMobile ? 1.0 : 0.8,
              });

              map.once("moveend", () => {
                setTimeout(() => {
                  if (isMapMountedRef.current && selectedMarker) {
                    selectedMarker.openPopup();
                  }
                }, isMobile ? 100 : 0);
              });
            }
          } else {
            const currentZoom = map.getZoom();
            const targetZoom = Math.max(currentZoom, SELECTED_ZOOM);
            const containerSize = map.getSize();
            const offsetY = isMobile ? containerSize.y * 0.35 : containerSize.y * 0.2;
            const targetPoint = map.project(latLng, targetZoom);
            const offsetPoint = L.point(
              targetPoint.x,
              targetPoint.y - offsetY,
            );
            const offsetLatLng = map.unproject(offsetPoint, targetZoom);

            map.flyTo(offsetLatLng, targetZoom, {
              animate: true,
              duration: isMobile ? 1.0 : 0.8,
            });

            map.once("moveend", () => {
              setTimeout(() => {
                if (isMapMountedRef.current && selectedMarker) {
                  selectedMarker.openPopup();
                }
              }, isMobile ? 100 : 0);
            });
          }
        }
      }
    }

    prevSelectedIdRef.current = selectedId;
  }, [selectedId, showClusters]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const container = map.getContainer();
    container.classList.toggle("map-tool-active", tool !== null);

    if (tool === "box") {
      map.dragging.disable();
      let start: L.LatLng | null = null;
      let rect: L.Rectangle | null = null;

      const down = (e: L.LeafletMouseEvent) => {
        start = e.latlng;
        rect = L.rectangle(L.latLngBounds(start, start), {
          color: "#58a6ff",
          weight: 1.5,
          dashArray: "4 4",
          fillOpacity: 0.08,
        }).addTo(map);
      };
      const move = (e: L.LeafletMouseEvent) => {
        if (start && rect) rect.setBounds(L.latLngBounds(start, e.latlng));
      };
      const up = () => {
        if (!start || !rect) return;
        const b = rect.getBounds();
        rect.remove();
        start = null;
        rect = null;
        setTool(null);
        const sw = b.getSouthWest();
        const ne = b.getNorthEast();
        if (Math.abs(ne.lat - sw.lat) < 0.0005 || Math.abs(ne.lng - sw.lng) < 0.0005) return;
        onAreaSearch?.([sw.lat, sw.lng, ne.lat, ne.lng]);
      };

      map.on("mousedown", down);
      map.on("mousemove", move);
      map.on("mouseup", up);
      return () => {
        map.off("mousedown", down);
        map.off("mousemove", move);
        map.off("mouseup", up);
        rect?.remove();
        map.dragging.enable();
      };
    }

    if (tool === "measure") {
      map.doubleClickZoom.disable();
      const click = (e: L.LeafletMouseEvent) => {
        setMeasurePoints((pts) => [...pts, [e.latlng.lat, e.latlng.lng]]);
      };
      map.on("click", click);
      return () => {
        map.off("click", click);
        map.doubleClickZoom.enable();
      };
    }
  }, [tool, onAreaSearch]);

  useEffect(() => {
    const layer = measureLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (measurePoints.length === 0) return;
    L.polyline(measurePoints, { color: "#f0f6fc", weight: 2, dashArray: "6 4", interactive: false }).addTo(layer);
    for (const p of measurePoints) {
      L.circleMarker(p, { radius: 4, color: "#f0f6fc", weight: 2, fillColor: "#58a6ff", fillOpacity: 1, interactive: false }).addTo(layer);
    }
  }, [measurePoints]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setTool(null);
      setMeasurePoints([]);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const measuredKm = measurePoints.reduce(
    (sum, p, i) => (i === 0 ? 0 : sum + haversine(measurePoints[i - 1], p)),
    0,
  );

  const searchThisArea = () => {
    const map = mapRef.current;
    if (!map || !onAreaSearch) return;
    const b = map.getBounds();
    setShowAreaButton(false);
    onAreaSearch([
      Math.max(b.getSouth(), -90),
      Math.max(b.getWest(), -180),
      Math.min(b.getNorth(), 90),
      Math.min(b.getEast(), 180),
    ]);
  };

  return (
    <>
      <div className="map-container">
        <div className="map-tools">
          <button
            className={`map-tool-btn ${tool === "box" ? "active" : ""}`}
            onClick={() => setTool(tool === "box" ? null : "box")}
            disabled={!onAreaSearch}
            title={onAreaSearch ? "Draw a box to search inside it" : "Run a search first"}
            aria-label="Search inside a box"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="3 3">
              <rect x="4" y="5" width="16" height="14" />
            </svg>
          </button>
          <button
            className={`map-tool-btn ${tool === "measure" ? "active" : ""}`}
            onClick={() => setTool(tool === "measure" ? null : "measure")}
            title="Measure distance"
            aria-label="Measure distance"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 17 17 3l4 4L7 21z" />
              <path d="M7 13l2 2M10 10l2 2M13 7l2 2" />
            </svg>
          </button>
        </div>

        {showAreaButton && onAreaSearch && !tool && (
          <button className="map-area-btn" onClick={searchThisArea}>
            Search this area
          </button>
        )}

        {tool === "box" && (
          <div className="map-hint">Click and drag to draw a box. Press Esc to cancel.</div>
        )}

        {(tool === "measure" || measurePoints.length > 0) && (
          <div className="map-hint">
            {measurePoints.length < 2 ? "Click on the map to add points." : `Distance: ${formatKm(measuredKm)}`}
            {measurePoints.length > 0 && (
              <button className="map-hint-btn" onClick={() => setMeasurePoints([])}>
                Clear
              </button>
            )}
          </div>
        )}

        <div
          style={{
            position: "absolute",
            zIndex: 401,
            left: 12,
            bottom: 12,
            minWidth: 0,
            background: "#161b22",
            borderRadius: 6,
            boxShadow: "0 2px 8px 0 rgba(0,0,0,0.3)",
            border: "1px solid #30363d",
            padding: "6px 10px",
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontSize: 13,
            fontWeight: 500,
            lineHeight: 1.2,
          }}
        >
          <input
            id="cluster-toggle"
            type="checkbox"
            checked={showClusters}
            onChange={e => setShowClusters(e.target.checked)}
            style={{
              accentColor: '#58a6ff',
              width: 16,
              height: 16,
              cursor: 'pointer',
              verticalAlign: 'middle',
            }}
          />
          <label htmlFor="cluster-toggle" style={{ cursor: 'pointer', userSelect: 'none', color: '#e6edf3', letterSpacing: '-0.01em', padding: 0, margin: 0 }}>
            <span style={{ verticalAlign: 'middle' }}>Cluster Markers</span>
          </label>
          <input
            id="heat-toggle"
            type="checkbox"
            checked={showHeat}
            onChange={(e) => setShowHeat(e.target.checked)}
            style={{
              accentColor: '#58a6ff',
              width: 16,
              height: 16,
              cursor: 'pointer',
              verticalAlign: 'middle',
              marginLeft: 8,
            }}
          />
          <label htmlFor="heat-toggle" style={{ cursor: 'pointer', userSelect: 'none', color: '#e6edf3', letterSpacing: '-0.01em', padding: 0, margin: 0 }}>
            <span style={{ verticalAlign: 'middle' }}>Heatmap</span>
          </label>
        </div>
        <div ref={containerRef} className="map-inner" />
        {filteredResults.length === 0 && results.length > 0 && (
          <div className="map-overlay">
            <span>No results match current filters</span>
          </div>
        )}
      </div>
      <AssetInfoModal
        asset={modalAsset}
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
      />
    </>
  );
}
