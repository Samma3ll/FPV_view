import {
  AlertTriangle, Camera, Check, CheckCircle2, CircuitBoard, ClipboardCopy, Cpu, Download, Edit3, ExternalLink, FileCode2,
  Link2, Loader2, Minus, Package, Plane, Plus, Search, ShieldCheck, Star, Terminal, Trash2, Unlink, Usb, Wrench,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { BackupUploadDialog, BackupViewerDialog, usbStageText } from "./betaflight";
import { pullBetaflightCli, webSerialSupport, type UsbPullProgress } from "./bf-serial";
import { BlackboxSection } from "./blackbox";
import { Dialog } from "./dialogs";
import { api } from "./model";
import {
  backupTypeLabel, buildPortableCli, CONSUMABLE_CATEGORIES, CONSUMABLE_UNITS, copyToClipboard,
  DRONE_CLASSES, ELECTRONIC_KINDS, ELECTRONIC_STATES, emptySpecs, formatDate, formatDateTime,
  previewParseBetaflight, STATUS_META,
  type BetaflightBackup, type Consumable, type Drone, type DroneSpecs, type DroneStatus,
  type Electronic, type ElectronicIssue, type ElectronicKind, type ElectronicState,
} from "./hangar-model";

type HangarTab = "fleet" | "electronics" | "consumables";

type HangarProps = {
  section: HangarTab;
  onSectionChange: (section: HangarTab) => void;
  selectedDroneId: string;
  onSelectDrone: (droneId: string) => void;
  drones: Drone[];
  consumables: Consumable[];
  electronics?: Electronic[];
  onRefresh: () => Promise<void>;
  notice: (text: string, error?: boolean) => void;
  openAddDroneNonce?: number;
  openAddConsumableNonce?: number;
  openAddElectronicNonce?: number;
  inspectBackupId?: string;
  onClearInspectBackup?: () => void;
};

export function HangarView({
  section, onSectionChange, selectedDroneId, onSelectDrone, drones, consumables, electronics = [],
  onRefresh, notice, openAddDroneNonce, openAddConsumableNonce, openAddElectronicNonce,
  inspectBackupId, onClearInspectBackup,
}: HangarProps) {
  const [droneDetail, setDroneDetail] = useState<Drone | null>(null);
  const [fleetSearch, setFleetSearch] = useState("");
  const [fleetStatus, setFleetStatus] = useState<"all" | DroneStatus>("all");
  const [consumableSearch, setConsumableSearch] = useState("");
  const [consumableCat, setConsumableCat] = useState<string>("all");
  const [consumableDrone, setConsumableDrone] = useState<string>("all");
  const [lowStockOnly, setLowStockOnly] = useState(false);

  const [elecSearch, setElecSearch] = useState("");
  const [elecKind, setElecKind] = useState<"all" | ElectronicKind>("all");
  const [elecState, setElecState] = useState<"all" | ElectronicState>("all");
  const [elecDrone, setElecDrone] = useState<string>("all");
  const [elecAttentionOnly, setElecAttentionOnly] = useState(false);

  const [droneModal, setDroneModal] = useState<"new" | Drone | null>(null);
  const [consumableModal, setConsumableModal] = useState<"new" | Consumable | null>(null);
  const [electronicModal, setElectronicModal] = useState<{ mode: "new"; defaultDroneId?: string } | Electronic | null>(null);
  const [issueModal, setIssueModal] = useState<Electronic | null>(null);
  const [backupUploadOpen, setBackupUploadOpen] = useState(false);
  const [backupDraft, setBackupDraft] = useState<{ drone: Drone; content: string; label: string } | null>(null);
  const [usbPullProgress, setUsbPullProgress] = useState<UsbPullProgress | null>(null);
  const usbPullAbortRef = useRef<AbortController | null>(null);
  const [viewerBackupId, setViewerBackupId] = useState<string | null>(null);
  const [linkPartsOpen, setLinkPartsOpen] = useState(false);
  const [linkElectronicsOpen, setLinkElectronicsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const serialSupport = useMemo(() => webSerialSupport(), []);
  const backupUploadDrone = backupDraft?.drone ?? droneDetail;

  useEffect(() => () => { usbPullAbortRef.current?.abort(); }, []);

  async function pullDiffFromFc() {
    if (!droneDetail || usbPullProgress) return;
    if (!serialSupport.supported) {
      notice(serialSupport.reason, true);
      return;
    }
    const controller = new AbortController();
    usbPullAbortRef.current = controller;
    setUsbPullProgress({ stage: "selecting", bytes: 0, lines: 0 });
    try {
      const result = await pullBetaflightCli("diff all", {
        signal: controller.signal,
        onProgress: setUsbPullProgress,
      });
      if (!result) return;
      const parsed = previewParseBetaflight(result.content);
      const ver = parsed.bfVersion ? ` · BF ${parsed.bfVersion}` : "";
      setBackupDraft({ drone: droneDetail, content: result.content, label: `USB diff all${ver}` });
      setBackupUploadOpen(true);
      notice(`Pulled diff all (${(result.bytes / 1024).toFixed(1)} KB) from flight controller.`);
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    } finally {
      usbPullAbortRef.current = null;
      setUsbPullProgress(null);
    }
  }

  useEffect(() => {
    if (openAddDroneNonce) setDroneModal("new");
  }, [openAddDroneNonce]);

  useEffect(() => {
    if (openAddConsumableNonce) setConsumableModal("new");
  }, [openAddConsumableNonce]);

  useEffect(() => {
    if (openAddElectronicNonce) setElectronicModal({ mode: "new" });
  }, [openAddElectronicNonce]);

  useEffect(() => {
    if (inspectBackupId) {
      setViewerBackupId(inspectBackupId);
      onClearInspectBackup?.();
    }
  }, [inspectBackupId]);

  const activeDroneId = useMemo(() => {
    if (selectedDroneId && drones.some(d => d.id === selectedDroneId)) return selectedDroneId;
    return drones[0]?.id ?? "";
  }, [selectedDroneId, drones]);

  async function loadDroneDetail(id: string) {
    if (!id) { setDroneDetail(null); return; }
    try {
      const data = await api<Drone>(`/api/hangar/drones/${id}`);
      setDroneDetail(data);
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    }
  }

  useEffect(() => {
    void loadDroneDetail(activeDroneId);
  }, [activeDroneId, drones]);

  const filteredDrones = useMemo(() => {
    const q = fleetSearch.trim().toLowerCase();
    return drones.filter(drone => {
      if (fleetStatus !== "all" && drone.status !== fleetStatus) return false;
      if (!q) return true;
      const haystack = [
        drone.name, drone.callsign, drone.category, drone.specs.frame,
        drone.specs.fc, drone.specs.fc_target, drone.specs.vtx, drone.specs.receiver,
      ].join(" ").toLowerCase();
      return haystack.includes(q);
    });
  }, [drones, fleetSearch, fleetStatus]);

  const filteredConsumables = useMemo(() => {
    const q = consumableSearch.trim().toLowerCase();
    return consumables.filter(item => {
      if (consumableCat !== "all" && item.category !== consumableCat) return false;
      if (consumableDrone !== "all" && !item.drone_ids.includes(consumableDrone)) return false;
      if (lowStockOnly && !item.low_stock) return false;
      if (!q) return true;
      const haystack = [item.name, item.category, item.spec, item.vendor, item.location, item.notes].join(" ").toLowerCase();
      return haystack.includes(q);
    });
  }, [consumables, consumableSearch, consumableCat, consumableDrone, lowStockOnly]);

  const lowStockCount = useMemo(() => consumables.filter(c => c.low_stock).length, [consumables]);
  const totalUnits = useMemo(() => consumables.reduce((sum, c) => sum + c.quantity, 0), [consumables]);
  const totalValue = useMemo(() => consumables.reduce((sum, c) => sum + (c.unit_cost ?? 0) * c.quantity, 0), [consumables]);
  const droneNameById = useMemo(() => new Map(drones.map(d => [d.id, d.name])), [drones]);

  const elecAttentionCount = useMemo(
    () => electronics.filter(e => e.state !== "good" || e.open_issue_count > 0).length,
    [electronics],
  );
  const elecInstalledCount = useMemo(() => electronics.filter(e => Boolean(e.drone_id)).length, [electronics]);
  const elecTotalValue = useMemo(() => electronics.reduce((sum, e) => sum + (e.cost ?? 0), 0), [electronics]);

  const filteredElectronics = useMemo(() => {
    const q = elecSearch.trim().toLowerCase();
    return electronics.filter(item => {
      if (elecKind !== "all" && item.kind !== elecKind) return false;
      if (elecState !== "all" && item.state !== elecState) return false;
      if (elecDrone === "unassigned" && item.drone_id) return false;
      if (elecDrone !== "all" && elecDrone !== "unassigned" && item.drone_id !== elecDrone) return false;
      if (elecAttentionOnly && item.state === "good" && item.open_issue_count === 0) return false;
      if (!q) return true;
      const issueText = item.issues.map(i => i.summary).join(" ");
      const haystack = [
        item.name, item.serial, item.spec, item.vendor, item.location, item.notes,
        item.drone_name ?? "", ELECTRONIC_KINDS[item.kind]?.label ?? item.kind, issueText,
      ].join(" ").toLowerCase();
      return haystack.includes(q);
    });
  }, [electronics, elecSearch, elecKind, elecState, elecDrone, elecAttentionOnly]);

  const linkedConsumables = useMemo(() => {
    if (!droneDetail) return [];
    const set = new Set(droneDetail.consumable_ids);
    return consumables.filter(c => set.has(c.id));
  }, [droneDetail, consumables]);

  const linkedElectronics = useMemo(() => {
    if (!droneDetail) return [];
    if (droneDetail.electronics) return droneDetail.electronics;
    return electronics.filter(e => e.drone_id === droneDetail.id);
  }, [droneDetail, electronics]);

  async function quickCopyBackup(backup: BetaflightBackup, mode: "full" | "portable") {
    try {
      const full = await api<BetaflightBackup>(`/api/hangar/backups/${backup.id}`);
      const raw = full.content ?? "";
      const text = mode === "portable" ? buildPortableCli(raw).text : raw;
      await copyToClipboard(text);
      notice(mode === "portable"
        ? `Copied cross-FC portable CLI from ${backup.label}.`
        : `Copied full Betaflight CLI from ${backup.label}.`);
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    }
  }

  async function quickStatus(drone: Drone, status: DroneStatus) {
    if (busy || drone.status === status) return;
    setBusy(true);
    try {
      await api<Drone>(`/api/hangar/drones/${drone.id}`, "PUT", {
        name: drone.name, callsign: drone.callsign, category: drone.category, status,
        specs: drone.specs, notes: drone.notes, flights: drone.flights, last_flown: drone.last_flown,
      });
      await onRefresh();
      await loadDroneDetail(drone.id);
      notice(`${drone.name} marked as ${STATUS_META[status].label}.`);
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    } finally {
      setBusy(false);
    }
  }

  async function logFlight(drone: Drone) {
    if (busy) return;
    setBusy(true);
    try {
      const updated = await api<Drone>(`/api/hangar/drones/${drone.id}/flight`, "POST");
      setDroneDetail(updated);
      await onRefresh();
      notice(`Logged flight #${updated.flights} for ${drone.name}.`);
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    } finally {
      setBusy(false);
    }
  }

  async function deleteDrone(drone: Drone) {
    if (!window.confirm(`Remove "${drone.name}" and all ${drone.backup_count} saved Betaflight backups?`)) return;
    setBusy(true);
    try {
      await api(`/api/hangar/drones/${drone.id}`, "DELETE");
      await onRefresh();
      notice(`${drone.name} removed from hangar.`);
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    } finally {
      setBusy(false);
    }
  }

  async function uploadPhoto(drone: Drone, file: File) {
    setBusy(true);
    try {
      const response = await fetch(`/api/hangar/drones/${drone.id}/photo`, {
        method: "POST",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.detail || response.statusText);
      }
      const updated: Drone = await response.json();
      setDroneDetail(updated);
      await onRefresh();
      notice("Drone photo updated.");
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    } finally {
      setBusy(false);
    }
  }

  async function removePhoto(drone: Drone) {
    setBusy(true);
    try {
      const updated = await api<Drone>(`/api/hangar/drones/${drone.id}/photo`, "DELETE");
      setDroneDetail(updated);
      await onRefresh();
      notice("Drone photo removed.");
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    } finally {
      setBusy(false);
    }
  }

  async function adjustConsumable(item: Consumable, delta: number) {
    try {
      await api(`/api/hangar/consumables/${item.id}/adjust`, "POST", { delta });
      await onRefresh();
      const next = Math.max(0, item.quantity + delta);
      notice(`${item.name}: ${next} ${item.unit} in stock.`);
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    }
  }

  async function deleteConsumable(item: Consumable) {
    if (!window.confirm(`Delete "${item.name}" from consumables inventory?`)) return;
    try {
      await api(`/api/hangar/consumables/${item.id}`, "DELETE");
      await onRefresh();
      notice(`${item.name} deleted.`);
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    }
  }

  async function quickElectronicState(piece: Electronic, state: ElectronicState) {
    if (piece.state === state) return;
    try {
      await api<Electronic>(`/api/hangar/electronics/${piece.id}`, "PATCH", { state });
      await onRefresh();
      if (droneDetail) await loadDroneDetail(droneDetail.id);
      notice(`${piece.name} marked as ${ELECTRONIC_STATES[state].label}.`);
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    }
  }

  async function quickElectronicDrone(piece: Electronic, droneId: string | null) {
    if ((piece.drone_id ?? null) === droneId) return;
    try {
      await api<Electronic>(`/api/hangar/electronics/${piece.id}`, "PATCH", { drone_id: droneId });
      await onRefresh();
      if (droneDetail) await loadDroneDetail(droneDetail.id);
      notice(droneId
        ? `${piece.name} linked to ${droneNameById.get(droneId) ?? "drone"}.`
        : `${piece.name} unlinked (now Spare / Unassigned).`);
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    }
  }

  async function toggleElectronicIssue(piece: Electronic, issue: ElectronicIssue) {
    try {
      await api<Electronic>(`/api/hangar/electronics/${piece.id}/issues/${issue.id}`, "PATCH", {
        resolved: !issue.resolved,
      });
      await onRefresh();
      if (droneDetail) await loadDroneDetail(droneDetail.id);
      notice(issue.resolved ? "Problem reopened." : "Problem marked resolved.");
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    }
  }

  async function deleteElectronicIssue(piece: Electronic, issue: ElectronicIssue) {
    try {
      await api<Electronic>(`/api/hangar/electronics/${piece.id}/issues/${issue.id}`, "DELETE");
      await onRefresh();
      if (droneDetail) await loadDroneDetail(droneDetail.id);
      notice("Problem entry removed.");
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    }
  }

  async function deleteElectronic(piece: Electronic) {
    if (!window.confirm(`Delete "${piece.name}" and its problem log from tracked electronics?`)) return;
    try {
      await api(`/api/hangar/electronics/${piece.id}`, "DELETE");
      await onRefresh();
      if (droneDetail) await loadDroneDetail(droneDetail.id);
      notice(`${piece.name} deleted.`);
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    }
  }

  async function pinBackup(backup: BetaflightBackup) {
    try {
      await api(`/api/hangar/backups/${backup.id}`, "PATCH", { is_primary: true });
      await onRefresh();
      if (droneDetail) await loadDroneDetail(droneDetail.id);
      notice(`Pinned "${backup.label}" as Golden Restore.`);
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    }
  }

  const backups = droneDetail?.backups ?? [];
  const goldenBackup = droneDetail?.primary_backup ?? null;

  return <div className="hangar-shell">
    <nav className="workbar" aria-label="Hangar sections">
      <div className="workspace-title"><Wrench size={17} /><strong>Drone Hangar</strong></div>
      <div className="format-switch" role="tablist" aria-label="Hangar tabs">
        <button
          role="tab"
          aria-selected={section === "fleet"}
          className={section === "fleet" ? "active" : ""}
          onClick={() => onSectionChange("fleet")}
        >
          <Cpu size={15} /> Fleet <small>{drones.length}</small>
        </button>
        <button
          role="tab"
          aria-selected={section === "electronics"}
          className={section === "electronics" ? "active" : ""}
          onClick={() => onSectionChange("electronics")}
        >
          <CircuitBoard size={15} /> Electronics <small>{electronics.length}</small>
          {elecAttentionCount > 0 && <span className="alert-dot" title={`${elecAttentionCount} need attention`} />}
        </button>
        <button
          role="tab"
          aria-selected={section === "consumables"}
          className={section === "consumables" ? "active" : ""}
          onClick={() => onSectionChange("consumables")}
        >
          <Package size={15} /> Consumables <small>{consumables.length}</small>
          {lowStockCount > 0 && <span className="alert-dot" title={`${lowStockCount} low stock`} />}
        </button>
      </div>
      <div className="work-actions">
        {section === "fleet" ? (
          <>
            {droneDetail && (
              <button className="btn" disabled={Boolean(usbPullProgress)} onClick={() => { setBackupDraft(null); setBackupUploadOpen(true); }}>
                <Terminal size={15} /> Save Betaflight backup
              </button>
            )}
            <button className="btn primary" onClick={() => setDroneModal("new")}>
              <Plus size={15} /> Add drone
            </button>
          </>
        ) : section === "electronics" ? (
          <button className="btn primary" onClick={() => setElectronicModal({ mode: "new" })}>
            <Plus size={15} /> Add electronic piece
          </button>
        ) : (
          <button className="btn primary" onClick={() => setConsumableModal("new")}>
            <Plus size={15} /> Add consumable
          </button>
        )}
      </div>
    </nav>

    {section === "fleet" ? (
      <main className="hangar-fleet-grid">
        <aside className="fleet-sidebar" aria-label="Drone fleet list">
          <header className="panel-title">
            <span><Cpu size={16} /> Fleet ({filteredDrones.length})</span>
            <button className="icon-btn" title="Add drone" aria-label="Add drone" onClick={() => setDroneModal("new")}><Plus size={16} /></button>
          </header>
          <div className="sidebar-controls">
            <div className="search-field">
              <Search size={14} />
              <input
                placeholder="Search quad, FC target, frame…"
                value={fleetSearch}
                onChange={event => setFleetSearch(event.target.value)}
              />
            </div>
            <div className="filter-pills">
              {(["all", "ready", "maintenance", "grounded"] as const).map(status => (
                <button
                  key={status}
                  className={`filter-pill${fleetStatus === status ? " active" : ""}`}
                  onClick={() => setFleetStatus(status)}
                >
                  {status === "all" ? "All" : STATUS_META[status].short}
                </button>
              ))}
            </div>
          </div>
          <div className="fleet-list">
            {filteredDrones.length === 0 ? (
              <div className="panel-empty">
                <div className="outline-icon"><Cpu size={20} /></div>
                <p>{drones.length === 0 ? "No drones in your hangar yet." : "No drones match this filter."}</p>
                {drones.length === 0 && <button className="btn primary compact" onClick={() => setDroneModal("new")}><Plus size={14} /> Add drone</button>}
              </div>
            ) : filteredDrones.map(drone => {
              const meta = STATUS_META[drone.status];
              const selected = drone.id === activeDroneId;
              return <button
                key={drone.id}
                className={`fleet-item${selected ? " selected" : ""}`}
                onClick={() => onSelectDrone(drone.id)}
              >
                <div className="drone-mini-thumb">
                  {drone.photo ? <img src={drone.photo} alt="" /> : <Cpu size={18} />}
                </div>
                <div className="fleet-item-copy">
                  <div className="fleet-item-top">
                    <strong>{drone.name}</strong>
                    <span className={`pill pill-${meta.tone}`}>{meta.short}</span>
                  </div>
                  <small>
                    {drone.category}
                    {drone.specs.fc_target ? <><i></i>{drone.specs.fc_target}</> : null}
                  </small>
                  <div className="fleet-item-meta">
                    <span className={drone.backup_count > 0 ? "ok-meta" : "warn-meta"}>
                      <Terminal size={12} /> {drone.backup_count > 0 ? `${drone.backup_count} BF backup${drone.backup_count === 1 ? "" : "s"}` : "No backup"}
                    </span>
                    {(drone.electronic_issue_count ?? 0) > 0 && (
                      <span className="warn-meta">
                        <AlertTriangle size={12} /> {drone.electronic_issue_count} part issue{drone.electronic_issue_count === 1 ? "" : "s"}
                      </span>
                    )}
                    <span>{drone.flights} flights</span>
                  </div>
                </div>
              </button>;
            })}
          </div>
        </aside>

        <section className="fleet-detail" aria-label="Drone details">
          {!droneDetail ? (
            <div className="monitor-empty detail-empty">
              <div className="frame-corners" />
              <div className="empty-view">
                <div className="aperture"><Cpu size={27} /></div>
                <h1>Your FPV Fleet Hangar</h1>
                <p>Catalogue your quads, track every build component, link spare parts, and archive Betaflight CLI backups for fast flight controller swaps.</p>
                <button className="btn primary" onClick={() => setDroneModal("new")}><Plus size={16} /> Add your first drone</button>
              </div>
            </div>
          ) : (
            <div className="detail-scroll">
              <header className="drone-hero-card">
                <div className="drone-photo-box">
                  {droneDetail.photo ? <img src={droneDetail.photo} alt={droneDetail.name} /> : <Cpu size={34} />}
                  <div className="photo-overlay">
                    <button className="btn compact" disabled={busy} onClick={() => photoInputRef.current?.click()}>
                      <Camera size={13} /> {droneDetail.photo ? "Change" : "Photo"}
                    </button>
                    {droneDetail.photo && (
                      <button className="icon-btn danger" title="Remove photo" aria-label="Remove photo" disabled={busy} onClick={() => void removePhoto(droneDetail)}>
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                  <input
                    ref={photoInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="sr-only"
                    onChange={event => {
                      const file = event.target.files?.[0];
                      if (file) void uploadPhoto(droneDetail, file);
                      event.target.value = "";
                    }}
                  />
                </div>

                <div className="drone-hero-info">
                  <div className="drone-hero-top">
                    <div>
                      <div className="row-title-line">
                        <h1>{droneDetail.name}</h1>
                        {droneDetail.callsign && <span className="mono-chip">{droneDetail.callsign}</span>}
                        <span className={`pill pill-${STATUS_META[droneDetail.status].tone}`}>
                          {STATUS_META[droneDetail.status].label}
                        </span>
                      </div>
                      <p className="hint">
                        {droneDetail.category}
                        {droneDetail.specs.frame ? ` · ${droneDetail.specs.frame}` : ""}
                        {droneDetail.specs.weight_g ? ` · ${droneDetail.specs.weight_g} g` : ""}
                      </p>
                    </div>
                    <div className="drone-hero-actions">
                      <select
                        aria-label="Drone status"
                        className="status-select"
                        value={droneDetail.status}
                        disabled={busy}
                        onChange={event => void quickStatus(droneDetail, event.target.value as DroneStatus)}
                      >
                        {(Object.keys(STATUS_META) as DroneStatus[]).map(key => (
                          <option key={key} value={key}>{STATUS_META[key].label}</option>
                        ))}
                      </select>
                      <button className="btn compact" disabled={busy} onClick={() => void logFlight(droneDetail)}>
                        <Plane size={14} /> +1 Flight ({droneDetail.flights})
                      </button>
                      <button className="btn compact" onClick={() => setDroneModal(droneDetail)}>
                        <Edit3 size={14} /> Edit
                      </button>
                      <button className="icon-btn danger" title="Delete drone" aria-label="Delete drone" disabled={busy} onClick={() => void deleteDrone(droneDetail)}>
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>

                  <div className="drone-quick-metrics">
                    <div><span>FC TARGET</span><strong>{droneDetail.specs.fc_target || "—"}</strong></div>
                    <div><span>VIDEO</span><strong>{droneDetail.specs.vtx || "—"}</strong></div>
                    <div><span>BATTERY</span><strong>{droneDetail.specs.battery_spec || "—"}</strong></div>
                    <div><span>LAST FLOWN</span><strong>{droneDetail.last_flown || "Never"}</strong></div>
                  </div>
                </div>
              </header>

              {/* Betaflight Backups & Fast FC Swap Panel */}
              <section className="detail-card bf-section">
                <header className="panel-title">
                  <span><Terminal size={16} /> Betaflight Backups &amp; Fast FC Swap</span>
                  <div className="panel-actions">
                    {usbPullProgress ? (
                      <button className="btn compact" onClick={() => usbPullAbortRef.current?.abort()}>
                        <Loader2 size={14} className="spin" /> Cancel USB pull
                      </button>
                    ) : (
                      <button
                        className="btn compact"
                        disabled={!serialSupport.supported || busy}
                        title={serialSupport.supported ? "Plug in FC over USB and pull diff all directly" : serialSupport.reason}
                        onClick={() => void pullDiffFromFc()}
                      >
                        <Usb size={14} /> Pull diff all (USB)
                      </button>
                    )}
                    <button className="btn primary compact" disabled={Boolean(usbPullProgress)} onClick={() => { setBackupDraft(null); setBackupUploadOpen(true); }}>
                      <Plus size={14} /> Save CLI backup
                    </button>
                  </div>
                </header>
                <div className="panel-body">
                  {usbPullProgress && (
                    <div className="usb-live-status" role="status">
                      <Loader2 size={16} className="spin" />
                      <span>{usbStageText(usbPullProgress, "diff all")}</span>
                      <button className="btn compact" onClick={() => usbPullAbortRef.current?.abort()}>Cancel</button>
                    </div>
                  )}
                  {goldenBackup ? (
                    <div className="golden-card">
                      <div className="golden-top">
                        <div>
                          <div className="row-title-line">
                            <span className="pill pill-ready"><Star size={12} /> Golden Restore</span>
                            <strong>{goldenBackup.label}</strong>
                          </div>
                          <div className="bf-parse-chips">
                            <span className="mono-chip">{backupTypeLabel(goldenBackup.backup_type)}</span>
                            {goldenBackup.bf_version && <span className="mono-chip">BF {goldenBackup.bf_version}</span>}
                            {goldenBackup.board_target && <span className="mono-chip">{goldenBackup.board_target}</span>}
                            {goldenBackup.mcu && <span className="mono-chip">{goldenBackup.mcu}</span>}
                            {goldenBackup.fc_label && <span className="mono-chip">{goldenBackup.fc_label}</span>}
                            <small>{goldenBackup.meta.command_count ?? 0} cmds · Saved {formatDateTime(goldenBackup.created)}</small>
                          </div>
                        </div>
                        <div className="golden-actions">
                          <button className="btn primary compact" onClick={() => void quickCopyBackup(goldenBackup, "full")}>
                            <ClipboardCopy size={14} /> Same FC Restore
                          </button>
                          <button className="btn compact" title="Strips board_name, resource, timer, dma, and alignment lines for swapping to a different FC model" onClick={() => void quickCopyBackup(goldenBackup, "portable")}>
                            <ShieldCheck size={14} /> Different FC Swap
                          </button>
                          <button className="btn compact" onClick={() => setViewerBackupId(goldenBackup.id)}>
                            <FileCode2 size={14} /> Inspect / Diff
                          </button>
                          <a className="icon-btn" title="Download .txt" aria-label="Download backup" href={`/api/hangar/backups/${goldenBackup.id}/download`}>
                            <Download size={15} />
                          </a>
                        </div>
                      </div>
                      {goldenBackup.notes && <p className="hint golden-note">{goldenBackup.notes}</p>}
                      {goldenBackup.meta.sections && goldenBackup.meta.sections.length > 0 && (
                        <div className="tags">
                          {goldenBackup.meta.sections.map(sec => <span key={sec}>{sec}</span>)}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="panel-empty compact-empty">
                      <div className="outline-icon"><Terminal size={20} /></div>
                      <p>No Betaflight backup saved for this quad yet. Pull <code>diff all</code> straight from your FC over USB or paste/upload a CLI file so swapping a fried FC takes seconds.</p>
                      <div className="hero-actions">
                        <button
                          className="btn primary compact"
                          disabled={!serialSupport.supported || Boolean(usbPullProgress) || busy}
                          title={serialSupport.supported ? "Pull diff all directly over USB" : serialSupport.reason}
                          onClick={() => void pullDiffFromFc()}
                        >
                          <Usb size={14} /> Pull diff all (USB)
                        </button>
                        <button className="btn compact" disabled={Boolean(usbPullProgress)} onClick={() => { setBackupDraft(null); setBackupUploadOpen(true); }}>
                          <Plus size={14} /> Paste or upload CLI
                        </button>
                      </div>
                    </div>
                  )}

                  {backups.length > 0 && (
                    <div className="backup-history">
                      <div className="subhead">Snapshot history ({backups.length})</div>
                      <div className="stack-list">
                        {backups.map(backup => (
                          <div className="dash-row" key={backup.id}>
                            <button className="dash-row-main" onClick={() => setViewerBackupId(backup.id)}>
                              <div className={`drone-mini-thumb${backup.is_primary ? " accent-tint" : ""}`}>
                                {backup.is_primary ? <Star size={15} /> : <FileCode2 size={15} />}
                              </div>
                              <div className="dash-row-copy">
                                <div className="row-title-line">
                                  <strong>{backup.label}</strong>
                                  <span className="mono-chip">{backup.bf_version ? `BF ${backup.bf_version}` : backupTypeLabel(backup.backup_type)}</span>
                                  {backup.board_target && <span className="mono-chip">{backup.board_target}</span>}
                                </div>
                                <small>
                                  {formatDateTime(backup.created)}
                                  <i></i>{backup.meta.command_count ?? 0} commands
                                  {backup.fc_label ? <><i></i>{backup.fc_label}</> : null}
                                </small>
                              </div>
                            </button>
                            <div className="dash-row-actions">
                              {!backup.is_primary && (
                                <button className="icon-btn" title="Pin as Golden Restore" aria-label="Pin as Golden Restore" onClick={() => void pinBackup(backup)}>
                                  <Star size={14} />
                                </button>
                              )}
                              <button className="icon-btn" title="Copy full CLI" aria-label="Copy full CLI" onClick={() => void quickCopyBackup(backup, "full")}>
                                <ClipboardCopy size={14} />
                              </button>
                              <a className="icon-btn" title="Download .txt" aria-label="Download backup" href={`/api/hangar/backups/${backup.id}/download`}>
                                <Download size={14} />
                              </a>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </section>

              {/* Blackbox Flight Logs */}
              <BlackboxSection
                drone={droneDetail}
                onChanged={async () => {
                  await onRefresh();
                  await loadDroneDetail(droneDetail.id);
                }}
                notice={notice}
              />

              {/* Installed Electronics (tracked per piece) */}
              <section className="detail-card">
                <header className="panel-title">
                  <span><CircuitBoard size={16} /> Installed Electronics ({linkedElectronics.length})</span>
                  <div className="panel-actions">
                    <button className="btn compact" onClick={() => setLinkElectronicsOpen(true)}>
                      <Link2 size={13} /> Link existing
                    </button>
                    <button className="btn compact" onClick={() => setElectronicModal({ mode: "new", defaultDroneId: droneDetail.id })}>
                      <Plus size={13} /> Add piece
                    </button>
                  </div>
                </header>
                <div className="panel-body">
                  {linkedElectronics.length === 0 ? (
                    <div className="panel-empty compact-empty">
                      <p>Track each individual FC, VTX, camera, ESC, or receiver installed on this quad so you can log hardware issues and swap pieces cleanly.</p>
                      <div className="hero-actions">
                        {electronics.length > 0 && (
                          <button className="btn compact" onClick={() => setLinkElectronicsOpen(true)}>
                            <Link2 size={13} /> Link existing electronics
                          </button>
                        )}
                        <button className="btn primary compact" onClick={() => setElectronicModal({ mode: "new", defaultDroneId: droneDetail.id })}>
                          <Plus size={13} /> Add electronic piece
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="stack-list">
                      {linkedElectronics.map(piece => {
                        const stateMeta = ELECTRONIC_STATES[piece.state];
                        const openIssues = piece.issues.filter(i => !i.resolved);
                        return <div className="elec-drone-row" key={piece.id}>
                          <div className="elec-drone-main">
                            <div className="dash-row-copy">
                              <div className="row-title-line">
                                <span className="mono-chip">{ELECTRONIC_KINDS[piece.kind].short}</span>
                                <strong>{piece.name}</strong>
                                {piece.serial && <span className="mono-chip">{piece.serial}</span>}
                                <span className={`pill pill-${stateMeta.tone}`}>{stateMeta.label}</span>
                              </div>
                              <small>
                                {ELECTRONIC_KINDS[piece.kind].label}
                                {piece.spec ? <><i></i>{piece.spec}</> : null}
                                {piece.notes ? <><i></i>{piece.notes}</> : null}
                              </small>
                            </div>
                            <div className="elec-row-actions">
                              <select
                                aria-label={`State for ${piece.name}`}
                                className="status-select compact-select"
                                value={piece.state}
                                onChange={event => void quickElectronicState(piece, event.target.value as ElectronicState)}
                              >
                                {(Object.keys(ELECTRONIC_STATES) as ElectronicState[]).map(key => (
                                  <option key={key} value={key}>{ELECTRONIC_STATES[key].label}</option>
                                ))}
                              </select>
                              <button className="btn compact" title="Log a problem with this piece" onClick={() => setIssueModal(piece)}>
                                <AlertTriangle size={13} /> Log problem
                              </button>
                              <button className="icon-btn" title="Edit piece" aria-label={`Edit ${piece.name}`} onClick={() => setElectronicModal(piece)}>
                                <Edit3 size={14} />
                              </button>
                              <button className="icon-btn" title="Unlink from drone (keep as spare)" aria-label={`Unlink ${piece.name}`} onClick={() => void quickElectronicDrone(piece, null)}>
                                <Unlink size={14} />
                              </button>
                            </div>
                          </div>
                          {openIssues.length > 0 && (
                            <ul className="issue-list inline-issues">
                              {openIssues.map(issue => (
                                <li key={issue.id} className="issue-item">
                                  <button className="icon-btn issue-check" title="Mark resolved" aria-label="Mark problem resolved" onClick={() => void toggleElectronicIssue(piece, issue)}>
                                    <CheckCircle2 size={14} />
                                  </button>
                                  <span className="issue-text">{issue.summary}</span>
                                  <small>{formatDate(issue.created)}</small>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>;
                      })}
                    </div>
                  )}
                </div>
              </section>

              <div className="detail-two-col">
                {/* Hardware Build Sheet */}
                <section className="detail-card">
                  <header className="panel-title">
                    <span><Wrench size={16} /> Hardware Build Sheet</span>
                    <button className="btn compact" onClick={() => setDroneModal(droneDetail)}><Edit3 size={13} /> Edit specs</button>
                  </header>
                  <div className="panel-body">
                    <dl className="spec-grid">
                      <div><dt>Frame</dt><dd>{droneDetail.specs.frame || "—"}</dd></div>
                      <div><dt>Flight Controller</dt><dd>{droneDetail.specs.fc || "—"}</dd></div>
                      <div><dt>BF Board Target</dt><dd className="mono">{droneDetail.specs.fc_target || "—"}</dd></div>
                      <div><dt>ESC</dt><dd>{droneDetail.specs.esc || "—"}</dd></div>
                      <div><dt>Motors</dt><dd>{droneDetail.specs.motors || "—"}</dd></div>
                      <div><dt>VTX / Video</dt><dd>{droneDetail.specs.vtx || "—"}</dd></div>
                      <div><dt>Camera</dt><dd>{droneDetail.specs.camera || "—"}</dd></div>
                      <div><dt>Receiver</dt><dd>{droneDetail.specs.receiver || "—"}</dd></div>
                      <div><dt>Battery</dt><dd>{droneDetail.specs.battery_spec || "—"}</dd></div>
                      <div><dt>Propellers</dt><dd>{droneDetail.specs.prop_size || "—"}</dd></div>
                    </dl>
                    {droneDetail.notes && (
                      <div className="notes-block">
                        <div className="subhead">Build &amp; bench notes</div>
                        <p>{droneDetail.notes}</p>
                      </div>
                    )}
                  </div>
                </section>

                {/* Linked Consumables */}
                <section className="detail-card">
                  <header className="panel-title">
                    <span><Package size={16} /> Linked Consumables ({linkedConsumables.length})</span>
                    <button className="btn compact" onClick={() => setLinkPartsOpen(true)}>Link spares</button>
                  </header>
                  <div className="panel-body">
                    {linkedConsumables.length === 0 ? (
                      <div className="panel-empty compact-empty">
                        <p>Link props, LiPos, straps, or spare arms that fit this quad so you can deduct broken parts right here.</p>
                        <button className="btn compact" onClick={() => consumables.length ? setLinkPartsOpen(true) : setConsumableModal("new")}>
                          {consumables.length ? "Link existing consumables" : "Add first consumable"}
                        </button>
                      </div>
                    ) : (
                      <div className="stack-list">
                        {linkedConsumables.map(item => (
                          <div className="dash-row" key={item.id}>
                            <div className="dash-row-copy">
                              <div className="row-title-line">
                                <strong>{item.name}</strong>
                                <span className={`pill ${item.quantity === 0 ? "pill-danger" : item.low_stock ? "pill-warn" : "pill-ready"}`}>
                                  {item.quantity} {item.unit}
                                </span>
                              </div>
                              <small>{item.category}{item.spec ? <><i></i>{item.spec}</> : null}{item.location ? <><i></i>{item.location}</> : null}</small>
                            </div>
                            <div className="stepper">
                              <button className="icon-btn" title="Deduct 1 used/broken" aria-label={`Use 1 ${item.name}`} disabled={item.quantity === 0} onClick={() => void adjustConsumable(item, -1)}>
                                <Minus size={14} />
                              </button>
                              <button className="icon-btn" title="Add 1" aria-label={`Add 1 ${item.name}`} onClick={() => void adjustConsumable(item, 1)}>
                                <Plus size={14} />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </section>
              </div>
            </div>
          )}
        </section>
      </main>
    ) : section === "electronics" ? (
      /* INDIVIDUAL ELECTRONICS INVENTORY VIEW */
      <main className="page-scroll">
        <div className="page-container">
          <section className="kpi-grid">
            <div className="kpi-card static">
              <div className="kpi-head"><span>Tracked pieces</span><CircuitBoard size={16} /></div>
              <strong className="kpi-value">{electronics.length}</strong>
              <small>Individual FCs, VTXs, cameras &amp; boards</small>
            </div>
            <div className="kpi-card static">
              <div className="kpi-head"><span>Installed vs spare</span><Link2 size={16} /></div>
              <strong className="kpi-value">{elecInstalledCount}<span> / {electronics.length - elecInstalledCount}</span></strong>
              <small>{elecInstalledCount} on quads · {electronics.length - elecInstalledCount} unassigned spares</small>
            </div>
            <button className={`kpi-card${elecAttentionOnly ? " active-kpi" : ""}`} onClick={() => setElecAttentionOnly(old => !old)}>
              <div className="kpi-head"><span>Issues / needs repair</span><AlertTriangle size={16} /></div>
              <strong className={`kpi-value${elecAttentionCount > 0 ? " warn-text" : ""}`}>{elecAttentionCount}</strong>
              <small>{elecAttentionOnly ? "Showing flagged pieces · click to clear" : "Click to filter parts with problems"}</small>
            </button>
            <div className="kpi-card static">
              <div className="kpi-head"><span>Est. hardware value</span><Wrench size={16} /></div>
              <strong className="kpi-value">{elecTotalValue > 0 ? `$${elecTotalValue.toFixed(0)}` : "—"}</strong>
              <small>{elecTotalValue > 0 ? "Based on optional purchase cost" : "Add piece costs to track hardware value"}</small>
            </div>
          </section>

          <section className="inventory-toolbar electronics-toolbar">
            <div className="search-field">
              <Search size={15} />
              <input
                placeholder="Search FC, VTX, camera, serial, problem notes…"
                value={elecSearch}
                onChange={event => setElecSearch(event.target.value)}
              />
            </div>
            <select aria-label="Filter by drone assignment" value={elecDrone} onChange={event => setElecDrone(event.target.value)}>
              <option value="all">All assignments</option>
              <option value="unassigned">Unassigned / Spare</option>
              {drones.map(drone => <option key={drone.id} value={drone.id}>{drone.name}</option>)}
            </select>
            <select aria-label="Filter by state" value={elecState} onChange={event => setElecState(event.target.value as "all" | ElectronicState)}>
              <option value="all">All states</option>
              {(Object.keys(ELECTRONIC_STATES) as ElectronicState[]).map(key => (
                <option key={key} value={key}>{ELECTRONIC_STATES[key].label}</option>
              ))}
            </select>
          </section>

          <div className="filter-pills category-bar">
            <button className={`filter-pill${elecKind === "all" ? " active" : ""}`} onClick={() => setElecKind("all")}>
              All ({electronics.length})
            </button>
            {(Object.keys(ELECTRONIC_KINDS) as ElectronicKind[]).map(kind => {
              const count = electronics.filter(e => e.kind === kind).length;
              return <button
                key={kind}
                className={`filter-pill${elecKind === kind ? " active" : ""}`}
                onClick={() => setElecKind(kind)}
              >
                {ELECTRONIC_KINDS[kind].label}{count > 0 ? ` (${count})` : ""}
              </button>;
            })}
          </div>

          {filteredElectronics.length === 0 ? (
            <div className="dashboard-panel">
              <div className="panel-empty">
                <div className="outline-icon"><CircuitBoard size={24} /></div>
                <p>{electronics.length === 0 ? "Track every individual FC, VTX, camera, ESC, and receiver with its health state, linked drone, and problem log." : "No electronic pieces match your current filter."}</p>
                {electronics.length === 0 && (
                  <button className="btn primary" onClick={() => setElectronicModal({ mode: "new" })}><Plus size={15} /> Add first piece</button>
                )}
              </div>
            </div>
          ) : (
            <div className="consumables-grid">
              {filteredElectronics.map(piece => {
                const stateMeta = ELECTRONIC_STATES[piece.state];
                const cardTone = piece.state === "faulty" ? "danger" : (piece.state === "issue" || piece.open_issue_count > 0) ? "warn" : "ready";
                return <article className={`consumable-card electronic-card tone-${cardTone}`} key={piece.id}>
                  <div className="consumable-top">
                    <div>
                      <div className="row-title-line">
                        <span className="mono-chip">{ELECTRONIC_KINDS[piece.kind].label}</span>
                        {piece.serial && <span className="mono-chip">{piece.serial}</span>}
                      </div>
                      <h3>{piece.name}</h3>
                      {piece.spec && <small className="consumable-spec">{piece.spec}</small>}
                    </div>
                    <span className={`pill pill-${stateMeta.tone}`}>{stateMeta.label}</span>
                  </div>

                  <div className="elec-assignment">
                    <label>
                      <span>Linked drone</span>
                      <select
                        aria-label={`Linked drone for ${piece.name}`}
                        value={piece.drone_id ?? ""}
                        onChange={event => void quickElectronicDrone(piece, event.target.value || null)}
                      >
                        <option value="">Unassigned / Spare</option>
                        {drones.map(drone => <option key={drone.id} value={drone.id}>{drone.name}</option>)}
                      </select>
                    </label>
                    <label>
                      <span>State</span>
                      <select
                        aria-label={`State for ${piece.name}`}
                        value={piece.state}
                        onChange={event => void quickElectronicState(piece, event.target.value as ElectronicState)}
                      >
                        {(Object.keys(ELECTRONIC_STATES) as ElectronicState[]).map(key => (
                          <option key={key} value={key}>{ELECTRONIC_STATES[key].label}</option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {piece.drone_id && piece.drone_name && (
                    <div>
                      <button
                        className="text-button link-subtle"
                        onClick={() => { onSelectDrone(piece.drone_id!); onSectionChange("fleet"); }}
                      >
                        Installed on {piece.drone_name} →
                      </button>
                    </div>
                  )}

                  {(piece.location || piece.vendor || piece.cost !== null) && (
                    <div className="consumable-meta">
                      {piece.location && <span>Location: {piece.location}</span>}
                      {piece.vendor && <span>Vendor: {piece.vendor}</span>}
                      {piece.cost !== null && <span>${piece.cost.toFixed(2)}</span>}
                    </div>
                  )}

                  {piece.notes && <p className="hint consumable-notes">{piece.notes}</p>}

                  {piece.issues.length > 0 && (
                    <div className="elec-issues-box">
                      <div className="subhead">Problem log ({piece.open_issue_count} open)</div>
                      <ul className="issue-list">
                        {piece.issues.map(issue => (
                          <li key={issue.id} className={`issue-item${issue.resolved ? " resolved" : ""}`}>
                            <button
                              className="icon-btn issue-check"
                              title={issue.resolved ? "Reopen problem" : "Mark resolved"}
                              aria-label={issue.resolved ? "Reopen problem" : "Mark resolved"}
                              onClick={() => void toggleElectronicIssue(piece, issue)}
                            >
                              <CheckCircle2 size={14} />
                            </button>
                            <div className="issue-copy">
                              <span className="issue-text">{issue.summary}</span>
                              <small>{formatDate(issue.created)}{issue.resolved && issue.resolved_at ? ` · resolved ${formatDate(issue.resolved_at)}` : ""}</small>
                            </div>
                            <button
                              className="icon-btn danger"
                              title="Delete problem entry"
                              aria-label="Delete problem entry"
                              onClick={() => void deleteElectronicIssue(piece, issue)}
                            >
                              <Trash2 size={12} />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <footer className="consumable-foot">
                    <button className="btn compact" onClick={() => setIssueModal(piece)}>
                      <AlertTriangle size={13} /> Log problem
                    </button>
                    <div className="consumable-actions">
                      {piece.purchase_url && (
                        <a className="icon-btn" href={piece.purchase_url} target="_blank" rel="noreferrer" title="Open product link" aria-label="Open product link">
                          <ExternalLink size={15} />
                        </a>
                      )}
                      <button className="icon-btn" title="Edit piece" aria-label={`Edit ${piece.name}`} onClick={() => setElectronicModal(piece)}>
                        <Edit3 size={15} />
                      </button>
                      <button className="icon-btn danger" title="Delete piece" aria-label={`Delete ${piece.name}`} onClick={() => void deleteElectronic(piece)}>
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </footer>
                </article>;
              })}
            </div>
          )}
        </div>
      </main>
    ) : (
      /* CONSUMABLES INVENTORY VIEW */
      <main className="page-scroll">
        <div className="page-container">
          <section className="kpi-grid">
            <div className="kpi-card static">
              <div className="kpi-head"><span>Catalogued SKUs</span><Package size={16} /></div>
              <strong className="kpi-value">{consumables.length}</strong>
              <small>Across {new Set(consumables.map(c => c.category)).size} categories</small>
            </div>
            <div className="kpi-card static">
              <div className="kpi-head"><span>Total units in stock</span><Check size={16} /></div>
              <strong className="kpi-value">{totalUnits}</strong>
              <small>Props, packs, straps, arms &amp; hardware</small>
            </div>
            <button className={`kpi-card${lowStockOnly ? " active-kpi" : ""}`} onClick={() => setLowStockOnly(old => !old)}>
              <div className="kpi-head"><span>Low / out of stock</span><AlertTriangle size={16} /></div>
              <strong className={`kpi-value${lowStockCount > 0 ? " warn-text" : ""}`}>{lowStockCount}</strong>
              <small>{lowStockOnly ? "Showing low stock only · click to clear" : "Click to filter restock items"}</small>
            </button>
            <div className="kpi-card static">
              <div className="kpi-head"><span>Est. spares value</span><Wrench size={16} /></div>
              <strong className="kpi-value">{totalValue > 0 ? `$${totalValue.toFixed(0)}` : "—"}</strong>
              <small>{totalValue > 0 ? "Based on optional unit cost" : "Add unit costs to track spare value"}</small>
            </div>
          </section>

          <section className="inventory-toolbar">
            <div className="search-field">
              <Search size={15} />
              <input
                placeholder="Search props, batteries, bins, vendors…"
                value={consumableSearch}
                onChange={event => setConsumableSearch(event.target.value)}
              />
            </div>
            <select aria-label="Filter by drone" value={consumableDrone} onChange={event => setConsumableDrone(event.target.value)}>
              <option value="all">All drones</option>
              {drones.map(drone => <option key={drone.id} value={drone.id}>{drone.name}</option>)}
            </select>
            <label className="check inline-check">
              <input type="checkbox" checked={lowStockOnly} onChange={event => setLowStockOnly(event.target.checked)} />
              Low stock only
            </label>
          </section>

          <div className="filter-pills category-bar">
            <button className={`filter-pill${consumableCat === "all" ? " active" : ""}`} onClick={() => setConsumableCat("all")}>
              All ({consumables.length})
            </button>
            {CONSUMABLE_CATEGORIES.map(category => {
              const count = consumables.filter(c => c.category === category).length;
              return <button
                key={category}
                className={`filter-pill${consumableCat === category ? " active" : ""}`}
                onClick={() => setConsumableCat(category)}
              >
                {category}{count > 0 ? ` (${count})` : ""}
              </button>;
            })}
          </div>

          {filteredConsumables.length === 0 ? (
            <div className="dashboard-panel">
              <div className="panel-empty">
                <div className="outline-icon"><Package size={24} /></div>
                <p>{consumables.length === 0 ? "Keep track of props, LiPo packs, straps, arms, and hardware with low-stock alerts." : "No consumables match your current filter."}</p>
                {consumables.length === 0 && (
                  <button className="btn primary" onClick={() => setConsumableModal("new")}><Plus size={15} /> Add first consumable</button>
                )}
              </div>
            </div>
          ) : (
            <div className="consumables-grid">
              {filteredConsumables.map(item => {
                const statusTone = item.quantity === 0 ? "danger" : item.low_stock ? "warn" : "ready";
                const statusText = item.quantity === 0 ? "Out of stock" : item.low_stock ? "Low stock" : "In stock";
                const meterRatio = item.min_qty > 0 ? Math.min(1, item.quantity / (item.min_qty * 2)) : item.quantity > 0 ? 1 : 0;
                return <article className={`consumable-card tone-${statusTone}`} key={item.id}>
                  <div className="consumable-top">
                    <div>
                      <span className="mono-chip">{item.category}</span>
                      <h3>{item.name}</h3>
                      {item.spec && <small className="consumable-spec">{item.spec}</small>}
                    </div>
                    <span className={`pill pill-${statusTone}`}>{statusText}</span>
                  </div>

                  <div className="stock-bar">
                    <div className="stock-numbers">
                      <strong>{item.quantity} <span>{item.unit}</span></strong>
                      <small>Min {item.min_qty} {item.unit}</small>
                    </div>
                    <div className="stock-track"><div className="stock-fill" style={{ width: `${Math.round(meterRatio * 100)}%` }} /></div>
                  </div>

                  <div className="consumable-meta">
                    {item.location && <span>Bin: {item.location}</span>}
                    {item.vendor && <span>Vendor: {item.vendor}</span>}
                    {item.unit_cost !== null && <span>${item.unit_cost.toFixed(2)} / {item.unit.replace(/s$/, "")}</span>}
                  </div>

                  {item.drone_ids.length > 0 && (
                    <div className="tags">
                      {item.drone_ids.map(did => (
                        <span key={did}>{droneNameById.get(did) ?? "Quad"}</span>
                      ))}
                    </div>
                  )}

                  {item.notes && <p className="hint consumable-notes">{item.notes}</p>}

                  <footer className="consumable-foot">
                    <div className="stepper">
                      <button className="btn compact" disabled={item.quantity === 0} onClick={() => void adjustConsumable(item, -1)}>-1</button>
                      <button className="btn compact" onClick={() => void adjustConsumable(item, 1)}>+1</button>
                      <button className="btn compact" onClick={() => void adjustConsumable(item, 5)}>+5</button>
                    </div>
                    <div className="consumable-actions">
                      {item.reorder_url && (
                        <a className="icon-btn" href={item.reorder_url} target="_blank" rel="noreferrer" title="Open reorder link" aria-label="Open reorder link">
                          <ExternalLink size={15} />
                        </a>
                      )}
                      <button className="icon-btn" title="Edit consumable" aria-label="Edit consumable" onClick={() => setConsumableModal(item)}>
                        <Edit3 size={15} />
                      </button>
                      <button className="icon-btn danger" title="Delete consumable" aria-label="Delete consumable" onClick={() => void deleteConsumable(item)}>
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </footer>
                </article>;
              })}
            </div>
          )}
        </div>
      </main>
    )}

    {droneModal && (
      <DroneDialog
        initial={droneModal === "new" ? undefined : droneModal}
        close={() => setDroneModal(null)}
        onSaved={async saved => {
          const isNew = droneModal === "new";
          setDroneModal(null);
          await onRefresh();
          onSelectDrone(saved.id);
          setDroneDetail(saved);
          notice(
            isNew
              ? `${saved.name} added with individual FC & camera electronics and linked motor consumable.`
              : `${saved.name} updated.`
          );
        }}
      />
    )}

    {consumableModal && (
      <ConsumableDialog
        initial={consumableModal === "new" ? undefined : consumableModal}
        drones={drones}
        close={() => setConsumableModal(null)}
        onSaved={async saved => {
          setConsumableModal(null);
          await onRefresh();
          if (droneDetail) await loadDroneDetail(droneDetail.id);
          notice(consumableModal === "new" ? `${saved.name} added to inventory.` : `${saved.name} updated.`);
        }}
      />
    )}

    {electronicModal && (
      <ElectronicDialog
        initial={"mode" in electronicModal ? undefined : electronicModal}
        defaultDroneId={"mode" in electronicModal ? electronicModal.defaultDroneId : undefined}
        drones={drones}
        close={() => setElectronicModal(null)}
        onSaved={async saved => {
          const isNew = "mode" in electronicModal;
          setElectronicModal(null);
          await onRefresh();
          if (droneDetail) await loadDroneDetail(droneDetail.id);
          notice(isNew ? `${saved.name} added to tracked electronics.` : `${saved.name} updated.`);
        }}
      />
    )}

    {issueModal && (
      <LogIssueDialog
        piece={issueModal}
        close={() => setIssueModal(null)}
        onSaved={async updated => {
          setIssueModal(null);
          await onRefresh();
          if (droneDetail) await loadDroneDetail(droneDetail.id);
          notice(`Logged problem on ${updated.name}.`);
        }}
      />
    )}

    {linkElectronicsOpen && droneDetail && (
      <LinkElectronicsDialog
        drone={droneDetail}
        electronics={electronics}
        close={() => setLinkElectronicsOpen(false)}
        onSave={async ids => {
          await api(`/api/hangar/drones/${droneDetail.id}/electronics`, "PUT", { electronic_ids: ids });
          setLinkElectronicsOpen(false);
          await onRefresh();
          await loadDroneDetail(droneDetail.id);
          notice("Linked electronics updated.");
        }}
      />
    )}

    {backupUploadOpen && backupUploadDrone && (
      <BackupUploadDialog
        key={`${backupUploadDrone.id}:${backupDraft ? "draft" : "manual"}`}
        droneId={backupUploadDrone.id}
        droneName={backupUploadDrone.name}
        defaultFc={backupUploadDrone.specs.fc}
        expectedTarget={backupUploadDrone.specs.fc_target}
        initialContent={backupDraft?.content}
        initialLabel={backupDraft?.label}
        close={() => { setBackupUploadOpen(false); setBackupDraft(null); }}
        onSaved={async saved => {
          setBackupUploadOpen(false);
          setBackupDraft(null);
          await onRefresh();
          if (droneDetail) await loadDroneDetail(droneDetail.id);
          notice(`Saved Betaflight backup "${saved.label}".`);
        }}
      />
    )}

    {viewerBackupId && (
      <BackupViewerDialog
        backupId={viewerBackupId}
        siblings={droneDetail?.backups ?? []}
        close={() => setViewerBackupId(null)}
        onUpdated={async () => {
          await onRefresh();
          if (droneDetail) await loadDroneDetail(droneDetail.id);
        }}
        onDeleted={async () => {
          await onRefresh();
          if (droneDetail) await loadDroneDetail(droneDetail.id);
        }}
        notice={notice}
      />
    )}

    {linkPartsOpen && droneDetail && (
      <LinkConsumablesDialog
        drone={droneDetail}
        consumables={consumables}
        close={() => setLinkPartsOpen(false)}
        onSave={async ids => {
          await api(`/api/hangar/drones/${droneDetail.id}`, "PUT", {
            name: droneDetail.name,
            callsign: droneDetail.callsign,
            category: droneDetail.category,
            status: droneDetail.status,
            specs: droneDetail.specs,
            notes: droneDetail.notes,
            flights: droneDetail.flights,
            last_flown: droneDetail.last_flown,
            consumable_ids: ids,
          });
          setLinkPartsOpen(false);
          await onRefresh();
          await loadDroneDetail(droneDetail.id);
          notice("Linked consumables updated.");
        }}
      />
    )}
  </div>;
}

function DroneDialog({
  initial, close, onSaved,
}: {
  initial?: Drone;
  close: () => void;
  onSaved: (drone: Drone) => Promise<void>;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [callsign, setCallsign] = useState(initial?.callsign ?? "");
  const [category, setCategory] = useState(initial?.category ?? DRONE_CLASSES[0]);
  const [status, setStatus] = useState<DroneStatus>(initial?.status ?? "ready");
  const [specs, setSpecs] = useState<DroneSpecs>({ ...emptySpecs, ...initial?.specs });
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [flights, setFlights] = useState(initial?.flights ?? 0);
  const [lastFlown, setLastFlown] = useState(initial?.last_flown ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  function updateSpec<K extends keyof DroneSpecs>(key: K, value: DroneSpecs[K]) {
    setSpecs(old => ({ ...old, [key]: value }));
  }

  return <Dialog title={initial ? `Edit ${initial.name}` : "Add drone to hangar"} close={close} wide>
    <form className="dialog-form" onSubmit={async event => {
      event.preventDefault();
      setSaving(true);
      setError("");
      try {
        const payload = { name, callsign, category, status, specs, notes, flights, last_flown: lastFlown };
        const saved = initial
          ? await api<Drone>(`/api/hangar/drones/${initial.id}`, "PUT", payload)
          : await api<Drone>("/api/hangar/drones", "POST", payload);
        await onSaved(saved);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        setSaving(false);
      }
    }}>
      <div className="field-pair">
        <label>Drone name<input autoFocus required maxLength={100} placeholder='e.g. Apex 5" Freestyle' value={name} onChange={e => setName(e.target.value)} /></label>
        <label>Callsign / short tag<input maxLength={32} placeholder="e.g. APX-05" value={callsign} onChange={e => setCallsign(e.target.value)} /></label>
      </div>
      <div className="field-trio">
        <label>Class<select value={category} onChange={e => setCategory(e.target.value)}>
          {DRONE_CLASSES.map(item => <option key={item} value={item}>{item}</option>)}
        </select></label>
        <label>Status<select value={status} onChange={e => setStatus(e.target.value as DroneStatus)}>
          {(Object.keys(STATUS_META) as DroneStatus[]).map(key => <option key={key} value={key}>{STATUS_META[key].label}</option>)}
        </select></label>
        <label>Dry / AUW weight (g)<input type="number" min={0} max={50000} placeholder="e.g. 685" value={specs.weight_g ?? ""}
          onChange={e => updateSpec("weight_g", e.target.value ? Number(e.target.value) : null)} /></label>
      </div>

      <div className="subhead">Build components</div>
      {!initial && (
        <p className="hint">
          Flight controller &amp; camera (plus VTX if filled) will be added as individual tracked electronics, and motors as a linked bulk consumable.
        </p>
      )}
      <div className="field-pair">
        <label>Frame<input maxLength={120} placeholder="e.g. ImpulseRC Apex Evo 5" value={specs.frame} onChange={e => updateSpec("frame", e.target.value)} /></label>
        <label>Flight Controller<input maxLength={120} placeholder="e.g. SpeedyBee F7 V3" value={specs.fc} onChange={e => updateSpec("fc", e.target.value)} /></label>
      </div>
      <div className="field-pair">
        <label>Betaflight Board Target<input maxLength={80} placeholder="e.g. SPEEDYBEEF7V3 (auto-fills from backup)" value={specs.fc_target} onChange={e => updateSpec("fc_target", e.target.value)} /></label>
        <label>ESC<input maxLength={120} placeholder="e.g. SpeedyBee 50A BLHeli_32" value={specs.esc} onChange={e => updateSpec("esc", e.target.value)} /></label>
      </div>
      <div className="field-pair">
        <label>Motors<input maxLength={120} placeholder="e.g. Xing2 2207 1855KV" value={specs.motors} onChange={e => updateSpec("motors", e.target.value)} /></label>
        <label>VTX / Video System<input maxLength={120} placeholder="e.g. DJI O3 Air Unit / Walksnail" value={specs.vtx} onChange={e => updateSpec("vtx", e.target.value)} /></label>
      </div>
      <div className="field-pair">
        <label>Camera<input maxLength={120} placeholder="e.g. DJI O3 / Caddx Ratel 2" value={specs.camera} onChange={e => updateSpec("camera", e.target.value)} /></label>
        <label>Receiver<input maxLength={120} placeholder="e.g. RadioMaster RP1 ELRS 2.4GHz" value={specs.receiver} onChange={e => updateSpec("receiver", e.target.value)} /></label>
      </div>
      <div className="field-pair">
        <label>Battery Spec<input maxLength={120} placeholder="e.g. 6S 1300mAh LiPo" value={specs.battery_spec} onChange={e => updateSpec("battery_spec", e.target.value)} /></label>
        <label>Prop Size<input maxLength={80} placeholder="e.g. 5.1x3.6x3" value={specs.prop_size} onChange={e => updateSpec("prop_size", e.target.value)} /></label>
      </div>
      <div className="field-pair">
        <label>Logged Flights<input type="number" min={0} max={100000} value={flights} onChange={e => setFlights(Number(e.target.value))} /></label>
        <label>Last Flown<input type="date" value={lastFlown} onChange={e => setLastFlown(e.target.value)} /></label>
      </div>
      <label>Build &amp; maintenance notes<textarea rows={3} maxLength={4000} placeholder="UART map, motor direction, PID tune notes, capacitor spec, crash repairs…" value={notes} onChange={e => setNotes(e.target.value)} /></label>

      {error && <p role="alert" className="error">{error}</p>}
      <footer className="dialog-actions">
        <button type="button" className="btn" onClick={close}>Cancel</button>
        <button className="btn primary" disabled={saving}>{initial ? "Save changes" : "Add drone"}</button>
      </footer>
    </form>
  </Dialog>;
}

function ConsumableDialog({
  initial, drones, close, onSaved,
}: {
  initial?: Consumable;
  drones: Drone[];
  close: () => void;
  onSaved: (item: Consumable) => Promise<void>;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [category, setCategory] = useState(initial?.category ?? CONSUMABLE_CATEGORIES[0]);
  const [quantity, setQuantity] = useState(initial?.quantity ?? 4);
  const [unit, setUnit] = useState(initial?.unit ?? "sets");
  const [minQty, setMinQty] = useState(initial?.min_qty ?? 2);
  const [spec, setSpec] = useState(initial?.spec ?? "");
  const [vendor, setVendor] = useState(initial?.vendor ?? "");
  const [reorderUrl, setReorderUrl] = useState(initial?.reorder_url ?? "");
  const [unitCost, setUnitCost] = useState(initial?.unit_cost !== null && initial?.unit_cost !== undefined ? String(initial.unit_cost) : "");
  const [location, setLocation] = useState(initial?.location ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [droneIds, setDroneIds] = useState<string[]>(initial?.drone_ids ?? []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  function toggleDrone(id: string) {
    setDroneIds(old => old.includes(id) ? old.filter(x => x !== id) : [...old, id]);
  }

  return <Dialog title={initial ? `Edit ${initial.name}` : "Add consumable"} close={close} wide>
    <form className="dialog-form" onSubmit={async event => {
      event.preventDefault();
      setSaving(true);
      setError("");
      try {
        const payload = {
          name, category, quantity, unit, min_qty: minQty, spec, vendor,
          reorder_url: reorderUrl, unit_cost: unitCost.trim() ? Number(unitCost) : null,
          location, notes, drone_ids: droneIds,
        };
        const saved = initial
          ? await api<Consumable>(`/api/hangar/consumables/${initial.id}`, "PUT", payload)
          : await api<Consumable>("/api/hangar/consumables", "POST", payload);
        await onSaved(saved);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        setSaving(false);
      }
    }}>
      <div className="field-pair">
        <label>Name<input autoFocus required maxLength={120} placeholder="e.g. HQProp Ethix S5" value={name} onChange={e => setName(e.target.value)} /></label>
        <label>Category<select value={category} onChange={e => setCategory(e.target.value)}>
          {CONSUMABLE_CATEGORIES.map(item => <option key={item} value={item}>{item}</option>)}
        </select></label>
      </div>
      <div className="field-trio">
        <label>Current stock<input type="number" min={0} max={100000} required value={quantity} onChange={e => setQuantity(Number(e.target.value))} /></label>
        <label>Unit<select value={unit} onChange={e => setUnit(e.target.value)}>
          {CONSUMABLE_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
        </select></label>
        <label>Low-stock alert at<input type="number" min={0} max={100000} required value={minQty} onChange={e => setMinQty(Number(e.target.value))} /></label>
      </div>
      <div className="field-pair">
        <label>Spec / size<input maxLength={160} placeholder="e.g. 5x4x3 Light Grey / 6S 1300mAh 100C" value={spec} onChange={e => setSpec(e.target.value)} /></label>
        <label>Storage location<input maxLength={120} placeholder="e.g. Bench Bin A2 / Field Bag" value={location} onChange={e => setLocation(e.target.value)} /></label>
      </div>
      <div className="field-trio">
        <label>Vendor<input maxLength={120} placeholder="e.g. GetFPV / Drone-FPV-Racer" value={vendor} onChange={e => setVendor(e.target.value)} /></label>
        <label>Unit cost (optional)<input type="number" min={0} step="0.01" placeholder="e.g. 3.99" value={unitCost} onChange={e => setUnitCost(e.target.value)} /></label>
        <label>Reorder URL (optional)<input type="url" maxLength={500} placeholder="https://..." value={reorderUrl} onChange={e => setReorderUrl(e.target.value)} /></label>
      </div>

      {drones.length > 0 && (
        <fieldset className="workflow-options">
          <legend>Compatible drones</legend>
          <div className="drone-check-grid">
            {drones.map(drone => (
              <label key={drone.id} className="check check-chip">
                <input type="checkbox" checked={droneIds.includes(drone.id)} onChange={() => toggleDrone(drone.id)} />
                <span>{drone.name}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <label>Notes<textarea rows={2} maxLength={2000} placeholder="Part numbers, discharge cycles, screw length…" value={notes} onChange={e => setNotes(e.target.value)} /></label>

      {error && <p role="alert" className="error">{error}</p>}
      <footer className="dialog-actions">
        <button type="button" className="btn" onClick={close}>Cancel</button>
        <button className="btn primary" disabled={saving}>{initial ? "Save changes" : "Add consumable"}</button>
      </footer>
    </form>
  </Dialog>;
}

function LinkConsumablesDialog({
  drone, consumables, close, onSave,
}: {
  drone: Drone;
  consumables: Consumable[];
  close: () => void;
  onSave: (ids: string[]) => Promise<void>;
}) {
  const [selected, setSelected] = useState<string[]>(drone.consumable_ids);
  const [saving, setSaving] = useState(false);

  function toggle(id: string) {
    setSelected(old => old.includes(id) ? old.filter(x => x !== id) : [...old, id]);
  }

  return <Dialog title={`Link consumables · ${drone.name}`} close={close}>
    <form className="dialog-form" onSubmit={async event => {
      event.preventDefault();
      setSaving(true);
      try { await onSave(selected); } finally { setSaving(false); }
    }}>
      {consumables.length === 0 ? (
        <p className="hint">No consumables in your inventory yet.</p>
      ) : (
        <div className="link-list">
          {consumables.map(item => (
            <label key={item.id} className="check link-row">
              <input type="checkbox" checked={selected.includes(item.id)} onChange={() => toggle(item.id)} />
              <span>
                <strong>{item.name}</strong>
                <small>{item.category} · {item.quantity} {item.unit}</small>
              </span>
            </label>
          ))}
        </div>
      )}
      <footer className="dialog-actions">
        <button type="button" className="btn" onClick={close}>Cancel</button>
        <button className="btn primary" disabled={saving}>Save links</button>
      </footer>
    </form>
  </Dialog>;
}

function ElectronicDialog({
  initial, defaultDroneId, drones, close, onSaved,
}: {
  initial?: Electronic;
  defaultDroneId?: string;
  drones: Drone[];
  close: () => void;
  onSaved: (piece: Electronic) => Promise<void>;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [kind, setKind] = useState<ElectronicKind>(initial?.kind ?? "fc");
  const [state, setState] = useState<ElectronicState>(initial?.state ?? "good");
  const [droneId, setDroneId] = useState<string>(initial?.drone_id ?? defaultDroneId ?? "");
  const [serial, setSerial] = useState(initial?.serial ?? "");
  const [spec, setSpec] = useState(initial?.spec ?? "");
  const [vendor, setVendor] = useState(initial?.vendor ?? "");
  const [cost, setCost] = useState(initial?.cost !== null && initial?.cost !== undefined ? String(initial.cost) : "");
  const [purchaseUrl, setPurchaseUrl] = useState(initial?.purchase_url ?? "");
  const [location, setLocation] = useState(initial?.location ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  return <Dialog title={initial ? `Edit ${initial.name}` : "Add tracked electronic piece"} close={close} wide>
    <form className="dialog-form" onSubmit={async event => {
      event.preventDefault();
      setSaving(true);
      setError("");
      try {
        const payload = {
          name,
          kind,
          state,
          drone_id: droneId || null,
          serial,
          spec,
          vendor,
          purchase_url: purchaseUrl,
          cost: cost.trim() ? Number(cost) : null,
          location,
          notes,
        };
        const saved = initial
          ? await api<Electronic>(`/api/hangar/electronics/${initial.id}`, "PUT", payload)
          : await api<Electronic>("/api/hangar/electronics", "POST", payload);
        await onSaved(saved);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        setSaving(false);
      }
    }}>
      <div className="field-pair">
        <label>Part name / model<input autoFocus required maxLength={120} placeholder="e.g. SpeedyBee F7 V3 / DJI O3 Air Unit" value={name} onChange={e => setName(e.target.value)} /></label>
        <label>Type<select value={kind} onChange={e => setKind(e.target.value as ElectronicKind)}>
          {(Object.keys(ELECTRONIC_KINDS) as ElectronicKind[]).map(key => (
            <option key={key} value={key}>{ELECTRONIC_KINDS[key].label}</option>
          ))}
        </select></label>
      </div>
      <div className="field-trio">
        <label>State<select value={state} onChange={e => setState(e.target.value as ElectronicState)}>
          {(Object.keys(ELECTRONIC_STATES) as ElectronicState[]).map(key => (
            <option key={key} value={key}>{ELECTRONIC_STATES[key].label}</option>
          ))}
        </select></label>
        <label>Linked drone<select value={droneId} onChange={e => setDroneId(e.target.value)}>
          <option value="">Unassigned / Spare</option>
          {drones.map(drone => <option key={drone.id} value={drone.id}>{drone.name}</option>)}
        </select></label>
        <label>Unit tag / serial<input maxLength={64} placeholder="e.g. FC-01 / #2" value={serial} onChange={e => setSerial(e.target.value)} /></label>
      </div>
      <div className="field-pair">
        <label>Spec / board target<input maxLength={160} placeholder="e.g. SPEEDYBEEF7V3 / 50A BLHeli_32 / 1W" value={spec} onChange={e => setSpec(e.target.value)} /></label>
        <label>Bench / storage location<input maxLength={120} placeholder="e.g. Bench Drawer 1 (when spare)" value={location} onChange={e => setLocation(e.target.value)} /></label>
      </div>
      <div className="field-trio">
        <label>Vendor<input maxLength={120} placeholder="e.g. GetFPV / Pyrodrone" value={vendor} onChange={e => setVendor(e.target.value)} /></label>
        <label>Cost (optional)<input type="number" min={0} step="0.01" placeholder="e.g. 54.99" value={cost} onChange={e => setCost(e.target.value)} /></label>
        <label>Product URL (optional)<input type="url" maxLength={500} placeholder="https://..." value={purchaseUrl} onChange={e => setPurchaseUrl(e.target.value)} /></label>
      </div>
      <label>Notes<textarea rows={2} maxLength={2000} placeholder="Firmware version, UART wiring, repair history, conformal coating…" value={notes} onChange={e => setNotes(e.target.value)} /></label>

      {error && <p role="alert" className="error">{error}</p>}
      <footer className="dialog-actions">
        <button type="button" className="btn" onClick={close}>Cancel</button>
        <button className="btn primary" disabled={saving}>{initial ? "Save changes" : "Add piece"}</button>
      </footer>
    </form>
  </Dialog>;
}

function LogIssueDialog({
  piece, close, onSaved,
}: {
  piece: Electronic;
  close: () => void;
  onSaved: (updated: Electronic) => Promise<void>;
}) {
  const [summary, setSummary] = useState("");
  const [state, setState] = useState<ElectronicState>(piece.state === "good" ? "issue" : piece.state);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  return <Dialog title={`Log problem · ${piece.name}`} close={close}>
    <form className="dialog-form" onSubmit={async event => {
      event.preventDefault();
      setSaving(true);
      setError("");
      try {
        const updated = await api<Electronic>(`/api/hangar/electronics/${piece.id}/issues`, "POST", {
          summary,
          state,
        });
        await onSaved(updated);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        setSaving(false);
      }
    }}>
      <p className="hint">
        {ELECTRONIC_KINDS[piece.kind].label}
        {piece.serial ? ` · ${piece.serial}` : ""}
        {piece.drone_name ? ` · Installed on ${piece.drone_name}` : " · Unassigned / Spare"}
      </p>
      <label>Problem description
        <textarea autoFocus required rows={3} maxLength={500} placeholder="e.g. TX3 pad lifted during rebuild, 5V BEC brownout on punchout, intermittent OSD…" value={summary} onChange={e => setSummary(e.target.value)} />
      </label>
      <label>Set piece state
        <select value={state} onChange={e => setState(e.target.value as ElectronicState)}>
          {(Object.keys(ELECTRONIC_STATES) as ElectronicState[]).map(key => (
            <option key={key} value={key}>{ELECTRONIC_STATES[key].label}</option>
          ))}
        </select>
      </label>
      {error && <p role="alert" className="error">{error}</p>}
      <footer className="dialog-actions">
        <button type="button" className="btn" onClick={close}>Cancel</button>
        <button className="btn primary" disabled={saving}>Log problem</button>
      </footer>
    </form>
  </Dialog>;
}

function LinkElectronicsDialog({
  drone, electronics, close, onSave,
}: {
  drone: Drone;
  electronics: Electronic[];
  close: () => void;
  onSave: (ids: string[]) => Promise<void>;
}) {
  const [selected, setSelected] = useState<string[]>(
    electronics.filter(e => e.drone_id === drone.id).map(e => e.id),
  );
  const [saving, setSaving] = useState(false);

  function toggle(id: string) {
    setSelected(old => old.includes(id) ? old.filter(x => x !== id) : [...old, id]);
  }

  return <Dialog title={`Link electronics · ${drone.name}`} close={close}>
    <form className="dialog-form" onSubmit={async event => {
      event.preventDefault();
      setSaving(true);
      try { await onSave(selected); } finally { setSaving(false); }
    }}>
      {electronics.length === 0 ? (
        <p className="hint">No tracked electronics yet. Add an FC, VTX, or camera piece first.</p>
      ) : (
        <div className="link-list">
          {electronics.map(piece => {
            const onOther = piece.drone_id && piece.drone_id !== drone.id;
            const stateMeta = ELECTRONIC_STATES[piece.state];
            return <label key={piece.id} className="check link-row">
              <input type="checkbox" checked={selected.includes(piece.id)} onChange={() => toggle(piece.id)} />
              <span>
                <strong>
                  {piece.name}
                  {piece.serial ? ` (${piece.serial})` : ""}
                </strong>
                <small>
                  {ELECTRONIC_KINDS[piece.kind].label} · {stateMeta.label}
                  {onOther ? ` · moves from ${piece.drone_name ?? "another drone"}` : piece.drone_id === drone.id ? " · currently installed" : " · spare"}
                </small>
              </span>
            </label>;
          })}
        </div>
      )}
      <footer className="dialog-actions">
        <button type="button" className="btn" onClick={close}>Cancel</button>
        <button className="btn primary" disabled={saving}>Save links</button>
      </footer>
    </form>
  </Dialog>;
}
