import hashlib
import json
import os
import re
import selectors
import subprocess
import tempfile
from fractions import Fraction
from pathlib import Path

from .db import DATA, source
from .edit import US, duration, frame_number

FFMPEG = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-filter_threads", "2", "-filter_complex_threads", "2"]
LOCAL_INPUT = ["-protocol_whitelist", "file,pipe", "-format_whitelist",
               "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mpegts,avi,mp3,flac,wav,aac,ogg,aiff"]
NVENC = os.environ.get("FPV_NVENC", "auto") != "off"
CUDA = Path("/dev/dxg").exists() or Path("/dev/nvidia0").exists()


def seconds(value):
    return f"{value / US:.6f}"


def subprocess_end(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(2)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def ffmpeg(args, control, label, expected=0, start=0, end=1):
    progress = ["-progress", "pipe:1", "-nostats"] if expected else []
    with tempfile.TemporaryFile() as errors:
        with subprocess.Popen([*FFMPEG, *progress, *map(str, args)], stdout=subprocess.PIPE, stderr=errors) as process:
            with selectors.DefaultSelector() as selector:
                selector.register(process.stdout, selectors.EVENT_READ)
                pending = b""
                try:
                    while True:
                        control.check()
                        if not selector.select(.25):
                            continue
                        block = os.read(process.stdout.fileno(), 8192)
                        if not block:
                            break
                        *lines, pending = (pending + block).split(b"\n")
                        for line in lines:
                            if line.startswith(b"out_time_us="):
                                value = line.partition(b"=")[2]
                                if value.lstrip(b"-").isdigit():
                                    progress_value = min(1, max(0, int(value) / expected))
                                    control.update(start + (end - start) * progress_value, label)
                    if process.wait():
                        errors.seek(0)
                        raise RuntimeError(errors.read().decode(errors="replace").strip()[-1800:] or "FFmpeg failed")
                finally:
                    subprocess_end(process)


def probe(path):
    raw = subprocess.run(
        ["ffprobe", "-v", "error", *LOCAL_INPUT, "-show_format", "-show_streams", "-of", "json", str(path)],
        check=True, capture_output=True, timeout=45,
    )
    info = json.loads(raw.stdout)
    container = info["format"]
    streams = info.get("streams", [])
    video = next((stream for stream in streams if stream["codec_type"] == "video" and not stream.get("disposition", {}).get("attached_pic")), None)
    audio = next((stream for stream in streams if stream["codec_type"] == "audio"), None)
    track = video or audio
    if not track:
        raise ValueError("No video or audio stream found")

    def time_us(value):
        try:
            return round(Fraction(str(value)) * US)
        except (ValueError, ZeroDivisionError, TypeError):
            return 0

    length = time_us(track.get("duration")) or time_us(container.get("duration"))
    if not length:
        raise ValueError("Could not determine media duration")
    meta = {
        "duration_us": length, "start_us": time_us(container.get("start_time")),
        "track_start_us": time_us(track.get("start_time")), "audio": audio is not None,
        "audio_index": audio["index"] if audio else None, "video_index": video["index"] if video else None,
        "codec": track.get("codec_name", ""), "container": container.get("format_name", ""),
        "time_base": track.get("time_base"), "duration_ts": track.get("duration_ts"),
        "tags": {key: str(value)[:500] for key, value in container.get("tags", {}).items()},
        "telemetry": [
            {"index": stream["index"], "codec": stream.get("codec_tag_string"), "type": stream["codec_type"],
             "handler": stream.get("tags", {}).get("handler_name", "")}
            for stream in streams if stream["codec_type"] in ("data", "subtitle", "attachment")
        ],
    }
    if video:
        rotation = next((side["rotation"] for side in video.get("side_data_list", []) if "rotation" in side), video.get("tags", {}).get("rotate", 0))
        rotation = round(float(rotation)) % 360
        sar = video.get("sample_aspect_ratio") or "1:1"
        try:
            ratio = float(Fraction(sar.replace(":", "/"))) or 1
        except (ValueError, ZeroDivisionError):
            ratio = 1
        width, height = video["width"], video["height"]
        width_display, height_display = round(width * ratio), height
        if rotation in (90, 270):
            width_display, height_display = height_display, width_display
        meta.update(
            width=width, height=height, display_w=width_display, display_h=height_display,
            rotation=rotation, sar=sar, fps=video.get("avg_frame_rate"), native_fps=video.get("r_frame_rate"),
            pixel_format=video.get("pix_fmt"), primaries=video.get("color_primaries"),
            transfer=video.get("color_transfer"), matrix=video.get("color_space"), color_range=video.get("color_range"),
        )
    return meta


def fingerprint(path, control, size):
    digest = hashlib.sha256()
    processed = 0
    with path.open("rb") as stream:
        while chunk := stream.read(8 * 1024 * 1024):
            digest.update(chunk)
            processed += len(chunk)
            control.update(.03 + .12 * processed / max(1, size), "Indexing original")
    return digest.hexdigest()


def source_filters(meta, treatment, color=True):
    graph = []
    if meta.get("sar") not in (None, "1:1", "0:1", "N/A"):
        graph.extend(("scale=trunc(iw*sar/2)*2:ih", "setsar=1"))
    if color:
        if treatment == "auto" and meta.get("transfer") in ("smpte2084", "arib-std-b67"):
            graph.extend((
                "zscale=transfer=linear:npl=100", "format=gbrpf32le", "zscale=primaries=bt709",
                "tonemap=tonemap=hable:desat=1.5", "zscale=transfer=bt709:matrix=bt709:range=limited",
            ))
        elif treatment == "log":
            graph.append("eq=contrast=1.23:saturation=1.18:gamma=0.96")
    return graph


COLOR_TAGS = ["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv"]
SDR_SCALE = ":out_range=tv:out_color_matrix=bt709"


def encode(control, meta, input_args, output_args, *, quality, expected, start, end, label, bitrate=None):
    attempts = []
    if NVENC and CUDA:
        if meta["codec"] in ("h264", "hevc", "av1"):
            attempts.append((["-hwaccel", "cuda"], "h264_nvenc"))
        attempts.append(([], "h264_nvenc"))
    attempts.append(([], "libx264"))
    for hardware, codec in attempts:
        if codec == "h264_nvenc":
            encoding = ["-preset", "p4", "-tune", "hq", "-rc", "vbr"]
            encoding += ["-b:v", bitrate] if bitrate else ["-cq", str(quality), "-b:v", "0"]
        else:
            encoding = ["-preset", "veryfast", "-threads:v", "4"]
            encoding += ["-b:v", bitrate] if bitrate else ["-crf", str(quality)]
        try:
            ffmpeg(
                [*hardware, *input_args, "-c:v", codec, *encoding, "-pix_fmt", "yuv420p", *COLOR_TAGS, *output_args],
                control, label, expected, start, end,
            )
            return {"encoder": codec, "decoder": "cuda" if hardware else "cpu"}
        except RuntimeError as exc:
            if codec == "libx264":
                raise
            print(f"Hardware transcode fallback: {exc}", flush=True)


def prepare(row, settings, control, work):
    path = source(row)
    stat = path.stat()
    control.update(.01, "Inspecting original")
    meta = probe(path)
    identity = fingerprint(path, control, stat.st_size)
    if row["kind"] == "audio":
        if not meta["audio"]:
            raise ValueError("No audio track found")
        audio = work / "music.m4a"
        ffmpeg([*LOCAL_INPUT, "-i", path, "-map", f'0:{meta["audio_index"]}', "-vn", "-c:a", "aac",
                "-b:a", "160k", "-movflags", "+faststart", audio],
               control, "Preparing music preview", meta["duration_us"], .15, .95)
        folder = DATA / "cache" / row["id"]
        folder.mkdir(exist_ok=True)
        target = folder / f"{identity[:16]}.m4a"
        audio.replace(target)
        return meta | {"original_mtime_ns": stat.st_mtime_ns, "original_size": stat.st_size}, identity, stat.st_size, str(target.relative_to(DATA)), None
    if meta["video_index"] is None:
        raise ValueError("No playable video track found")
    height, fps, mbps = settings["proxy_height"], settings["proxy_fps"], settings["proxy_mbps"]
    # Fit the 720p/1080p box without distorting native or rotated footage.
    proxy = work / "proxy.mp4"
    thumb = work / "thumb.jpg"
    landscape = meta["display_w"] >= meta["display_h"]
    max_width, max_height = (height * 16 // 9, height) if landscape else (height, height * 16 // 9)
    graph = [
        *source_filters(meta, row["treatment"]),
        f"scale=w='min(iw,{max_width})':h='min(ih,{max_height})':force_original_aspect_ratio=decrease:force_divisible_by=2{SDR_SCALE}",
        "setsar=1", f"fps={fps}",
    ]
    hardware = encode(
        control, meta, ["-threads", "4", *LOCAL_INPUT, "-i", path, "-map", f'0:{meta["video_index"]}', "-map", "0:a:0?", "-vf", ",".join(graph)],
        ["-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-map_metadata", "-1", proxy],
        quality=21, bitrate=f"{mbps}M", expected=meta["duration_us"], start=.15, end=.94, label="Encoding browser proxy",
    )
    ffmpeg(["-ss", seconds(min(2 * US, meta["duration_us"] // 3)), "-i", proxy,
            "-frames:v", "1", "-vf", "scale=384:-2", "-threads", "1", thumb], control, "Making thumbnail")
    after = path.stat()
    if (after.st_mtime_ns, after.st_size) != (stat.st_mtime_ns, stat.st_size):
        raise ValueError("Original changed during preparation. Retry after the file is stable.")
    if not thumb.is_file():
        raise ValueError("Could not make a thumbnail from the proxy")
    meta.update(proxy_height=height, proxy_fps=fps, proxy_mbps=mbps, treatment=row["treatment"],
                original_mtime_ns=stat.st_mtime_ns, original_size=stat.st_size, **hardware)
    folder = DATA / "cache" / row["id"]
    folder.mkdir(exist_ok=True)
    tag = f'{identity[:16]}-{height}-{fps}-{mbps}-{row["treatment"]}'
    published_proxy, published_thumb = folder / f"{tag}.mp4", folder / f"{tag}.jpg"
    proxy.replace(published_proxy)
    thumb.replace(published_thumb)
    return meta, identity, stat.st_size, str(published_proxy.relative_to(DATA)), str(published_thumb.relative_to(DATA))


def check_original(row):
    path = source(row)
    stat = path.stat()
    meta = row["meta"]
    if meta.get("original_size", stat.st_size) != stat.st_size or meta.get("original_mtime_ns", stat.st_mtime_ns) != stat.st_mtime_ns:
        raise ValueError(f'Original changed since preparation: {row["name"]}. Rebuild its proxy.')
    return path


def crop_curve(keys, axis):
    points = [(seconds(point["at_us"]), point[axis]) for point in keys]
    if not points:
        return "0.5"
    expression = str(points[-1][1])
    for (begin, first), (end, second) in reversed(list(zip(points, points[1:]))):
        unit = f"(clip((t-{begin})/({end}-{begin}),0,1))"
        smooth = f"({unit}*{unit}*(3-2*{unit}))"
        expression = f"if(lt(t,{end}),{first}+({second}-{first})*{smooth},{expression})"
    return expression


def audio_tempo(speed):
    factors = []
    while speed < .5:
        factors.append(.5)
        speed *= 2
    while speed > 2:
        factors.append(2)
        speed /= 2
    return [f"atempo={value:.8f}" for value in [*factors, speed] if value != 1]


def shot(control, clip, row, size, frames, path, start, end, preview):
    width, height = size
    meta = row["meta"]
    original = check_original(row)
    source_length = clip["out_us"] - clip["in_us"]
    graph = [f'trim=duration={seconds(source_length)}', "setpts=PTS-STARTPTS", *source_filters(meta, row["treatment"])]
    if clip["framing"] == "fit":
        graph += [
            f"scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2{SDR_SCALE}",
            f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=0x141619",
        ]
    else:
        x, y = (crop_curve(clip["crop"], axis) for axis in ("x", "y"))
        # CUDA-decoded 4:2:0 frames need chroma-aligned crop offsets before software scaling.
        graph += [
            f"crop=w='2*floor(min(iw,ih*{width}/{height})/2)':h='2*floor(min(ih,iw*{height}/{width})/2)'"
            f":x='2*floor((iw-ow)*({x})/2)':y='2*floor((ih-oh)*({y})/2)'",
            f"scale={width}:{height}{SDR_SCALE}",
        ]
    graph += ["setsar=1", f'setpts=PTS/{clip["speed"]}', "fps=30", "tpad=stop_mode=clone:stop_duration=0.1",
              f"trim=end_frame={frames}", "setpts=PTS-STARTPTS"]
    span = f"{frames / 30:.9f}"
    input_args = ["-threads", "4", *LOCAL_INPUT, "-ss", seconds(clip["in_us"]), "-i", original]
    if not meta["audio"]:
        input_args += ["-f", "lavfi", "-t", span, "-i", "anullsrc=r=48000:cl=stereo"]
    source_audio = f'0:{meta["audio_index"]}' if meta["audio"] else "1:a:0"
    audio = [f"atrim=duration={seconds(source_length)}", "asetpts=PTS-STARTPTS", *audio_tempo(clip["speed"]),
             "aresample=48000", "aformat=channel_layouts=stereo", f'volume={clip["gain"]}',
             "apad", f"atrim=end_sample={frames * 1600}"]
    input_args += ["-map", f'0:{meta["video_index"]}', "-map", source_audio, "-vf", ",".join(graph), "-af", ",".join(audio)]
    encode(
        control, meta, input_args,
        ["-c:a", "pcm_s16le", "-video_track_timescale", "90000", "-map_metadata", "-1", path],
        quality=24 if preview else 19, expected=frames * US // 30, start=start, end=end,
        label=f'Rendering {row["name"]}',
    )


def render(args, control, work, job):
    landscape = args["format"] == "landscape"
    preset = args["preset"]
    dims = {"preview": (960, 540), "1080p": (1920, 1080), "4k": (3840, 2160)}[preset]
    size = dims if landscape else dims[::-1]
    clips = args["clips"]
    durations = [frame_number(clip["timeline_us"] + duration(clip)) - frame_number(clip["timeline_us"]) for clip in clips]
    total = sum(durations)
    files = []
    rendered = 0
    for index, (clip, frames) in enumerate(zip(clips, durations)):
        control.check()
        output = work / f"shot-{index:03d}.mov"
        shot(control, clip, args["media"][clip["media"]], size, frames, output, .94 * rendered / total,
             .94 * (rendered + frames) / total, preset == "preview")
        files.append(output)
        rendered += frames
    listing = work / "shots.ffconcat"
    listing.write_text("ffconcat version 1.0\n" + "".join(
        f"file {path.name}\nduration {frames / 30:.6f}\n" for path, frames in zip(files, durations)
    ))
    command = ["-f", "concat", "-safe", "1", "-i", listing]
    if args["music"]:
        music = check_original(args["music"])
        offset_us = clips[0]["timeline_us"] % args["music"]["meta"]["duration_us"]
        command += [
            *LOCAL_INPUT, "-stream_loop", "-1", "-ss", seconds(offset_us), "-i", music,
            "-filter_complex",
            f'[1:a]aresample=48000,aformat=channel_layouts=stereo,volume={args["music_level"]}[music];'
            f"[0:a][music]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:latency=1,"
            f"apad=whole_len={total * 1600},atrim=end_sample={total * 1600}[a]",
            "-map", "0:v:0", "-map", "[a]",
        ]
    else:
        command += ["-map", "0:v:0", "-map", "0:a:0", "-af",
                    f"apad=whole_len={total * 1600},atrim=end_sample={total * 1600}"]
    target = work / "output.mp4"
    ffmpeg([
        *command, "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-t", f"{total / 30:.9f}",
        "-video_track_timescale", "90000", "-movflags", "+faststart", target,
    ], control, "Finishing MP4", total * US // 30, .94, .995)
    control.check()
    published = DATA / "outputs" / f"{job}.mp4"
    target.replace(published)
    title = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "-", args["project_name"]).strip(" .") or "FPV View"
    return {
        "path": str(published.relative_to(DATA)), "url": f"/api/outputs/{job}", "name": f'{title} - {args["format"]} v{args["version"]} {preset}.mp4',
        "width": size[0], "height": size[1], "duration_us": round(total * US / 30),
        "format": args["format"], "version": args["version"], "preset": preset,
    }
