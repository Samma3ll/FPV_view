import {
  Activity, AlertTriangle, CheckCircle2, Download, Edit3, HardDrive, Loader2, ShieldCheck, Trash2, Upload, Usb,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { MspSession, type DataflashReadProgress } from "./bf-msp";
import { rebootFcToMsc, webSerialSupport } from "./bf-serial";
import { Dialog } from "./dialogs";
import { api, bytes } from "./model";
import { formatDateTime, type BlackboxLog, type Drone } from "./hangar-model";

function formatRate(bytesPerSec: number) {
  if (bytesPerSec >= 1_000_000) return `${(bytesPerSec / 1_000_000).toFixed(2)} MB/s`;
  if (bytesPerSec >= 1_000) return `${Math.round(bytesPerSec / 1_000)} KB/s`;
  return `${bytesPerSec} B/s`;
}

function formatEta(remainingBytes: number, bytesPerSec: number) {
  if (bytesPerSec <= 0 || remainingBytes <= 0) return "";
  const sec = Math.ceil(remainingBytes / bytesPerSec);
  if (sec < 60) return `~${sec}s left`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `~${mins}m ${rem}s left`;
}

function defaultLogFilename(droneName: string, fcVersion: string) {
  const slug = droneName.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "drone";
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
    "_",
    String(now.getHours()).padStart(2, "0"),
    String(now.getMinutes()).padStart(2, "0"),
  ].join("");
  const ver = fcVersion ? `_BF${fcVersion}` : "";
  return `${slug}${ver}_${stamp}.bbl`;
}

export function BlackboxSection({
  drone,
  onChanged,
  notice,
}: {
  drone: Drone;
  onChanged: () => Promise<void>;
  notice: (text: string, error?: boolean) => void;
}) {
  const [connecting, setConnecting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [connection, setConnection] = useState<{ drone: Drone; session: MspSession } | null>(null);
  const [editing, setEditing] = useState<BlackboxLog | null>(null);
  const mountedRef = useRef(false);
  const sessionRef = useRef<MspSession | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const serialSupport = useMemo(() => webSerialSupport(), []);

  const logs = drone.blackbox_logs ?? [];

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void sessionRef.current?.close();
      sessionRef.current = null;
    };
  }, []);

  async function startUsbPull() {
    if (connecting) return;
    if (!serialSupport.supported) {
      notice(serialSupport.reason, true);
      return;
    }
    const sourceDrone = drone;
    setConnecting(true);
    try {
      const opened = await MspSession.connect();
      if (!opened) return;
      if (!mountedRef.current) {
        await opened.close();
        return;
      }
      sessionRef.current = opened;
      setConnection({ drone: sourceDrone, session: opened });
    } catch (reason) {
      if (mountedRef.current) notice(reason instanceof Error ? reason.message : String(reason), true);
    } finally {
      if (mountedRef.current) setConnecting(false);
    }
  }

  async function triggerMsc() {
    if (!serialSupport.supported) {
      notice(serialSupport.reason, true);
      return;
    }
    try {
      const sent = await rebootFcToMsc();
      if (sent) {
        notice("Sent msc to FC — wait a few seconds for it to mount as a USB drive, then upload .bbl/.bfl files.");
      }
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    }
  }

  async function uploadFiles(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    setUploading(true);
    let savedCount = 0;
    try {
      for (const file of list) {
        const params = new URLSearchParams({ filename: file.name, source: "upload" });
        const response = await fetch(`/api/hangar/drones/${drone.id}/blackbox?${params}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "X-Expected-Size": String(file.size),
          },
          body: file,
        });
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.detail || `Failed to upload ${file.name}`);
        }
        savedCount += 1;
      }
      await onChanged();
      notice(`Saved ${savedCount} Blackbox log${savedCount === 1 ? "" : "s"} to ${drone.name}.`);
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    } finally {
      setUploading(false);
    }
  }

  async function deleteLog(log: BlackboxLog) {
    if (!window.confirm(`Delete Blackbox log "${log.filename}" (${bytes(log.size)})?`)) return;
    try {
      await api(`/api/hangar/blackbox/${log.id}`, "DELETE");
      await onChanged();
      notice("Blackbox log deleted.");
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    }
  }

  return <>
    <section className="detail-card">
      <header className="panel-title">
        <span><Activity size={16} /> Blackbox Flight Logs ({logs.length})</span>
        <div className="panel-actions">
          <button
            className="btn compact"
            disabled={!serialSupport.supported || connecting || uploading}
            title={serialSupport.supported ? "Reboot FC into USB Mass Storage drive (useful for huge 128MB flash or SD cards)" : serialSupport.reason}
            onClick={() => void triggerMsc()}
          >
            <HardDrive size={14} /> USB Drive (msc)
          </button>
          <button
            className="btn compact"
            disabled={uploading || connecting}
            onClick={() => fileInputRef.current?.click()}
          >
            {uploading ? <Loader2 size={14} className="spin" /> : <Upload size={14} />}
            {uploading ? "Uploading…" : "Upload .bbl"}
          </button>
          <button
            className="btn primary compact"
            disabled={!serialSupport.supported || connecting || uploading}
            title={serialSupport.supported ? "Pull onboard Blackbox flash over USB, verify save, then optionally erase FC flash" : serialSupport.reason}
            onClick={() => void startUsbPull()}
          >
            {connecting ? <Loader2 size={14} className="spin" /> : <Usb size={14} />}
            {connecting ? "Connecting…" : "Pull from FC (USB)"}
          </button>
        </div>
      </header>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".bbl,.bfl,.txt,.log"
        className="sr-only"
        onChange={event => {
          if (event.target.files) void uploadFiles(event.target.files);
          event.target.value = "";
        }}
      />

      <div className="panel-body">
        {logs.length === 0 ? (
          <div className="panel-empty compact-empty">
            <div className="outline-icon"><Activity size={20} /></div>
            <p>Pull onboard Blackbox logs directly from your flight controller over USB, verify they are saved safely, and clean the FC flash for your next session.</p>
            <div className="hero-actions">
              <button
                className="btn primary compact"
                disabled={!serialSupport.supported || connecting || uploading}
                title={serialSupport.supported ? "Connect to FC over USB" : serialSupport.reason}
                onClick={() => void startUsbPull()}
              >
                {connecting ? <Loader2 size={14} className="spin" /> : <Usb size={14} />}
                Pull from FC (USB)
              </button>
              <button className="btn compact" disabled={uploading} onClick={() => fileInputRef.current?.click()}>
                <Upload size={14} /> Upload .bbl / .bfl
              </button>
            </div>
          </div>
        ) : (
          <div className="stack-list">
            {logs.map(log => (
              <div className="dash-row" key={log.id}>
                <div className="dash-row-main static-row">
                  <div className={`drone-mini-thumb${log.source === "usb_msp" ? " accent-tint" : ""}`}>
                    <Activity size={16} />
                  </div>
                  <div className="dash-row-copy">
                    <div className="row-title-line">
                      <strong>{log.filename}</strong>
                      <span className="mono-chip">{bytes(log.size)}</span>
                      {log.sessions > 0 && (
                        <span className="pill pill-ready">{log.sessions} flight{log.sessions === 1 ? "" : "s"}</span>
                      )}
                      {log.firmware && <span className="mono-chip">{log.firmware.split(" ")[0]} {log.firmware.split(" ")[1] ?? ""}</span>}
                    </div>
                    <small>
                      {formatDateTime(log.created)}
                      <i></i>{log.source === "usb_msp" ? "USB pull" : "Uploaded"}
                      {log.craft_name ? <><i></i>{log.craft_name}</> : null}
                      {log.notes ? <><i></i>{log.notes}</> : null}
                    </small>
                  </div>
                </div>
                <div className="dash-row-actions">
                  <button className="icon-btn" title="Edit name or notes" aria-label="Edit Blackbox log" onClick={() => setEditing(log)}>
                    <Edit3 size={14} />
                  </button>
                  <a className="icon-btn" title="Download Blackbox file" aria-label="Download Blackbox file" href={log.download_url}>
                    <Download size={15} />
                  </a>
                  <button className="icon-btn danger" title="Delete Blackbox log" aria-label="Delete Blackbox log" onClick={() => void deleteLog(log)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>

    {connection && (
      <BlackboxPullDialog
        drone={connection.drone}
        session={connection.session}
        onSaved={onChanged}
        notice={notice}
        close={() => {
          void connection.session.close();
          sessionRef.current = null;
          setConnection(null);
        }}
      />
    )}

    {editing && (
      <BlackboxEditDialog
        log={editing}
        close={() => setEditing(null)}
        onSaved={async () => {
          setEditing(null);
          await onChanged();
          notice("Blackbox log updated.");
        }}
      />
    )}
  </>;
}

type PullPhase = "ready" | "pulling" | "saving" | "saved" | "erasing" | "erased" | "erase_failed";

function BlackboxPullDialog({
  drone,
  session,
  onSaved,
  notice,
  close,
}: {
  drone: Drone;
  session: MspSession;
  onSaved: () => Promise<void>;
  notice: (text: string, error?: boolean) => void;
  close: () => void;
}) {
  const identity = session.identity!;
  const [flash, setFlash] = useState(identity.dataflash);
  const [phase, setPhase] = useState<PullPhase>("ready");
  const [filename, setFilename] = useState(() => defaultLogFilename(drone.name, identity.fcVersion));
  const [notes, setNotes] = useState("");
  const [progress, setProgress] = useState<DataflashReadProgress | null>(null);
  const [savedLog, setSavedLog] = useState<BlackboxLog | null>(null);
  const [eraseElapsed, setEraseElapsed] = useState(0);
  const [error, setError] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    abortRef.current?.abort();
  }, [session]);

  const expectedTarget = drone.specs.fc_target.trim();
  const targetMismatch = Boolean(
    expectedTarget &&
    identity.boardName &&
    expectedTarget.toUpperCase() !== identity.boardName.toUpperCase(),
  );

  const usedPercent = flash.totalSize > 0 ? Math.min(100, Math.round((flash.usedSize / flash.totalSize) * 100)) : 0;
  const pullPercent = progress && progress.totalBytes > 0
    ? Math.min(100, Math.round((progress.bytesRead / progress.totalBytes) * 100))
    : 0;

  async function runPullAndSave() {
    if (phase !== "ready") return;
    const controller = new AbortController();
    abortRef.current = controller;
    setError("");
    setPhase("pulling");
    try {
      const pulled = await session.readDataflash({
        signal: controller.signal,
        onProgress: setProgress,
      });

      setPhase("saving");
      const params = new URLSearchParams({
        filename: filename.trim() || defaultLogFilename(drone.name, identity.fcVersion),
        source: "usb_msp",
        notes: notes.trim(),
      });
      const bodyCopy = new Uint8Array(pulled.data.byteLength);
      bodyCopy.set(pulled.data);
      const response = await fetch(`/api/hangar/drones/${drone.id}/blackbox?${params}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Expected-Size": String(pulled.data.byteLength),
          "X-Expected-Sha256": pulled.sha256,
        },
        body: bodyCopy.buffer,
        signal: controller.signal,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.detail || `Server failed to verify Blackbox upload (${response.status})`);
      }
      const record: BlackboxLog = await response.json();
      if (record.size !== pulled.data.byteLength || record.sha256.toLowerCase() !== pulled.sha256.toLowerCase()) {
        throw new Error("Saved file checksum did not match pulled bytes — FC flash was NOT erased.");
      }

      setSavedLog(record);
      setPhase("saved");
      await onSaved();
      notice(`Blackbox log verified & saved (${bytes(record.size)}).`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setPhase("ready");
    } finally {
      abortRef.current = null;
    }
  }

  async function runEraseFlash() {
    if (phase !== "saved" || !savedLog) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setError("");
    setPhase("erasing");
    setEraseElapsed(0);
    try {
      const updatedSummary = await session.eraseDataflash({
        signal: controller.signal,
        onProgress: setEraseElapsed,
      });
      setFlash(updatedSummary);
      setPhase("erased");
      notice("FC Blackbox flash erased and ready for the next flight.");
    } catch (reason) {
      setError(`Could not verify flash erase. Your archive is saved; reconnect and check FC storage before flying. ${reason instanceof Error ? reason.message : String(reason)}`);
      setPhase("erase_failed");
    } finally {
      abortRef.current = null;
    }
  }

  const busy = phase === "pulling" || phase === "saving" || phase === "erasing";

  return <Dialog title={`Blackbox USB Pull · ${drone.name}`} closeDisabled={phase === "erasing"} close={() => { abortRef.current?.abort(); close(); }} wide>
    <div className="dialog-form">
      <div className="bf-parse-banner">
        <Usb size={16} />
        <div className="bf-parse-chips">
          <span className="mono-chip">{identity.variant || "BTFL"} {identity.fcVersion || ""}</span>
          {identity.boardName && <span className="mono-chip">{identity.boardName}</span>}
          {identity.craftName && <span className="mono-chip">Craft: {identity.craftName}</span>}
          <small>MSP API {identity.apiVersion}</small>
        </div>
      </div>

      {targetMismatch && (
        <div className="swap-callout" role="alert">
          <AlertTriangle size={16} />
          <div>
            <strong>Board target mismatch</strong>
            <small>
              Connected FC reports <code>{identity.boardName}</code>, while {drone.name} lists <code>{expectedTarget}</code>. Verify you plugged in the right quad before saving or erasing.
            </small>
          </div>
        </div>
      )}

      <div className="bb-flash-card">
        <div className="stock-numbers">
          <strong>
            {flash.supported ? `${bytes(flash.usedSize)} / ${bytes(flash.totalSize)}` : "No onboard flash"}
          </strong>
          <small>
            {!flash.supported
              ? "Not detected"
              : !flash.ready
                ? "Flash busy"
                : flash.usedSize === 0
                  ? "Empty (0%)"
                  : `${usedPercent}% used`}
          </small>
        </div>
        <div className="stock-track">
          <div className="stock-fill" style={{ width: `${usedPercent}%` }} />
        </div>
      </div>

      {phase === "ready" && (
        flash.supported && flash.usedSize > 0 ? (
          <>
            <div className="field-pair">
              <label>
                Archive filename
                <input maxLength={180} value={filename} onChange={e => setFilename(e.target.value)} />
              </label>
              <label>
                Session notes (optional)
                <input maxLength={400} placeholder="e.g. PID test, windy bando, new props" value={notes} onChange={e => setNotes(e.target.value)} />
              </label>
            </div>
            <p className="hint">
              Step 1 pulls all {bytes(flash.usedSize)} and verifies the SHA-256 checksum on disk. Nothing is erased until you confirm after saving.
            </p>
          </>
        ) : (
          <p className="hint">
            {!flash.supported
              ? "This flight controller did not report an onboard SPI Dataflash chip. If it uses a MicroSD card, use the USB Drive (msc) button and upload the .bbl/.bfl files."
              : "Onboard Blackbox flash is already clean (0 bytes used)."}
          </p>
        )
      )}

      {(phase === "pulling" || phase === "saving") && (
        <div className="bb-progress-card" role="status">
          <div className="row-title-line">
            <Loader2 size={16} className="spin" />
            <strong>
              {phase === "saving"
                ? "Saving & verifying SHA-256 checksum on disk…"
                : `Downloading Blackbox flash (${pullPercent}%)…`}
            </strong>
          </div>
          <progress value={phase === "saving" ? 100 : pullPercent} max={100} />
          {progress && phase === "pulling" && (
            <small className="mono">
              {bytes(progress.bytesRead)} / {bytes(progress.totalBytes)}
              {progress.bytesPerSec > 0 ? ` · ${formatRate(progress.bytesPerSec)} · ${formatEta(progress.totalBytes - progress.bytesRead, progress.bytesPerSec)}` : ""}
            </small>
          )}
        </div>
      )}

      {phase === "saved" && savedLog && (
        <div className="bb-verified-box">
          <div className="healthy-banner">
            <ShieldCheck size={22} />
            <div>
              <strong>Backup saved &amp; SHA-256 verified on disk</strong>
              <small>
                {savedLog.filename} · {bytes(savedLog.size)}
                {savedLog.sessions > 0 ? ` · ${savedLog.sessions} flight session${savedLog.sessions === 1 ? "" : "s"}` : ""}
                {" · "}#{savedLog.sha256.slice(0, 10)}
              </small>
            </div>
          </div>
          <div className="swap-callout">
            <AlertTriangle size={16} />
            <div>
              <strong>Ready to clean FC Blackbox storage?</strong>
              <small>
                Your log is safely archived with {drone.name}. You can now erase the onboard flash chip on the flight controller so it has full space for your next flights, or close and keep the data on the FC.
              </small>
            </div>
          </div>
        </div>
      )}

      {phase === "erasing" && (
        <div className="bb-progress-card" role="status">
          <div className="row-title-line">
            <Loader2 size={16} className="spin" />
            <strong>Erasing onboard Blackbox flash ({eraseElapsed}s)…</strong>
          </div>
          <small>Do not unplug USB while the SPI flash chip finishes erasing.</small>
        </div>
      )}

      {phase === "erased" && (
        <div className="healthy-banner">
          <CheckCircle2 size={22} />
          <div>
            <strong>All done — Blackbox archived &amp; FC flash cleaned</strong>
            <small>
              {savedLog?.filename} is saved with {drone.name}, and the flight controller now reports 0 B used. Safe to unplug USB.
            </small>
          </div>
        </div>
      )}

      {error && <p role="alert" className="error">{error}</p>}

      <footer className="dialog-actions">
        {phase === "ready" && (
          <>
            <button type="button" className="btn" onClick={close}>Close</button>
            {flash.supported && flash.ready && flash.usedSize > 0 && (
              <button type="button" className="btn primary" onClick={() => void runPullAndSave()}>
                <Usb size={15} /> Pull &amp; Save ({bytes(flash.usedSize)})
              </button>
            )}
          </>
        )}
        {busy && phase !== "erasing" && (
          <button type="button" className="btn" onClick={() => abortRef.current?.abort()}>
            Cancel
          </button>
        )}
        {phase === "saved" && (
          <>
            <button type="button" className="btn" onClick={close}>Keep on FC &amp; Close</button>
            <button type="button" className="btn primary" onClick={() => void runEraseFlash()}>
              <Trash2 size={14} /> Confirm &amp; Erase FC Flash
            </button>
          </>
        )}
        {(phase === "erased" || phase === "erase_failed") && (
          <button type="button" className="btn primary" onClick={close}>{phase === "erased" ? "Done" : "Close"}</button>
        )}
      </footer>
    </div>
  </Dialog>;
}

function BlackboxEditDialog({
  log,
  close,
  onSaved,
}: {
  log: BlackboxLog;
  close: () => void;
  onSaved: () => Promise<void>;
}) {
  const [filename, setFilename] = useState(log.filename);
  const [notes, setNotes] = useState(log.notes);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  return <Dialog title="Edit Blackbox log" close={close}>
    <form className="dialog-form" onSubmit={async event => {
      event.preventDefault();
      setSaving(true);
      setError("");
      try {
        await api(`/api/hangar/blackbox/${log.id}`, "PATCH", { filename, notes });
        await onSaved();
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        setSaving(false);
      }
    }}>
      <label>
        Filename
        <input autoFocus required maxLength={180} value={filename} onChange={e => setFilename(e.target.value)} />
      </label>
      <label>
        Flight / tune notes
        <textarea rows={3} maxLength={2000} placeholder="e.g. Testing 4.5.1 dynamic idle, slight propwash on dive pullout" value={notes} onChange={e => setNotes(e.target.value)} />
      </label>
      {error && <p role="alert" className="error">{error}</p>}
      <footer className="dialog-actions">
        <button type="button" className="btn" onClick={close}>Cancel</button>
        <button className="btn primary" disabled={saving}>Save</button>
      </footer>
    </form>
  </Dialog>;
}
