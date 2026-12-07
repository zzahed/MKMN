import { useEffect, useState } from "react";
import type { LocalApiStatus } from "../core/localApi";
import { readBool, readSetting } from "../shared/settingsSchema";
import type { Settings } from "../shared/types";
import { api } from "./api";

type Save = (patch: Partial<Settings>) => Promise<unknown>;
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Settings → Developer → Local API: the switch, the address, the key and what the server is doing. */
export function LocalApiPanel({ settings, save }: { settings: Settings; save: Save }) {
  const enabled = readBool(settings, "localApiEnabled");
  const savedPort = Number(readSetting(settings, "localApiPort"));
  const [status, setStatus] = useState<LocalApiStatus | null>(null);
  const [port, setPort] = useState(String(savedPort));
  const [key, setKey] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  useEffect(() => { setPort(String(savedPort)); }, [savedPort]);

  // the status is read on opening, then every few seconds while it listens (the request count moves)
  useEffect(() => {
    let active = true;
    const read = () => void api().localApiStatus().then((s) => { if (active) setStatus(s); }).catch(() => undefined);
    read();
    const timer = enabled ? setInterval(read, 5000) : null;
    return () => { active = false; if (timer) clearInterval(timer); };
  }, [enabled]);

  useEffect(() => {
    let active = true;
    if (enabled) void api().localApiKey().then((k) => { if (active) setKey(k); }).catch((e) => { if (active) setError(messageOf(e)); });
    else setKey(null);
    return () => { active = false; };
  }, [enabled]);

  async function apply(patch: Partial<Settings>) {
    setBusy(true);
    setError("");
    try {
      await save(patch);
      setStatus(await api().localApiApply());
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy(text: string, what: string) {
    try { await navigator.clipboard.writeText(text); setNote(`${what} copied.`); }
    catch { setNote(`The clipboard refused the copy. Select the ${what.toLowerCase()} and copy it by hand.`); }
  }

  async function newKey() {
    setConfirmNew(false);
    setBusy(true);
    try { setKey(await api().localApiNewKey()); setShown(true); setNote("A new key was made. Apps that used the old key must be given this one."); }
    catch (e) { setError(messageOf(e)); }
    finally { setBusy(false); }
  }

  const portNumber = Number(port);
  const portValid = Number.isInteger(portNumber) && portNumber >= 1024 && portNumber <= 65535;

  return <>
    <p className="muted small">
      Lets other apps on this PC (editors, scripts, any OpenAI-compatible tool) use the local models MKMN runs.
      Off until you turn it on. Only this PC can reach it, every request needs the key below, and web pages are refused.
      Your own chats come first: sending one stops an answer another app is waiting for.
    </p>
    <label className="check">
      <input type="checkbox" checked={enabled} disabled={busy} onChange={(e) => void apply({ localApiEnabled: e.target.checked })} />
      <span> Turn on the local API</span>
    </label>
    <div className="row">
      <label className="small">Port{" "}
        <input type="number" min={1024} max={65535} value={port} disabled={busy} style={{ width: 90 }}
          onChange={(e) => setPort(e.target.value)} />
      </label>
      {portValid && portNumber !== savedPort && (
        <button type="button" className="ghost" disabled={busy} onClick={() => void apply({ localApiPort: portNumber })}>Use this port</button>
      )}
      {!portValid && <span className="warn small">Choose a port from 1024 to 65535.</span>}
    </div>
    <div className="small" role="status">
      {!status || status.state === "off" ? <span className="muted">Off: nothing is listening.</span>
        : status.state === "error" ? <span className="warn">{status.error}</span>
        : <>Listening on <code className="endpoint">{status.url}</code>{" "}
          <button type="button" className="ghost small-btn" onClick={() => void copy(status.url!, "Address")}>Copy</button>
          <span className="muted"> · {status.served} {status.served === 1 ? "request" : "requests"} answered</span></>}
    </div>
    {enabled && key && (
      <div className="row small">
        <span>API key</span>
        <code>{shown ? key : `${key.slice(0, 9)}${"•".repeat(12)}`}</code>
        <button type="button" className="ghost small-btn" onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</button>
        <button type="button" className="ghost small-btn" onClick={() => void copy(key, "Key")}>Copy</button>
        {confirmNew
          ? <button type="button" className="ghost small-btn" disabled={busy} onClick={() => void newKey()}>Confirm: the old key stops working</button>
          : <button type="button" className="ghost small-btn" disabled={busy} onClick={() => setConfirmNew(true)}>New key</button>}
      </div>
    )}
    {enabled && status?.state === "listening" && (
      <p className="muted small">In an app, set the base URL to <code>{status.url}</code>, the API key to the key above and the model to an id from <code>/v1/models</code>.</p>
    )}
    {note && <div className="muted small">{note}</div>}
    {error && <div className="warn small" role="alert">{error}</div>}
  </>;
}
