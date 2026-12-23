import { Aperture, BookmarkPlus, Clapperboard, Film, Focus, Maximize, Pause, Play, Scissors, SkipBack, SkipForward, Volume2, VolumeX, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { clamp, panAt, timecode, US, type Clip, type Format, type Media } from "./model";

export type Seek = { at: number; nonce: number; continuous?: boolean };
type Upcoming = { clip: Clip; media: Media };
type Preview = { key: string; clip?: Clip; media: Media; seekTo: number; seekNonce?: number };

function seekVideo(video: HTMLVideoElement, at: number) {
  if (video.readyState >= HTMLMediaElement.HAVE_METADATA && Math.abs(video.currentTime - at / US) > .001) {
    video.currentTime = at / US;
  }
}

function framing(media: Media | undefined, clip: Clip | undefined, ratio: number, at: number) {
  const crop = clip?.framing === "crop";
  const sourceWidth = media?.meta?.display_w || 1920;
  const sourceHeight = media?.meta?.display_h || 1080;
  const cropWidth = crop ? Math.max(2, 2 * Math.floor(Math.min(sourceWidth, sourceHeight * ratio) / 2)) : sourceWidth;
  const cropHeight = crop ? Math.max(2, 2 * Math.floor(Math.min(sourceHeight, sourceWidth / ratio) / 2)) : sourceHeight;
  const wide = sourceWidth / cropWidth, tall = sourceHeight / cropHeight;
  const pan = panAt(clip?.crop ?? [], at - (clip?.in_us ?? 0));
  return {
    crop, pan, wide, tall,
    left: -200 * Math.floor((sourceWidth - cropWidth) * pan.x / 2) / cropWidth,
    top: -200 * Math.floor((sourceHeight - cropHeight) * pan.y / 2) / cropHeight,
  };
}

function PreviewShot({ shot, active, geometry, muted, register, onWaiting, onPlaying, onError }: {
  shot: Preview; active: boolean; geometry: ReturnType<typeof framing>; muted: boolean;
  register: (key: string, node: HTMLVideoElement | null) => void;
  onWaiting: () => void; onPlaying: () => void; onError: () => void;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const attach = useCallback((node: HTMLVideoElement | null) => {
    ref.current = node;
    register(shot.key, node);
  }, [register, shot.key]);
  const speed = shot.clip?.speed ?? 1;
  const gain = Math.min(1, shot.clip?.gain ?? 1);
  useLayoutEffect(() => {
    const video = ref.current;
    if (video) seekVideo(video, shot.seekTo);
  }, [shot.seekTo, shot.seekNonce]);
  useLayoutEffect(() => {
    if (!ref.current) return;
    ref.current.playbackRate = speed;
    ref.current.volume = gain;
  }, [speed, gain]);
  return <video
    ref={attach} src={shot.media.proxy ?? undefined} playsInline preload="auto" muted={muted || gain === 0}
    aria-label={active ? "Footage preview" : undefined} aria-hidden={!active}
    style={{
      width: `${100 * geometry.wide}%`, height: `${100 * geometry.tall}%`,
      left: `${geometry.left}%`, top: `${geometry.top}%`,
      objectFit: geometry.crop ? "fill" : "contain", opacity: active ? 1 : 0,
    }}
    onLoadedMetadata={event => {
      seekVideo(event.currentTarget, shot.seekTo);
      event.currentTarget.playbackRate = speed;
    }}
    onPlaying={active ? onPlaying : undefined}
    onWaiting={active ? onWaiting : undefined}
    onError={active ? onError : undefined}
  />;
}

export function Player({ media, clip, mode, format, start, end, time, seek, setTime, empty, playing, setPlaying, advance,
  previous, next, safe, setSafe, sequenceTime, sequenceEnd, onPan, music, musicLevel, upcoming, sourceTools }: {
  media?: Media; clip?: Clip; mode: "source" | "edit"; format: Format; start: number; end: number; time: number;
  seek: Seek; setTime: (value: number) => void; empty: () => void; playing: boolean; setPlaying: (value: boolean) => void;
  advance: () => boolean; previous: () => void; next: () => void; safe: boolean; setSafe: (value: boolean) => void;
  sequenceTime: number; sequenceEnd: number; onPan: (x: number, y: number) => void; music?: Media; musicLevel: number;
  upcoming?: Upcoming; sourceTools?: ReactNode;
}) {
  const videos = useRef(new Map<string, HTMLVideoElement>());
  const sound = useRef<HTMLAudioElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const playbackStarted = useRef(false);
  const [size, setSize] = useState({ width: 640, height: 360 });
  const [muted, setMuted] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [failedKey, setFailedKey] = useState<string>();
  const sourceKey = media?.proxy ? `${clip?.id ?? media.id}:${media.proxy}` : undefined;
  const activeShot: Preview | undefined = sourceKey && media ? {
    key: sourceKey, clip, media, seekTo: clamp(seek.at, start, Math.max(start, end - 500)),
    seekNonce: seek.continuous ? undefined : seek.nonce,
  } : undefined;
  const nextShot: Preview | undefined = upcoming ? {
    key: `${upcoming.clip.id}:${upcoming.media.proxy}`, clip: upcoming.clip,
    media: upcoming.media, seekTo: upcoming.clip.in_us,
  } : undefined;
  const current = useRef({ sourceKey, nextShot, end, start, setPlaying, setTime, advance });
  current.current = { sourceKey, nextShot, end, start, setPlaying, setTime, advance };
  const register = useCallback((key: string, node: HTMLVideoElement | null) => {
    if (node) videos.current.set(key, node);
    else videos.current.delete(key);
  }, []);
  const musicTime = useRef(sequenceTime);
  musicTime.current = sequenceTime;
  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  function startPlayback(video: HTMLVideoElement, key: string) {
    void video.play().catch((error: DOMException) => {
      if (error.name !== "AbortError" && current.current.sourceKey === key) {
        setFailedKey(key);
        current.current.setPlaying(false);
      }
    });
  }

  useEffect(() => {
    const video = sourceKey ? videos.current.get(sourceKey) : undefined;
    if (!video || !sourceKey) return;
    if (!playing) {
      video.pause();
      playbackStarted.current = false;
      setBuffering(false);
      return;
    }
    if (video.paused) {
      const { start, end, setTime } = current.current;
      if (video.ended || video.currentTime * US >= end - 3_000) {
        seekVideo(video, start);
        setTime(start);
      }
      playbackStarted.current = false;
      setBuffering(true);
      startPlayback(video, sourceKey);
    }
    let frame = 0;
    let lastTime = -1;
    function tick() {
      if (!video) return;
      const logic = current.current;
      if (logic.sourceKey !== sourceKey) return;
      const micros = Math.round(video.currentTime * US);
      if (micros >= logic.end - 3_000 || video.ended) {
        const upcoming = logic.nextShot;
        const standby = upcoming ? videos.current.get(upcoming.key) : undefined;
        if (upcoming && !standby?.error) {
          if (standby && !standby.seeking && standby.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
            && Math.abs(standby.currentTime - upcoming.seekTo / US) < .02) {
            video.pause();
            // The keyed standby stays mounted when it becomes the visible shot.
            startPlayback(standby, upcoming.key);
            playbackStarted.current = true;
            setBuffering(false);
            logic.advance();
            return;
          }
          video.pause();
          playbackStarted.current = false;
          setBuffering(true);
          if (lastTime !== logic.end) {
            lastTime = logic.end;
            logic.setTime(logic.end);
          }
          frame = requestAnimationFrame(tick);
          return;
        }
        video.pause();
        logic.setTime(logic.end);
        logic.setPlaying(false);
        return;
      }
      if (!video.seeking && micros !== lastTime) { lastTime = micros; logic.setTime(micros); }
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, sourceKey]);

  function alignMusic() {
    const audio = sound.current;
    if (!audio || !Number.isFinite(audio.duration) || !audio.duration) return;
    const at = (musicTime.current / US) % audio.duration;
    if (Math.abs(audio.currentTime - at) > .12) audio.currentTime = at;
  }
  useEffect(() => {
    const audio = sound.current;
    if (!audio) return;
    audio.volume = musicLevel;
  }, [music?.proxy, musicLevel]);
  useEffect(() => {
    if (!seek.continuous) alignMusic();
  }, [seek]);
  useEffect(() => {
    const audio = sound.current;
    if (!audio) return;
    if (playing && playbackStarted.current && !buffering && mode === "edit" && !muted) {
      if (audio.paused) {
        alignMusic();
        void audio.play().catch(() => {});
      }
    } else audio.pause();
  }, [playing, buffering, mode, music?.proxy, muted]);

  const ratio = mode === "edit" ? (format === "landscape" ? 16 / 9 : 9 / 16) : media?.meta ? media.meta.display_w / media.meta.display_h : 16 / 9;
  const width = Math.min(size.width, size.height * ratio);
  const height = width / ratio;
  const geometry = framing(media, clip, ratio, time);
  const { crop, wide, tall, pan } = geometry;
  const shots = activeShot ? [activeShot, ...(nextShot ? [nextShot] : [])] : [];
  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stage.current?.requestFullscreen().catch(() => {});
  };
  const movePan = (event: React.MouseEvent<HTMLDivElement>) => {
    const pos = event.currentTarget.getBoundingClientRect();
    onPan(wide > 1 ? clamp((event.clientX - pos.left) / pos.width, 0, 1) : pan.x,
      tall > 1 ? clamp((event.clientY - pos.top) / pos.height, 0, 1) : pan.y);
  };
  return <section className="viewer" aria-label="Video viewer">
    {music?.proxy && <audio ref={sound} src={music.proxy} preload="auto" loop onLoadedMetadata={alignMusic} />}
    <div className="panel-title viewer-title"><span>{mode === "source" ? <Film size={16} /> : <Clapperboard size={16} />}{mode === "source" ? "Source viewer" : "Edit preview"}</span>
      {media?.proxy && <small className="viewer-file" title={media.name}>{media.name} <i /> {media.meta?.proxy_height ?? 720}p proxy</small>}
    </div>
    <div className="viewer-body">
      <div className="stage" ref={stage}>
        {media?.proxy ? <div className={`video-frame ${crop && !clip?.locked && !playing ? "can-pan" : ""}`} style={{ width, height }}
          onDoubleClick={event => { if (crop && !clip?.locked && !playing) movePan(event); }}>
          {shots.map(shot => <PreviewShot key={shot.key} shot={shot} active={shot.key === sourceKey}
            geometry={shot.key === sourceKey ? geometry : framing(shot.media, shot.clip, ratio, shot.seekTo)}
            muted={muted} register={register} onWaiting={() => {
              if (playing) { playbackStarted.current = false; setBuffering(true); }
            }}
            onPlaying={() => { playbackStarted.current = true; setBuffering(false); setFailedKey(undefined); }}
            onError={() => { setFailedKey(shot.key); setPlaying(false); }} />)}
          {safe && mode === "edit" && format === "portrait" && <div className="safe-area" aria-label="Portrait safe area" />}
          {failedKey && failedKey === sourceKey ? <span className="preview-status" role="status">Preview unavailable</span> :
            playing && buffering && <span className="preview-status" role="status">Buffering preview…</span>}
        </div> : <div className="monitor-empty" style={{ width, height }}>
          <div className="frame-corners" />
          <div className="empty-view"><div className="aperture"><Aperture size={32} strokeWidth={1.4} /></div>
            <h1>Ready for footage</h1><p>Import a recording to start your edit.</p>
            <button className="btn primary" onClick={empty}><FolderGlyph /> Import media</button>
          </div>
        </div>}
      </div>
    </div>
    <div className="transport">
      <div className="transport-time"><span>{timecode(mode === "edit" ? sequenceTime : time, 2)}</span><small>/ {timecode(mode === "edit" ? sequenceEnd : end, 2)}</small></div>
      <div className="transport-buttons">
        <button className="icon-btn" title="Previous shot or start" aria-label="Previous shot or start" disabled={!media?.proxy} onClick={previous}><SkipBack size={17} /></button>
        <button className="play-btn" title={playing ? "Pause" : "Play"} aria-label={playing ? "Pause" : "Play"} disabled={!media?.proxy}
          onClick={() => setPlaying(!playing)}>{playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}</button>
        <button className="icon-btn" title="Next shot or end" aria-label="Next shot or end" disabled={!media?.proxy} onClick={next}><SkipForward size={17} /></button>
      </div>
      <div className="transport-tools">
        {format === "portrait" && mode === "edit" && <button className={`icon-btn ${safe ? "on" : ""}`} title="Toggle portrait safe area" aria-label="Toggle portrait safe area" aria-pressed={safe} onClick={() => setSafe(!safe)}><Focus size={17} /></button>}
        <button className="icon-btn" title={muted ? "Unmute" : "Mute"} aria-label={muted ? "Unmute" : "Mute"} disabled={!media?.proxy} onClick={() => setMuted(!muted)}>{muted ? <VolumeX size={17} /> : <Volume2 size={17} />}</button>
        <button className="icon-btn" title="Fullscreen" aria-label="Fullscreen" disabled={!media?.proxy} onClick={fullscreen}><Maximize size={16} /></button>
      </div>
    </div>
    {sourceTools}
  </section>;
}

export function MarkControls({ time, total, busy, onSeek, submit, review }: {
  time: number; total: number; busy: boolean; onSeek: (time: number) => void; review: () => void;
  submit: (kind: "point" | "range", start: number, end: number) => Promise<boolean>;
}) {
  const [rangeStart, setRangeStart] = useState<number>();
  const at = clamp(time, 0, total);
  async function finishRange() {
    if (rangeStart === undefined) return;
    if (await submit("range", Math.min(at, rangeStart), Math.max(at, rangeStart))) setRangeStart(undefined);
  }
  return <div className="mark-controls" role="group" aria-label="Mark source footage">
    <input type="range" min={0} max={total} step={1000} value={at} aria-label="Scrub source"
      aria-valuetext={timecode(at, 2)} onChange={event => onSeek(Number(event.target.value))} />
    <div className="mark-actions">
      <button className="btn compact" disabled={busy || total < 100_000} onClick={() => {
        const point = Math.min(at, total - 1);
        void submit("point", point, point);
      }}><BookmarkPlus size={15} /> Mark point</button>
      {rangeStart === undefined ? <button className="btn compact" disabled={busy || total < 100_000}
        onClick={() => setRangeStart(at)}><Scissors size={15} /> Start range</button> :
        <>
          <button className="btn compact" disabled={busy || Math.abs(at - rangeStart) < 100_000}
            onClick={() => void finishRange()}><Scissors size={15} /> End range</button>
          <button className="icon-btn" aria-label="Cancel range" title="Cancel range" disabled={busy}
            onClick={() => setRangeStart(undefined)}><X size={15} /></button>
        </>}
      <button className="btn compact" onClick={review}>Review marks</button>
    </div>
    {rangeStart !== undefined && <small role="status">Range start · {timecode(rangeStart, 2)}</small>}
  </div>;
}

function FolderGlyph() { return <Film size={15} />; }
