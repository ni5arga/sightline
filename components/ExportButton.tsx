"use client";

import { useEffect, useRef, useState } from "react";
import type { Asset } from "@/lib/types";
import { download, slug, toCSV, toGeoJSON, toKML } from "@/lib/export";

interface ExportButtonProps {
  results: Asset[];
  query: string;
  disabled?: boolean;
}

export default function ExportButton({ results, query, disabled = false }: ExportButtonProps) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const flash = (text: string) => {
    setNote(text);
    setTimeout(() => setNote(null), 1800);
  };

  const run = (kind: "csv" | "geojson" | "kml") => {
    const name = slug(query);
    if (kind === "csv") download(`${name}.csv`, toCSV(results), "text/csv");
    if (kind === "geojson") download(`${name}.geojson`, toGeoJSON(results), "application/geo+json");
    if (kind === "kml") download(`${name}.kml`, toKML(results, query), "application/vnd.google-earth.kml+xml");
    setOpen(false);
  };

  const copyEmbed = async () => {
    const src = `${window.location.origin}/?q=${encodeURIComponent(query)}&embed=1`;
    try {
      await navigator.clipboard.writeText(
        `<iframe src="${src}" width="100%" height="480" style="border:0" loading="lazy" title="Sightline map"></iframe>`,
      );
      flash("Copied!");
    } catch {
      flash("Failed");
    }
    setOpen(false);
  };

  return (
    <div className="export-wrapper" ref={ref}>
      <button
        className="share-button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        title="Download results"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <svg className="share-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="7 10 12 15 17 10" />
          <line x1="12" y1="15" x2="12" y2="3" />
        </svg>
        <span className="share-text">{note ?? "Export"}</span>
      </button>
      {open && (
        <div className="export-menu" role="menu">
          <div className="export-menu-header">{results.length.toLocaleString()} results</div>
          <button role="menuitem" onClick={() => run("csv")}>
            <span>CSV</span>
            <span className="export-hint">Excel, Sheets</span>
          </button>
          <button role="menuitem" onClick={() => run("geojson")}>
            <span>GeoJSON</span>
            <span className="export-hint">QGIS, Mapbox</span>
          </button>
          <button role="menuitem" onClick={() => run("kml")}>
            <span>KML</span>
            <span className="export-hint">Google Earth</span>
          </button>
          <div className="export-divider" />
          <button role="menuitem" onClick={copyEmbed}>
            <span>Copy embed code</span>
            <span className="export-hint">iframe</span>
          </button>
        </div>
      )}
    </div>
  );
}
