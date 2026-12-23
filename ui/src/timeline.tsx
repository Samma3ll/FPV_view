import { Clapperboard, Film, History, Lock, Minus, Music2, Plus, Redo2, Save, Scissors, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { clamp, duration, timecode, US, type Clip, type Media } from "./model";

type Props = {
  clips: Clip[]; selected?: string; media: Media[]; target: number; time: number; music?: Media;
  version: number; dirty: boolean; canUndo: boolean; canRedo: boolean; busy: boolean;
  choose: (clip: Clip) => void; seek: (time: number) => void; add: () => void; canAdd: boolean;
  trim: (id: string, start: number, end: number) => void; move: (from: string, to: string) => void;
  undo: () => void; redo: () => void; history: () => void; save: () => void; split: () => void;
};

export function Timeline(props: Props) {
  const { clips, selected, target, time, media, music } = props;
  const scroll = useRef<HTMLDivElement>(null);
  const [canvas, setCanvas] = useState(1000);
  const [zoom, setZoom] = useState(1);
  const [dragged, setDragged] = useState<string>();
  const [preview, setPreview] = useState<{ id: string; start: number; end: number }>();
  const drag = useRef<{ clip: Clip; edge: "in" | "out"; x: number; max: number } | null>(null);
  const end = clips.length ? clips.at(-1)!.timeline_us + duration(clips.at(-1)!) : 0;
  const span = Math.max(end, target * US);
  const scale = (canvas - 24) / span * zoom;
  const width = Math.max(canvas, span * scale + 24);
  const rawTick = 95 / scale / US;
  const unit = 10 ** Math.floor(Math.log10(rawTick));
  const tick = ([1, 2, 5, 10].find(step => step * unit >= rawTick) ?? 10) * unit * US;
  useEffect(() => {
    if (!scroll.current) return;
    const observer = new ResizeObserver(([entry]) => setCanvas(Math.max(entry.contentRect.width, 120)));
    observer.observe(scroll.current);
    return () => observer.disconnect();
  }, []);

  function trimMove(event: PointerEvent<HTMLButtonElement>, finish = false) {
    if (!drag.current) return;
    const { clip, edge, x, max } = drag.current;
    const shift = Math.round((event.clientX - x) / scale * clip.speed / 1_000) * 1_000;
    const minLength = Math.max(100_000, Math.ceil(clip.speed * US / 30));
    const start = edge === "in" ? clamp(clip.in_us + shift, 0, clip.out_us - minLength) : clip.in_us;
    const end = edge === "out" ? clamp(clip.out_us + shift, clip.in_us + minLength, max) : clip.out_us;
    if (finish) {
      drag.current = null;
      setPreview(undefined);
      if (start !== clip.in_us || end !== clip.out_us) props.trim(clip.id, start, end);
    } else setPreview({ id: clip.id, start, end });
  }
  const selectedClip = clips.find(clip => clip.id === selected);
  return <section className="timeline" aria-label="Timeline">
    <header className="timeline-head">
      <div className="timeline-title"><Clapperboard size={17} /><strong>Timeline</strong><small>{clips.length} {clips.length === 1 ? "clip" : "clips"} <i /> {timecode(end, 0)} / {timecode(target * US, 0)}</small></div>
      <div className="timeline-actions">
        <button className="icon-btn" title="Add selection to timeline" aria-label="Add selection to timeline" disabled={!props.canAdd} onClick={props.add}><Plus size={18} /></button>
        <button className="icon-btn" title="Split at playhead" aria-label="Split at playhead" disabled={!selectedClip || selectedClip.locked} onClick={props.split}><Scissors size={16} /></button>
        <span className="divider" />
        <button className="icon-btn" title="Undo" aria-label="Undo" disabled={!props.canUndo} onClick={props.undo}><Undo2 size={17} /></button>
        <button className="icon-btn" title="Redo" aria-label="Redo" disabled={!props.canRedo} onClick={props.redo}><Redo2 size={17} /></button>
        <button className="icon-btn" title="Version history" aria-label="Version history" disabled={!props.version} onClick={props.history}><History size={17} /></button>
      </div>
      <div className="timeline-right">
        <div className="zoom"><Minus size={13} /><input type="range" min={1} max={5} step={.25} value={zoom} aria-label="Timeline zoom" onChange={event => setZoom(Number(event.target.value))} /><Plus size={13} /></div>
        <button className="btn compact" disabled={!props.dirty || props.busy} onClick={props.save}><Save size={14} />{props.dirty ? "Save edit" : props.version ? `Version ${props.version}` : "Save edit"}</button>
      </div>
    </header>
    <div className="timeline-body">
      <div className="track-labels"><div className="ruler-label">TIME</div><div><Film size={15} /> V1</div><div><Music2 size={15} /> A1</div></div>
      <div className="timeline-scroll" ref={scroll}>
        <div className="track-canvas" style={{ width }} onDoubleClick={event => {
          if (event.target !== event.currentTarget) return;
          props.seek(clamp((event.clientX - event.currentTarget.getBoundingClientRect().left - 12) / scale, 0, end));
        }}>
          <div className="ruler" title="Click to seek" onPointerDown={event => {
            if (!clips.length) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            props.seek(clamp((event.clientX - event.currentTarget.getBoundingClientRect().left - 12) / scale, 0, end));
          }} onPointerMove={event => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) props.seek(clamp((event.clientX - event.currentTarget.getBoundingClientRect().left - 12) / scale, 0, end));
          }}>
            {Array.from({ length: Math.floor(span / tick) + 1 }, (_, index) =>
              <span className="ruler-tick" key={index} style={{ left: 12 + index * tick * scale }}>{timecode(index * tick, tick < US ? 1 : 0)}</span>
            )}
          </div>
          <div className="video-track">
            {!clips.length && <span className="timeline-hint">Add a source range or generate a suggested edit.</span>}
            {clips.map((clip, index) => {
              const source = media.find(item => item.id === clip.media);
              const draft = preview?.id === clip.id ? preview : undefined;
              const delta = draft ? (draft.start - clip.in_us) / clip.speed : 0;
              const span = draft ? (draft.end - draft.start) / clip.speed : duration(clip);
              return <div key={clip.id} className={`timeline-clip ${selected === clip.id ? "selected" : ""} ${dragged === clip.id ? "dragged" : ""}`}
                style={{ left: 12 + (clip.timeline_us + delta) * scale, width: Math.max(4, span * scale - 2) }}
                draggable={!clip.locked && !drag.current} onDragStart={event => { event.dataTransfer.setData("text/plain", clip.id); setDragged(clip.id); }}
                onDragEnd={() => setDragged(undefined)} onDragOver={event => { if (dragged) event.preventDefault(); }}
                onDrop={event => {
                  if (!dragged) return;
                  event.preventDefault();
                  props.move(dragged, clip.id);
                  setDragged(undefined);
                }}>
                {source?.thumb && <img src={source.thumb} alt="" draggable={false} />}
                <button className="clip-select" aria-label={`Select clip ${index + 1}, ${source?.name ?? "source"}`}
                  title={`${source?.name ?? "Source"} · ${timecode(clip.in_us)}–${timecode(clip.out_us)} · Alt + arrows to reorder`}
                  onClick={() => props.choose(clip)} onKeyDown={event => {
                    if (!event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
                    const neighbor = clips[index + (event.key === "ArrowLeft" ? -1 : 1)];
                    if (neighbor) { event.preventDefault(); props.move(clip.id, neighbor.id); }
                  }}><span>{clip.locked && <Lock size={11} />}{source?.name ?? "Clip"}</span><small>{timecode(span)}</small></button>
                {!clip.locked && (["in", "out"] as const).map(edge => <button key={edge} className={`trim-handle ${edge}`} aria-label={`Trim ${edge} of clip ${index + 1}`}
                  title={`Drag to trim ${edge}`} draggable={false} onPointerDown={event => {
                    event.stopPropagation();
                    event.currentTarget.setPointerCapture(event.pointerId);
                    drag.current = { clip, edge, x: event.clientX, max: source?.meta?.duration_us ?? clip.out_us };
                  }} onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) trimMove(event); }}
                  onPointerUp={event => trimMove(event, true)} onPointerCancel={() => { drag.current = null; setPreview(undefined); }} />)}
              </div>;
            })}
          </div>
          <div className="audio-track">{music && end > 0 && <div className="music-clip" style={{ width: Math.max(4, end * scale - 2) }}><Music2 size={13} /> {music.name}</div>}</div>
          <div className="playhead" style={{ left: 12 + time * scale }} />
        </div>
      </div>
    </div>
  </section>;
}
