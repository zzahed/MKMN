// The local API's sidecar methods: turn it on or off from the settings, read its status,
// read or replace the install's key. The key is sealed with Windows DPAPI for the current
// user under the config folder, never stored in settings.json, and kept in memory once read.
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { SidecarDispatcher } from "../protocol";
import { LocalApi, LocalApiError, newLocalApiKey, type LocalApiStatus } from "../../core/localApi";
import { runtimeLease } from "../../core/lease";
import { readBool, readSetting } from "../../shared/settingsSchema";
import type { CatalogEntry, Settings } from "../../shared/types";
import type { Served } from "../../core/chatOrchestrator";
import { transform } from "../humainVault";

export interface LocalApiDeps {
  configDir: string;
  settings: () => Settings;
  /** The installed, non-Dynamic entries (catalog, custom, Foundry). */
  installedEntries: () => Promise<CatalogEntry[]>;
  /** The model the app loaded last, served when a request names none. */
  lastLoaded: () => CatalogEntry | null;
  /** The app's own start path: the one-engine handoff and the GenieX version gate. */
  ensureServer: (entry: CatalogEntry, o: { signal: AbortSignal }) => Promise<Served>;
  /** The name a model server knows an entry by when Served carries none. */
  refOf: (entry: CatalogEntry) => string;
  /** Tests only: a key store in place of the DPAPI file. */
  keyStore?: { read(): Promise<string | null>; write(key: string): Promise<void> };
}

/** How the DPAPI helper names this credential in its errors. */
const WHAT = "local API";

/** The DPAPI-sealed key file under the config folder. */
export function dpapiKeyStore(configDir: string) {
  const file = path.join(configDir, "LocalApi", "key.dpapi");
  return {
    async read(): Promise<string | null> {
      const sealed = await fs.readFile(file, "utf8").catch((e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return null;
        throw new Error("Windows could not read the local API key.");
      });
      return sealed ? transform(sealed, false, WHAT) : null;
    },
    async write(key: string): Promise<void> {
      const sealed = await transform(key, true, WHAT);
      await fs.mkdir(path.dirname(file), { recursive: true });
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temp, sealed, { flag: "wx" });
        await fs.rename(temp, file);
      } finally {
        await fs.rm(temp, { force: true });
      }
    },
  };
}

/** Only models that run on this PC are offered: never a cloud entry. */
const isLocal = (e: CatalogEntry) => !e.cloud;

export function registerLocalApi(dispatcher: SidecarDispatcher, d: LocalApiDeps): { apply: () => Promise<LocalApiStatus>; stop: () => Promise<LocalApiStatus> } {
  const store = d.keyStore ?? dpapiKeyStore(d.configDir);
  let cached: string | null = null;
  const key = async (create: boolean): Promise<string> => {
    if (cached) return cached;
    const k = await store.read();
    if (k) return (cached = k);
    if (!create) return "";
    const fresh = newLocalApiKey();
    await store.write(fresh);
    return (cached = fresh);
  };

  const local = async () => (await d.installedEntries()).filter(isLocal);

  const api = new LocalApi({
    key: () => key(false),
    models: async () => (await local()).map((e) => ({ id: e.id, name: e.name })),
    open: async (asked, signal) => {
      const entries = await local();
      const last = d.lastLoaded();
      const entry = asked ? entries.find((e) => e.id === asked) : (last && isLocal(last) ? last : entries[0]);
      if (!entry) {
        throw asked
          ? new LocalApiError(404, `The model ${asked} is not installed in MKMN. GET /v1/models lists the ones that are.`, "model_not_found")
          : new LocalApiError(404, "No local model is installed in MKMN.", "model_not_found");
      }
      const lease = runtimeLease.acquire("api", `Local API: ${entry.name ?? entry.id}`, () => api.preempt());
      if (!lease) throw new LocalApiError(503, "MKMN is using the NPU right now. Try again in a few seconds.", "npu_busy");
      try {
        const srv = await d.ensureServer(entry, { signal });
        return { endpoint: srv.endpoint, served: srv.model ?? d.refOf(entry), release: () => lease.release() };
      } catch (e) {
        lease.release();
        if (e instanceof LocalApiError) throw e;
        throw new LocalApiError(503, `The model could not start: ${(e as Error).message}`, "model_start_failed");
      }
    },
  });

  const apply = async (): Promise<LocalApiStatus> => {
    const s = d.settings();
    if (!readBool(s, "localApiEnabled")) return api.stop();
    await key(true);
    return api.start(Number(readSetting(s, "localApiPort")));
  };

  dispatcher.register("localApiApply", apply);
  dispatcher.register("localApiStatus", () => api.status());
  dispatcher.register("localApiKey", () => key(true));
  dispatcher.register("localApiNewKey", async () => {
    const fresh = newLocalApiKey();
    await store.write(fresh);
    cached = fresh;
    return fresh;
  });

  return { apply, stop: () => api.stop() };
}
