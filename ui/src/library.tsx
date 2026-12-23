import { Activity, CircleAlert, Download, FileVideo, Film, FolderOpen, ListVideo, Maximize2, Minimize2, Music2, Play, RotateCcw, Sparkles, Upload as UploadIcon, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { activeJob, bytes, fps, markSelection, markTime, markTitle, orderMoments, timecode,
  type Alternative, type Analysis, type FlightEvents, type Format, type Job, type MarkPriority, type Output, type Project, type SourceSelection } from "./model";

export type LibraryTab = "footage" | "moments" | "activity";
const tabs = [{ id: "footage", label: "Footage", icon: Film }, { id: "moments", label: "Moments", icon: Sparkles },
  { id: "activity", label: "Activity", icon: Activity }] as const;

export function Library({ project, format, selected, tab, setTab, upload, openFolder, select, analyze, runJob, showOutput, uploads,
  busy, openMark, prioritize, expanded, toggleExpanded, hidePreview, correct, dismiss, reset }: {
  project: Project | null; format: Format; selected?: string; tab: LibraryTab; setTab: (tab: LibraryTab) => void;
  upload: (files?: File[]) => void; openFolder: () => void; select: (selection: SourceSelection) => void;
  analyze: (media?: string) => void; runJob: (id: string, action: "cancel" | "retry", upload?: boolean) => void;
  showOutput: (output: Output) => void; uploads: Set<string>;
  busy: boolean; openMark: (selection: SourceSelection) => void; prioritize: (id: string, priority: MarkPriority) => void;
  expanded: boolean; toggleExpanded: () => void; hidePreview?: () => void;
  correct: (finding: Alternative) => void; dismiss: (finding: Alternative) => void; reset: (finding: Alternative) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [sort, setSort] = useState("rank");
  const [scope, setScope] = useState("");
  const videos = project?.media.filter(item => item.kind === "video") ?? [];
  const audio = project?.media.filter(item => item.kind === "audio") ?? [];
  const jobs = project?.jobs ?? [];
  const pending = jobs.filter(activeJob).length + (project?.uploads.length ?? 0);
  const analyses = project?.analyses ?? {};
  const flightScans = project?.flight_events ?? {};
  const analyzed = Object.keys(analyses).length;
  const manual = project?.settings.workflow === "manual";
  const marks = (project?.marks ?? []).filter(mark => mark.kind !== "exclude" && (!expanded || !scope || mark.media === scope))
    .sort((a, b) => Number(b.priority === "high") - Number(a.priority === "high"));
  const scopedVideos = expanded && scope ? videos.filter(item => item.id === scope) : videos;
  const visible = (moment: Alternative) => expanded || moment.review_state !== "rejected";
  const moments = scopedVideos.filter(item => analyses[item.id] &&
    (expanded || !selected || showAll || !analyses[selected] || item.id === selected)).flatMap(item =>
    analyses[item.id].moments.map(moment => ({ ...moment, media: item.id, name: item.name }))).filter(visible);
  const flightMoments = scopedVideos.flatMap(item => (flightScans[item.id]?.events ?? []).map(moment => ({
    ...moment, media: item.id, name: item.name,
  }))).filter(visible);
  const ranked = sort === "time" ? moments : orderMoments(moments, project?.settings.style ?? "mixed", format);
  const groups = new Map<string, typeof videos>();
  for (const media of videos) groups.set(media.flight, [...(groups.get(media.flight) ?? []), media]);
  function findingList(items: Alternative[], preview: (selection: SourceSelection) => void) {
    return <div className={expanded ? "finding-grid" : undefined}>
      {items.map(moment => <MomentCard key={`${moment.media}:${moment.id}`} moment={moment} select={preview} expanded={expanded}
        actions={expanded && moment.review_key && <div className="finding-actions">
          {moment.review_state !== "rejected" && <>
            <button className="btn compact" disabled={busy} onClick={() => correct(moment)}>Correct</button>
            <button className="btn compact" disabled={busy} onClick={() => dismiss(moment)}>Dismiss</button>
          </>}
          {moment.review_state && <button className="btn compact" disabled={busy} onClick={() => reset(moment)}>
            Use original</button>}
        </div>} />)}
    </div>;
  }
  return <aside className="library" aria-label="Media library">
    <div className="panel-title"><span><ListVideo size={16} /> Media</span><div className="library-title-actions">
      {hidePreview && <button className="btn compact" onClick={hidePreview}>Hide preview</button>}
      <small>{videos.length ? `${videos.length} ${videos.length === 1 ? "source" : "sources"}` : ""}</small>
      <button className="icon-btn" title={expanded ? "Restore media panel" : "Maximize media panel"}
        aria-label={expanded ? "Restore media panel" : "Maximize media panel"} aria-expanded={expanded} onClick={toggleExpanded}>
        {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
      </button>
    </div></div>
    <div className="library-tabs" role="tablist" aria-label="Library views">
      {tabs.map(({ id, label, icon: Icon }) => <button key={id} role="tab" aria-selected={tab === id}
        className={tab === id ? "active" : ""} onClick={() => setTab(id)}><Icon size={15} />{manual && id === "moments" ? "Marks" : label}{id === "activity" && pending > 0 && <span className="count">{pending}</span>}</button>)}
    </div>
    <div className="library-content">
      {tab === "footage" && <>
        <div className={`import-box ${dragging ? "dragging" : ""}`} onDragOver={event => { event.preventDefault(); setDragging(true); }}
          onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
          onDrop={event => { event.preventDefault(); setDragging(false); upload(Array.from(event.dataTransfer.files)); }}>
          <UploadIcon size={22} />
          <button className="text-button" onClick={() => upload()}>Upload files</button>
          <span>Drop recordings or music here</span>
          <button className="btn compact" onClick={openFolder}><FolderOpen size={15} /> Browse folder</button>
        </div>
        {Boolean(videos.length) && <div className="library-label">Flights <span>{groups.size}</span></div>}
        {[...groups.entries()].map(([key, group]) => {
          let offset = 0;
          return <div key={key} className="flight-group">
            {group.length > 1 && <div className="group-name"><FolderOpen size={14} />{key.split("/").at(-1)}<small>{group.length} parts</small></div>}
            {[...group].sort((a, b) => a.part - b.part || a.name.localeCompare(b.name)).map(media => {
              const start = offset;
              offset += media.meta?.duration_us ?? 0;
              const mediaJobs = jobs.filter(task => task.media === media.id);
              const job = mediaJobs.find(task => task.kind === "prepare");
              const analysis = analyses[media.id], flight = flightScans[media.id];
              return <div className={expanded ? "expanded-source" : undefined} key={media.id}>
                <button className={`media-row ${selected === media.id ? "selected" : ""}`} title={media.name}
                disabled={!media.proxy || !media.meta} onClick={() => select({ media: media.id, in_us: 0, out_us: media.meta!.duration_us })}>
                <span className="thumb">{media.thumb ? <img src={media.thumb} alt="" loading="lazy" /> : <FileVideo size={19} />}</span>
                <span className="media-text"><strong>{media.name}</strong>
                  <small>{media.proxy && media.meta
                    ? group.length > 1 ? `Part ${media.part} · ${timecode(start, 0)}–${timecode(offset, 0)} flight`
                    : `${timecode(media.meta.duration_us, 0)} · ${fps(media.meta.fps)} fps`
                    : job?.state === "failed" ? "Preparation failed" : job?.message ?? "Preparing"}</small></span>
                </button>
                {expanded && <div className="source-review">
                  <SourceStatus prepared={Boolean(media.proxy)} analysis={analysis}
                    flight={flight} jobs={mediaJobs} manual={manual} bookends={Boolean(project?.settings.flight_bookends)} />
                  <div className="finding-actions">
                    {((!manual && Boolean(analysis?.moments.length)) || Boolean(flight?.events.length) ||
                      (manual && project?.marks.some(mark => mark.kind !== "exclude" && mark.media === media.id))) && <button className="btn compact" onClick={() => {
                      setScope(media.id); setTab("moments");
                    }}>{manual ? "Review marks and events" : "Review findings"}</button>}
                    {!manual && media.proxy && <button className="btn compact"
                      disabled={busy || mediaJobs.some(job => job.kind === "analyze" && activeJob(job))}
                      onClick={() => analyze(media.id)}>{analysis ? "Analyze again" : "Analyze recording"}</button>}
                  </div>
                </div>}
              </div>;
            })}
          </div>;
        })}
        {uploads.size > 0 && <p className="hint">Uploading {uploads.size} {uploads.size === 1 ? "file" : "files"}…</p>}
        {Boolean(audio.length) && <div className="library-label">Music <span>{audio.length}</span></div>}
        {audio.map(item => <div key={item.id} className="audio-row"><Music2 size={16} /><span>{item.name}</span><small>{item.meta ? timecode(item.meta.duration_us, 0) : "Preparing"}</small></div>)}
      </>}
      {tab === "moments" && expanded && videos.length > 0 && <label className="finding-scope">Recording
        <select value={scope} onChange={event => setScope(event.target.value)}>
          <option value="">All recordings</option>
          {videos.map(media => <option value={media.id} key={media.id}>{media.name}</option>)}
        </select>
      </label>}
      {tab === "moments" && manual && <>
        {marks.length === 0 && <div className="panel-empty"><Sparkles size={22} /><p>Open footage and mark a point or range.</p></div>}
        {marks.length > 0 && <div className="mark-list">
          <p className="hint">High priority marks get picked first when building the draft.</p>
          {marks.map(mark => {
            const source = videos.find(item => item.id === mark.media);
            return <article className="mark-card" key={mark.id}>
              <button className="text-button mark-link" disabled={!source?.proxy || !source.meta}
                onClick={() => { if (source?.meta) openMark(markSelection(mark, source.meta.duration_us)); }}>
                <strong>{markTitle[mark.kind]} · {markTime(mark)}</strong><small title={source?.name}>{source?.name}</small>
              </button>
              <label>Priority<select aria-label={`Priority for ${markTitle[mark.kind].toLowerCase()} at ${markTime(mark)} in ${source?.name ?? "source footage"}`}
                disabled={busy} value={mark.priority} onChange={event => prioritize(mark.id, event.target.value as MarkPriority)}>
                <option value="normal">Normal</option><option value="high">High</option>
              </select></label>
            </article>;
          })}
        </div>}
        {(expanded || project?.settings.flight_bookends) && flightMoments.length > 0 && <>
          <div className="library-label">Flight events <span>{flightMoments.length}</span></div>
          {findingList(flightMoments, openMark)}
        </>}
      </>}
      {tab === "moments" && !manual && <>
        <div className="moment-controls">
          <button className="btn" onClick={() => analyze(expanded && scope ? scope : undefined)} disabled={busy || !scopedVideos.some(item => item.proxy)}><Sparkles size={15} />{analyzed ? "Analyze again" : "Analyze footage"}</button>
          <select aria-label="Sort moments" value={sort} onChange={event => setSort(event.target.value)}><option value="rank">Ranked</option><option value="time">Source time</option></select>
        </div>
        {!expanded && analyzed > 1 && <label className="check moment-scope"><input type="checkbox" checked={showAll} onChange={event => setShowAll(event.target.checked)} /> All analyzed flights</label>}
        {Object.values(analyses).some(item => item.warning) && <p className="hint notice"><CircleAlert size={14} /> Local vision was unavailable for some footage. Motion scores are available.</p>}
        {flightMoments.length > 0 && <>
          <div className="library-label">Flight events <span>{flightMoments.length}</span></div>
          {findingList(flightMoments, select)}
        </>}
        {findingList(ranked, select)}
        {!ranked.length && !flightMoments.length && <div className="panel-empty"><Sparkles size={22} /><p>
          {expanded && scope ? "No findings for this recording yet." : analyzed ?
            "Maximize Media to review dismissed findings." : "Analyze a recording to find candidate moments."}
        </p></div>}
      </>}
      {tab === "activity" && <>
        {(project?.uploads ?? []).map(item => <article className="job" key={item.id}>
          <div className="job-top"><strong>Upload</strong><small>{Math.round(100 * item.offset / item.size)}%</small></div>
          <div className="job-name">{item.name}</div>
          <progress value={item.offset} max={item.size} />
          <div className="job-line"><small>{bytes(item.offset)} / {bytes(item.size)}{uploads.has(item.id) ? "" : " · select the same file to resume"}</small>
            <button className="icon-btn" title="Cancel upload" aria-label="Cancel upload" onClick={() => runJob(item.id, "cancel", true)}><X size={15} /></button></div>
        </article>)}
        {jobs.map(job => <JobCard key={job.id} job={job} name={project?.media.find(item => item.id === job.media)?.name} action={runJob} output={showOutput} />)}
        {!jobs.length && !project?.uploads.length && <div className="panel-empty"><Activity size={21} /><p>Imports, analysis, and renders appear here.</p></div>}
      </>}
    </div>
    <footer className="library-footer"><span className="status-dot" /> Local workspace</footer>
  </aside>;
}

function SourceStatus({ prepared, analysis, flight, jobs, manual, bookends }: {
  prepared: boolean; analysis?: Analysis; flight?: FlightEvents; jobs: Job[]; manual: boolean; bookends: boolean;
}) {
  const labels = [
    { kind: "prepare", name: "Proxy", ready: prepared ? "Ready" : "Waiting" },
    ...(!manual ? [{ kind: "analyze", name: "Analysis", ready: analysis ?
      `${analysis.moments.filter(moment => moment.review_state !== "rejected").length} usable findings` :
      prepared ? "Ready to analyze" : "Waiting for proxy" }] : []),
    ...(bookends ? [{ kind: "flight_events", name: "Flight events", ready: flight ?
      `${flight.events.filter(moment => moment.review_state !== "rejected").length} usable events` : "Waiting" }] : []),
  ];
  return <div className="source-status">{labels.map(({ kind, name, ready }) => {
    const job = jobs.find(job => job.kind === kind);
    const state = job && activeJob(job) ? job.state === "running" ? `${Math.round(job.progress * 100)}% · ${job.message}` : job.state :
      job?.state === "failed" ? job.error ?? "Failed" : job?.state === "cancelled" ? "Cancelled" : ready;
    return <div key={kind}><small>{name}</small><span className={job?.state === "failed" ? "error" : undefined}>{state}</span></div>;
  })}
    {analysis?.motion_source && <div><small>Motion source</small><span>{{
      dji_orientation: "DJI orientation + video", mixed: "DJI orientation where available", video: "Video frames",
    }[analysis.motion_source]}</span></div>}
    {analysis?.warning && <p className="hint">{analysis.warning}</p>}
    {bookends && flight?.warning && <p className="hint">{flight.warning}</p>}
  </div>;
}

function MomentCard({ moment, select, expanded, actions }: {
  moment: Alternative; select: (selection: SourceSelection) => void; expanded: boolean; actions?: ReactNode;
}) {
  const preview = <button className="moment-card"
    onClick={() => select({ media: moment.media, in_us: moment.in_us, out_us: moment.out_us, moment })}>
    <span className="moment-image">{moment.thumb && <img src={moment.thumb} alt="" loading="lazy" />}<span><Play size={11} /> {timecode(moment.in_us)}–{timecode(moment.out_us)}</span></span>
    <span className="moment-copy"><strong>{moment.tags[0]}</strong>
      {expanded && <small className="finding-file" title={moment.name}>{moment.name}</small>}
      <small>{expanded || moment.event || moment.review_state === "corrected" ? moment.vision?.description ?? moment.reason :
        moment.vision?.description ?? moment.name}</small>
      {expanded && moment.event_us !== undefined && <span className="moment-confidence">Event at {timecode(moment.event_us, 2)}</span>}
      <span className="moment-confidence">{moment.review_state === "corrected" ? "Corrected" :
        moment.review_state === "rejected" ? "Dismissed" : `${moment.confidence} confidence`}</span></span>
  </button>;
  return expanded ? <article className="finding-item">{preview}{actions}</article> : preview;
}

function JobCard({ job, name, action, output }: { job: Job; name?: string; action: (id: string, action: "cancel" | "retry") => void; output: (result: Output) => void }) {
  const result = job.kind === "render" && job.state === "done" ? job.result : null;
  const label = { prepare: "Prepare source", analyze: "Analyze footage", flight_events: "Scan flight events", render: "Render MP4" }[job.kind];
  return <article className="job">
    <div className="job-top"><strong>{label}</strong>
      <small className={job.state === "failed" ? "error" : ""}>{activeJob(job) && job.state === "running" ? `${Math.round(job.progress * 100)}%` : job.state}</small></div>
    <div className="job-name" title={name || result?.name}>{name || result?.name || "Timeline export"}</div>
    {activeJob(job) && <progress max={1} value={job.progress} />}
    <div className="job-line"><small>{job.message}</small>
      {activeJob(job) && job.state !== "cancelling" && <button className="icon-btn" title="Cancel job" aria-label="Cancel job" onClick={() => action(job.id, "cancel")}><X size={15} /></button>}
      {["failed", "cancelled"].includes(job.state) && <button className="icon-btn" title="Retry job" aria-label="Retry job" onClick={() => action(job.id, "retry")}><RotateCcw size={15} /></button>}
    </div>
    {job.error && <p className="error job-error">{job.error}</p>}
    {result && <div className="job-actions">
      <button className="btn compact" onClick={() => output(result)}><Play size={13} /> View</button>
      <a className="btn compact" href={`${result.url}?download=true`}><Download size={13} /> Download</a>
    </div>}
  </article>;
}
