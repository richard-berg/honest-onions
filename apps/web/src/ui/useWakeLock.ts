import { useEffect } from "react";

/**
 * Keeps the screen awake while a cook is at the stove: a screen lock for this visit, and another each time
 * the page comes back into view, since the device drops the last one when it hides the page.
 */
export function useWakeLock(): void {
  useEffect(() => {
    // A browser without the API cooks on as it is; nothing here is needed to finish a step.
    if (!("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | undefined;
    let mounted = true;
    const acquire = () => {
      navigator.wakeLock.request("screen").then(
        (sentinel) => {
          // A lock that arrives after the page is gone is released at once rather than held by nothing.
          if (mounted) lock = sentinel;
          else void sentinel.release();
        },
        // A refused lock (a hidden page, a low battery) is not an error the cook should see.
        () => undefined,
      );
    };
    const reacquire = () => {
      if (document.visibilityState === "visible") acquire();
    };
    acquire();
    document.addEventListener("visibilitychange", reacquire);
    return () => {
      mounted = false;
      document.removeEventListener("visibilitychange", reacquire);
      void lock?.release();
    };
  }, []);
}
