import {
  AlertTriangle, Aperture, ArrowRight, Clapperboard, Cpu, Film, FolderKanban, HardDrive, Loader2,
  Monitor, Network, Plus, Scissors, Search, Settings2, Smartphone, Sparkles, Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Dialog } from "./dialogs";
import { formatDate, formatDateTime, type Drone } from "./hangar-model";
import { bytes, timecode, type ProjectCard } from "./model";

type WorkflowFilter = "all" | "auto" | "manual";
type SortOption = "updated" | "created" | "name" | "videos";

type ProjectsProps = {
  projects: ProjectCard[];
  loading: boolean;
  drones: Drone[];
  activeProjectId: string;
  dirty: boolean;
  onOpenProject: (id: string) => void;
  onNewProject: () => void;
  onEditProject: (project: ProjectCard) => void;
  onDeleteProject: (project: ProjectCard) => Promise<void>;
  onOpenNas: () => void;
  onOpenDrone: (droneId: string) => void;
};

function styleLabel(style: ProjectCard["settings"]["style"]) {
  return style === "freestyle" ? "Freestyle" : style === "cinematic" ? "Cinematic" : "Mixed";
}

export function ProjectsView({
  projects, loading, drones, activeProjectId, dirty,
  onOpenProject, onNewProject, onEditProject, onDeleteProject, onOpenNas, onOpenDrone,
}: ProjectsProps) {
  const [query, setQuery] = useState("");
  const [workflowFilter, setWorkflowFilter] = useState<WorkflowFilter>("all");
  const [droneFilter, setDroneFilter] = useState("");
  const [sortBy, setSortBy] = useState<SortOption>("updated");
  const [confirmDelete, setConfirmDelete] = useState<ProjectCard | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const dronesById = useMemo(
    () => new Map(drones.map(drone => [drone.id, drone])),
    [drones],
  );

  const stats = useMemo(() => {
    let videos = 0;
    let totalBytes = 0;
    let outputs = 0;
    let activeJobs = 0;
    for (const item of projects) {
      videos += item.video_count ?? 0;
      totalBytes += item.media_size ?? 0;
      outputs += item.output_count ?? 0;
      activeJobs += item.active_jobs ?? 0;
    }
    return { videos, totalBytes, outputs, activeJobs };
  }, [projects]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = projects.filter(item => {
      if (workflowFilter !== "all" && item.settings.workflow !== workflowFilter) return false;
      if (droneFilter === "__none__" && item.settings.drone_id) return false;
      if (droneFilter && droneFilter !== "__none__" && item.settings.drone_id !== droneFilter) return false;
      if (!q) return true;
      const drone = item.settings.drone_id ? dronesById.get(item.settings.drone_id) : undefined;
      const haystack = [
        item.settings.name,
        item.settings.workflow,
        item.settings.style,
        drone?.name ?? "",
        drone?.callsign ?? "",
      ].join(" ").toLowerCase();
      return haystack.includes(q);
    });

    return [...list].sort((a, b) => {
      if (sortBy === "name") return a.settings.name.localeCompare(b.settings.name, undefined, { sensitivity: "base" });
      if (sortBy === "created") return b.created - a.created;
      if (sortBy === "videos") return (b.video_count ?? 0) - (a.video_count ?? 0) || (b.updated ?? b.created) - (a.updated ?? a.created);
      return (b.updated ?? b.created) - (a.updated ?? a.created);
    });
  }, [projects, query, workflowFilter, droneFilter, sortBy, dronesById]);

  const hasFilters = Boolean(query.trim() || workflowFilter !== "all" || droneFilter);

  async function handleConfirmDelete() {
    if (!confirmDelete || deleting) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await onDeleteProject(confirmDelete);
      setConfirmDelete(null);
    } catch (reason) {
      setDeleteError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setDeleting(false);
    }
  }

  return <main className="page-scroll">
    <div className="page-container">
      <section className="projects-header">
        <div className="projects-header-copy">
          <div className="eyebrow">
            <Film size={13} />
            <span>EDITOR PROJECTS · {projects.length} {projects.length === 1 ? "PROJECT" : "PROJECTS"}</span>
          </div>
          <h1>Choose a project to edit</h1>
          <p>Organize your flight cuts, edit settings, linked quads, and renders. Open any project to jump into its timeline workspace.</p>
        </div>
        <div className="projects-header-actions">
          <button className="btn" onClick={onOpenNas} title="Connect or manage SMB / NFS NAS shares">
            <Network size={15} /> NAS Shares
          </button>
          <button className="btn primary" onClick={onNewProject}>
            <Plus size={16} /> New project
          </button>
        </div>
      </section>

      <section className="kpi-grid" aria-label="Editor project summary">
        <div className="kpi-card">
          <div className="kpi-head"><span>Projects</span><FolderKanban size={16} /></div>
          <strong className="kpi-value">{projects.length}</strong>
          <small>
            {projects.filter(p => p.settings.workflow === "auto").length} auto · {projects.filter(p => p.settings.workflow === "manual").length} manual
          </small>
        </div>
        <div className="kpi-card">
          <div className="kpi-head"><span>Source footage</span><Film size={16} /></div>
          <strong className="kpi-value">{stats.videos}<span> video{stats.videos === 1 ? "" : "s"}</span></strong>
          <small>{stats.totalBytes > 0 ? `${bytes(stats.totalBytes)} indexed across projects` : "Import from folder, NAS, or upload"}</small>
        </div>
        <div className="kpi-card">
          <div className="kpi-head"><span>Rendered exports</span><Clapperboard size={16} /></div>
          <strong className="kpi-value">{stats.outputs}</strong>
          <small>{stats.outputs > 0 ? "Completed MP4 renders available" : "Export 1080p or 4K cuts locally"}</small>
        </div>
        <div className="kpi-card">
          <div className="kpi-head"><span>Active jobs</span><Sparkles size={16} /></div>
          <strong className={`kpi-value${stats.activeJobs > 0 ? " warn-text" : ""}`}>{stats.activeJobs}</strong>
          <small>{stats.activeJobs > 0 ? "Preparing proxies, analyzing, or rendering" : "Worker idle and ready"}</small>
        </div>
      </section>

      {projects.length > 0 && (
        <section className="projects-toolbar" aria-label="Filter and sort projects">
          <div className="search-field">
            <Search size={15} />
            <input
              type="search"
              aria-label="Search projects"
              placeholder="Search projects, drones, or styles…"
              value={query}
              onChange={event => setQuery(event.target.value)}
            />
          </div>

          <div className="filter-pills" role="group" aria-label="Filter by workflow">
            {(["all", "auto", "manual"] as const).map(option => (
              <button
                key={option}
                type="button"
                className={`filter-pill${workflowFilter === option ? " active" : ""}`}
                onClick={() => setWorkflowFilter(option)}
              >
                {option === "all" ? `All (${projects.length})` : option === "auto" ? "Auto" : "Manual"}
              </button>
            ))}
          </div>

          <div className="projects-toolbar-selects">
            {drones.length > 0 && (
              <select aria-label="Filter by drone" value={droneFilter} onChange={event => setDroneFilter(event.target.value)}>
                <option value="">All drones</option>
                <option value="__none__">Unlinked projects</option>
                {drones.map(drone => <option key={drone.id} value={drone.id}>{drone.name}</option>)}
              </select>
            )}
            <select aria-label="Sort projects" value={sortBy} onChange={event => setSortBy(event.target.value as SortOption)}>
              <option value="updated">Recently updated</option>
              <option value="created">Newest created</option>
              <option value="name">Name (A–Z)</option>
              <option value="videos">Most footage</option>
            </select>
          </div>
        </section>
      )}

      {loading && projects.length === 0 ? (
        <div className="dashboard-panel"><div className="panel-body"><p className="hint">Loading projects…</p></div></div>
      ) : projects.length === 0 ? (
        <section className="dashboard-panel projects-empty-state">
          <div className="panel-empty">
            <div className="aperture"><Aperture size={26} /></div>
            <h2>No edit projects yet</h2>
            <p>Create your first project to import FPV footage from your local folder, NAS share, or browser upload and cut landscape or portrait edits.</p>
            <div className="hero-actions">
              <button className="btn primary" onClick={onNewProject}><Plus size={16} /> Create first project</button>
              <button className="btn" onClick={onOpenNas}><Network size={15} /> Connect NAS</button>
            </div>
          </div>
        </section>
      ) : filtered.length === 0 ? (
        <section className="dashboard-panel projects-empty-state">
          <div className="panel-empty">
            <div className="outline-icon"><Search size={22} /></div>
            <h2>No matching projects</h2>
            <p>Try clearing your search or changing the workflow or drone filter.</p>
            {hasFilters && (
              <button className="btn" onClick={() => { setQuery(""); setWorkflowFilter("all"); setDroneFilter(""); }}>
                Reset filters
              </button>
            )}
          </div>
        </section>
      ) : (
        <section className="projects-grid" aria-label="Projects list">
          {filtered.map(item => {
            const linkedDrone = item.settings.drone_id ? dronesById.get(item.settings.drone_id) : undefined;
            const isActiveDirty = item.id === activeProjectId && dirty;
            const videoCount = item.video_count ?? 0;
            const clipCount = item.clip_count ?? 0;
            const outputCount = item.output_count ?? 0;
            const activeJobs = item.active_jobs ?? 0;
            const updatedAt = item.updated ?? item.created;
            const primaryFormat = item.settings.formats[0] ?? "landscape";
            const primaryEdit = item.edits?.[primaryFormat];

            return <article className={`project-card${isActiveDirty ? " active-dirty" : ""}`} key={item.id}>
              <button
                type="button"
                className="project-card-cover"
                onClick={() => onOpenProject(item.id)}
                aria-label={`Open project ${item.settings.name}`}
              >
                {item.thumb ? (
                  <img src={item.thumb} alt="" />
                ) : (
                  <div className="project-cover-placeholder">
                    <div className="frame-corners" />
                    <Film size={24} />
                    <span>{videoCount > 0 ? "Preparing preview" : "No footage yet"}</span>
                  </div>
                )}
                <div className="project-cover-badges">
                  <span className="mono-chip">{item.settings.workflow}</span>
                  <span className="mono-chip">{styleLabel(item.settings.style)}</span>
                </div>
                {(isActiveDirty || activeJobs > 0) && (
                  <div className="project-cover-status">
                    {activeJobs > 0 && (
                      <span className="pill pill-warn">
                        <Loader2 size={11} className="spin" /> {activeJobs} active
                      </span>
                    )}
                    {isActiveDirty && <span className="pill pill-ready">Unsaved edits</span>}
                  </div>
                )}
              </button>

              <div className="project-card-body">
                <div className="project-card-title-row">
                  <button type="button" className="text-button project-card-title" onClick={() => onOpenProject(item.id)}>
                    <h3>{item.settings.name}</h3>
                  </button>
                  {linkedDrone && (
                    <button
                      type="button"
                      className="mono-chip linked-drone-chip"
                      title={`View ${linkedDrone.name} in Hangar`}
                      onClick={() => onOpenDrone(linkedDrone.id)}
                    >
                      <Cpu size={11} /> {linkedDrone.name}
                    </button>
                  )}
                </div>

                <div className="project-format-chips">
                  {item.settings.formats.map(fmt => (
                    <span className="project-format-chip" key={fmt}>
                      {fmt === "landscape" ? <Monitor size={12} /> : <Smartphone size={12} />}
                      {fmt === "landscape" ? "16:9" : "9:16"} · {item.settings[fmt]}s
                    </span>
                  ))}
                  {item.settings.flight_bookends && (
                    <span className="project-format-chip">Bookends</span>
                  )}
                </div>

                <div className="project-card-meta">
                  <span><Film size={13} /> {videoCount} video{videoCount === 1 ? "" : "s"}{item.media_size ? ` (${bytes(item.media_size)})` : ""}</span>
                  <span>
                    <Scissors size={13} />{" "}
                    {clipCount > 0
                      ? `${clipCount} clip${clipCount === 1 ? "" : "s"}${primaryEdit && primaryEdit.duration_us > 0 ? ` · ${timecode(primaryEdit.duration_us, 0)}` : ""}`
                      : "No cut yet"}
                  </span>
                  {outputCount > 0 && (
                    <span><Clapperboard size={13} /> {outputCount} export{outputCount === 1 ? "" : "s"}</span>
                  )}
                </div>
              </div>

              <footer className="project-card-foot">
                <small title={`Updated ${formatDateTime(updatedAt)}`}>Updated {formatDate(updatedAt)}</small>
                <div className="project-card-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    title="Project settings"
                    aria-label={`Edit settings for ${item.settings.name}`}
                    onClick={() => onEditProject(item)}
                  >
                    <Settings2 size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn danger"
                    title="Delete project"
                    aria-label={`Delete project ${item.settings.name}`}
                    onClick={() => { setDeleteError(""); setConfirmDelete(item); }}
                  >
                    <Trash2 size={16} />
                  </button>
                  <button
                    type="button"
                    className={`btn compact${isActiveDirty ? " primary" : ""}`}
                    onClick={() => onOpenProject(item.id)}
                  >
                    {isActiveDirty ? "Resume" : "Open"} <ArrowRight size={14} />
                  </button>
                </div>
              </footer>
            </article>;
          })}
        </section>
      )}
    </div>

    {confirmDelete && (
      <Dialog title="Delete project" close={() => { if (!deleting) setConfirmDelete(null); }} closeDisabled={deleting}>
        <div className="dialog-form">
          <div className="swap-callout">
            <AlertTriangle size={18} />
            <div>
              <strong>Permanently delete “{confirmDelete.settings.name}”?</strong>
              <span>
                This removes all timeline edits, marks, uploaded files, cached proxies, and rendered MP4 exports belonging to this project.
              </span>
            </div>
          </div>

          <p className="hint">
            <HardDrive size={14} /> Originals referenced from your local import folder or NAS shares are never modified or deleted.
          </p>

          {(confirmDelete.active_jobs ?? 0) > 0 && (
            <p role="alert" className="error">
              This project has {confirmDelete.active_jobs} active job{confirmDelete.active_jobs === 1 ? "" : "s"}. Open the project to cancel running jobs or wait for them to finish before deleting.
            </p>
          )}

          {deleteError && <p role="alert" className="error">{deleteError}</p>}

          <footer className="dialog-actions">
            <button type="button" className="btn" disabled={deleting} onClick={() => setConfirmDelete(null)}>Cancel</button>
            <button
              type="button"
              className="btn danger-btn"
              disabled={deleting || (confirmDelete.active_jobs ?? 0) > 0}
              onClick={() => void handleConfirmDelete()}
            >
              <Trash2 size={15} /> {deleting ? "Deleting…" : "Delete project"}
            </button>
          </footer>
        </div>
      </Dialog>
    )}
  </main>;
}
