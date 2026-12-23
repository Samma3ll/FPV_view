import {
  AlertTriangle, ArrowRight, CheckCircle2, CircuitBoard, ClipboardCopy, Cpu, Download, Film, FolderKanban,
  Minus, Package, Plus, ShieldCheck, Sparkles, Terminal, Wrench,
} from "lucide-react";
import { api } from "./model";
import {
  backupTypeLabel, copyToClipboard, ELECTRONIC_KINDS, ELECTRONIC_STATES, formatDate, formatDateTime, STATUS_META,
  type BetaflightBackup, type Consumable, type Drone, type Overview,
} from "./hangar-model";

type HomeProps = {
  overview: Overview | null;
  loading: boolean;
  online: boolean;
  onOpenEditor: (projectId?: string) => void;
  onNewProject: () => void;
  onOpenHangar: (section?: "fleet" | "electronics" | "consumables", droneId?: string) => void;
  onAddDrone: () => void;
  onAddConsumable: () => void;
  onAddElectronic: () => void;
  onInspectBackup: (backupId: string) => void;
  onRefresh: () => Promise<void>;
  notice: (text: string, error?: boolean) => void;
};

export function HomeView({
  overview, loading, online, onOpenEditor, onNewProject, onOpenHangar, onAddDrone, onAddConsumable,
  onAddElectronic, onInspectBackup, onRefresh, notice,
}: HomeProps) {
  const dronesById = new Map((overview?.drones ?? []).map(drone => [drone.id, drone]));

  async function quickCopyBackup(backup: BetaflightBackup) {
    try {
      const full = await api<BetaflightBackup>(`/api/hangar/backups/${backup.id}`);
      await copyToClipboard(full.content ?? "");
      notice(`Copied ${backup.label} CLI to clipboard.`);
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    }
  }

  async function adjustStock(item: Consumable, delta: number) {
    try {
      await api(`/api/hangar/consumables/${item.id}/adjust`, "POST", { delta });
      await onRefresh();
      notice(`${item.name}: ${Math.max(0, item.quantity + delta)} ${item.unit} in stock.`);
    } catch (reason) {
      notice(reason instanceof Error ? reason.message : String(reason), true);
    }
  }

  const fleet = overview?.fleet ?? { total: 0, ready: 0, maintenance: 0, grounded: 0, retired: 0, without_backup: 0 };
  const consumables = overview?.consumables ?? { total_skus: 0, total_units: 0, low_stock_count: 0, out_of_stock_count: 0, total_value: 0, low_stock_items: [] };
  const electronics = overview?.electronics ?? { total: 0, installed: 0, spare: 0, working: 0, attention_count: 0, attention_items: [] };
  const projects = overview?.projects ?? [];
  const drones = overview?.drones ?? [];
  const recentBackups = overview?.backups.recent ?? [];

  return <main className="page-scroll">
    <div className="page-container">
      <section className="hero-banner">
        <div className="frame-corners" />
        <div className="hero-copy">
          <div className="eyebrow">
            <span className={`status-dot ${online ? "" : "offline"}`} />
            <span>LOCAL FLIGHT COMMAND · {online ? (overview?.active_jobs ? `${overview.active_jobs} ACTIVE JOB${overview.active_jobs === 1 ? "" : "S"}` : "READY") : "RECONNECTING"}</span>
          </div>
          <h1>Fleet, Betaflight configs, spares &amp; flight cuts in one hangar.</h1>
          <p>Catalogue every quad and spare part, keep golden Betaflight CLI dumps ready for instant FC swaps, and cut your DVR or action cam footage locally.</p>
          <div className="hero-actions">
            <button className="btn primary" onClick={() => onOpenHangar("fleet")}><Cpu size={16} /> Open Hangar</button>
            <button className="btn" onClick={() => onOpenEditor()}><Film size={16} /> Open Editor</button>
            <button className="btn" onClick={onAddDrone}><Plus size={15} /> Add drone</button>
            <button className="btn" onClick={onNewProject}><Sparkles size={15} /> New edit project</button>
          </div>
        </div>
        <div className="hero-readout">
          <div className="readout-row"><span>AIRWORTHY QUADS</span><strong>{fleet.ready} / {fleet.total}</strong></div>
          <div className="readout-row"><span>ELECTRONICS PIECES</span><strong className={electronics.attention_count > 0 ? "warn-text" : ""}>{electronics.total}{electronics.attention_count > 0 ? ` (${electronics.attention_count} flagged)` : ""}</strong></div>
          <div className="readout-row"><span>SAVED BF BACKUPS</span><strong>{overview?.backups.total ?? 0}</strong></div>
          <div className="readout-row"><span>LOW STOCK SPARES</span><strong className={consumables.low_stock_count > 0 ? "warn-text" : ""}>{consumables.low_stock_count}</strong></div>
        </div>
      </section>

      <section className="kpi-grid" aria-label="Hangar telemetry">
        <button className="kpi-card" onClick={() => onOpenHangar("fleet")}>
          <div className="kpi-head"><span>Fleet readiness</span><Cpu size={16} /></div>
          <strong className="kpi-value">{fleet.ready}<span>/{fleet.total}</span></strong>
          <small>
            {fleet.total === 0
              ? "No quads catalogued yet"
              : `${fleet.maintenance} on bench · ${fleet.grounded} grounded`}
          </small>
        </button>

        <button className="kpi-card" onClick={() => onOpenHangar("fleet")}>
          <div className="kpi-head"><span>Betaflight backups</span><ShieldCheck size={16} /></div>
          <strong className="kpi-value">{overview?.backups.total ?? 0}</strong>
          <small className={fleet.without_backup > 0 ? "warn-text" : ""}>
            {fleet.without_backup > 0
              ? `${fleet.without_backup} active quad${fleet.without_backup === 1 ? "" : "s"} missing a backup`
              : fleet.total > 0 ? "All active quads backed up" : "Save diff all snapshots for fast FC swaps"}
          </small>
        </button>

        <button className="kpi-card" onClick={() => onOpenHangar("electronics")}>
          <div className="kpi-head"><span>Tracked electronics</span><CircuitBoard size={16} /></div>
          <strong className="kpi-value">{electronics.total}<span> pcs</span></strong>
          <small className={electronics.attention_count > 0 ? "warn-text" : ""}>
            {electronics.total === 0
              ? "Track individual FCs, VTXs & cameras"
              : electronics.attention_count > 0
                ? `${electronics.attention_count} with issues · ${electronics.installed} installed · ${electronics.spare} spare`
                : `${electronics.installed} installed · ${electronics.spare} spare · all working`}
          </small>
        </button>

        <button className="kpi-card" onClick={() => onOpenHangar("consumables")}>
          <div className="kpi-head"><span>Consumables &amp; spares</span><Package size={16} /></div>
          <strong className="kpi-value">{consumables.total_units}<span> units</span></strong>
          <small className={consumables.low_stock_count > 0 ? "warn-text" : ""}>
            {consumables.total_skus === 0
              ? "Track props, LiPos, straps & arms"
              : consumables.low_stock_count > 0
                ? `${consumables.low_stock_count} low stock (${consumables.out_of_stock_count} out) across ${consumables.total_skus} items`
                : `${consumables.total_skus} stocked items · all healthy`}
          </small>
        </button>

        <button className="kpi-card" onClick={() => onOpenEditor()}>
          <div className="kpi-head"><span>Video projects</span><FolderKanban size={16} /></div>
          <strong className="kpi-value">{projects.length}</strong>
          <small>
            {projects.length === 0
              ? "Start an Auto or Manual edit project"
              : overview?.active_jobs ? `${overview.active_jobs} job${overview.active_jobs === 1 ? "" : "s"} running locally` : "Local GPU & vision editor ready"}
          </small>
        </button>
      </section>

      {loading && !overview ? (
        <div className="dashboard-panel"><p className="hint">Loading hangar telemetry…</p></div>
      ) : (
        <div className="dashboard-grid">
          <section className="dashboard-panel">
            <header className="panel-title">
              <span><Cpu size={16} /> Fleet Hangar</span>
              <div className="panel-actions">
                <button className="btn compact" onClick={onAddDrone}><Plus size={14} /> Add drone</button>
                <button className="text-button link-subtle" onClick={() => onOpenHangar("fleet")}>Manage all <ArrowRight size={14} /></button>
              </div>
            </header>
            <div className="panel-body">
              {drones.length === 0 ? (
                <div className="panel-empty">
                  <div className="outline-icon"><Cpu size={22} /></div>
                  <p>Add your FPV quads to track hardware specs, flight counts, and Betaflight CLI backups.</p>
                  <button className="btn primary" onClick={onAddDrone}><Plus size={15} /> Add first drone</button>
                </div>
              ) : (
                <div className="stack-list">
                  {drones.slice(0, 6).map((drone: Drone) => {
                    const meta = STATUS_META[drone.status];
                    const restore = drone.primary_backup;
                    return <div className="dash-row" key={drone.id}>
                      <button className="dash-row-main" onClick={() => onOpenHangar("fleet", drone.id)}>
                        <div className="drone-mini-thumb">
                          {drone.photo ? <img src={drone.photo} alt="" /> : <Cpu size={18} />}
                        </div>
                        <div className="dash-row-copy">
                          <div className="row-title-line">
                            <strong>{drone.name}</strong>
                            {drone.callsign && <span className="mono-chip">{drone.callsign}</span>}
                            <span className={`pill pill-${meta.tone}`}>{meta.short}</span>
                          </div>
                          <small>
                            {drone.category}
                            {drone.specs.fc_target ? <><i></i>{drone.specs.fc_target}</> : drone.specs.fc ? <><i></i>{drone.specs.fc}</> : null}
                            <i></i>{drone.backup_count} backup{drone.backup_count === 1 ? "" : "s"}
                          </small>
                        </div>
                      </button>
                      <div className="dash-row-actions">
                        {restore ? (
                          <button className="btn compact" title="Copy Golden Betaflight CLI" onClick={() => void quickCopyBackup(restore)}>
                            <ClipboardCopy size={13} /> Copy CLI
                          </button>
                        ) : (
                          <button className="btn compact" onClick={() => onOpenHangar("fleet", drone.id)}>
                            <Terminal size={13} /> Add backup
                          </button>
                        )}
                      </div>
                    </div>;
                  })}
                </div>
              )}
            </div>
          </section>

          <section className="dashboard-panel">
            <header className="panel-title">
              <span><Film size={16} /> Recent Edit Projects</span>
              <div className="panel-actions">
                <button className="btn compact" onClick={onNewProject}><Plus size={14} /> New project</button>
                <button className="text-button link-subtle" onClick={() => onOpenEditor()}>All projects <ArrowRight size={14} /></button>
              </div>
            </header>
            <div className="panel-body">
              {projects.length === 0 ? (
                <div className="panel-empty">
                  <div className="outline-icon"><Film size={22} /></div>
                  <p>Import flight recordings and cut landscape or portrait edits with local motion &amp; vision ranking.</p>
                  <button className="btn primary" onClick={onNewProject}><Plus size={15} /> Create project</button>
                </div>
              ) : (
                <div className="stack-list">
                  {projects.slice(0, 6).map(item => {
                    const linkedDrone = item.settings.drone_id ? dronesById.get(item.settings.drone_id) : undefined;
                    return <div className="dash-row" key={item.id}>
                      <button className="dash-row-main" onClick={() => onOpenEditor(item.id)}>
                        <div className="drone-mini-thumb accent-tint"><Film size={17} /></div>
                        <div className="dash-row-copy">
                          <div className="row-title-line">
                            <strong>{item.settings.name}</strong>
                            <span className="mono-chip">{item.settings.workflow}</span>
                            {linkedDrone && <span className="pill pill-muted">{linkedDrone.name}</span>}
                          </div>
                          <small>
                            {item.video_count} video{item.video_count === 1 ? "" : "s"}
                            <i></i>{item.settings.formats.map(f => f === "landscape" ? "16:9" : "9:16").join(" + ")}
                            <i></i>Updated {formatDate(item.updated)}
                          </small>
                        </div>
                      </button>
                      <div className="dash-row-actions">
                        <button className="btn compact" onClick={() => onOpenEditor(item.id)}>Open <ArrowRight size={13} /></button>
                      </div>
                    </div>;
                  })}
                </div>
              )}
            </div>
          </section>

          <section className="dashboard-panel">
            <header className="panel-title">
              <span><Terminal size={16} /> Recent Betaflight Backups</span>
              <button className="text-button link-subtle" onClick={() => onOpenHangar("fleet")}>All drones <ArrowRight size={14} /></button>
            </header>
            <div className="panel-body">
              {recentBackups.length === 0 ? (
                <div className="panel-empty">
                  <div className="outline-icon"><Terminal size={22} /></div>
                  <p>Save a Betaflight <code>diff all</code> or <code>dump</code> per quad so an FC swap takes minutes instead of hours.</p>
                  <button className="btn" onClick={() => onOpenHangar("fleet")}>Go to Fleet</button>
                </div>
              ) : (
                <div className="stack-list">
                  {recentBackups.slice(0, 5).map(backup => (
                    <div className="dash-row" key={backup.id}>
                      <button className="dash-row-main" onClick={() => onInspectBackup(backup.id)}>
                        <div className="drone-mini-thumb"><Terminal size={16} /></div>
                        <div className="dash-row-copy">
                          <div className="row-title-line">
                            <strong>{backup.drone_name}</strong>
                            <span className="mono-chip">{backup.bf_version ? `BF ${backup.bf_version}` : backupTypeLabel(backup.backup_type)}</span>
                            {backup.is_primary && <span className="pill pill-ready">Golden</span>}
                          </div>
                          <small>
                            {backup.label}
                            {backup.board_target && <><i></i>{backup.board_target}</>}
                            <i></i>{formatDateTime(backup.created)}
                          </small>
                        </div>
                      </button>
                      <div className="dash-row-actions">
                        <button className="icon-btn" title="Copy CLI" aria-label="Copy CLI" onClick={() => void quickCopyBackup(backup)}><ClipboardCopy size={15} /></button>
                        <a className="icon-btn" title="Download .txt" aria-label="Download backup" href={`/api/hangar/backups/${backup.id}/download`}><Download size={15} /></a>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          <section className="dashboard-panel">
            <header className="panel-title">
              <span><CircuitBoard size={16} /> Electronics Watchlist</span>
              <div className="panel-actions">
                <button className="btn compact" onClick={onAddElectronic}><Plus size={14} /> Add piece</button>
                <button className="text-button link-subtle" onClick={() => onOpenHangar("electronics")}>All electronics <ArrowRight size={14} /></button>
              </div>
            </header>
            <div className="panel-body">
              {electronics.total === 0 ? (
                <div className="panel-empty">
                  <div className="outline-icon"><CircuitBoard size={22} /></div>
                  <p>Track each FC, VTX, camera, ESC, and receiver individually with health state, drone links, and problem logs.</p>
                  <button className="btn primary" onClick={onAddElectronic}><Plus size={15} /> Add first piece</button>
                </div>
              ) : electronics.attention_items.length === 0 ? (
                <div className="healthy-banner">
                  <CheckCircle2 size={20} />
                  <div>
                    <strong>All {electronics.total} tracked electronic pieces working</strong>
                    <small>{electronics.installed} installed in quads · {electronics.spare} spare on bench</small>
                  </div>
                </div>
              ) : (
                <div className="stack-list">
                  {electronics.attention_items.map(piece => {
                    const stateMeta = ELECTRONIC_STATES[piece.state];
                    return <div className="dash-row" key={piece.id}>
                      <button className="dash-row-main" onClick={() => onOpenHangar("electronics")}>
                        <div className={`drone-mini-thumb ${stateMeta.tone === "danger" ? "danger-tint" : "warn-tint"}`}>
                          <AlertTriangle size={16} />
                        </div>
                        <div className="dash-row-copy">
                          <div className="row-title-line">
                            <strong>{piece.name}</strong>
                            <span className="mono-chip">{ELECTRONIC_KINDS[piece.kind].short}</span>
                            <span className={`pill pill-${stateMeta.tone}`}>{stateMeta.short}</span>
                          </div>
                          <small>
                            {piece.drone_name ? `On ${piece.drone_name}` : "Unassigned / Spare"}
                            {piece.open_issue_count > 0 ? <><i></i>{piece.open_issue_count} open problem{piece.open_issue_count === 1 ? "" : "s"}</> : null}
                            {piece.issues[0] && !piece.issues[0].resolved ? <><i></i>{piece.issues[0].summary}</> : null}
                          </small>
                        </div>
                      </button>
                    </div>;
                  })}
                </div>
              )}
            </div>
          </section>

          <section className="dashboard-panel">
            <header className="panel-title">
              <span><Wrench size={16} /> Consumables Watchlist</span>
              <div className="panel-actions">
                <button className="btn compact" onClick={onAddConsumable}><Plus size={14} /> Add item</button>
                <button className="text-button link-subtle" onClick={() => onOpenHangar("consumables")}>Inventory <ArrowRight size={14} /></button>
              </div>
            </header>
            <div className="panel-body">
              {consumables.total_skus === 0 ? (
                <div className="panel-empty">
                  <div className="outline-icon"><Package size={22} /></div>
                  <p>Track props, LiPo packs, battery straps, spare arms, and antennas with low-stock alerts.</p>
                  <button className="btn primary" onClick={onAddConsumable}><Plus size={15} /> Add consumable</button>
                </div>
              ) : consumables.low_stock_items.length === 0 ? (
                <div className="healthy-banner">
                  <CheckCircle2 size={20} />
                  <div>
                    <strong>All {consumables.total_skus} consumables stocked above minimum</strong>
                    <small>{consumables.total_units} total units in inventory{consumables.total_value > 0 ? ` · ~$${consumables.total_value.toFixed(0)} value` : ""}</small>
                  </div>
                </div>
              ) : (
                <div className="stack-list">
                  {consumables.low_stock_items.map(item => (
                    <div className="dash-row" key={item.id}>
                      <button className="dash-row-main" onClick={() => onOpenHangar("consumables")}>
                        <div className={`drone-mini-thumb ${item.quantity === 0 ? "danger-tint" : "warn-tint"}`}>
                          <AlertTriangle size={16} />
                        </div>
                        <div className="dash-row-copy">
                          <div className="row-title-line">
                            <strong>{item.name}</strong>
                            <span className={`pill ${item.quantity === 0 ? "pill-danger" : "pill-warn"}`}>
                              {item.quantity === 0 ? "Out of stock" : `${item.quantity} ${item.unit} left`}
                            </span>
                          </div>
                          <small>{item.category}{item.spec ? <><i></i>{item.spec}</> : null}<i></i>Min {item.min_qty} {item.unit}</small>
                        </div>
                      </button>
                      <div className="stepper">
                        <button className="icon-btn" title="Use 1" aria-label={`Decrease ${item.name}`} disabled={item.quantity === 0} onClick={() => void adjustStock(item, -1)}><Minus size={14} /></button>
                        <button className="icon-btn" title="Restock 1" aria-label={`Increase ${item.name}`} onClick={() => void adjustStock(item, 1)}><Plus size={14} /></button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  </main>;
}
