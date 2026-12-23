import { Aperture, ArrowDownToLine, ArrowLeft, Check, ChevronDown, CircleAlert, Cpu, Film, HardDrive, Home, Monitor, Network, Plus, Replace, Settings2, Smartphone, Sparkles, X } from "lucide-react";
import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { BackupViewerDialog } from "./betaflight";
import { Dialog, ExportDialog, FindingDialog, ImportFolder, SettingsForm } from "./dialogs";
import { HangarView } from "./hangar";
import type { Consumable, Drone, Electronic, Overview } from "./hangar-model";
import { HomeView } from "./home";
import { Inspector } from "./inspector";
import { Library, type LibraryTab } from "./library";
import { NasManagerDialog } from "./nas";
import { MarkControls, Player, type Seek } from "./player";
import { ProjectsView } from "./projects";
import { Timeline } from "./timeline";
import {
  activeJob, api, clamp, duration, formatName, formats, layout, makeManual, markTitle, newClipId, reframeTrim, timecode, US,
  type Alternative, type Clip, type FindingCorrection, type Format, type Mark, type MarkPriority, type Media, type Output, type Project, type ProjectCard,
  type Settings, type SourceSelection, type Upload, type Version,
} from "./model";
import "./style.css";

type Page = "home" | "hangar" | "editor";
type EditorView = "projects" | "workspace";
type HangarSection = "fleet" | "electronics" | "consumables";
type Session = { base: Version; clips: Clip[]; past: Clip[][]; future: Clip[][] };
type Modal = "new" | "settings" | "folder" | "nas" | "export" | "history" | "replace" | "media" | "output";
const accept = ".mp4,.mov,.m4v,.mkv,.avi,.webm,.mts,.m2ts,.ts,.mp3,.wav,.m4a,.aac,.flac,.ogg,.opus,.aiff,.srt,.gpx,.csv,.bbl,.bfl,.gyroflow,.lrv,.thm";

function readHashRoute(): { page: Page; editorView: EditorView; editorProjectId: string; hangarSection: HangarSection } {
  const raw = window.location.hash.replace(/^#\/?/, "");
  const lower = raw.toLowerCase();
  if (lower.startsWith("editor/")) {
    const editorProjectId = decodeURIComponent(raw.slice("editor/".length).split(/[/?#]/)[0] || "");
    if (editorProjectId) {
      return { page: "editor", editorView: "workspace", editorProjectId, hangarSection: "fleet" };
    }
    return { page: "editor", editorView: "projects", editorProjectId: "", hangarSection: "fleet" };
  }
  if (lower === "editor" || lower.startsWith("editor?")) {
    return { page: "editor", editorView: "projects", editorProjectId: "", hangarSection: "fleet" };
  }
  if (lower.startsWith("hangar/electronics")) return { page: "hangar", editorView: "projects", editorProjectId: "", hangarSection: "electronics" };
  if (lower.startsWith("hangar/consumables")) return { page: "hangar", editorView: "projects", editorProjectId: "", hangarSection: "consumables" };
  if (lower.startsWith("hangar")) return { page: "hangar", editorView: "projects", editorProjectId: "", hangarSection: "fleet" };
  return { page: "home", editorView: "projects", editorProjectId: "", hangarSection: "fleet" };
}

function openSession(version: Version): Session {
  return { base: version, clips: version.clips, past: [], future: [] };
}
function sameClips(first: Clip[], second: Clip[]) {
  return JSON.stringify(first) === JSON.stringify(second);
}
function filenameToken(file: File) {
  return [file.name, file.size, file.lastModified].join("|");
}

function App() {
  const initialRoute = readHashRoute();
  const [page, setPage] = useState<Page>(initialRoute.page);
  const [editorView, setEditorView] = useState<EditorView>(initialRoute.editorView);
  const [hangarSection, setHangarSection] = useState<HangarSection>(initialRoute.hangarSection);
  const [selectedDroneId, setSelectedDroneId] = useState("");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [drones, setDrones] = useState<Drone[]>([]);
  const [consumables, setConsumables] = useState<Consumable[]>([]);
  const [electronics, setElectronics] = useState<Electronic[]>([]);
  const [hangarLoading, setHangarLoading] = useState(true);
  const [addDroneNonce, setAddDroneNonce] = useState(0);
  const [addConsumableNonce, setAddConsumableNonce] = useState(0);
  const [addElectronicNonce, setAddElectronicNonce] = useState(0);
  const [homeBackupId, setHomeBackupId] = useState<string | null>(null);

  const [projects, setProjects] = useState<ProjectCard[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectId, setProjectId] = useState(() => initialRoute.editorProjectId);
  const [project, setProject] = useState<Project | null>(null);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [format, setFormat] = useState<Format>("landscape");
  const [sessions, setSessions] = useState<Partial<Record<Format, Session>>>({});
  const [modal, setModal] = useState<Modal>();
  const [tab, setTab] = useState<LibraryTab>("footage");
  const [mediaExpanded, setMediaExpanded] = useState(false);
  const [mediaPreview, setMediaPreview] = useState(false);
  const [findingReview, setFindingReview] = useState<Alternative>();
  const [mode, setMode] = useState<"source" | "edit">("edit");
  const [sourceSelection, setSourceSelection] = useState<SourceSelection>();
  const [clipId, setClipId] = useState<string>();
  const [playing, setPlaying] = useState(false);
  const [safe, setSafe] = useState(true);
  const [seek, setSeek] = useState<Seek>({ at: 0, nonce: 0 });
  const [time, setTime] = useState(0);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; error: boolean }>();
  const [online, setOnline] = useState(true);
  const [versions, setVersions] = useState<Version[]>([]);
  const [alternatives, setAlternatives] = useState<Alternative[]>([]);
  const [output, setOutput] = useState<Output>();
  const [uploading, setUploading] = useState<Set<string>>(new Set());
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [folderOnCreate, setFolderOnCreate] = useState(false);
  const uploadControllers = useRef(new Map<string, AbortController>());
  const fileInput = useRef<HTMLInputElement>(null);
  const latest = useRef(projectId);
  const activeFormat = useRef(format);
  latest.current = projectId;
  activeFormat.current = format;

  const session = sessions[format] ?? (project ? openSession(project.edits[format]) : undefined);
  const clips = session?.clips ?? [];
  const hasUnsavedEdits = Object.values(sessions).some(item => !sameClips(item.clips, item.base.clips));
  const dirty = Boolean(session && !sameClips(session.base.clips, session.clips));
  const dirtyRef = useRef(hasUnsavedEdits);
  dirtyRef.current = hasUnsavedEdits;
  const clipIndex = mode === "edit" ? clips.findIndex(item => item.id === clipId) : -1;
  const clip = clips[clipIndex];
  const nextClip = clip ? clips[clipIndex + 1] : undefined;
  const selectedSource = mode === "source" ? sourceSelection : undefined;
  const manual = project?.settings.workflow === "manual";
  const media = project?.media.find(item => item.id === (clip?.media ?? selectedSource?.media));
  const nextMedia = nextClip && project?.media.find(item => item.id === nextClip.media);
  const last = clips.at(-1);
  const sequenceEnd = last ? last.timeline_us + duration(last) : 0;
  const sequenceTime = clip ? clamp(clip.timeline_us + Math.round((time - clip.in_us) / clip.speed),
    clip.timeline_us, clip.timeline_us + duration(clip)) : 0;

  function notice(text: string, error = false) { setToast({ text, error }); }
  function fail(reason: unknown) { notice(reason instanceof Error ? reason.message : String(reason), true); }

  const refreshHangar = useCallback(async () => {
    try {
      const [ov, droneList, consumableList, electronicList] = await Promise.all([
        api<Overview>("/api/overview"),
        api<Drone[]>("/api/hangar/drones"),
        api<Consumable[]>("/api/hangar/consumables"),
        api<Electronic[]>("/api/hangar/electronics"),
      ]);
      setOverview(ov);
      setDrones(droneList);
      setConsumables(consumableList);
      setElectronics(electronicList);
      setOnline(true);
    } catch (reason) {
      fail(reason);
      setOnline(false);
    } finally {
      setHangarLoading(false);
    }
  }, []);

  const refreshProjects = useCallback(async () => {
    try {
      const items = await api<ProjectCard[]>("/api/projects");
      setProjects(items);
      setOnline(true);
      return items;
    } catch (reason) {
      fail(reason);
      setOnline(false);
      return null;
    } finally {
      setProjectsLoading(false);
    }
  }, []);

  function navigate(nextPage: Page, nextSection?: HangarSection, nextProjectId?: string) {
    if (nextPage !== "editor" || !nextProjectId) setPlaying(false);
    setPage(nextPage);
    if (nextSection) setHangarSection(nextSection);
    if (nextPage === "editor") {
      setEditorView(nextProjectId ? "workspace" : "projects");
    }
    const activeSection = nextSection ?? hangarSection;
    const targetHash = nextPage === "hangar"
      ? activeSection === "consumables" ? "#hangar/consumables"
        : activeSection === "electronics" ? "#hangar/electronics"
        : "#hangar"
      : nextPage === "editor"
        ? nextProjectId ? `#editor/${encodeURIComponent(nextProjectId)}` : "#editor"
        : `#${nextPage}`;
    if (window.location.hash !== targetHash) window.location.hash = targetHash;
    if (nextPage !== "editor") void refreshHangar();
    else if (!nextProjectId) void refreshProjects();
  }

  useEffect(() => {
    void refreshHangar();
  }, [refreshHangar]);

  useEffect(() => {
    const onHash = () => {
      const route = readHashRoute();
      if (route.page === "editor" && route.editorProjectId) {
        if (route.editorProjectId !== latest.current && dirtyRef.current) {
          notice("Save your open edits before switching projects.", true);
          window.location.hash = latest.current ? `#editor/${encodeURIComponent(latest.current)}` : "#editor";
          return;
        }
        if (route.editorProjectId !== latest.current) {
          setProject(null);
          setProjectId(route.editorProjectId);
          setSessions({});
          setSourceSelection(undefined);
          setClipId(undefined);
          setPlaying(false);
          setTab("footage");
          setMediaExpanded(false);
          setMediaPreview(false);
          setFindingReview(undefined);
          setMode("edit");
          setPosition(0);
        }
        setPage("editor");
        setEditorView("workspace");
        return;
      }
      setPlaying(false);
      setPage(route.page);
      setHangarSection(route.hangarSection);
      if (route.page === "editor") {
        setEditorView("projects");
        void refreshProjects();
      } else {
        void refreshHangar();
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [refreshHangar, refreshProjects]);
  function close() { setModal(undefined); setEditingProject(null); }
  function setPosition(value: number, continuous = false) {
    const at = Math.round(Math.max(0, value));
    setTime(at);
    setSeek(old => ({ at, nonce: old.nonce + 1, continuous }));
  }
  function chooseClip(item: Clip, at = item.in_us, keepPlaying = false) {
    if (!keepPlaying) setPlaying(false);
    setMode("edit");
    setClipId(item.id);
    setPosition(at, keepPlaying);
  }
  function chooseSource(item: SourceSelection) {
    setPlaying(false);
    setMode("source");
    setSourceSelection(item);
    setPosition(item.at_us ?? item.in_us);
  }

  useEffect(() => {
    let active = true;
    void refreshProjects().then(items => {
      if (!active || !items) return;
      if (initialRoute.page === "editor" && initialRoute.editorProjectId && !items.some(item => item.id === initialRoute.editorProjectId)) {
        setProjectId("");
        setProject(null);
        setEditorView("projects");
        window.location.hash = "#editor";
        notice("Project not found.", true);
      }
    });
    return () => { active = false; };
  }, [refreshProjects]);

  const hasActiveProjectJobs = projects.some(item => (item.active_jobs ?? 0) > 0);
  useEffect(() => {
    if (page !== "editor" || editorView !== "projects" || !hasActiveProjectJobs) return;
    const timer = window.setInterval(() => { void refreshProjects(); }, 3000);
    return () => window.clearInterval(timer);
  }, [page, editorView, hasActiveProjectJobs, refreshProjects]);

  useEffect(() => {
    if (!projectId) return;
    localStorage.setItem("fpv-project", projectId);
    let open = true;
    const receive = (next: Project) => { if (open) { setProject(next); setOnline(true); } };
    api<Project>(`/api/projects/${projectId}`).then(receive).catch(reason => { if (open) fail(reason); });
    const events = new EventSource(`/api/projects/${projectId}/events`);
    events.onmessage = event => receive(JSON.parse(event.data));
    events.onerror = () => { if (open) setOnline(false); };
    return () => { open = false; events.close(); };
  }, [projectId]);

  useEffect(() => {
    if (project?.settings.formats.includes(format) || !project) return;
    setFormat(project.settings.formats[0]);
    setClipId(undefined);
  }, [project?.settings.formats, format]);

  useEffect(() => {
    if (mode === "edit" && !clipId && clips.length) chooseClip(clips[0]);
  }, [mode, clipId, clips]);

  useEffect(() => {
    if (!toast || toast.error) return;
    const timer = setTimeout(() => setToast(undefined), 4200);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const protect = (event: BeforeUnloadEvent) => {
      if (Object.values(sessions).some(item => !sameClips(item.clips, item.base.clips))) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [sessions]);

  function changeProject(id: string) {
    if (id === projectId) {
      if (page !== "editor" || editorView !== "workspace") navigate("editor", undefined, id);
      return true;
    }
    if (hasUnsavedEdits) {
      const activeName = projects.find(item => item.id === projectId)?.settings.name ?? project?.settings.name;
      notice(activeName ? `Save your open edits in "${activeName}" before switching projects.` : "Save your open edits before switching projects.", true);
      return false;
    }
    setProject(null);
    setProjectId(id);
    setSessions({});
    setSourceSelection(undefined);
    setClipId(undefined);
    setPlaying(false);
    setTab("footage");
    setMediaExpanded(false);
    setMediaPreview(false);
    setFindingReview(undefined);
    setMode("edit");
    setPosition(0);
    navigate("editor", undefined, id);
    return true;
  }

  async function openProjectSettings(target: ProjectCard) {
    if (target.id === project?.id) {
      setEditingProject(project);
      setModal("settings");
      return;
    }
    try {
      const full = await api<Project>(`/api/projects/${target.id}`);
      setEditingProject(full);
      setModal("settings");
    } catch (reason) {
      fail(reason);
    }
  }

  async function deleteProject(target: ProjectCard) {
    await api(`/api/projects/${target.id}`, "DELETE");
    if (target.id === projectId) {
      setProject(null);
      setProjectId("");
      setSessions({});
      setSourceSelection(undefined);
      setClipId(undefined);
      setPlaying(false);
      setMediaExpanded(false);
      setMediaPreview(false);
      setFindingReview(undefined);
      localStorage.removeItem("fpv-project");
      if (page === "editor" && editorView === "workspace") navigate("editor");
    }
    setProjects(items => items.filter(item => item.id !== target.id));
    void refreshProjects();
    void refreshHangar();
    notice(`Deleted project "${target.settings.name}".`);
  }

  function changeFormat(target: Format) {
    setFormat(target);
    const first = (sessions[target]?.clips ?? project?.edits[target].clips)?.[0];
    if (first) chooseClip(first);
    else { setPlaying(false); setMode("edit"); setClipId(undefined); setPosition(0); }
  }

  function commit(value: Clip[], cut = format) {
    if (!project) return;
    const normalized = layout(value);
    setSessions(previous => {
      const current = previous[cut] ?? openSession(project.edits[cut]);
      if (sameClips(normalized, current.clips)) return previous;
      return { ...previous, [cut]: { ...current, clips: normalized, past: [...current.past.slice(-59), current.clips], future: [] } };
    });
  }

  function historyStep(direction: "past" | "future") {
    if (!session?.[direction].length) return;
    setPlaying(false);
    const next = session[direction].at(-1)!;
    const other = direction === "past" ? "future" : "past";
    setSessions(previous => ({ ...previous, [format]: {
      ...session, clips: next, [direction]: session[direction].slice(0, -1), [other]: [...session[other], session.clips],
    }}));
    if (clip && !next.some(item => item.id === clip.id)) {
      if (next.length) chooseClip(next[0]); else setClipId(undefined);
    }
  }

  function storeVersion(cut: Format, version: Version, previous?: Session, operation = false) {
    setSessions(state => {
      const current = state[cut];
      if (current && previous && !sameClips(current.clips, previous.clips)) {
        return { ...state, [cut]: { ...current, base: version } };
      }
      return { ...state, [cut]: {
        base: version, clips: version.clips,
        past: operation && previous ? [...previous.past.slice(-59), previous.clips] : previous?.past ?? [],
        future: operation ? [] : previous?.future ?? [],
      }};
    });
  }

  async function saveCut(cut = format) {
    if (!project) throw new Error("Open a project first");
    const current = sessions[cut] ?? openSession(project.edits[cut]);
    if (sameClips(current.base.clips, current.clips)) return current.base;
    const version = await api<Version>(`/api/projects/${project.id}/edits/${cut}`, "PUT", {
      base_version: current.base.version, clips: current.clips, label: "Manual edit",
    });
    if (latest.current === project.id) storeVersion(cut, version, current);
    return version;
  }

  async function run(action: () => Promise<void>) {
    if (busy) return false;
    setBusy(true);
    try { await action(); return true; }
    catch (reason) { fail(reason); return false; }
    finally { setBusy(false); }
  }

  function addMark(kind: Mark["kind"], start: number, end: number) {
    if (!project || !selectedSource) return Promise.resolve(false);
    return run(async () => {
      const mark = await api<Mark>(`/api/projects/${project.id}/marks`, "POST", {
        kind, media: selectedSource.media, start_us: start, end_us: end,
      });
      setProject(current => current?.id === project.id && !current.marks.some(item => item.id === mark.id) ?
        { ...current, marks: [...current.marks, mark].sort((a, b) => a.start_us - b.start_us) } : current);
      notice(`${markTitle[kind]} saved.`);
    });
  }

  function prioritize(id: string, priority: MarkPriority) {
    void run(async () => {
      const mark = await api<Mark>(`/api/marks/${id}`, "PATCH", { priority });
      setProject(current => current ? { ...current, marks: current.marks.map(item => item.id === id ? mark : item) } : current);
    });
  }

  function unmark(id: string) {
    void run(async () => {
      await api(`/api/marks/${id}`, "DELETE");
      setProject(current => current ? { ...current, marks: current.marks.filter(item => item.id !== id) } : current);
    });
  }

  async function saveFinding(finding: Alternative, correction?: FindingCorrection) {
    if (!project || !finding.review_key) throw new Error("Open an analyzed finding first");
    const route = `/api/projects/${project.id}/findings/${finding.media}/${encodeURIComponent(finding.review_key)}`;
    const result = await api<Project>(route, correction ? "PUT" : "DELETE", correction);
    if (latest.current !== project.id) return;
    setProject(result);
    const findings = finding.event ? result.flight_events[finding.media]?.events : result.analyses[finding.media]?.moments;
    const updated = findings?.find(item => item.review_key === finding.review_key);
    if (updated) setSourceSelection(current => current?.media === finding.media && current.moment?.review_key === finding.review_key ?
      { ...current, in_us: updated.in_us, out_us: updated.out_us, at_us: updated.event_us, moment: updated } : current);
    setFindingReview(undefined);
    notice(correction ? "rejected" in correction ? "Finding dismissed." : "Correction saved." : "Original finding restored.");
  }

  async function transferFiles(files: File[], id: string) {
    if (!files.length) return;
    setTab("activity");
    for (const file of files) {
      let upload: Upload | undefined;
      let controller: AbortController | undefined;
      try {
        upload = await api<Upload>(`/api/projects/${id}/uploads`, "POST", { name: file.name, size: file.size, token: filenameToken(file) });
        if (upload.state === "done") continue;
        if (uploadControllers.current.has(upload.id)) continue;
        const uploadId = upload.id;
        controller = new AbortController();
        uploadControllers.current.set(uploadId, controller);
        setUploading(new Set(uploadControllers.current.keys()));
        for (let offset = upload.offset; offset < file.size;) {
          const response = await fetch(`/api/uploads/${uploadId}`, {
            method: "PATCH", headers: { "Upload-Offset": String(offset), "Content-Type": "application/octet-stream" },
            body: file.slice(offset, offset + 8 * 1024 * 1024), signal: controller.signal,
          });
          if (response.status === 409) {
            const state = await api<Upload>(`/api/uploads/${uploadId}`);
            if (state.state !== "open" || state.offset === offset) throw new Error("Upload was paused");
            offset = state.offset;
          } else {
            if (!response.ok) throw new Error("Upload paused. Select the same file to resume.");
            offset = (await response.json()).offset;
          }
        }
        if (!controller.signal.aborted) await api(`/api/uploads/${uploadId}/finish`, "POST");
      } catch (reason) {
        if (!controller?.signal.aborted) fail(reason);
      } finally {
        if (upload && controller) uploadControllers.current.delete(upload.id);
        setUploading(new Set(uploadControllers.current.keys()));
      }
    }
  }

  function upload(files?: File[]) {
    if (files?.length) {
      if (project) void transferFiles(files, project.id);
      else { setPendingFiles(files); setModal("new"); }
    } else if (project) fileInput.current?.click();
    else setModal("new");
  }

  function openFolder() {
    if (project) setModal("folder");
    else { setFolderOnCreate(true); setModal("new"); }
  }

  async function saveSettings(settings: Settings) {
    const isNew = modal === "new";
    if (isNew && hasUnsavedEdits) {
      throw new Error("Save your open edits before creating another project.");
    }
    const targetId = editingProject?.id ?? projectId;
    const result = await api<Project>(isNew ? "/api/projects" : `/api/projects/${targetId}/settings`, isNew ? "POST" : "PUT", settings);
    if (isNew) {
      changeProject(result.id);
      setProject(result);
    } else if (targetId === latest.current) {
      setProject(result);
    }
    setEditingProject(null);
    void refreshProjects();
    void refreshHangar();
    if (settings.flight_bookends && !(editingProject ?? project)?.settings.flight_bookends &&
      result.jobs.some(job => job.kind === "flight_events" && activeJob(job))) {
      if (isNew || targetId === latest.current) setTab("activity");
      notice("Scanning footage for takeoff, landing, and crash moments.");
    } else if (!isNew) {
      notice("Project settings saved.");
    }
    setModal(folderOnCreate ? "folder" : undefined);
    setFolderOnCreate(false);
    if (pendingFiles.length) void transferFiles(pendingFiles, result.id);
    setPendingFiles([]);
  }

  function addSelection() {
    if (!selectedSource || !media?.proxy || clips.length >= 150) return;
    const item = makeManual(selectedSource);
    if (format === "portrait" && selectedSource.moment) item.crop = [{ at_us: 0, x: selectedSource.moment.focus, y: .5 }];
    commit([...clips, item]);
    chooseClip(item);
  }

  function updateClip(patch: Partial<Clip>) {
    if (!clip || (clip.locked && patch.locked !== false)) return;
    const updated = { ...clip, ...patch };
    if (duration(updated) < US / 30) { notice("Extend this clip before increasing its speed.", true); return; }
    commit(clips.map(item => item.id === clip.id ? updated : item));
  }

  function trimClip(id: string, start: number, end: number) {
    const active = clips.find(item => item.id === id);
    if (!active || active.locked || end - start < Math.max(100_000, active.speed * US / 30)) return;
    const updated = reframeTrim(active, start, end);
    commit(clips.map(item => item.id === id ? updated : item));
    if (clip?.id === id && (time < start || time >= end)) chooseClip(updated);
  }

  function split() {
    if (!clip || clip.locked || clips.length >= 150) return;
    const mark = Math.round(time);
    const min = Math.max(100_000, clip.speed * US / 30);
    if (mark - clip.in_us < min || clip.out_us - mark < min) { notice("Move the playhead inside the clip to split it."); return; }
    const left = reframeTrim(clip, clip.in_us, mark);
    const right = { ...reframeTrim(clip, mark, clip.out_us), id: newClipId() };
    commit(clips.flatMap(item => item.id === clip.id ? [left, right] : [item]));
    chooseClip(right);
  }

  function move(from: string, to: string) {
    const a = clips.findIndex(item => item.id === from), b = clips.findIndex(item => item.id === to);
    if (a < 0 || b < 0 || a === b || clips[a].locked) return;
    if (clips.slice(Math.min(a, b), Math.max(a, b) + 1).some(item => item.locked)) {
      notice("Unlock the approved clip before moving a shot across it.", true);
      return;
    }
    const reordered = [...clips];
    reordered.splice(b, 0, reordered.splice(a, 1)[0]);
    commit(reordered);
  }

  function setPan(x: number, y: number) {
    if (!clip || clip.locked) return;
    const at = Math.round(clamp(time - clip.in_us, 0, clip.out_us - clip.in_us));
    const previous = clip.crop.find(key => Math.abs(key.at_us - at) < US / 60);
    if (!previous && clip.crop.length >= 32) return;
    const key = { at_us: previous?.at_us ?? at, x, y };
    updateClip({ crop: [...clip.crop.filter(item => item !== previous), key].sort((a, b) => a.at_us - b.at_us) });
  }

  function jump(at: number) {
    const item = clips.find(clip => at >= clip.timeline_us && at < clip.timeline_us + duration(clip)) ?? last;
    if (item) chooseClip(item, clamp(item.in_us + (at - item.timeline_us) * item.speed, item.in_us, item.out_us - 1));
  }

  function adjacent(direction: number, auto = false) {
    if (!clip) {
      if (!auto) setPosition(direction < 0 ? 0 : (media?.meta?.duration_us ?? 0));
      return false;
    }
    const next = clips[clipIndex + direction];
    if (!next) { if (!auto) setPosition(direction < 0 ? clip.in_us : clip.out_us); return false; }
    chooseClip(next, next.in_us, auto);
    return true;
  }

  function removeClip() {
    if (!clip || clip.locked) return;
    const remaining = clips.filter(item => item.id !== clip.id);
    commit(remaining);
    if (remaining.length) chooseClip(remaining[Math.min(remaining.length - 1, clips.indexOf(clip))]);
    else { setPlaying(false); setClipId(undefined); setPosition(0); }
  }

  async function suggest(id?: string, alternative?: string) {
    if (!project) return;
    const version = await saveCut();
    const result = await api<Version>(`/api/projects/${project.id}/edits/${format}/draft`, "POST",
      { base_version: version.version, clip: id ?? null, alternative: alternative ?? null });
    if (latest.current !== project.id) return;
    storeVersion(format, result, { ...(session ?? openSession(version)), base: version, clips: version.clips }, true);
    const selected = id ? result.clips.find(item => item.id === id) : result.clips[0];
    if (selected && activeFormat.current === format) chooseClip(selected);
    setMediaExpanded(false);
    setMediaPreview(false);
    close();
    const length = result.clips.reduce((total, item) => total + duration(item), 0);
    const short = length < project.settings[format] * US - 100_000;
    const bookends = result.bookends
      ? ` · ${result.bookends.takeoff ? "takeoff opening" : "standard opening"} · ${result.bookends.ending ?? "standard"} ending`
      : "";
    notice(id ? "Section replaced." : `Draft ready · ${result.clips.length} clips · ${timecode(length)}${bookends}${short ? " · below target with the available ranges" : ""}`);
  }

  async function requestMediaJob(kind: "prepare" | "analyze", sourceId?: string) {
    if (!project) return;
    await api(`/api/projects/${project.id}/jobs`, "POST", { media: sourceId ?? null, kind });
    setTab("activity");
    notice(kind === "analyze" ? "Analysis queued." : "Proxy rebuild queued.");
  }

  async function showAlternatives() {
    if (!clip || !project) return;
    await saveCut();
    setAlternatives(await api<Alternative[]>(`/api/projects/${project.id}/edits/${format}/alternatives/${clip.id}`));
    setModal("replace");
  }

  async function render(preset: Output["preset"], onlyClip: boolean) {
    if (!project) return;
    const version = await saveCut();
    await api(`/api/projects/${project.id}/edits/${format}/render`, "POST", {
      base_version: version.version, preset, clip: onlyClip ? clip?.id : null,
    });
    close(); setTab("activity"); notice("Render queued.");
  }

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (page !== "editor" || editorView !== "workspace" || modal || findingReview) return;
      if (event.key === "Escape" && mediaExpanded) toggleMedia();
      if (/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test((event.target as HTMLElement)?.tagName)) return;
      const command = event.ctrlKey || event.metaKey;
      if (command && ["z", "s", "y"].includes(event.key.toLowerCase())) {
        event.preventDefault();
        if (event.key.toLowerCase() === "s") void run(async () => { await saveCut(); notice("Edit saved."); });
        else historyStep(event.shiftKey || event.key.toLowerCase() === "y" ? "future" : "past");
      }
      if (event.code === "Space" && media?.proxy && (!mediaExpanded || mediaPreview)) {
        event.preventDefault();
        setPlaying(current => !current);
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });

  const pendingWork = project?.jobs.some(item => item.state === "running") || projects.some(item => (item.active_jobs ?? 0) > 0);
  const prepared = project?.media.find(item => item.kind === "video" && item.proxy && item.meta);
  const hasAnalysis = !manual && Boolean(project && Object.keys(project.analyses).length);
  const hasFindings = hasAnalysis && project && Object.values(project.analyses).some(analysis =>
    analysis.moments.some(finding => finding.review_state !== "rejected"));
  const hasEvents = project?.settings.flight_bookends && Object.values(project.flight_events).some(scan =>
    scan.events.some(finding => finding.review_state !== "rejected"));
  const canDraft = Boolean(project && ((!manual && (hasFindings || hasEvents)) ||
    project.marks.some(mark => mark.kind === "favorite" || (manual && (mark.kind === "point" || mark.kind === "range")))));
  const analysisPending = !manual && project?.jobs.some(item => item.kind === "analyze" && activeJob(item));
  const flightScanPending = canDraft && project?.settings.flight_bookends &&
    project.jobs.some(job => job.kind === "flight_events" && (job.state === "queued" || job.state === "running"));
  const suggestionLabel = flightScanPending ? "Flight scan progress" : canDraft ? "Suggest edit" :
    manual ? "Mark footage" : analysisPending ? "Analysis progress" : hasAnalysis ? "Review findings" :
      prepared ? "Analyze footage" : "Suggest edit";
  function showLibrary(view: LibraryTab) {
    setTab(view);
    document.querySelector('[aria-label="Media library"]')?.scrollIntoView({ block: "nearest" });
  }
  function showSource(selection: SourceSelection) {
    chooseSource(selection);
    if (mediaExpanded) setMediaPreview(true);
    requestAnimationFrame(() => document.querySelector('[aria-label="Video viewer"]')?.scrollIntoView({ block: "nearest" }));
  }
  function toggleMedia() {
    setPlaying(false);
    setMediaPreview(false);
    setMediaExpanded(!mediaExpanded);
    requestAnimationFrame(() => document.querySelector('[aria-label="Media library"]')?.scrollIntoView({ block: "nearest" }));
  }
  function hideMediaPreview() {
    setPlaying(false);
    setMediaPreview(false);
    showLibrary(tab);
  }
  function openSuggestions() {
    if (flightScanPending || (!canDraft && analysisPending)) {
      showLibrary("activity");
    } else if (canDraft) {
      void run(() => suggest());
    } else if (manual) {
      if (selectedSource && mediaExpanded && !mediaPreview) showSource({ ...selectedSource, at_us: time });
      else if (selectedSource) document.querySelector('[aria-label="Video viewer"]')?.scrollIntoView({ block: "nearest" });
      else if (prepared?.meta) showSource({ media: prepared.id, in_us: 0, out_us: prepared.meta.duration_us });
    } else if (hasAnalysis) {
      setPlaying(false);
      setMediaExpanded(true);
      showLibrary("moments");
    } else {
      void run(async () => {
        await requestMediaJob("analyze");
        notice("Analysis queued. Suggest edit will appear as results arrive.");
      });
    }
  }
  const music = project?.media.find(item => item.id === project.settings.music);
  const activeCut = clip ? clip.in_us : 0;
  const activeEnd = clip ? clip.out_us : media?.meta?.duration_us ?? 0;
  const reviewDuration = findingReview && project?.media.find(item => item.id === findingReview.media)?.meta?.duration_us;
  const saveButton = () => { void run(async () => { await saveCut(); notice("Edit saved."); }); };
  const lowStockCount = consumables.filter(item => item.low_stock).length;
  const electronicsAttentionCount = electronics.filter(item => item.state !== "good" || item.open_issue_count > 0).length;
  const hangarAlertCount = lowStockCount + electronicsAttentionCount;
  const linkedDrone = project?.settings.drone_id ? drones.find(d => d.id === project.settings.drone_id) : undefined;

  const inEditorWorkspace = page === "editor" && editorView === "workspace";
  return <div className={`app-shell${inEditorWorkspace ? " editor-shell" : ""}`}>
    <header className="app-top">
      <button className="brand" onClick={() => navigate("home")} aria-label="Go to FPV View Home">
        <div className="brand-mark"><Aperture size={22} strokeWidth={2} /></div>
        <div><strong>FPV View</strong><small>Hangar &amp; editor</small></div>
      </button>

      <nav className="main-nav" aria-label="Primary navigation">
        <button className={page === "home" ? "active" : ""} onClick={() => navigate("home")}>
          <Home size={15} /><span>Home</span>
        </button>
        <button className={page === "hangar" ? "active" : ""} onClick={() => navigate("hangar", hangarSection)}>
          <Cpu size={15} /><span>Hangar</span>
          {hangarAlertCount > 0 && <span className="nav-badge warn" title={`${lowStockCount} low stock · ${electronicsAttentionCount} electronics need attention`}>{hangarAlertCount}</span>}
        </button>
        <button className={page === "editor" ? "active" : ""} onClick={() => navigate("editor")}>
          <Film size={15} /><span>Editor</span>
          {hasUnsavedEdits && <span className="nav-dot" title="Unsaved timeline edits" />}
        </button>
      </nav>

      {inEditorWorkspace && <div className="project-picker">
        <button className="btn compact back-projects" title="All projects" aria-label="All projects" onClick={() => navigate("editor")}>
          <ArrowLeft size={14} /><span>Projects</span>
        </button>
        <select aria-label="Open project" value={projectId} onChange={event => changeProject(event.target.value)}>
          <option value="" disabled>Select a project</option>
          {projects.map(item => <option value={item.id} key={item.id}>{item.settings.name}</option>)}
        </select>
        <button className="icon-btn new-project" title="New project" aria-label="New project" onClick={() => setModal("new")}><Plus size={19} /></button>
      </div>}

      <div className="top-right">
        <span className="connection"><span className={`status-dot ${online ? "" : "offline"}`} />{online ? pendingWork ? "Processing locally" : "Local engine" : "Reconnecting"}</span>
        {inEditorWorkspace && <button className="icon-btn" title="Project settings" aria-label="Project settings" disabled={!project} onClick={() => { setEditingProject(project); setModal("settings"); }}><Settings2 size={20} /></button>}
      </div>
    </header>

    {page === "home" && <HomeView
      overview={overview}
      loading={hangarLoading}
      online={online}
      onOpenEditor={id => {
        if (id) changeProject(id);
        else navigate("editor");
      }}
      onNewProject={() => setModal("new")}
      onOpenHangar={(section = "fleet", droneId) => {
        if (droneId) setSelectedDroneId(droneId);
        navigate("hangar", section);
      }}
      onAddDrone={() => {
        navigate("hangar", "fleet");
        setAddDroneNonce(n => n + 1);
      }}
      onAddConsumable={() => {
        navigate("hangar", "consumables");
        setAddConsumableNonce(n => n + 1);
      }}
      onAddElectronic={() => {
        navigate("hangar", "electronics");
        setAddElectronicNonce(n => n + 1);
      }}
      onInspectBackup={id => setHomeBackupId(id)}
      onRefresh={refreshHangar}
      notice={notice}
    />}

    {page === "hangar" && <HangarView
      section={hangarSection}
      onSectionChange={section => navigate("hangar", section)}
      selectedDroneId={selectedDroneId}
      onSelectDrone={setSelectedDroneId}
      drones={drones}
      consumables={consumables}
      electronics={electronics}
      onRefresh={refreshHangar}
      notice={notice}
      openAddDroneNonce={addDroneNonce}
      openAddConsumableNonce={addConsumableNonce}
      openAddElectronicNonce={addElectronicNonce}
    />}

    {page === "editor" && editorView === "projects" && <ProjectsView
      projects={projects}
      loading={projectsLoading}
      drones={drones}
      activeProjectId={projectId}
      dirty={hasUnsavedEdits}
      onOpenProject={id => { changeProject(id); }}
      onNewProject={() => setModal("new")}
      onEditProject={item => void openProjectSettings(item)}
      onDeleteProject={deleteProject}
      onOpenNas={() => setModal("nas")}
      onOpenDrone={droneId => {
        setSelectedDroneId(droneId);
        navigate("hangar", "fleet");
      }}
    />}

    {inEditorWorkspace && <>
    <nav className="workbar" aria-label="Edit controls">
      <div className="workspace-title">
        <HardDrive size={17} /><strong>Workspace</strong>
        {linkedDrone && (
          <button className="mono-chip linked-drone-chip" title="Open drone in Hangar" onClick={() => { setSelectedDroneId(linkedDrone.id); navigate("hangar", "fleet"); }}>
            <Cpu size={12} /> {linkedDrone.name}
          </button>
        )}
      </div>
      <div className="format-switch" aria-label="Output format">
        {formats.map(item => <button key={item} aria-pressed={format === item} className={format === item ? "active" : ""}
          disabled={Boolean(project && !project.settings.formats.includes(item))} onClick={() => changeFormat(item)}>
          {item === "landscape" ? <Monitor size={16} /> : <Smartphone size={16} />}{formatName(item)}<small>{item === "landscape" ? "16:9" : "9:16"}</small>
        </button>)}
      </div>
      <div className="work-actions">
        <button className="btn" onClick={() => setModal("nas")} title="Connect or manage SMB / NFS NAS shares">
          <Network size={15} /> NAS Shares
        </button>
        <button className="btn" disabled={busy || !(canDraft || prepared || analysisPending)} onClick={openSuggestions}>
          <Sparkles size={16} /> {suggestionLabel}
        </button>
        <button className="btn primary" disabled={!clips.length || busy} onClick={() => setModal("export")}><ArrowDownToLine size={16} /> Export <ChevronDown size={13} /></button>
      </div>
    </nav>
    <main className={`workspace${mediaExpanded ? " media-workspace" : ""}`}>
      <div className={`editing-grid${mediaExpanded ? " media-expanded" : ""}${mediaPreview ? " media-preview" : ""}`}>
        <Library key={projectId} project={project} format={format} selected={media?.id} tab={tab} setTab={setTab} upload={upload} openFolder={openFolder}
          select={manual || mediaExpanded ? showSource : chooseSource} uploads={uploading}
          analyze={id => void run(() => requestMediaJob("analyze", id))}
          busy={busy} openMark={showSource} prioritize={prioritize}
          expanded={mediaExpanded} toggleExpanded={toggleMedia} hidePreview={mediaPreview ? hideMediaPreview : undefined}
          correct={finding => { setPlaying(false); setFindingReview(finding); }}
          dismiss={finding => void run(() => saveFinding(finding, { rejected: true }))}
          reset={finding => void run(() => saveFinding(finding))}
          showOutput={value => { setOutput(value); setPlaying(false); setModal("output"); }}
          runJob={(id, action, isUpload) => void run(async () => {
            if (isUpload) { uploadControllers.current.get(id)?.abort(); await api(`/api/uploads/${id}`, "DELETE"); }
            else await api(`/api/jobs/${id}/${action}`, "POST");
          })} />
        <Player media={media} clip={clip} mode={mode} format={format} start={activeCut} end={activeEnd} time={time}
          upcoming={nextClip && nextMedia?.proxy ? { clip: nextClip, media: nextMedia } : undefined}
          seek={seek} setTime={setTime} empty={() => project ? openFolder() : setModal("new")} previous={() => { adjacent(-1); }}
          next={() => { adjacent(1); }} advance={() => adjacent(1, true)} playing={playing} setPlaying={setPlaying} safe={safe} setSafe={setSafe}
          sequenceTime={sequenceTime} sequenceEnd={sequenceEnd} onPan={setPan} music={music} musicLevel={project?.settings.music_level ?? .45}
          sourceTools={selectedSource && media?.proxy && media.meta && (manual ? <MarkControls key={media.id}
            time={time} total={media.meta.duration_us} busy={busy} submit={addMark}
            onSeek={setPosition} review={() => showLibrary("moments")} /> : mediaExpanded && <div className="mark-controls">
              <input aria-label="Scrub source" aria-valuetext={timecode(time, 2)} type="range" min={0} max={activeEnd} step={1000}
                value={time} onChange={event => setPosition(Number(event.target.value))} />
            </div>)} />
        <Inspector media={media} clip={clip} source={selectedSource} format={format} time={time} marks={project?.marks ?? []}
          manual={manual} busy={busy}
          updateClip={updateClip} seek={setPosition} trim={(start, end) => { if (clip) trimClip(clip.id, start, end); }}
          updateSource={(start, end) => setSourceSelection(current => current ? { ...current, in_us: start, out_us: end } : current)}
          add={addSelection} split={split} remove={removeClip} pan={setPan} replace={() => void run(showAlternatives)}
          mediaSettings={() => setModal("media")} match={() => void run(() => requestMediaJob("prepare", media?.id))}
          mark={kind => { if (selectedSource) void addMark(kind, selectedSource.in_us, selectedSource.out_us); }}
          unmark={unmark} />
      </div>
      <Timeline clips={clips} selected={clip?.id} target={project?.settings[format] ?? (format === "landscape" ? 90 : 30)}
        time={sequenceTime} media={project?.media ?? []} music={music} version={session?.base.version ?? 0}
        dirty={dirty} busy={busy} canUndo={Boolean(session?.past.length)} canRedo={Boolean(session?.future.length)} canAdd={Boolean(selectedSource)}
        choose={chooseClip} seek={jump} add={addSelection} trim={trimClip} move={move} save={saveButton} split={split}
        undo={() => historyStep("past")} redo={() => historyStep("future")}
        history={() => void run(async () => {
          setVersions(await api<Version[]>(`/api/projects/${projectId}/edits/${format}/versions`)); setModal("history");
        })} />
    </main>
    </>}
    <input ref={fileInput} type="file" multiple accept={accept} className="sr-only" aria-label="Upload local media"
      onChange={event => { if (event.target.files) upload(Array.from(event.target.files)); event.target.value = ""; }} />
    {toast && <div role={toast.error ? "alert" : "status"} className={`toast ${toast.error ? "toast-error" : ""}`}>
      {toast.error ? <CircleAlert size={18} /> : <Check size={18} />}<span>{toast.text}</span>
      <button className="icon-btn" title="Dismiss message" aria-label="Dismiss message" onClick={() => setToast(undefined)}><X size={15} /></button>
    </div>}
    {homeBackupId && <BackupViewerDialog
      backupId={homeBackupId}
      close={() => setHomeBackupId(null)}
      onUpdated={refreshHangar}
      onDeleted={refreshHangar}
      notice={notice}
    />}
    {(modal === "new" || modal === "settings") && <SettingsForm initial={modal === "settings" ? (editingProject ?? project)?.settings : undefined}
      media={(editingProject ?? project)?.media} drones={drones} save={saveSettings} close={() => { close(); setPendingFiles([]); setFolderOnCreate(false); }} />}
    {findingReview && reviewDuration && <FindingDialog finding={findingReview} duration={reviewDuration}
      playhead={selectedSource?.media === findingReview.media ? time : undefined}
      close={() => setFindingReview(undefined)} save={value => saveFinding(findingReview, value)} />}
    {modal === "nas" && <NasManagerDialog
      close={close}
      onSelectShare={inEditorWorkspace && project ? () => setModal("folder") : undefined}
    />}
    {modal === "folder" && <ImportFolder close={close} onImport={async (paths, share) => {
      const id = projectId;
      const result = await api<Project>(`/api/projects/${id}/imports`, "POST", share ? { paths, share } : { paths });
      if (latest.current === id) setProject(result);
      close(); setTab("footage"); notice("Media added to the preparation queue.");
    }} />}
    {modal === "export" && <ExportDialog close={close} format={format} hasSelection={Boolean(clip)} render={render} />}
    {modal === "history" && <Dialog title={`${formatName(format)} versions`} close={close}>
      <div className="dialog-form version-list">{versions.map(version => <button className="version-item" key={version.version} onClick={() => {
        commit(version.clips); if (version.clips.length) chooseClip(version.clips[0]); else setClipId(undefined);
        close(); notice(`Version ${version.version} loaded into the timeline.`);
      }}><span><strong>Version {version.version}</strong><small>{version.label} · {version.clips.length} clips</small></span><small>{new Date(version.created * 1000).toLocaleString()}</small></button>)}</div>
    </Dialog>}
    {modal === "replace" && <Dialog title="Replace section" close={close} wide>
      <div className="dialog-form replacement-list">
        {!alternatives.length ? <p className="hint">No unused candidate fits this section’s duration.</p> : <>
          <button className="btn primary" disabled={busy} onClick={() => void run(() => suggest(clip?.id))}><Sparkles size={16} /> Regenerate this section</button>
          {alternatives.map(item => <button className="version-item" key={item.id} disabled={busy} onClick={() => void run(() => suggest(clip?.id, item.id))}>
            <span><strong>{item.tags[0]}</strong><small>{item.name} · {timecode(item.in_us)}–{timecode(item.out_us)}</small></span><Replace size={16} />
          </button>)}
        </>}
      </div>
    </Dialog>}
    {modal === "media" && media && <MediaDialog media={media} close={close} save={async changes => {
      await api(`/api/media/${media.id}`, "PUT", changes); close(); notice("Source settings saved.");
    }} />}
    {modal === "output" && output && <Dialog title={output.preset === "preview" ? "Rendered preview" : "Exported video"} close={close} wide>
      <div className="dialog-form"><video className="output-video" src={output.url} controls autoPlay playsInline />
        <div className="output-meta"><span>{output.width} × {output.height} · {timecode(output.duration_us)} · Version {output.version}</span>
          <a className="btn primary" href={`${output.url}?download=true`}><ArrowDownToLine size={16} /> Download MP4</a></div>
      </div>
    </Dialog>}
  </div>;
}

type MediaOptions = Pick<Media, "flight" | "part" | "treatment" | "stabilization">;
function MediaDialog({ media, close, save }: { media: Media; close: () => void; save: (options: MediaOptions) => Promise<void> }) {
  const [value, setValue] = useState<MediaOptions>({ flight: media.flight, part: media.part, treatment: media.treatment, stabilization: media.stabilization });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  return <Dialog title="Source settings" close={close}>
    <form className="dialog-form" onSubmit={async event => {
      event.preventDefault(); setPending(true);
      try { await save(value); } catch (reason) { setError((reason as Error).message); setPending(false); }
    }}>
      <div className="field-pair">
        <label>Flight group<input value={value.flight} required maxLength={320} onChange={event => setValue(old => ({ ...old, flight: event.target.value }))} /></label>
        <label>Part number<input type="number" value={value.part} required min={1} max={10000} onChange={event => setValue(old => ({ ...old, part: Number(event.target.value) }))} /></label>
      </div>
      <label>Input color treatment<select value={value.treatment} onChange={event => setValue(old => ({ ...old, treatment: event.target.value as Media["treatment"] }))}>
        <option value="auto">Auto SDR / HDR tone map</option><option value="sdr">Treat as SDR</option><option value="log">Flat / log contrast adjustment</option>
      </select></label>
      <label>Stabilization<select value={value.stabilization} onChange={event => setValue(old => ({ ...old, stabilization: event.target.value as Media["stabilization"] }))}>
        <option value="none">No additional stabilization</option><option value="already_stabilized">Source already stabilized</option>
      </select></label>
      <p className="hint">Use the same flight group and ascending part numbers for split recordings.</p>
      {error && <p className="error">{error}</p>}
      <footer className="dialog-actions"><button type="button" className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={pending}>Save source</button></footer>
    </form>
  </Dialog>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
