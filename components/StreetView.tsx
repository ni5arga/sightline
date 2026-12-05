"use client";

import { useEffect, useState } from "react";
import { timeAgo } from "@/lib/format";

interface StreetViewProps {
  lat: number;
  lon: number;
}

interface Pano {
  id: string;
  src: string;
  taken?: string;
}

const GOOGLE_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_EMBED_KEY;

export default function StreetView({ lat, lon }: StreetViewProps) {
  const [pano, setPano] = useState<Pano | null>(null);
  const [state, setState] = useState<"loading" | "none" | "ready">(GOOGLE_KEY ? "ready" : "loading");
  const [googleOn, setGoogleOn] = useState(false);

  useEffect(() => {
    if (GOOGLE_KEY) return;
    const ctl = new AbortController();
    fetch(
      `https://api.panoramax.xyz/api/search?place_position=${lon},${lat}&place_distance=0-300&limit=1`,
      { signal: ctl.signal },
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const f = d?.features?.[0];
        const src = f?.assets?.sd?.href ?? f?.assets?.thumb?.href;
        if (f && src) {
          setPano({ id: f.id, src, taken: f.properties?.datetime });
          setState("ready");
        } else {
          setState("none");
        }
      })
      .catch((e) => {
        if (e.name !== "AbortError") setState("none");
      });
    return () => ctl.abort();
  }, [lat, lon]);

  const googleUrl = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}`;
  const mapillaryUrl = `https://www.mapillary.com/app/?lat=${lat}&lng=${lon}&z=17`;

  return (
    <div className="sv">
      {GOOGLE_KEY ? (
        googleOn ? (
          <iframe
            className="sv-frame"
            title="Street view"
            loading="lazy"
            referrerPolicy="no-referrer-when-downgrade"
            src={`https://www.google.com/maps/embed/v1/streetview?key=${GOOGLE_KEY}&location=${lat},${lon}&fov=80`}
            allowFullScreen
          />
        ) : (
          <button className="sv-load" onClick={() => setGoogleOn(true)}>
            Load street view
          </button>
        )
      ) : state === "loading" ? (
        <div className="sv-box sv-wait" />
      ) : pano ? (
        <a
          className="sv-box"
          href={`https://api.panoramax.xyz/#focus=pic&pic=${pano.id}&map=18/${lat}/${lon}`}
          target="_blank"
          rel="noopener noreferrer"
          style={{ backgroundImage: `url("${pano.src}")` }}
        >
          <span>Panoramax{pano.taken ? `, taken ${timeAgo(pano.taken)}` : ""}</span>
        </a>
      ) : (
        <p className="sv-none">No open street-level photos within 300 m. Try Google Street View or Mapillary below.</p>
      )}

      <div className="sv-links">
        <a className="modal-link" href={googleUrl} target="_blank" rel="noopener noreferrer">
          Open Google Street View
        </a>
        <a className="modal-link" href={mapillaryUrl} target="_blank" rel="noopener noreferrer">
          Open Mapillary
        </a>
      </div>
    </div>
  );
}
