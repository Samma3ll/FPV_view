import { Bookmark, Diamond, FastForward, Lock, Plus, Replace, ScanLine, Scissors, Settings2, Star, Trash2, Unlock, X } from "lucide-react";
import { useState } from "react";
import { clamp, duration, fps, markTime, markTitle, panAt, timecode, US, type Clip, type Format, type Mark, type Media, type Moment, type SourceSelection } from "./model";

type Props = {
  media?: Media; clip?: Clip; source?: SourceSelection; format: Format; time: number; marks: Mark[];
  manual: boolean; busy: boolean;
  updateClip: (patch: Partial<Clip>) => void; trim: (start: number, end: number) => void; seek: (time: number) => void;
  updateSource: (start: number, end: number) => void; add: () => void; mark: (kind: Exclude<Mark["kind"], "point">) => void;
  unmark: (id: string) => void; mediaSettings: () => void; match: () => void;
  replace: () => void; split: () => void; remove: () => void; pan: (x: number, y: number) => void;
};

function TimeInput({ label, value, min, max, disabled, update }: { label: string; value: number; min: number; max: number; disabled?: boolean; update: (value: number) => void; }) {
  return <label>{label}<input type="number" step=".001" min={min / US} max={max / US} disabled={disabled}
    key={value} defaultValue={Number((value / US).toFixed(6))} onBlur={event => {
      const next = event.target.valueAsNumber;
      if (!Number.isFinite(next)) { event.target.value = String(value / US); return; }
      const rounded = clamp(Math.round(next * US), min, max);
      event.target.value = String(rounded / US);
      if (rounded !== value) update(rounded);
    }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} /></label>;
}

function CommitSlider({ label, value, max = 1, locked, onCommit }: {
  label: string; value: number; max?: number; locked?: boolean; onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const apply = () => { if (draft !== null && draft !== value) onCommit(draft); setDraft(null); };
  return <label className="slider-label"><span>{label} <small>{Math.round((draft ?? value) * 100)}%</small></span>
    <input type="range" min={0} max={max} step={.01} value={draft ?? value} disabled={locked}
      onChange={event => setDraft(Number(event.target.value))} onPointerUp={apply} onBlur={apply}
      onKeyUp={event => { if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) apply(); }} />
  </label>;
}

function Observation({ moment }: { moment: Moment }) {
  return <section className="inspector-section"><h3>Candidate evidence</h3>
    <p>{moment.vision?.description || moment.reason}</p>
    {moment.vision?.review_cue && <p className="hint">{moment.vision.review_cue}</p>}
    {moment.motion_source && <p className="hint">{moment.motion_source === "dji_orientation" ? "Motion source · DJI orientation + video" : "Motion source · Video frames"}</p>}
    <div className="tags">{moment.tags.map(tag => <span key={tag}>{tag}</span>)}</div>
    {Object.entries(moment.scores).map(([label, value]) => <div className="score" key={label}>
      <span>{label}</span><meter min={0} max={1} value={value} /><small>{Math.round(value * 100)}</small>
    </div>)}
    <p className="hint">{moment.confidence[0].toUpperCase() + moment.confidence.slice(1)} confidence · review cue</p>
  </section>;
}

export function Inspector(props: Props) {
  const { media, clip, source, format, time, marks } = props;
  const item = clip ?? source;
  const meta = media?.meta;
  const local = clip ? clamp(time - clip.in_us, 0, clip.out_us - clip.in_us) : 0;
  const pan = panAt(clip?.crop ?? [], local);
  const marked = marks.filter(mark => mark.media === media?.id &&
    (props.manual || mark.kind === "favorite" || mark.kind === "exclude"));
  return <aside className="inspector" aria-label="Inspector">
    <div className="panel-title"><span><Settings2 size={16} /> Inspector</span><small>{clip ? "Clip" : media ? "Source" : ""}</small></div>
    {!item || !media || !meta ? <div className="panel-empty inspector-empty"><div className="outline-icon"><ScanLine size={23} strokeWidth={1.5} /></div>
      <p>Select a source or timeline clip to inspect it.</p></div> :
      <div className="inspector-scroll">
        <section className="inspector-section clip-head">
          <div className="clip-title"><h2 title={media.name}>{media.name}</h2>
            {clip ? <button className={`icon-btn ${clip.locked ? "on" : ""}`} title={clip.locked ? "Unlock clip" : "Lock clip"}
              aria-label={clip.locked ? "Unlock clip" : "Lock clip"} onClick={() => props.updateClip({ locked: !clip.locked })}>
              {clip.locked ? <Lock size={16} /> : <Unlock size={16} />}</button>
              : <button className="icon-btn" title="Source settings" aria-label="Source settings" onClick={props.mediaSettings}><Settings2 size={17} /></button>}
          </div>
          <p className="hint">{meta.width} × {meta.height} · {fps(meta.fps)} fps · {meta.codec.toUpperCase()}</p>
          {clip && <p className="selection-reason">{clip.reason}</p>}
        </section>
        <section className="inspector-section">
          <div className="section-title"><h3><Scissors size={15} /> Source range</h3><small>{timecode(clip ? duration(clip) : item.out_us - item.in_us, 2)}</small></div>
          <div className="field-pair">
            <TimeInput label="In · seconds" value={item.in_us} min={0} max={item.out_us - 100_000} disabled={clip?.locked}
              update={value => clip ? props.trim(value, item.out_us) : props.updateSource(value, item.out_us)} />
            <TimeInput label="Out · seconds" value={item.out_us} min={item.in_us + 100_000} max={meta.duration_us} disabled={clip?.locked}
              update={value => clip ? props.trim(item.in_us, value) : props.updateSource(item.in_us, value)} />
          </div>
          {!clip && <>
            {!props.manual && <input aria-label="Scrub source" type="range" className="source-range" min={0} max={meta.duration_us} step={1000} value={time} onChange={event => props.seek(Number(event.target.value))} />}
            <div className="inspector-actions">
              <button className="btn compact" onClick={() => props.updateSource(clamp(time, 0, item.out_us - 100_000), item.out_us)}>Set in</button>
              <button className="btn compact" onClick={() => props.updateSource(item.in_us, clamp(time, item.in_us + 100_000, meta.duration_us))}>Set out</button>
            </div>
            <button className="btn full" onClick={props.add}><Plus size={16} /> Add to timeline</button>
          </>}
        </section>
        {clip ? <>
          <section className="inspector-section">
            <h3><FastForward size={15} /> Playback</h3>
            <label>Speed<select value={clip.speed} disabled={clip.locked} onChange={event => props.updateClip({ speed: Number(event.target.value) })}>
              {[.25, .5, .75, 1, 1.25, 1.5, 2, 3, 4].map(value => <option value={value} key={value}>{value}×</option>)}
            </select></label>
            <CommitSlider label="Source audio" value={clip.gain} locked={clip.locked} onCommit={gain => props.updateClip({ gain })} />
          </section>
          <section className="inspector-section">
            <h3><ScanLine size={15} /> {format === "portrait" ? "Portrait framing" : "Landscape framing"}</h3>
            <label>Treatment<select value={clip.framing} disabled={clip.locked}
              onChange={event => props.updateClip({ framing: event.target.value as Clip["framing"] })}>
              <option value="crop">Fill frame</option><option value="fit">Fit with background</option>
            </select></label>
            {clip.framing === "crop" && <>
              <CommitSlider label="Horizontal pan" value={pan.x} locked={clip.locked} onCommit={value => props.pan(value, pan.y)} />
              <CommitSlider label="Vertical pan" value={pan.y} locked={clip.locked} onCommit={value => props.pan(pan.x, value)} />
              <button className="btn full" disabled={clip.locked || clip.crop.length >= 32} onClick={() => props.pan(pan.x, pan.y)}><Diamond size={14} /> Add keyframe at {timecode(local, 2)}</button>
              {clip.crop.length > 0 && <div className="keyframes">{clip.crop.map(key => <div className="keyframe-row" key={key.at_us}>
                <button className="text-button" onClick={() => props.seek(clip.in_us + key.at_us)}><Diamond size={11} /> {timecode(key.at_us, 2)}</button>
                <small>{Math.round(key.x * 100)} / {Math.round(key.y * 100)}</small>
                <button className="icon-btn" title="Remove keyframe" aria-label={`Remove keyframe at ${timecode(key.at_us, 2)}`} disabled={clip.locked}
                  onClick={() => props.updateClip({ crop: clip.crop.filter(item => item.at_us !== key.at_us) })}><X size={13} /></button>
              </div>)}</div>}
            </>}
          </section>
          <section className="inspector-section">
            <div className="inspector-actions"><button className="btn compact" onClick={props.split} disabled={clip.locked || local < 100_000 || item.out_us - time < 100_000}><Scissors size={14} /> Split</button>
              <button className="btn compact" disabled={clip.locked} onClick={props.replace}><Replace size={14} /> Alternatives</button>
              <button className="icon-btn danger" title="Remove clip" aria-label="Remove clip" disabled={clip.locked} onClick={props.remove}><Trash2 size={16} /></button></div>
          </section>
        </> : <>
          {source?.moment && <Observation moment={source.moment} />}
          <section className="inspector-section">
            <h3><Bookmark size={15} /> Review marks</h3>
            <div className="inspector-actions"><button className="btn compact" disabled={props.busy} onClick={() => props.mark(props.manual ? "range" : "favorite")}>
              {props.manual ? <><Scissors size={14} /> Mark selected range</> : <><Star size={14} /> Favorite</>}</button>
              <button className="btn compact" disabled={props.busy} onClick={() => props.mark("exclude")}><X size={14} /> Exclude</button></div>
            {marked.map(mark => <div className="keyframe-row" key={mark.id}>
              <button className="text-button" onClick={() => props.seek(mark.start_us)}>{markTitle[mark.kind]}</button>
              <small>{markTime(mark)}</small>
              <button className="icon-btn" title="Remove mark" aria-label={`Remove ${markTitle[mark.kind].toLowerCase()} at ${markTime(mark)}`}
                disabled={props.busy} onClick={() => props.unmark(mark.id)}><X size={13} /></button>
            </div>)}
          </section>
          <section className="inspector-section"><h3>Original media</h3>
            <dl className="metadata"><dt>Rotation</dt><dd>{meta.rotation}°</dd><dt>Source time base</dt><dd>{meta.time_base ?? "—"}</dd>
              <dt>Color</dt><dd>{[meta.primaries, meta.transfer, meta.matrix].filter(Boolean).join(" / ") || "Unspecified"}</dd>
              <dt>Pixel format</dt><dd>{meta.pixel_format || "—"}</dd><dt>Telemetry tracks</dt><dd>{meta.telemetry.map(track => track.handler || track.codec || track.type).join(", ") || "None detected"}</dd>
              <dt>Sidecars</dt><dd>{media.sidecars?.join(", ") || "None linked"}</dd><dt>Storage</dt><dd>{media.referenced ? "Read-only folder" : "Local upload"}</dd>
              <dt>Proxy</dt><dd>{meta.proxy_fps ?? 30} fps · {meta.encoder === "h264_nvenc" ? "NVENC" : "CPU"}</dd></dl>
            <button className="btn full" onClick={props.match}>Rebuild browser proxy</button>
          </section>
        </>}
      </div>}
  </aside>;
}
