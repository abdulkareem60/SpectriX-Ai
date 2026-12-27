/**
 * Runs `fn` every `ms` while this tab is visible. A hidden tab makes no periodic requests; when it is shown again, a
 * missed run happens at once. Every periodic API read costs database reads on the server (the staging Firestore free
 * plan allows about 50,000 a day), and a dashboard left open in a background tab used to spend them all day.
 * Pushed updates (incidents over the live connection) are not affected. Returns a stop function.
 */
export function everyWhileVisible(fn: () => void, ms: number): () => void {
  let missed = false;
  const tick = () => {
    if (document.visibilityState === "visible") fn();
    else missed = true;
  };
  const onShow = () => {
    if (document.visibilityState !== "visible" || !missed) return;
    missed = false;
    fn();
  };
  const timer = setInterval(tick, ms);
  document.addEventListener("visibilitychange", onShow);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onShow);
  };
}
