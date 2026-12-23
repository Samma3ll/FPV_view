export const US = 1_000_000;
export const formats = ["landscape", "portrait"] as const;
export type Format = typeof formats[number];
export type Settings = {
  name: string; style: "cinematic" | "freestyle" | "mixed"; landscape: number; portrait: number;
  workflow: "auto" | "manual";
  formats: Format[]; analysis: "standard" | "lightweight"; flight_bookends: boolean; proxy_height: 720 | 1080;
  proxy_fps: 24 | 30 | 60; proxy_mbps: number; music: string | null; music_level: number; drone_id?: string | null;
};
export const defaults: Settings = {
  name: "", workflow: "auto", style: "mixed", landscape: 90, portrait: 30, formats: [...formats], analysis: "standard", flight_bookends: false,
  proxy_height: 720, proxy_fps: 30, proxy_mbps: 5, music: null, music_level: .45, drone_id: null,
};
export type Meta = {
  duration_us: number; display_w: number; display_h: number; width: number; height: number;
  fps: string; time_base: string; codec: string; rotation: number; audio: boolean; transfer?: string;
  primaries?: string; matrix?: string; color_range?: string; pixel_format?: string; treatment?: string;
  proxy_fps?: number; proxy_height?: number; proxy_mbps?: number; encoder?: string; decoder?: string;
  telemetry: { index: number; handler: string; type: string; codec?: string }[]; tags: Record<string, string>;
};
export type Media = {
  id: string; name: string; size: number; kind: "video" | "audio" | "sidecar";
  referenced: number; meta: Meta | null; proxy: string | null; thumb: string | null; flight: string;
  part: number; treatment: "auto" | "sdr" | "log"; stabilization: "none" | "already_stabilized"; sidecars?: string[];
};
export type Keyframe = { at_us: number; x: number; y: number };
export type Clip = {
  id: string; media: string; in_us: number; out_us: number; speed: number; gain: number;
  framing: "crop" | "fit"; crop: Keyframe[]; locked: boolean; reason: string; candidate: string | null;
  timeline_us: number; transition: "cut";
};
export type Version = { version: number; format: Format; clips: Clip[]; label: string; created: number;
  bookends?: { takeoff: boolean; ending: "landing" | "crash" | null } };
export type Scores = Record<"technical" | "action" | "scenic" | "portrait" | "redundancy", number>;
export type FlightEvent = "takeoff" | "landing" | "crash";
export type Moment = {
  id: string; in_us: number; out_us: number; tags: string[]; reason: string; focus: number; thumb?: string;
  motion_source?: "dji_orientation" | "video";
  scores: Scores; confidence: "low" | "moderate" | "high"; event?: FlightEvent; event_us?: number;
  vision?: { description: string; review_cue: string };
  review_key?: string; review_state?: "corrected" | "rejected";
};
export type Alternative = Moment & { media: string; name: string };
export type FindingCorrection = { rejected: true } | {
  label?: string; description: string; in_us: number; out_us: number; event?: FlightEvent; event_us?: number;
};
export type Analysis = { mode: "lightweight" | "standard"; model: string | null; moments: Moment[]; warning: string | null;
  motion_source?: "dji_orientation" | "mixed" | "video" };
export type FlightEvents = { events: Moment[]; warning: string | null };
export type MarkPriority = "normal" | "high";
export type Mark = {
  id: string; media: string; kind: "favorite" | "exclude" | "point" | "range";
  start_us: number; end_us: number; priority: MarkPriority;
};
export type Output = {
  url: string; name: string; width: number; height: number; duration_us: number; format: Format; version: number;
  preset: "1080p" | "4k" | "preview";
};
export type Job = {
  id: string; media: string | null; kind: "prepare" | "analyze" | "flight_events" | "render";
  state: "queued" | "running" | "cancelling" | "done" | "failed" | "cancelled";
  progress: number; message: string; error: string | null; result: Output | null;
};
export type Upload = { id: string; name: string; offset: number; size: number; kind: string; state?: string };
export type ProjectEditSummary = { version: number; clip_count: number; duration_us: number };
export type ProjectCard = {
  id: string;
  settings: Settings;
  created: number;
  updated?: number;
  video_count?: number;
  audio_count?: number;
  media_size?: number;
  clip_count?: number;
  edits?: Partial<Record<Format, ProjectEditSummary>>;
  output_count?: number;
  active_jobs?: number;
  thumb?: string | null;
};
export type Project = {
  id: string; settings: Settings; media: Media[]; uploads: Upload[]; jobs: Job[]; marks: Mark[];
  analyses: Record<string, Analysis>; flight_events: Record<string, FlightEvents>; edits: Record<Format, Version>;
};
export type ImportEntry = { name: string; path: string; kind: "folder" | Media["kind"]; size: number };
export type SourceSelection = { media: string; in_us: number; out_us: number; at_us?: number; moment?: Moment };

export async function api<T>(url: string, method = "GET", data?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    ...(data === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const detail = body.detail;
    throw new Error(typeof detail === "string" ? detail : detail?.map((error: { msg: string }) => error.msg).join(". ") || response.statusText);
  }
  return response.json();
}

export const activeJob = (job: Job) => ["queued", "running", "cancelling"].includes(job.state);
export const duration = (clip: Clip) => Math.round((clip.out_us - clip.in_us) / clip.speed);
export const formatName = (format: Format) => format === "landscape" ? "Landscape" : "Portrait";
export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export function timecode(micros: number, decimals = 1) {
  const ticks = Math.floor(Math.max(0, micros) / US * 10 ** decimals + 1e-8);
  const whole = Math.floor(ticks / 10 ** decimals);
  const minutes = Math.floor(whole / 60);
  const seconds = String(whole % 60).padStart(2, "0");
  return `${String(minutes).padStart(2, "0")}:${seconds}${decimals ? `.${String(ticks % 10 ** decimals).padStart(decimals, "0")}` : ""}`;
}
export const markTitle = { point: "Point", range: "Range", favorite: "Favorite", exclude: "Excluded" };
export function markTime(mark: Mark) {
  const start = timecode(mark.start_us, 2);
  return mark.kind === "point" ? start : `${start}–${timecode(mark.end_us, 2)}`;
}
export function markSelection(mark: Mark, sourceDuration: number): SourceSelection {
  if (mark.kind !== "point") return { media: mark.media, in_us: mark.start_us, out_us: Math.min(mark.end_us, sourceDuration) };
  const length = Math.min(4 * US, sourceDuration);
  const start = clamp(mark.start_us - Math.floor(length / 2), 0, sourceDuration - length);
  return { media: mark.media, in_us: start, out_us: start + length, at_us: mark.start_us };
}
export function bytes(size: number) {
  if (size >= 1e9) return `${(size / 1e9).toFixed(2)} GB`;
  if (size >= 1e6) return `${(size / 1e6).toFixed(1)} MB`;
  return `${Math.ceil(size / 1000)} KB`;
}
export function fps(ratio: string) {
  const [a, b = 1] = ratio.split("/").map(Number);
  return a && b ? (a / b).toFixed(2).replace(/\.00$/, "") : "—";
}
export function layout(clips: Clip[]) {
  let position = 0;
  return clips.map(clip => {
    const next = { ...clip, timeline_us: position };
    position += duration(clip);
    return next;
  });
}
export function panAt(points: Keyframe[], at: number) {
  const last = points.at(-1);
  if (!last) return { x: .5, y: .5 };
  const right = points.findIndex(key => key.at_us > at);
  if (right === -1) return last;
  if (right === 0) return points[0];
  const [a, b] = [points[right - 1], points[right]];
  const t = (at - a.at_us) / (b.at_us - a.at_us);
  const blend = t * t * (3 - 2 * t);
  return { x: a.x + (b.x - a.x) * blend, y: a.y + (b.y - a.y) * blend };
}
export function reframeTrim(clip: Clip, start: number, end: number) {
  const ratio = clip.out_us - clip.in_us;
  const from = start - clip.in_us, until = end - clip.in_us;
  const inside = clip.crop.filter(key => key.at_us > from && key.at_us < until)
    .map(key => ({ ...key, at_us: key.at_us - from }));
  const crop = clip.crop.length ? [
    { ...panAt(clip.crop, clamp(from, 0, ratio)), at_us: 0 }, ...inside,
    { ...panAt(clip.crop, clamp(until, 0, ratio)), at_us: end - start },
  ].slice(0, 32) : [];
  return { ...clip, in_us: start, out_us: end, crop };
}
export function newClipId() {
  // Browsers expose getRandomValues over HTTP on LAN addresses.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, "0")).join("");
}
export function makeManual(source: SourceSelection): Clip {
  return {
    id: newClipId(), media: source.media, in_us: source.in_us, out_us: source.out_us,
    speed: 1, gain: 1, framing: "crop", crop: [], locked: false, timeline_us: 0, transition: "cut",
    candidate: source.moment?.id || null, reason: source.moment?.reason ?? "Manual selection",
  };
}
export function orderMoments<T extends Moment>(moments: T[], style: Settings["style"], format: Format) {
  const action = style === "freestyle" ? .53 : style === "cinematic" ? .18 : .35;
  const rank = ({ scores: s }: Moment) => action * s.action + (.65 - action) * s.scenic +
    .19 * s.technical - .12 * s.redundancy + (format === "portrait" ? .26 : .05) * s.portrait;
  return [...moments].sort((a, b) => rank(b) - rank(a));
}
