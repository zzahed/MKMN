import * as os from "os";
import { energyPerToken, type BatteryReading, type Energy } from "./battery";
import { mappingFailed, serverReason, failureKind, failureSummary, ladder, looksGarbled, prefillPrompt, type LoadSetting } from "./npuLoad";
import { evaluatedPromptTokens } from "./chat";
import type { CatalogEntry } from "../shared/types";
import { runFingerprint, BenchTarget, BenchTest, LaunchStats, ModelResult, classifyFailure, summarize, testsFor } from "./bench";
import { ref as entryRef } from "./catalog";
import { thinkingSupport } from "./effort";
import type { BenchConfig } from "./benchState";
import { memProbe, pause, waitNpuFree, within, type BenchHost } from "./benchHost";
import { benchAsk, engineOf } from "./benchAsk";
import { runTest, skippedResult } from "./benchTestRun";
import { place, speedTrack } from "./benchMeasure";
import { warmup } from "./benchWarmup";
import { writeModel } from "./benchFiles";

/** One model of a benchmark run, from the install to the removal: the load and its fallbacks, the warm-up, the placement, the speed track and the tests. */

export function failedResult(t: BenchTarget, cfg: BenchConfig, error: string): ModelResult {
  return { key: t.key, name: t.name, ref: t.bundleRef ?? t.repo, sizeGB: t.sizeGB, paramsB: t.paramsB, source: t.source, thinking: "none", mode: cfg.mode, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), wasInstalled: false, inventoryKnown: true, ownedInstall: false, fingerprint: runFingerprint(t, cfg.mode), planned: testsFor(cfg.mode).length, installSec: null, coldStartSec: null, npuMemGB: null, tests: [], summary: summarize([]), error };
}

/** One model: install if needed, load, run the tests, remove. The removal happens whatever went wrong. */
export async function runModel(h: BenchHost, cfg: BenchConfig, t: BenchTarget, runDir: string): Promise<ModelResult> {
  const d = h.d, v = h.v;
  const now = d.now ?? (() => performance.now());
  const signal = h.signal()!;
  let entry = await d.resolve(t);
  v.entry = entry;
  const r: ModelResult = { ...failedResult(t, cfg, ""), ref: entryRef(entry), thinking: thinkingSupport(entry), finishedAt: null };
  delete r.error;
  // Ownership of what is on the disk: wasInstalled says whether the model was there
  // BEFORE this run (null = the inventory could not be read); ownedInstall says
  // whether THIS run put a file there. Only ownedInstall ever allows removal.
  const inv = await d.isInstalled(entry);
  r.wasInstalled = inv === true;
  r.inventoryKnown = inv !== null;
  r.ownedInstall = false;
  h.log(inv === true ? `${t.name} is already installed: no download.`
    : inv === false ? `${t.name} is not installed: downloading ${t.sizeGB.toFixed(1)} GB.`
    : `${t.name}: the installed-models list could not be read, so it is not known whether it is cached (the download below is duplicate-protected; nothing already on the disk will be removed).`);
  const modelStart = Date.now();
  const budgetMs = (d.modelBudgetMs ?? { launch: 5, express: 10, quick: 35, full: 80 }[cfg.mode] * 60_000) + (!v.warmDone ? (cfg.warmupMin ?? 0) * 60_000 : 0);
  // True when the artifact ON THE DISK NOW is one THIS run downloaded (it stays owned
  // through a failure, so a half download is cleaned up); null when the cache already
  // had the artifact (alreadyInstalled) — a pre-existing model is never ours to remove.
  // The ownership is bound to the CONCRETE artifact, not to a flag that outlives it:
  // when a failed provider's file is removed the ownership is removed with it, so the
  // next provider's cached file is never uninstalled as if this run had downloaded it.
  // Declared out here: the finally block below must see it even when the try throws early.
  let ownedEntry: CatalogEntry | null = null;
  try {
    // A model that will not install or load from one provider often does from another (same file, other quantiser): try each in turn.
    const repos = [t.repo, ...(t.altRepos ?? []).filter((x) => x !== t.repo)];
    let laddered = false;
    let launchStats: LaunchStats | null = null;
    let installedRepo: string | null = null; // the provider whose file is on the disk now: a retry does not download it again
    let cleanedOnce = false;
    let srv!: { endpoint: string; nctx: number; model?: string; backend?: string; contextKind?: "compiled" | "configurable" | null };
    let baseline!: { util: number | null; memGB: number | null };
    let t1 = 0;
    for (let attempt = 0; ; attempt++) {
      try {
        if (attempt > 0) {
          entry = await d.resolve({ ...t, repo: repos[attempt], entryId: undefined });
          v.entry = entry;
          r.ref = entryRef(entry);
          const inv = await d.isInstalled(entry);
          r.wasInstalled = inv === true;
          r.inventoryKnown = inv !== null;
          h.log(`Trying ${t.name} from ${repos[attempt]} (provider ${attempt + 1} of ${repos.length}).`);
        }
        r.repo = repos[attempt];
        r.triedRepos = repos.slice(0, attempt + 1);
        if (!r.wasInstalled && installedRepo !== repos[attempt]) {
          const free = d.freeDiskGB();
          if (free !== null && free < entry.sizeGB * 1.15) throw new Error(`not enough disk space (${free.toFixed(1)} GB free, ${(entry.sizeGB * 1.15).toFixed(1)} GB needed)`);
          h.set({ phase: "installing" });
          h.log(`Installing ${t.name}…`);
          const t0 = now();
          /* the download cannot be cancelled deep inside, but a stopped run must not wait for it to finish */
          const ins = await Promise.race([
            d.install(entry),
            new Promise<never>((_, rej) => signal.addEventListener("abort", () => rej(new Error("stopped")), { once: true }))
          ]);
          if (signal.aborted) throw new Error("stopped");
          if (!ins.ok) throw new Error(`install failed: ${ins.error ?? "unknown"}`);
          if (ins.alreadyInstalled) {
            // The cache already had this artifact: it predates the run, whatever the
            // earlier inventory check said. The run owns nothing here — cleanup must
            // never uninstall a pre-existing model.
            r.wasInstalled = true;
            r.inventoryKnown = true;
          } else {
            ownedEntry = entry;
          }
          installedRepo = repos[attempt];
          r.installSec = Math.round((now() - t0) / 100) / 10;
          h.log(`${t.name} downloaded in ${Math.round(r.installSec)} s.`);
        }
        h.set({ phase: "loading" });
        h.log(`Loading ${t.name} onto the ${d.compute().toUpperCase()}: a big model can take a minute or two.`);
        const plan = await d.describe?.(entry).catch(() => "");
        if (plan) h.log(`  plan: ${plan}`);
        baseline = await memProbe(h).catch(() => ({ util: null, memGB: null })); // before this model is on the NPU
        t1 = now();
        const load = async (setting?: LoadSetting) => {
          const s = await within(h, d.start(entry, setting), 180_000, "the model server did not start in 3 minutes");
          if (signal.aborted) throw new Error("stopped"); // the server came up after the run was stopped: it is stopped in the finally below
          // B03: the SERVED identity, recorded for every attempt — requests are named
          // with the model the server reports (its spelling of the artifact), and the
          // window quoted everywhere is the one it actually serves, never the
          // catalog's recommendation. A fallback attempt overwrites these with what
          // it really got.
          r.servedModel = s.model;
          r.servedContext = s.nctx;
          r.contextKind = s.contextKind ?? null;
          // the engine is a fact of the entry (a host answered "geniex" for every start, Foundry Local included)
          r.backend = engineOf(entry);
          const ask = (messages: BenchTest["messages"], maxTokens: number, timeoutMs = 240_000) =>
            benchAsk(h, entry, s.endpoint, messages, maxTokens, null, signal, timeoutMs, undefined, s.model);
          await ask([{ role: "user", content: "Say OK." }], 12);
          // a real prompt: some models load and answer one word, then stop the NPU as soon as they read more
          const real = await ask([{ role: "user", content: prefillPrompt(s.nctx) }], 16);
          // a thinking model spends its first tokens thinking: with a short limit its visible answer is empty although it generated, and the
          // server log says so. That is an answer, not noise; only text that is noise, or nothing at all generated, fails the check.
          const text = `${real.answer}${real.thinking ?? ""}`;
          const generated = real.stats?.tokens ?? 0;
          const hidden = !text.trim() && generated >= 8;
          if (hidden) h.log(`  ${t.name}: no visible text, but ${generated} tokens were generated (a thinking model spends the first tokens thinking): counted as answered.`);
          if (!hidden && looksGarbled(text)) throw new Error(`the model loaded but answered with garbage on a real prompt (${text.trim() ? `it wrote: «${text.trim().slice(0, 100).replace(/\s+/g, " ")}»` : "it wrote nothing"}, ${generated} tokens generated, window ${s.nctx}, prompt about ${Math.round(prefillPrompt(s.nctx).length / 3.5)} tokens)`);
          // the answer to the long prompt is a word or two, too short to time the writing: a short text is asked for its speed (a failure here is not a failure to launch)
          let tokPerSec = real.stats?.tokPerSec ?? null;
          // the prompt read per second: the long prompt over the time to the first token (the prompt's length is the server's when it says it;
          // only the part it really evaluated counts, since GenieX 0.11.0 includes a reused cache prefix in prompt_tokens)
          const longPrompt = prefillPrompt(s.nctx);
          const promptTokens = (real.stats ? evaluatedPromptTokens(real.stats) : undefined) ?? Math.round(longPrompt.length / 3.5);
          const ttft = real.stats?.ttftSec ?? null;
          const prefillTokPerSec = ttft && ttft >= 0.2 && promptTokens >= 128 ? Math.round(promptTokens / ttft) : null;
          // the energy of a token: the PC at rest with the model loaded, then while it writes a longer text (the battery's draw is read about once a second)
          const probeEnergy = d.battery ? await d.battery().catch(() => null) : null;
          const metered = !!probeEnergy?.present && !probeEnergy.onMains;
          let energy: Energy | null = null;
          // B13: whether the tok/s of the launch check rests on the server's verified
          // token usage or on stream-chunk counts (an estimate).
          let tokEstimated = true;
          try {
            const rest: BatteryReading[] = [];
            if (metered) for (let i = 0; i < 3 && !signal.aborted; i++) { const b = await d.battery!().catch(() => null); if (b) rest.push(b); await new Promise((r) => setTimeout(r, 700)); }
            const gen: BatteryReading[] = [];
            let go = metered;
            const poll = (async () => { while (go) { const b = await d.battery!().catch(() => null); if (b) gen.push(b); await new Promise((r) => setTimeout(r, 300)); } })();
            try {
              const speed = await ask([{ role: "user", content: metered ? "Write about 250 words on why the sky is blue and the sunset is red." : "Write about 80 words on why the sky is blue." }], metered ? 384 : 96, 120_000);
              if (speed.stats?.tokPerSec) tokPerSec = speed.stats.tokPerSec;
              if (speed.stats) tokEstimated = !!speed.stats.tokensEstimated;
            } finally { go = false; await poll; }
            if (metered) energy = energyPerToken(rest, gen, tokPerSec, { minDurationSec: 10 }); // a few seconds of writing say nothing about the draw of a token
          } catch (e2) { if (signal.aborted) throw e2; h.log(`  ${t.name}: its writing speed could not be timed (${(e2 as Error).message.slice(0, 120)}).`); }
          if (energy) h.log(`  ${t.name}: ${energy.mWhPerToken !== null ? `${energy.mWhPerToken} mWh per token (${energy.genWatts} W writing, ${energy.restWatts} W at rest)` : `energy not measured: ${energy.problem}`}.`);
          launchStats = { tokPerSec, ttftSec: ttft, window: s.nctx, prefillTokPerSec, prefillEstimated: !real.stats?.promptTokens, tokensEstimated: tokEstimated, energy };
          r.power = probeEnergy?.present ? (probeEnergy.onMains ? "mains" : "battery") : "unknown";
          return s;
        };
        try { srv = await load(); } catch (e) {
          if (!signal.aborted && !laddered && mappingFailed(d.serverLog())) {
            // the NPU could not map the memory of the model and its window: the provider is not the problem. The settings that cost the model
            // least are tried first, and the first that works is kept, so the app starts this model that way from now on.
            laddered = true;
            let last: unknown = e;
            for (const setting of ladder(d.allowHybrid?.() ?? false)) {
              h.log(`${t.name}: the NPU could not map its memory (fastrpc_mmap). Trying: ${setting.label}${setting.env ? ` [${Object.entries(setting.env).map(([k, v]) => `${k}=${v}`).join(" ")}]` : ""}.`);
              await d.stopServer().catch(() => undefined);
              await waitNpuFree(h, signal);
              await pause(d.loadRetryMs ?? 8000, signal);
              if (signal.aborted) throw new Error("stopped", { cause: e }); // the pause is cut short by a stop: no new load may be started
              try {
                srv = await load(setting); last = null;
                r.loadSetting = setting.label;
                h.log(`${t.name} loaded with: ${setting.label} (window ${srv.nctx} tokens). The app will start it that way.`);
                d.remember?.(entry, setting);
                break;
              } catch (e2) {
                last = e2;
                h.log(`  failed: ${failureSummary((e2 as Error).message, d.serverLog())}`);
                if (signal.aborted) break;
              }
            }
            if (last) throw last;
          } else {
          // on the last provider (the others are tried first), the NPU may still hold the memory of a model that was just taken off it: give it a moment, then try once more
          if (signal.aborted || attempt < repos.length - 1 || !/loading failed|-100201|SDKError/i.test((e as Error).message)) throw e;
          h.log(`${t.name} did not load (${(e as Error).message.slice(0, 100)}): the NPU is given a few seconds, then one more try.`);
          await d.stopServer().catch(() => undefined);
          await pause(d.loadRetryMs ?? 8000, signal);
          if (signal.aborted) throw new Error("stopped", { cause: e });
          srv = await load();
          }
        }
        r.coldStartSec = Math.round((now() - t1) / 100) / 10;
        break;
      } catch (e) {
        const msg = (e as Error).message;
        const cls = classifyFailure(msg);
        if (signal.aborted || !/^(download failed|did not load)$/.test(cls)) throw e;
        const ram = (d.ram ?? (() => ({ total: os.totalmem(), free: os.freemem() })))();
        const kind = cls === "download failed" ? "file" : failureKind(msg, d.serverLog(), ram.free / 1024 ** 3);
        // a crash, a refused buffer or a full RAM are not the file's fault: the NPU is cleaned and the same file is tried once more, without downloading anything
        if (kind === "environment" && !cleanedOnce) {
          cleanedOnce = true;
          h.log(`${t.name} did not load (${failureSummary(msg, d.serverLog())}). That does not come from the file, so it is not downloaded again from another provider: the NPU is cleaned and the same file is tried once more.`);
          await d.stopServer().catch(() => undefined);
          await waitNpuFree(h, signal);
          if (await d.canResetNpu?.().catch(() => false)) {
            const rs = await d.resetNpu!().catch((x) => ({ ok: false, message: (x as Error).message }));
            h.log(`  ${rs.message}`);
          }
          attempt--;
          continue;
        }
        // another provider only when it can help: a problem of the file, or an unexplained failure (one other provider at most)
        const more = attempt < repos.length - 1 && (kind === "file" || (kind === "unknown" && attempt === 0));
        if (!more) {
          if (attempt < repos.length - 1) h.log(`${t.name}: ${failureSummary(msg, d.serverLog())}. The other providers are not tried: that does not come from the file.`);
          throw e;
        }
        h.log(`${t.name} from ${repos[attempt]} failed (${msg.slice(0, 120)}): trying the next provider.`);
        await d.stopServer().catch(() => undefined);
        // only what this run downloaded is removed between providers — and with it,
        // the ownership: the next provider's file (cached or downloaded) must stand
        // on its own evidence from here on
        if (ownedEntry !== null) {
          await d.uninstall(entry).catch(() => undefined);
          ownedEntry = null;
        }
      }
    }
    h.log(`${t.name} answered after ${r.coldStartSec} s.`);
    const loaded = await memProbe(h).catch(() => ({ util: null, memGB: null }));
    r.npuMemGB = loaded.memGB;
    if (loaded.memGB !== null && baseline.memGB !== null) {
      const used = Math.round((loaded.memGB - baseline.memGB) * 100) / 100;
      h.log(`  NPU memory: grew by ${used} GB for a ${entry.sizeGB.toFixed(1)} GB file${entry.sizeGB > 0 ? ` (${(used / entry.sizeGB).toFixed(1)}x)` : ""}, window ${srv.nctx} tokens.`);
    }
    if ((cfg.warmupMin ?? 0) > 0 && !v.warmDone) {
      v.ref = { target: t, entry, installedByUs: ownedEntry !== null, keep: cfg.keepInstalled };
      await warmup(h, entry, srv, cfg.warmupMin!, t, runDir, signal);
    }
    h.set({ phase: "placing" });
    h.log("Checking whether it runs on the NPU or the CPU…");
    r.placement = await place(h, entry, srv, baseline.memGB, loaded.memGB, signal, cfg.mode === "express" || cfg.mode === "launch");
    d.placed?.(entry, r.placement.runsOn);
    h.log(`${t.name}: runs on ${r.placement.runsOn.toUpperCase()} (${r.placement.evidence.join("; ")})`);

    // B10: the controlled speed measurement — one fixed prompt, greedy and seeded,
    // repeated after a warm-up write, its context and cache state recorded — is a
    // separate track from the quality tests, and runs before them.
    if (cfg.mode !== "launch") {
      h.set({ phase: "testing", currentTest: "Fixed-workload speed measurement" });
      r.speedTrack = await speedTrack(h, entry, srv, signal);
      if (r.speedTrack.medianTokPerSec !== null) {
        h.log(`  fixed-workload speed: ${r.speedTrack.medianTokPerSec} tokens/s median over the measured repetitions${r.speedTrack.spreadPct !== null ? ` (spread ${r.speedTrack.spreadPct}%)` : ""}${r.speedTrack.note ? ` — ${r.speedTrack.note}` : ""}.`);
      } else h.log(`  fixed-workload speed: not measured${r.speedTrack.note ? ` (${r.speedTrack.note})` : ""}.`);
    }

    r.runOffsetMin = Math.round((Date.now() - v.runStartedAt) / 600) / 100;
    const tests = testsFor(cfg.mode);
    if (tests.length) h.set({ phase: "testing", testCount: tests.length }); // a launch check has no tests
    let streak = 0;
    let k = 0;
    for (const test of tests) {
      if (signal.aborted) throw new Error("stopped");
      if (Date.now() - modelStart > budgetMs) throw new Error(`time budget of ${Math.round(budgetMs / 60000)} minutes reached after ${r.tests.length} of ${tests.length} tests`);
      h.set({ testIndex: ++k, currentTest: test.title });
      const res = test.minContext && srv.nctx < test.minContext
        ? skippedResult(test, `window too small (${srv.nctx} tokens, needs ${test.minContext})`)
        : await runTest(h, entry, srv, test, signal, cfg.mode === "express");
      r.tests.push(res);
      h.set({ currentTests: [...h.state().currentTests, { id: res.id, title: res.title, section: res.section, score: res.score, note: res.skipped ?? res.error ?? res.note, ttftSec: res.ttftSec, tokPerSec: res.tokPerSec, skipped: !!res.skipped, error: !!res.error }] });
      if (res.error) streak++; else streak = 0;
      if (streak >= 3) throw new Error(`three tests in a row failed: ${res.error}`);
      const speeds = r.tests.map((x) => x.tokPerSec).filter((x): x is number => !!x && x > 0).sort((a, b) => a - b);
      if (speeds.length >= 2 && speeds[Math.floor(speeds.length / 2)] < (d.minTokPerSec ?? 1.2)) throw new Error(`too slow: about ${speeds[Math.floor(speeds.length / 2)]} tokens per second, a full run would take hours`);
      if (res.error) await d.start(entry).then((s) => { srv.endpoint = s.endpoint; srv.nctx = s.nctx; srv.model = s.model; }).catch(() => undefined); // the server may have died
      writeModel(runDir, r); // partial results survive a crash
    }
    if (cfg.mode === "launch") {
      // the launch check ends here: the model loaded, read a real prompt and answered
      r.launched = true;
      r.launch = launchStats ?? { tokPerSec: null, ttftSec: null, window: srv.nctx };
      h.log(`${t.name} launches${r.launch.tokPerSec ? `: ${r.launch.tokPerSec} tokens/s` : ""}, window ${srv.nctx}${r.loadSetting ? `, with ${r.loadSetting}` : ""}.`);
    } else if (!r.tests.some((x) => !x.skipped)) throw new Error("no test could run");
  } catch (e) {
    const msg = (e as Error).message;
    r.error = signal.aborted ? "stopped before the end" : msg;
    if (!signal.aborted) { r.skipReason = classifyFailure(msg); h.log(`${t.name} is ${r.tests.some((x) => !x.skipped) ? "tested in part" : "skipped"}: ${r.skipReason}. ${msg.slice(0, 160)}`);
      // the error code is only a wrapper: the reason is in the lines the server wrote just before it
      if (r.skipReason === "did not load" || r.skipReason === "failed") {
        h.log(`  full error: ${msg}`);
        const now2 = await memProbe(h).catch(() => ({ util: null, memGB: null }));
        const ram = (d.ram ?? (() => ({ total: os.totalmem(), free: os.freemem() })))();
        h.log(`  RAM at the failure: ${(ram.free / 1024 ** 3).toFixed(1)} GB free of ${(ram.total / 1024 ** 3).toFixed(1)} GB${ram.total && ram.free / ram.total < 0.1 ? " (almost full: the NPU works in the RAM, so loads fail)" : ""}.`);
        h.log(`  at the failure: NPU memory in use ${now2.memGB ?? "unknown"} GB, ${entry.sizeGB.toFixed(1)} GB file, provider ${r.repo ?? t.repo}${r.triedRepos && r.triedRepos.length > 1 ? ` (tried: ${r.triedRepos.join(", ")})` : ""}.`);
        const reason = serverReason(d.serverLog());
        const key = reason.filter((l) => /\b(ERR|WRN)\b|panic|fatal|error|failed/i.test(l) && !/\[GIN\]/.test(l)).slice(-4);
        if (key.length) h.log(`  cause: ${key.map((l) => l.replace(/^.*?\[ML\]\s*(\[[^\]]*\]\s*)*/, "").slice(0, 200)).join(" | ")}`);
        for (const l of reason) h.log(`  server: ${l.slice(0, 300)}`);
        for (const l of await (d.diagnose?.(entry) ?? Promise.resolve([])).catch(() => [])) h.log(`  ${l.slice(0, 1500)}`);
      }
    }
  } finally {
    r.finishedAt = signal.aborted && r.tests.length === 0 ? null : new Date().toISOString();
    // Record the ownership this run held, so the report can be audited: the flag is
    // read from the artifact-bound ownership, never from a value that a provider
    // change could have left behind.
    r.ownedInstall = ownedEntry !== null;
    await d.stopServer().catch(() => undefined);
    await waitNpuFree(h, signal);
    if (ownedEntry !== null && v.ref?.target.key === t.key && !cfg.keepInstalled && !signal.aborted) {
      // kept until the end of the run: its speed is measured again then, to see whether the NPU slowed down
    } else if (ownedEntry !== null) {
      if (cfg.keepInstalled && r.installSec !== null && !r.error?.startsWith("install failed")) d.keep(entry, t);
      else {
        h.set({ phase: "removing" });
        h.log(`Removing ${t.name} to free the space…`);
        const u = await d.uninstall(entry).catch((e) => ({ ok: false, message: (e as Error).message }));
        if (!u.ok) h.log(`Could not remove ${t.name}: ${u.message}`);
      }
    } else if (!r.wasInstalled && !r.inventoryKnown && !signal.aborted) {
      // Inventory was unreadable and this run provably downloaded nothing: destruction
      // is refused on uncertainty, whatever the cleanup setting says.
      h.log(`${t.name}: leaving the cache untouched — it could not be established what this run installed.`);
    }
  }
  const refused = v.refused.get(engineOf(entry));
  if (refused?.size) r.refused = [...refused];
  return r;
}
