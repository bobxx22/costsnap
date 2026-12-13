import type { Metadata } from "next";
import styles from "../../legal.module.css";

export const metadata: Metadata = { title: "CostSnap identity check", robots: { index: false } };

/**
 * Where a browser lands after the identity check when it does not hand the costsnap:// link to the app (for example
 * when the check was finished on another device). The result itself reaches the app from the server, never from here.
 */
export default function IdentityDone() {
  return (
    <main className={styles.page}>
      <h1>You can go back to CostSnap</h1>
      <p>
        Your part of the identity check is done. CostSnap gets the result from Didit directly: open Settings in the app to
        see it. It can take a minute.
      </p>
      <p>
        <a href="costsnap://identity-done">Open CostSnap</a>
      </p>
      <p className={styles.muted}>If the link does nothing, switch to the CostSnap app on your phone yourself.</p>
    </main>
  );
}
