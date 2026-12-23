import { AlertCircle, ArrowDownToLine, Film, Folder, FolderOpen, HardDrive, Music2, Plus, RefreshCw, Server, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, bytes, defaults, formatName, formats, US, type Alternative, type FindingCorrection, type FlightEvent,
  type Format, type ImportEntry, type Media, type Settings } from "./model";
import { NasManagerDialog, type NasShare } from "./nas";

export function Dialog({ title, children, close, wide = false, closeDisabled = false }: { title: string; children: ReactNode; close: () => void; wide?: boolean; closeDisabled?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} className={wide ? "dialog wide" : "dialog"} onCancel={event => { event.preventDefault(); if (!closeDisabled) close(); }}>
    <header className="dialog-head"><h2>{title}</h2><button className="icon-btn" title="Close" aria-label="Close dialog" disabled={closeDisabled} onClick={close}><X size={19} /></button></header>
    {children}
  </dialog>;
}

export function FindingDialog({ finding, duration, playhead, close, save }: {
  finding: Alternative; duration: number; playhead?: number; close: () => void; save: (value: FindingCorrection) => Promise<void>;
}) {
  const [label, setLabel] = useState(finding.tags[0] ?? "");
  const [description, setDescription] = useState(finding.vision?.description ?? finding.reason);
  const [event, setEvent] = useState(finding.event);
  const [start, setStart] = useState(String(finding.in_us / US));
  const [end, setEnd] = useState(String(finding.out_us / US));
  const [at, setAt] = useState(String((finding.event_us ?? finding.in_us) / US));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  function timeField(name: string, value: string, setValue: (value: string) => void) {
    return <div className="finding-time">
      <label>{name}<input type="number" min={0} max={duration / US} step="any" required value={value}
        onChange={event => setValue(event.target.value)} /></label>
      {playhead !== undefined && <button className="text-button" type="button" aria-label={`Set ${name} to playhead`}
        onClick={() => setValue(String(playhead / US))}>Use playhead</button>}
    </div>;
  }
  return <Dialog title="Correct finding" close={close}>
    <form className="dialog-form" onSubmit={async submit => {
      submit.preventDefault();
      setSaving(true);
      setError("");
      try {
        await save({
          description, in_us: Math.round(Number(start) * US), out_us: Math.round(Number(end) * US),
          ...(event ? { event, event_us: Math.round(Number(at) * US) } : { label }),
        });
      } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
      finally { setSaving(false); }
    }}>
      <p className="hint">{finding.name}</p>
      {event ? <div className="field-pair">
        <label>Event type<select value={event} onChange={change => setEvent(change.target.value as FlightEvent)}>
          <option value="takeoff">Takeoff</option><option value="landing">Landing</option><option value="crash">Crash</option>
        </select></label>
        {timeField("Event time · seconds", at, setAt)}
      </div> : <label>Label<input autoFocus required maxLength={80} value={label} onChange={event => setLabel(event.target.value)} /></label>}
      <div className="field-pair">
        {timeField("Start · seconds", start, setStart)}
        {timeField("End · seconds", end, setEnd)}
      </div>
      <label>Description<textarea rows={3} maxLength={250} value={description} onChange={event => setDescription(event.target.value)} /></label>
      {error && <p role="alert" className="error">{error}</p>}
      <footer className="dialog-actions">
        <button type="button" className="btn" onClick={close}>Cancel</button>
        <button className="btn primary" disabled={saving}>Save correction</button>
      </footer>
    </form>
  </Dialog>;
}

export function SettingsForm({ initial, media = [], drones = [], save, close }: {
  initial?: Settings; media?: Media[]; drones?: { id: string; name: string; category: string }[]; save: (settings: Settings) => Promise<void>; close: () => void;
}) {
  const [settings, setSettings] = useState(initial ?? defaults);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  function update<K extends keyof Settings>(key: K, value: Settings[K]) {
    setSettings(existing => ({ ...existing, [key]: value }));
  }
  return <Dialog title={initial ? "Project settings" : "New project"} close={close}>
    <form className="dialog-form" onSubmit={async event => {
      event.preventDefault();
      setSaving(true);
      setError("");
      try { await save(settings); } catch (reason) { setError(String(reason instanceof Error ? reason.message : reason)); }
      finally { setSaving(false); }
    }}>
      <label>Project name<input autoFocus required maxLength={100} placeholder="Evening flight" value={settings.name} onChange={event => update("name", event.target.value)} /></label>
      {drones.length > 0 && <label>Flown with drone (optional)<select value={settings.drone_id ?? ""} onChange={event => update("drone_id", event.target.value || null)}>
        <option value="">Not linked</option>
        {drones.map(drone => <option key={drone.id} value={drone.id}>{drone.name} · {drone.category}</option>)}
      </select></label>}
      <fieldset className="workflow-options">
        <legend>Editing workflow</legend>
        <div className="field-pair">
          <label className="workflow-option"><input name="workflow" type="radio" value="auto" checked={settings.workflow === "auto"}
            onChange={() => update("workflow", "auto")} /><span><strong>Auto</strong><small>Analyze footage and suggest an edit.</small></span></label>
          <label className="workflow-option"><input name="workflow" type="radio" value="manual" checked={settings.workflow === "manual"}
            onChange={() => update("workflow", "manual")} /><span><strong>Manual</strong><small>Mark points and ranges, then prioritize them.</small></span></label>
        </div>
      </fieldset>
      <div className="field-pair">
        <label>Editing style<select value={settings.style} onChange={event => update("style", event.target.value as Settings["style"])}>
          <option value="mixed">Mixed</option><option value="cinematic">Cinematic</option><option value="freestyle">Freestyle</option>
        </select></label>
        {(settings.workflow === "auto" || settings.flight_bookends) && <label>{settings.workflow === "manual" ? "Flight event analysis" : "Analysis"}<select value={settings.analysis} onChange={event => update("analysis", event.target.value as Settings["analysis"])}>
          <option value="standard">Local vision + motion</option><option value="lightweight">Motion only</option>
        </select></label>}
      </div>
      <label className="check"><input type="checkbox" checked={settings.flight_bookends} onChange={event => update("flight_bookends", event.target.checked)} />
        Start with takeoff and end with landing or crash
      </label>
      <div className="field-pair">
        {formats.map(format => <div className="format-field" key={format}>
          <label className="check"><input type="checkbox" checked={settings.formats.includes(format)} onChange={() => {
            const enabled = settings.formats.includes(format);
            if (!enabled || settings.formats.length > 1) update("formats", enabled ? settings.formats.filter(item => item !== format) : [...settings.formats, format]);
          }} />{formatName(format)}</label>
          <label>Target seconds<input type="number" min={3} max={format === "landscape" ? 1800 : 600} required value={settings[format]}
            onChange={event => update(format, Number(event.target.value))} disabled={!settings.formats.includes(format)} /></label>
        </div>)}
      </div>
      {initial && <div className="field-pair">
        <label>Music<select value={settings.music ?? ""} onChange={event => update("music", event.target.value || null)}>
          <option value="">None</option>{media.filter(item => item.kind === "audio" && item.meta).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label>Music level · {Math.round(settings.music_level * 100)}%
          <input type="range" min={0} max={1} step={.01} value={settings.music_level} onChange={event => update("music_level", Number(event.target.value))} />
        </label>
      </div>}
      <details className="proxy-settings"><summary>Proxy settings</summary><div className="field-trio">
        <label>Resolution<select value={settings.proxy_height} onChange={event => update("proxy_height", Number(event.target.value) as Settings["proxy_height"])}>
          <option value={720}>720p</option><option value={1080}>1080p</option>
        </select></label>
        <label>Frames per second<select value={settings.proxy_fps} onChange={event => update("proxy_fps", Number(event.target.value) as Settings["proxy_fps"])}>
          {[24, 30, 60].map(value => <option key={value}>{value}</option>)}
        </select></label>
        <label>Bitrate · Mb/s<input type="number" min={4} max={8} required value={settings.proxy_mbps} onChange={event => update("proxy_mbps", Number(event.target.value))} /></label>
      </div></details>
      {error && <p className="error">{error}</p>}
      <footer className="dialog-actions"><button type="button" className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={saving}>{initial ? "Save settings" : "Create project"}</button></footer>
    </form>
  </Dialog>;
}

export function ImportFolder({ onImport, close }: { onImport: (paths: string[], share?: string) => Promise<void>; close: () => void }) {
  const [shares, setShares] = useState<NasShare[]>([]);
  const [activeShare, setActiveShare] = useState<string | null>(null);
  const [nasOpen, setNasOpen] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [folder, setFolder] = useState("");
  const [entries, setEntries] = useState<ImportEntry[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let ignore = false;
    api<NasShare[]>("/api/nas/shares")
      .then(result => { if (!ignore) setShares(result); })
      .catch(() => { if (!ignore) setShares([]); });
    return () => { ignore = true; };
  }, []);

  useEffect(() => {
    let ignore = false;
    setPending(true);
    setError("");
    const params = new URLSearchParams({ folder });
    if (activeShare) params.set("share", activeShare);
    api<{ entries: ImportEntry[] }>(`/api/imports?${params.toString()}`)
      .then(result => { if (!ignore) setEntries(result.entries); })
      .catch(reason => { if (!ignore) { setEntries([]); setError(reason.message); } })
      .finally(() => { if (!ignore) setPending(false); });
    return () => { ignore = true; };
  }, [folder, activeShare, refreshTick]);

  function selectSource(shareId: string | null) {
    if (shareId === activeShare) return;
    setActiveShare(shareId);
    setFolder("");
    setSelected([]);
  }

  function toggle(path: string) {
    setSelected(current => current.includes(path) ? current.filter(item => item !== path) : [...current, path]);
  }

  const currentShare = shares.find(item => item.id === activeShare) ?? null;
  const segments = folder.split("/").filter(Boolean);
  const footage = entries.filter(item => item.kind === "video").map(item => item.path);
  const allFootageSelected = footage.length > 0 && footage.every(path => selected.includes(path));

  return <>
    <Dialog title="Browse footage" close={close} wide>
      <div className="nas-source-bar" role="tablist" aria-label="Import source">
        <div className="nas-source-list">
          <button
            type="button"
            role="tab"
            aria-selected={activeShare === null}
            className={`nas-source-pill${activeShare === null ? " active" : ""}`}
            onClick={() => selectSource(null)}
          >
            <HardDrive size={14} />
            <span>Local folder</span>
          </button>
          {shares.map(share => {
            const dotClass = share.mounted ? "mounted" : share.last_error ? "error" : share.enabled ? "warn" : "";
            return (
              <button
                key={share.id}
                type="button"
                role="tab"
                aria-selected={activeShare === share.id}
                className={`nas-source-pill${activeShare === share.id ? " active" : ""}`}
                title={`${share.name} (${share.protocol.toUpperCase()} · ${share.host})`}
                onClick={() => selectSource(share.id)}
              >
                <span className={`nas-dot ${dotClass}`} aria-hidden="true" />
                <span>{share.name}</span>
                <span className={`nas-proto ${share.protocol}`}>{share.protocol}</span>
              </button>
            );
          })}
        </div>
        <button type="button" className="btn compact" onClick={() => setNasOpen(true)}>
          {shares.length > 0 ? <><Server size={14} /> Manage NAS</> : <><Plus size={14} /> Connect NAS</>}
        </button>
      </div>

      <div className="folder-path">
        <button className="btn" onClick={() => setFolder("")}>
          {currentShare ? <><Server size={15} /> {currentShare.name}</> : <><HardDrive size={15} /> Import folder</>}
        </button>
        {segments.map((part, index) => (
          <button className="path-part" key={index} onClick={() => setFolder(segments.slice(0, index + 1).join("/"))}>
            / {part}
          </button>
        ))}
      </div>

      {!pending && !error && footage.length > 0 && <div className="folder-selection">
        <label className="check"><input type="checkbox" checked={allFootageSelected} onChange={event => {
          const checked = event.currentTarget.checked;
          setSelected(current => checked ? [...new Set([...current, ...footage])] : current.filter(path => !footage.includes(path)));
        }} /> Select all footage in this folder</label>
      </div>}

      <div className="folder-entries">
        {pending ? <p className="message">{currentShare ? `Reading ${currentShare.name}…` : "Reading folder…"}</p> : error && currentShare ? (
          <div className="nas-inline-error" role="alert">
            <p><AlertCircle size={16} /><span>{error}</span></p>
            <div className="nas-inline-actions">
              <button type="button" className="btn compact" onClick={() => setRefreshTick(tick => tick + 1)}>
                <RefreshCw size={14} /> Retry
              </button>
              <button type="button" className="btn compact primary" onClick={() => setNasOpen(true)}>
                <Server size={14} /> Open NAS Manager
              </button>
            </div>
          </div>
        ) : entries.map(item => item.kind === "folder" ?
          <button key={item.path} className="folder-entry" onClick={() => setFolder(item.path)}><Folder size={17} /> <span>{item.name}</span><FolderOpen size={15} /></button> :
          <label key={item.path} className="folder-entry"><input type="checkbox" checked={selected.includes(item.path)} onChange={() => toggle(item.path)} />
            {item.kind === "audio" ? <Music2 size={16} /> : <Film size={16} />}<span>{item.name}</span><small>{bytes(item.size)}</small></label>
        )}
        {!pending && !entries.length && !error && <p className="message">This folder has no supported media.</p>}
      </div>

      <div className="dialog-form compact">
        {error && !currentShare && <p className="error">{error}</p>}
        {selected.length > 200 && <p className="error">Select up to 200 files per import.</p>}
        <p className="hint">
          {currentShare
            ? `NAS imports reference originals directly on ${currentShare.name} without copying. Proxies are cached locally for smooth editing.`
            : "Folder imports reference the originals in place. Matching sidecars are included automatically."}
        </p>
        <footer className="dialog-actions"><button className="btn" onClick={close}>Cancel</button>
          <button className="btn primary" disabled={!selected.length || selected.length > 200 || pending} onClick={async () => {
            setPending(true);
            try { await onImport(selected, activeShare ?? undefined); }
            catch (reason) { setError((reason as Error).message); setPending(false); }
          }}><Plus size={16} /> Import {selected.length || ""} {selected.length === 1 ? "file" : "files"}</button>
        </footer>
      </div>
    </Dialog>

    {nasOpen && (
      <NasManagerDialog
        close={() => {
          setNasOpen(false);
          setRefreshTick(tick => tick + 1);
        }}
        onChanged={updated => {
          setShares(updated);
          if (activeShare && !updated.some(item => item.id === activeShare)) {
            setActiveShare(null);
            setFolder("");
            setSelected([]);
          }
        }}
        onSelectShare={shareId => {
          setActiveShare(shareId);
          setFolder("");
          setSelected([]);
          setRefreshTick(tick => tick + 1);
        }}
      />
    )}
  </>;
}

export function ExportDialog({ format, hasSelection, close, render }: {
  format: Format; hasSelection: boolean; close: () => void;
  render: (preset: "1080p" | "4k" | "preview", selected: boolean) => Promise<void>;
}) {
  const [preset, setPreset] = useState<"1080p" | "4k" | "preview">("1080p");
  const [selected, setSelected] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  return <Dialog title={`Render ${format}`} close={close}>
    <form className="dialog-form" onSubmit={async event => {
      event.preventDefault(); setPending(true);
      try { await render(preset, preset === "preview" && selected); }
      catch (reason) { setError((reason as Error).message); setPending(false); }
    }}>
      <label>MP4 preset<select value={preset} onChange={event => setPreset(event.target.value as typeof preset)}>
        <option value="1080p">{format === "landscape" ? "1920 × 1080" : "1080 × 1920"} · 30 fps</option>
        {format === "landscape" && <option value="4k">3840 × 2160 · 30 fps</option>}
        <option value="preview">{format === "landscape" ? "960 × 540" : "540 × 960"} · Rendered preview</option>
      </select></label>
      {preset === "preview" && hasSelection && <label className="check"><input type="checkbox" checked={selected} onChange={event => setSelected(event.target.checked)} /> Selected shot only</label>}
      <p className="hint">The worker renders from the original footage. The MP4 will appear under Activity.</p>
      {error && <p className="error">{error}</p>}
      <footer className="dialog-actions"><button type="button" className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={pending}><ArrowDownToLine size={16} /> Queue render</button></footer>
    </form>
  </Dialog>;
}
