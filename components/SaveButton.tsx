"use client";

import { useEffect, useState } from "react";
import { getSaved, toggleSaved } from "@/lib/storage";

interface SaveButtonProps {
  query: string;
  disabled?: boolean;
}

export default function SaveButton({ query, disabled = false }: SaveButtonProps) {
  const [saved, setSaved] = useState<string[]>([]);

  useEffect(() => {
    const sync = () => setSaved(getSaved());
    sync();
    window.addEventListener("sightline-storage", sync);
    return () => window.removeEventListener("sightline-storage", sync);
  }, []);

  const isSaved = Boolean(query) && saved.includes(query);

  return (
    <button
      className={`share-button save-button ${isSaved ? "saved" : ""}`}
      onClick={() => query && toggleSaved(query)}
      disabled={disabled || !query}
      title={isSaved ? "Remove from saved searches" : "Save this search"}
      aria-pressed={isSaved}
    >
      <svg
        className="share-icon"
        viewBox="0 0 24 24"
        fill={isSaved ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
      </svg>
      <span className="share-text">{isSaved ? "Saved" : "Save"}</span>
    </button>
  );
}
