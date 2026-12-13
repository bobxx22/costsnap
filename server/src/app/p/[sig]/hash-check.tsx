"use client";

import { useState } from "react";
import styles from "./proof.module.css";

/** Hashes a file in the browser (the dropped file is not sent anywhere) and compares it with the proof's receipt hash. */
export function HashCheck({ expected, sampleFile }: { expected: string; sampleFile: string | null }) {
  const [state, setState] = useState<{ kind: "idle" } | { kind: "busy" } | { kind: "done"; hash: string; name: string }>({
    kind: "idle",
  });

  async function check(file: File) {
    setState({ kind: "busy" });
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    setState({ kind: "done", hash, name: file.name });
  }

  const match = state.kind === "done" && state.hash === expected;

  return (
    <div className={styles.hashCheck}>
      <label
        className={styles.drop}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const file = e.dataTransfer.files[0];
          if (file) void check(file);
        }}
      >
        <input
          type="file"
          accept="image/*,application/pdf,text/plain,.heic,.heif,.txt"
          className={styles.fileInput}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void check(file);
          }}
        />
        <span>
          Drop the receipt file here, or choose it. This page computes its SHA-256 in your browser; the file you drop is not
          sent anywhere.
        </span>
      </label>
      {state.kind === "busy" ? <p className={styles.muted}>Hashing…</p> : null}
      {state.kind === "done" ? (
        <p className={match ? styles.ok : styles.bad} role="status">
          {match
            ? `Same file: ${state.name} has exactly the SHA-256 in this proof.`
            : `Different file: ${state.name} does not have the SHA-256 in this proof.`}
          <br />
          <span className="mono">{state.hash}</span>
        </p>
      ) : null}
      {sampleFile ? (
        <p className={styles.muted}>
          This proof is a sample. <a href={sampleFile} download="sample-receipt.png">Download the sample receipt</a> and
          drop it above to see the hash match.
        </p>
      ) : null}
    </div>
  );
}
