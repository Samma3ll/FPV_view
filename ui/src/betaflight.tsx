import {
  AlertTriangle, Check, ClipboardCopy, Cpu, Download, FileText, GitCompare, Loader2, Search, ShieldCheck, Star, Trash2, Upload, Usb,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { pullBetaflightCli, webSerialSupport, type CliPullCommand, type UsbPullProgress } from "./bf-serial";
import { Dialog } from "./dialogs";
import { api } from "./model";
import {
  backupTypeLabel, buildPortableCli, computeCliDiff, copyToClipboard, formatDateTime, previewParseBetaflight,
  type BetaflightBackup,
} from "./hangar-model";

export function usbStageText(progress: UsbPullProgress, command: CliPullCommand) {
  switch (progress.stage) {
    case "selecting": return "Select your flight controller COM port…";
    case "opening": return "Opening USB serial port (115200)…";
    case "entering_cli": return "Entering Betaflight CLI mode…";
    case "reading": {
      const kb = (progress.bytes / 1024).toFixed(1);
      return progress.bytes > 0
        ? `Reading ${command} (${kb} KB · ${progress.lines} lines)…`
        : `Waiting for ${command} output…`;
    }
    case "closing": return "Exiting CLI cleanly…";
  }
}

export function BackupUploadDialog({
  droneId, droneName, defaultFc, expectedTarget = "", initialContent = "", initialLabel = "", close, onSaved,
}: {
  droneId: string;
  droneName: string;
  defaultFc: string;
  expectedTarget?: string;
  initialContent?: string;
  initialLabel?: string;
  close: () => void;
  onSaved: (backup: BetaflightBackup) => Promise<void>;
}) {
  const [content, setContent] = useState(initialContent);
  const [label, setLabel] = useState(initialLabel);
  const [fcLabel, setFcLabel] = useState(defaultFc);
  const [notes, setNotes] = useState("");
  const [isPrimary, setIsPrimary] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [usbCommand, setUsbCommand] = useState<CliPullCommand>("diff all");
  const [usbProgress, setUsbProgress] = useState<UsbPullProgress | null>(null);
  const usbAbortRef = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const serialSupport = useMemo(() => webSerialSupport(), []);
  const preview = useMemo(() => (content.trim() ? previewParseBetaflight(content) : null), [content]);
  const targetMismatch = Boolean(
    expectedTarget.trim() &&
    preview?.boardTarget &&
    expectedTarget.trim().toUpperCase() !== preview.boardTarget.trim().toUpperCase(),
  );

  useEffect(() => () => { usbAbortRef.current?.abort(); }, []);

  async function pullFromFc() {
    if (usbProgress) return;
    const controller = new AbortController();
    usbAbortRef.current = controller;
    setError("");
    setUsbProgress({ stage: "selecting", bytes: 0, lines: 0 });
    try {
      const result = await pullBetaflightCli(usbCommand, {
        signal: controller.signal,
        onProgress: setUsbProgress,
      });
      if (!result) return;
      setContent(result.content);
      const parsed = previewParseBetaflight(result.content);
      if (!label.trim()) {
        const ver = parsed.bfVersion ? ` · BF ${parsed.bfVersion}` : "";
        setLabel(`USB ${result.command}${ver}`);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      usbAbortRef.current = null;
      setUsbProgress(null);
    }
  }

  async function loadFile(file: File) {
    try {
      const text = await file.text();
      setContent(text);
      if (!label.trim()) {
        setLabel(file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "));
      }
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not read file");
    }
  }

  return <Dialog title={`Save Betaflight backup · ${droneName}`} close={close} wide>
    <form className="dialog-form" onSubmit={async event => {
      event.preventDefault();
      if (!content.trim()) { setError("Upload or paste a Betaflight CLI diff/dump first."); return; }
      setSaving(true);
      setError("");
      try {
        const saved = await api<BetaflightBackup>(`/api/hangar/drones/${droneId}/backups`, "POST", {
          label, fc_label: fcLabel, notes, content, is_primary: isPrimary,
        });
        await onSaved(saved);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        setSaving(false);
      }
    }}>
      <div className="usb-pull-bar">
        <div className="usb-pull-info">
          <div className="row-title-line">
            <Usb size={16} />
            <strong>Pull directly from Flight Controller (USB)</strong>
          </div>
          <small>
            {usbProgress
              ? usbStageText(usbProgress, usbCommand)
              : serialSupport.supported
                ? "Read-only over Web Serial — enters CLI, runs command, and exits cleanly. Disconnect Betaflight Configurator first."
                : serialSupport.reason}
          </small>
        </div>
        <div className="usb-pull-controls">
          <select
            aria-label="Betaflight CLI command"
            className="status-select"
            value={usbCommand}
            disabled={Boolean(usbProgress) || !serialSupport.supported}
            onChange={event => setUsbCommand(event.target.value as CliPullCommand)}
          >
            <option value="diff all">diff all</option>
            <option value="dump all">dump all</option>
            <option value="diff">diff</option>
          </select>
          {usbProgress ? (
            <button type="button" className="btn compact" onClick={() => usbAbortRef.current?.abort()}>
              <Loader2 size={14} className="spin" /> Cancel
            </button>
          ) : (
            <button
              type="button"
              className="btn primary compact"
              disabled={!serialSupport.supported || saving}
              title={serialSupport.supported ? "Connect to FC via USB and pull CLI backup" : serialSupport.reason}
              onClick={() => void pullFromFc()}
            >
              <Usb size={14} /> Pull from FC
            </button>
          )}
        </div>
      </div>

      <div
        className={`import-box compact-drop${dragging ? " dragging" : ""}`}
        onDragOver={event => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={event => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files[0];
          if (file) void loadFile(file);
        }}
      >
        <Upload size={22} />
        <button type="button" className="text-button" onClick={() => fileRef.current?.click()}>
          Drop Betaflight <code>diff all</code> / <code>dump</code> file here or click to browse
        </button>
        <span>Supports <code>.txt</code>, <code>.cli</code>, <code>.cfg</code>, or paste directly below</span>
        <input
          ref={fileRef}
          type="file"
          accept=".txt,.cli,.cfg,.dump,.log,text/plain"
          className="sr-only"
          onChange={event => {
            const file = event.target.files?.[0];
            if (file) void loadFile(file);
            event.target.value = "";
          }}
        />
      </div>

      {preview && (
        <div className="bf-parse-banner">
          <ShieldCheck size={16} />
          <div className="bf-parse-chips">
            <span className="mono-chip">{backupTypeLabel(preview.backupType)}</span>
            {preview.bfVersion && <span className="mono-chip">BF {preview.bfVersion}</span>}
            {preview.boardTarget && <span className="mono-chip">{preview.boardTarget}</span>}
            {preview.mcu && <span className="mono-chip">{preview.mcu}</span>}
            {preview.craftName && <span className="mono-chip">Craft: {preview.craftName}</span>}
            <small>{preview.commands} commands · {preview.lines} lines</small>
          </div>
        </div>
      )}

      {targetMismatch && preview && (
        <div className="swap-callout" role="alert">
          <AlertTriangle size={16} />
          <div>
            <strong>Board target mismatch</strong>
            <small>
              Captured CLI reports <code>{preview.boardTarget}</code>, while {droneName} lists <code>{expectedTarget}</code>. Double-check you plugged in the right quad (or are intentionally recording a new FC swap) before saving.
            </small>
          </div>
        </div>
      )}

      <div className="field-pair">
        <label>
          Snapshot label
          <input
            maxLength={120}
            placeholder="e.g. Stock 4.5.1 + RPM filter tune"
            value={label}
            onChange={event => setLabel(event.target.value)}
          />
        </label>
        <label>
          Flight controller hardware
          <input
            maxLength={120}
            placeholder="e.g. SpeedyBee F7 V3"
            value={fcLabel}
            onChange={event => setFcLabel(event.target.value)}
          />
        </label>
      </div>

      <label>
        Betaflight CLI output (<code>diff all</code> recommended for clean FC swaps)
        <textarea
          className="cli-textarea"
          rows={9}
          spellCheck={false}
          placeholder={"# diff all\n# version\n# Betaflight / STM32F7X2 4.5.1 ...\nboard_name SPEEDYBEEF7V3\n..."}
          value={content}
          onChange={event => setContent(event.target.value)}
        />
      </label>

      <label>
        Tune / swap notes (optional)
        <input
          maxLength={400}
          placeholder="e.g. Motors reversed, UART2 ELRS, UART1 DJI O3, flies locked-in on 6S"
          value={notes}
          onChange={event => setNotes(event.target.value)}
        />
      </label>

      <label className="check">
        <input type="checkbox" checked={isPrimary} onChange={event => setIsPrimary(event.target.checked)} />
        Pin as Golden Restore for quick FC swaps
      </label>

      {error && <p role="alert" className="error">{error}</p>}
      <footer className="dialog-actions">
        <button type="button" className="btn" onClick={() => { usbAbortRef.current?.abort(); close(); }}>Cancel</button>
        <button className="btn primary" disabled={saving || Boolean(usbProgress) || !content.trim()}>Save backup</button>
      </footer>
    </form>
  </Dialog>;
}

function lineClass(line: string) {
  const trimmed = line.trim();
  if (!trimmed) return "cli-blank";
  if (trimmed.startsWith("#")) return "cli-comment";
  if (/^(board_name|manufacturer_id|mcu_id|resource|timer|dma)\b/i.test(trimmed)) return "cli-hw";
  if (/^(set|feature|aux|serial|profile|rateprofile|vtxtable|vtx|beeper)\b/i.test(trimmed)) return "cli-cmd";
  return "";
}

export function BackupViewerDialog({
  backupId, siblings = [], close, onUpdated, onDeleted, notice,
}: {
  backupId: string;
  siblings?: BetaflightBackup[];
  close: () => void;
  onUpdated: () => Promise<void>;
  onDeleted: () => Promise<void>;
  notice: (text: string, error?: boolean) => void;
}) {
  const [backup, setBackup] = useState<BetaflightBackup | null>(null);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<"full" | "portable" | "diff">("full");
  const [compareId, setCompareId] = useState("");
  const [compareBackup, setCompareBackup] = useState<BetaflightBackup | null>(null);
  const [search, setSearch] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api<BetaflightBackup>(`/api/hangar/backups/${backupId}`)
      .then(data => { if (active) setBackup(data); })
      .catch(reason => { if (active) notice(reason instanceof Error ? reason.message : String(reason), true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [backupId]);

  const otherBackups = siblings.filter(item => item.id !== backupId);

  useEffect(() => {
    if (mode !== "diff") return;
    const target = compareId || otherBackups[0]?.id || "";
    if (!target) { setCompareBackup(null); return; }
    if (target !== compareId) setCompareId(target);
    let active = true;
    api<BetaflightBackup>(`/api/hangar/backups/${target}`)
      .then(data => { if (active) setCompareBackup(data); })
      .catch(reason => { if (active) notice(reason instanceof Error ? reason.message : String(reason), true); });
    return () => { active = false; };
  }, [mode, compareId, otherBackups.length]);

  const portable = useMemo(() => buildPortableCli(backup?.content ?? ""), [backup?.content]);
  const activeText = mode === "portable" ? portable.text : (backup?.content ?? "");
  const filteredLines = useMemo(() => {
    const query = search.trim().toLowerCase();
    const lines = activeText.split("\n");
    if (!query) return lines.map((text, idx) => ({ num: idx + 1, text }));
    return lines
      .map((text, idx) => ({ num: idx + 1, text }))
      .filter(row => row.text.toLowerCase().includes(query));
  }, [activeText, search]);

  const diff = useMemo(() => {
    if (mode !== "diff" || !backup?.content || !compareBackup?.content) return null;
    return computeCliDiff(compareBackup.content, backup.content);
  }, [mode, backup?.content, compareBackup?.content]);

  async function copyActive() {
    await copyToClipboard(activeText);
    setCopied(true);
    notice(mode === "portable" ? "Copied portable cross-FC swap CLI." : "Copied full Betaflight CLI.");
    setTimeout(() => setCopied(false), 1800);
  }

  async function togglePrimary() {
    if (!backup || busy) return;
    setBusy(true);
    try {
      const updated = await api<BetaflightBackup>(`/api/hangar/backups/${backup.id}`, "PATCH", { is_primary: !backup.is_primary });
      setBackup(updated);
      await onUpdated();
      notice(updated.is_primary ? "Pinned as Golden Restore." : "Unpinned Golden Restore.");
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    } finally {
      setBusy(false);
    }
  }

  async function removeBackup() {
    if (!backup || busy) return;
    if (!window.confirm(`Delete backup "${backup.label}"?`)) return;
    setBusy(true);
    try {
      await api(`/api/hangar/backups/${backup.id}`, "DELETE");
      await onDeleted();
      notice("Backup deleted.");
      close();
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
      setBusy(false);
    }
  }

  return <Dialog title={backup ? backup.label : "Betaflight backup"} close={close} wide>
    <div className="dialog-form backup-viewer">
      {loading || !backup ? (
        <p className="hint">Loading CLI snapshot…</p>
      ) : <>
        <div className="bf-meta-bar">
          <div className="bf-parse-chips">
            {backup.is_primary && <span className="pill pill-ready"><Star size={12} /> Golden Restore</span>}
            <span className="mono-chip">{backupTypeLabel(backup.backup_type)}</span>
            {backup.bf_version && <span className="mono-chip">BF {backup.bf_version}</span>}
            {backup.board_target && <span className="mono-chip">{backup.board_target}</span>}
            {backup.mcu && <span className="mono-chip">{backup.mcu}</span>}
            {backup.fc_label && <span className="mono-chip"><Cpu size={12} /> {backup.fc_label}</span>}
            {backup.meta.sha && <span className="mono-chip">#{backup.meta.sha}</span>}
          </div>
          <small>{formatDateTime(backup.created)} · {backup.meta.command_count ?? 0} commands</small>
        </div>

        {backup.notes && <p className="backup-note-box">{backup.notes}</p>}

        {backup.meta.sections && backup.meta.sections.length > 0 && (
          <div className="tags">
            {backup.meta.sections.map(sec => <span key={sec}>{sec}</span>)}
          </div>
        )}

        <div className="bf-toolbar">
          <div className="format-switch" role="tablist" aria-label="Restore mode">
            <button type="button" className={mode === "full" ? "active" : ""} onClick={() => setMode("full")}>
              <FileText size={14} /> Same FC (Full)
            </button>
            <button type="button" className={mode === "portable" ? "active" : ""} onClick={() => setMode("portable")}>
              <ShieldCheck size={14} /> Different FC Swap
            </button>
            {otherBackups.length > 0 && (
              <button type="button" className={mode === "diff" ? "active" : ""} onClick={() => setMode("diff")}>
                <GitCompare size={14} /> Diff
              </button>
            )}
          </div>

          <div className="bf-toolbar-actions">
            {mode !== "diff" && <>
              <button type="button" className="btn primary compact" onClick={() => void copyActive()}>
                {copied ? <Check size={14} /> : <ClipboardCopy size={14} />}
                {copied ? "Copied" : mode === "portable" ? "Copy Swap CLI" : "Copy Full CLI"}
              </button>
              <a
                className="btn compact"
                href={`/api/hangar/backups/${backup.id}/download?mode=${mode}`}
              >
                <Download size={14} /> .txt
              </a>
            </>}
            <button type="button" className="btn compact" disabled={busy} onClick={() => void togglePrimary()}>
              <Star size={14} /> {backup.is_primary ? "Pinned" : "Set Golden"}
            </button>
            <button type="button" className="icon-btn danger" title="Delete backup" aria-label="Delete backup" disabled={busy} onClick={() => void removeBackup()}>
              <Trash2 size={15} />
            </button>
          </div>
        </div>

        {mode === "portable" && (
          <div className="swap-callout">
            <AlertTriangle size={16} />
            <div>
              <strong>Cross-FC Swap Mode ({portable.stripped} board-specific lines stripped)</strong>
              <small>Removed <code>board_name</code>, <code>resource</code>, <code>timer</code>, <code>dma</code>, gyro alignment, and SPI/I2C bus lines so you can paste PIDs, rates, filters, OSD, modes, and features onto a different FC model. Double-check UART ports, gyro orientation, and motor direction after pasting.</small>
            </div>
          </div>
        )}

        {mode === "diff" ? (
          <div className="diff-wrap">
            <div className="diff-controls">
              <label>
                Compare against
                <select value={compareId} onChange={event => setCompareId(event.target.value)}>
                  {otherBackups.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.label} ({item.bf_version ? `BF ${item.bf_version} · ` : ""}{formatDateTime(item.created)})
                    </option>
                  ))}
                </select>
              </label>
              {diff && (
                <div className="diff-stats">
                  <span className="pill pill-ready">+{diff.added} added</span>
                  <span className="pill pill-danger">-{diff.removed} removed</span>
                </div>
              )}
            </div>
            <div className="cli-code" role="region" aria-label="Backup diff">
              {!diff ? <p className="hint">Loading comparison…</p> : (
                diff.added === 0 && diff.removed === 0 ? (
                  <p className="hint">Both CLI snapshots are identical.</p>
                ) : (
                  diff.rows.filter(r => r.kind !== "same").map((row, idx) => (
                    <div key={idx} className={`cli-line diff-${row.kind}`}>
                      <span className="cli-sign">{row.kind === "add" ? "+" : "-"}</span>
                      <code>{row.line || " "}</code>
                    </div>
                  ))
                )
              )}
            </div>
          </div>
        ) : (
          <>
            <div className="search-field">
              <Search size={15} />
              <input
                placeholder="Filter CLI lines (e.g. set p_roll, serial, aux, osd_)"
                value={search}
                onChange={event => setSearch(event.target.value)}
              />
              {search && <small>{filteredLines.length} matches</small>}
            </div>
            <div className="cli-code" role="region" aria-label="Betaflight CLI contents">
              {filteredLines.map(row => (
                <div key={row.num} className={`cli-line ${lineClass(row.text)}`}>
                  <span className="cli-num">{row.num}</span>
                  <code>{row.text || " "}</code>
                </div>
              ))}
            </div>
          </>
        )}
      </>}
    </div>
  </Dialog>;
}
