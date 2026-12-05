"use client";

import { useEffect, useState } from "react";
import type { Asset } from "@/lib/types";
import { osmEditUrl } from "@/lib/format";
import StreetView from "./StreetView";

interface OSMMetadata {
  version: number;
  changeset: number;
  user: string;
  uid: number;
  timestamp: string;
}

interface WikiInfo {
  label?: string;
  description?: string;
  image?: string;
  wikipedia?: string;
}

async function loadWikidata(id: string, signal: AbortSignal): Promise<WikiInfo | null> {
  const res = await fetch(
    `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(id)}&props=labels|descriptions|claims|sitelinks&languages=en&sitefilter=enwiki&format=json&origin=*`,
    { signal },
  );
  if (!res.ok) return null;
  const data = await res.json();
  const entity = data.entities?.[id];
  if (!entity) return null;
  const file: string | undefined = entity.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
  const title: string | undefined = entity.sitelinks?.enwiki?.title;
  return {
    label: entity.labels?.en?.value,
    description: entity.descriptions?.en?.value,
    image: file
      ? `https://commons.wikimedia.org/w/index.php?title=Special:Redirect/file/${encodeURIComponent(file)}&width=640`
      : undefined,
    wikipedia: title ? `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}` : undefined,
  };
}

interface AssetInfoModalProps {
  asset: Asset | null;
  isOpen: boolean;
  onClose: () => void;
}

export default function AssetInfoModal({
  asset,
  isOpen,
  onClose,
}: AssetInfoModalProps) {
  const [metadata, setMetadata] = useState<OSMMetadata | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wiki, setWiki] = useState<WikiInfo | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isOpen || !asset) return;
    const qid = asset.tags.wikidata;
    if (!qid || !/^Q\d+$/.test(qid)) return;
    const ctl = new AbortController();
    loadWikidata(qid, ctl.signal)
      .then((w) => {
        setWiki(w);
        if (w?.image) {
          const img = new Image();
          img.onload = () => setPhoto(w.image!);
          img.src = w.image;
        }
      })
      .catch(() => {});
    return () => {
      ctl.abort();
      setWiki(null);
      setPhoto(null);
    };
  }, [isOpen, asset]);

  const copyCoords = async () => {
    if (!asset) return;
    try {
      await navigator.clipboard.writeText(`${asset.lat.toFixed(6)}, ${asset.lon.toFixed(6)}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  };

  useEffect(() => {
    if (!isOpen || !asset) {
      setMetadata(null);
      setError(null);
      return;
    }

    const fetchMetadata = async () => {
      setLoading(true);
      setError(null);

      try {
        const [type, id] = asset.id.split("/");
        const response = await fetch(
          `https://api.openstreetmap.org/api/0.6/${type}/${id}.json`
        );

        if (!response.ok) {
          throw new Error("Failed to fetch metadata");
        }

        const data = await response.json();
        const element = data.elements?.[0];

        if (element) {
          setMetadata({
            version: element.version,
            changeset: element.changeset,
            user: element.user,
            uid: element.uid,
            timestamp: element.timestamp,
          });
        }
      } catch {
        setError("Could not load metadata");
      } finally {
        setLoading(false);
      }
    };

    fetchMetadata();
  }, [isOpen, asset]);

  if (!isOpen || !asset) return null;

  const handleBackdropClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  const formatDate = (timestamp: string) => {
    return new Date(timestamp).toLocaleString(undefined, {
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  return (
    <div className="modal-backdrop" onClick={handleBackdropClick}>
      <div className="modal-content">
        <div className="modal-header">
          <h2>{asset.name}</h2>
          <button className="modal-close" onClick={onClose} title="Close">
            ×
          </button>
        </div>

        <div className="modal-body">
          <section className="modal-section">
            <h3>Basic Information</h3>
            <div className="modal-info-grid">
              <span className="modal-info-label">Type</span>
              <span className="modal-info-value">{asset.type}</span>
              
              {asset.operator && (
                <>
                  <span className="modal-info-label">Operator</span>
                  <span className="modal-info-value">{asset.operator}</span>
                </>
              )}
              
              <span className="modal-info-label">Coordinates</span>
              <span className="modal-info-value">
                {asset.lat.toFixed(6)}, {asset.lon.toFixed(6)}
              </span>
              
              <span className="modal-info-label">OSM ID</span>
              <span className="modal-info-value">{asset.id}</span>
            </div>
          </section>

          {wiki && (wiki.description || photo || wiki.wikipedia) && (
            <section className="modal-section">
              <h3>Wikipedia</h3>
              {photo && (
                <div
                  className="modal-photo"
                  role="img"
                  aria-label={wiki.label ?? asset.name}
                  style={{ backgroundImage: `url("${photo}")` }}
                />
              )}
              {wiki.description && <p className="modal-wiki-desc">{wiki.description}</p>}
              {wiki.wikipedia && (
                <a className="modal-info-link" href={wiki.wikipedia} target="_blank" rel="noopener noreferrer">
                  Read on Wikipedia
                </a>
              )}
            </section>
          )}

          <section className="modal-section">
            <h3>Street View</h3>
            <StreetView lat={asset.lat} lon={asset.lon} />
          </section>

          {loading && (
            <section className="modal-section">
              <div className="modal-loading">
                <div className="modal-loading-spinner"></div>
                Loading metadata...
              </div>
            </section>
          )}

          {error && (
            <section className="modal-section">
              <div className="modal-error">{error}</div>
            </section>
          )}

          {metadata && (
            <section className="modal-section">
              <h3>Edit History</h3>
              <div className="modal-info-grid">
                <span className="modal-info-label">Last Edited</span>
                <span className="modal-info-value">
                  {formatDate(metadata.timestamp)}
                </span>
                
                <span className="modal-info-label">Edited By</span>
                <a
                  href={`https://www.openstreetmap.org/user/${encodeURIComponent(metadata.user)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="modal-info-link"
                >
                  {metadata.user}
                </a>
                
                <span className="modal-info-label">Changeset</span>
                <a
                  href={`https://www.openstreetmap.org/changeset/${metadata.changeset}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="modal-info-link"
                >
                  #{metadata.changeset}
                </a>
                
                <span className="modal-info-label">Version</span>
                <span className="modal-info-value">v{metadata.version}</span>
              </div>
            </section>
          )}

          <section className="modal-section">
            <h3>All Tags ({Object.keys(asset.tags).length})</h3>
            <table className="modal-tags-table">
              <thead>
                <tr>
                  <th>Key</th>
                  <th>Value</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(asset.tags)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([key, value]) => (
                    <tr key={key}>
                      <td className="modal-tag-key">{key}</td>
                      <td className="modal-tag-value">{value}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </section>

          <section className="modal-section">
            <h3>External Links</h3>
            <div className="modal-links">
              <a
                href={`https://www.openstreetmap.org/${asset.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="modal-link modal-link-primary"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                </svg>
                View on OpenStreetMap
              </a>
              <a
                href={`https://www.openstreetmap.org/${asset.id}/history`}
                target="_blank"
                rel="noopener noreferrer"
                className="modal-link"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                View Edit History
              </a>
              <a
                href={osmEditUrl(asset.id)}
                target="_blank"
                rel="noopener noreferrer"
                className="modal-link"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
                </svg>
                Fix Data on OpenStreetMap
              </a>
              <a
                href={`https://www.google.com/maps/search/?api=1&query=${asset.lat},${asset.lon}`}
                target="_blank"
                rel="noopener noreferrer"
                className="modal-link"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z" />
                  <circle cx="12" cy="10" r="2.5" />
                </svg>
                Open in Google Maps
              </a>
              <button type="button" onClick={copyCoords} className="modal-link">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="9" y="9" width="12" height="12" rx="2" />
                  <path d="M5 15V5a2 2 0 0 1 2-2h10" />
                </svg>
                {copied ? "Copied!" : "Copy Coordinates"}
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
