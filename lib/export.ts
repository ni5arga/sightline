import type { Asset } from "./types";

function csvCell(value: unknown): string {
  const s = value == null ? "" : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCSV(assets: Asset[]): string {
  const tagKeys = new Map<string, number>();
  for (const a of assets) {
    for (const k of Object.keys(a.tags)) tagKeys.set(k, (tagKeys.get(k) ?? 0) + 1);
  }
  const extra = [...tagKeys.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map(([k]) => k)
    .filter((k) => k !== "name" && k !== "operator");

  const head = ["id", "name", "type", "operator", "lat", "lon", "last_edited", ...extra];
  const rows = assets.map((a) =>
    [a.id, a.name, a.type, a.operator, a.lat, a.lon, a.edited, ...extra.map((k) => a.tags[k])]
      .map(csvCell)
      .join(","),
  );
  return [head.join(","), ...rows].join("\n");
}

export function toGeoJSON(assets: Asset[]): string {
  return JSON.stringify(
    {
      type: "FeatureCollection",
      features: assets.map((a) => ({
        type: "Feature",
        id: a.id,
        geometry: a.geometry
          ? { type: "LineString", coordinates: a.geometry.map(([lat, lon]) => [lon, lat]) }
          : { type: "Point", coordinates: [a.lon, a.lat] },
        properties: {
          name: a.name,
          type: a.type,
          operator: a.operator,
          last_edited: a.edited ?? null,
          ...a.tags,
        },
      })),
    },
    null,
    2,
  );
}

function xml(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function toKML(assets: Asset[], title: string): string {
  const marks = assets
    .map((a) => {
      const where = a.geometry
        ? `<LineString><coordinates>${a.geometry.map(([lat, lon]) => `${lon},${lat}`).join(" ")}</coordinates></LineString>`
        : `<Point><coordinates>${a.lon},${a.lat}</coordinates></Point>`;
      const data = Object.entries(a.tags)
        .map(([k, v]) => `<Data name="${xml(k)}"><value>${xml(v)}</value></Data>`)
        .join("");
      return `<Placemark><name>${xml(a.name)}</name><ExtendedData>${data}</ExtendedData>${where}</Placemark>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${xml(title)}</name>
${marks}
</Document></kml>`;
}

export function download(filename: string, body: string, mime: string) {
  const url = URL.createObjectURL(new Blob([body], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function slug(query: string): string {
  return (
    query
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "sightline"
  );
}
