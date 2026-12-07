/**
 * The poll that runs while a placement is being timed. Utilization comes from the cheap
 * live probe; the NPU memory comes from the dedicated memory probe, which spawns a process
 * and takes seconds per read, so it is read at most once every `memEveryMs` (5 s) — a poll
 * that read it every turn would launch processes non-stop during the very load the
 * benchmark is timing. The reported figures are unchanged: the peak of every reading seen
 * (the cheap probe's memory too, when it carries one), and the placement delta keeps the
 * peaks it was computed from.
 */
export async function pollPlacement(
  probe: () => Promise<{ util: number | null; memGB: number | null }>,
  memProbe: (() => Promise<{ util: number | null; memGB: number | null }>) | null,
  onSample: (x: { util: number | null; memGB: number | null }) => void,
  o: { shouldRun: () => boolean; memEveryMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number }
): Promise<{ peakUtil: number | null; peakMem: number | null }> {
  const memEvery = o.memEveryMs ?? 5_000;
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  let peakUtil: number | null = null;
  let peakMem: number | null = null;
  let lastMemAt = -Infinity;
  while (o.shouldRun()) {
    // without a dedicated memory probe the cheap probe is the memory source (one reading
    // a turn, as before); with one, it is read at most every `memEvery`
    if (memProbe && now() - lastMemAt >= memEvery) {
      lastMemAt = now();
      const m = await memProbe().catch(() => null);
      if (m) {
        onSample(m);
        if (m.memGB !== null) peakMem = Math.max(peakMem ?? 0, m.memGB);
      }
    }
    const x = await probe().catch(() => null);
    if (x) {
      onSample(x);
      if (x.util !== null) peakUtil = Math.max(peakUtil ?? 0, x.util);
      if (x.memGB !== null) peakMem = Math.max(peakMem ?? 0, x.memGB);
    }
    await sleep(200); // never a tight loop, whatever the probe's speed
  }
  return { peakUtil, peakMem };
}
