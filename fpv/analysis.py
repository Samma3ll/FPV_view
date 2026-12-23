import asyncio
import base64
import json
import os
import statistics
import subprocess

import cv2
import httpx
import numpy as np

from .db import DATA, db, pack
from .edit import US
from .media import FFMPEG, LOCAL_INPUT, check_original, ffmpeg, seconds, source_filters, subprocess_end
from .telemetry import dji_rotation

cv2.setNumThreads(2)
MEASUREMENT_VERSION = "motion-v4"
VISION_VERSION = "vision-v3"
VISION_URL = os.environ.get("FPV_VISION_URL", "http://vision:11434")
VISION_MODEL = os.environ.get("FPV_VISION_MODEL", "qwen3-vl:4b-instruct")
VISION_LIMIT = max(1, min(30, int(os.environ.get("FPV_VISION_WINDOWS", "8"))))
SAMPLE_FPS = 24
MOTION_WIDTH = 224
MOTION_HEIGHT = 128


def bounded(value):
    return round(max(0., min(1., float(value))), 3)


def motion(prev, gray):
    features = cv2.goodFeaturesToTrack(prev, 100, .018, 6)
    if features is None or len(features) < 6:
        return 0., 0., 0., 0.
    moved, status, _ = cv2.calcOpticalFlowPyrLK(
        prev, gray, features, None, winSize=(15, 15), maxLevel=2,
    )
    if moved is None:
        return 0., 0., 0., 0.
    valid = status.ravel().astype(bool)
    before, after = features[valid, 0], moved[valid, 0]
    if len(before) < 6:
        return 0., 0., 0., 0.
    vectors = after - before
    change = np.median(np.linalg.norm(vectors, axis=1))
    center = np.median(vectors, axis=0)
    affine, _ = cv2.estimateAffinePartial2D(before, after, method=cv2.RANSAC, ransacReprojThreshold=2)
    turn, zoom = 0., 0.
    if affine is not None:
        turn = abs(np.degrees(np.arctan2(affine[1, 0], affine[0, 0])))
        zoom = (np.hypot(affine[0, 0], affine[1, 0]) - 1) * 100
    spread = np.median(np.linalg.norm(vectors - center, axis=1))
    return float(change), float(turn), float(zoom), float(spread)


def visual_features(frame, gray):
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    histogram = cv2.calcHist([hsv], [0, 1], None, [10, 4], [0, 180, 0, 256]).ravel()
    histogram /= max(1, histogram.sum())
    luma = gray.mean() / 255
    shadow = np.mean(gray < 22)
    highlight = np.mean(gray > 242)
    blur = cv2.Laplacian(gray, cv2.CV_32F).var()
    edges = np.abs(cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)).mean(axis=0)
    # Focus is the normalized pan position of a broad, detail-rich region.
    band = max(1, frame.shape[1] // 3)
    energy = np.convolve(edges, np.ones(band) / band, "valid")
    focus = .5 if energy.max() < 12 else .2 + .6 * float(energy.argmax() / max(1, len(energy) - 1))
    center = gray[gray.shape[0] // 3:2 * gray.shape[0] // 3, gray.shape[1] // 3:2 * gray.shape[1] // 3]
    obstruction = float(center.std() < 9 and gray.std() > 19)
    return float(luma), float(shadow), float(highlight), float(blur), histogram, focus, obstruction


def summarize(samples, first, last, total, index, rotation):
    flows = np.array([sample["flow"] for sample in samples])
    visual = [sample["visual"] for sample in samples if sample["visual"]]
    if not visual:
        return None
    motion_source = "video"
    if rotation is not None:
        valid = np.isfinite(rotation)
        if np.count_nonzero(valid) >= .8 * len(samples):
            flows[np.flatnonzero(valid), 1] = rotation[valid]
            motion_source = "dji_orientation"
    luma, shadow, highlight, blur, histograms, focus, obstruction = zip(*visual)
    signature = np.mean(histograms, axis=0)
    change = [np.abs(left - right).sum() for left, right in zip(histograms, histograms[1:])]
    movement, turn, zoom, spread = np.percentile(np.abs(flows), 80, axis=0)
    action = bounded((movement + turn * .65 + zoom * .37 + spread * .32) / 8.5)
    exposure = bounded(1 - 1.15 * statistics.mean(shadow) - statistics.mean(highlight))
    clarity = bounded(np.median(blur) / (75 if action < .35 else 28))
    technical = bounded(.72 * exposure + .19 * clarity + .09 * (1 - statistics.mean(obstruction)))
    transition = bounded(max(change, default=0) / .95)
    color = bounded(1 - float(signature.max()))
    scenic = bounded(.5 * color + .22 * technical + .18 * transition + .10 * (1 - action))
    portrait = bounded(.72 - min(.28, float(np.std(focus))) + .15 * technical - .13 * action)
    stationary = movement < .4 and (motion_source == "video" or turn < .5)
    tags = []
    if stationary:
        tags.append("Low motion")
    if first < 2 * US and flows[-1, 0] > max(1.0, flows[0, 0] * 2):
        tags.append("Possible takeoff")
    if last >= total - US and np.median(flows[-max(1, len(flows) // 5):, 0]) < movement * .4:
        tags.append("Possible landing")
    if turn >= 1.25:
        tags.append("Possible roll or turn")
    if action > .64:
        tags.append("High action")
    if transition > .65:
        tags.append("Scene transition or reveal")
    if scenic > .62 and action < .66:
        tags.append("Scenic flow")
    if statistics.mean(shadow) > .27:
        tags.append("Underexposed areas")
    if statistics.mean(highlight) > .27:
        tags.append("Clipped highlights")
    if statistics.mean(obstruction) > .33:
        tags.append("Possible obstruction")
    if clarity < .34:
        tags.append("Soft frames")
    if not tags:
        tags.append("Continuous flight")
    return {
        "id": str(index), "in_us": first, "out_us": last, "focus": round(float(np.median(focus)), 3),
        "tags": tags, "reason": f"{tags[0]}; action {round(action * 100)}, scenic {round(scenic * 100)}.",
        "confidence": "moderate" if len(visual) >= 5 and (action > .45 or transition > .55 or stationary) else "low",
        "motion_source": motion_source,
        "scores": {"technical": technical, "action": action, "scenic": scenic, "portrait": portrait, "redundancy": 0.},
        "signature": [round(float(value), 4) for value in signature],
    }


def measurements(row, control):
    original = check_original(row)
    meta = row["meta"]
    total = meta["duration_us"]
    rotation = dji_rotation(original, meta, SAMPLE_FPS, control)
    measurement_label = "Measuring DJI rotation and video" if rotation is not None else "Measuring motion and image quality"
    span = min(9, max(4, round(total / US / 240)))
    stride = span * SAMPLE_FPS
    window = stride + SAMPLE_FPS * 2
    shape = (MOTION_HEIGHT, MOTION_WIDTH, 3)
    length = MOTION_HEIGHT * MOTION_WIDTH * 3
    graph = [
        *source_filters(meta, row["treatment"]), f"fps={SAMPLE_FPS}",
        f"scale={MOTION_WIDTH}:{MOTION_HEIGHT}:flags=fast_bilinear", "setsar=1",
    ]
    command = [*FFMPEG, "-threads", "4", *LOCAL_INPUT, "-i", str(original), "-map", f'0:{meta["video_index"]}', "-vf", ",".join(graph),
               "-c:v", "rawvideo", "-threads:v", "1", "-pix_fmt", "bgr24", "-f", "rawvideo", "pipe:1"]
    moments, samples, previous, thumbnail = [], [], None, None
    folder = DATA / "cache" / f'{row["fingerprint"][:24]}-{MEASUREMENT_VERSION}-{row["treatment"]}'
    folder.mkdir(exist_ok=True)

    def add_window(index, end_frame, frame):
        start_frame = end_frame - len(samples)
        first = round(start_frame * US / SAMPLE_FPS)
        last = min(total, round(end_frame * US / SAMPLE_FPS))
        if last - first < 100_000:
            return
        window_rotation = rotation[start_frame:end_frame] if rotation is not None else None
        moment = summarize(samples, first, last, total, index, window_rotation)
        if moment:
            thumb = folder / f"{index}.jpg"
            if frame is not None and not thumb.exists():
                temp = folder / f".{index}.jpg"
                if cv2.imwrite(str(temp), frame):
                    temp.replace(thumb)
            if thumb.exists():
                moment["thumb"] = str(thumb.relative_to(DATA))
            moments.append(moment)

    with subprocess.Popen(command, stdout=subprocess.PIPE) as process:
        index = 0
        try:
            while len(raw := process.stdout.read(length)) == length:
                frame = np.frombuffer(raw, np.uint8).reshape(shape)
                gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                flow = motion(previous, gray) if previous is not None else (0., 0., 0., 0.)
                visual = visual_features(frame, gray) if index % (SAMPLE_FPS // 2) == 0 else None
                samples.append({"flow": flow, "visual": visual})
                previous = gray
                index += 1
                if len(samples) == window // 2:
                    thumbnail = frame
                if len(samples) == window:
                    add_window(len(moments), index, thumbnail)
                    del samples[:stride]
                if index % 12 == 0:
                    control.update(min(.65, .04 + .61 * index * US / SAMPLE_FPS / total), measurement_label)
            if process.wait():
                raise ValueError("Could not decode the original for motion analysis")
            if not moments or len(samples) > window - stride + SAMPLE_FPS:
                add_window(len(moments), index, thumbnail)
        finally:
            subprocess_end(process)
    if not moments:
        raise ValueError("No analyzable intervals were found")
    signatures = np.array([moment["signature"] for moment in moments])
    signatures /= np.maximum(1e-8, np.linalg.norm(signatures, axis=1, keepdims=True))
    for index, moment in enumerate(moments):
        near = np.concatenate((signatures[max(0, index - 9):max(0, index - 1)], signatures[index + 2:index + 10]))
        if len(near):
            moment["scores"]["redundancy"] = bounded((max(near @ signatures[index]) - .67) / .33)
    return moments


VISION_SCHEMA = {
    "type": "object",
    "properties": {
        "description": {"type": "string"}, "tags": {"type": "array", "items": {"type": "string"}},
        "review_cue": {"type": "string"},
    },
    "required": ["description", "tags", "review_cue"],
}


def local_vision_model():
    if VISION_MODEL.endswith("-cloud"):
        return None
    with httpx.Client(base_url=VISION_URL, timeout=5, trust_env=False) as client:
        response = client.get("/api/tags")
        response.raise_for_status()
        return next((entry for entry in response.json()["models"] if entry["name"] == VISION_MODEL), None)


async def infer_vision(images, control, prompt, schema):
    payload = {
        "model": VISION_MODEL, "stream": False, "think": False, "keep_alive": "2m", "format": schema,
        "options": {"temperature": 0, "num_ctx": 8192, "num_predict": 240},
        "messages": [{"role": "user", "images": images, "content": prompt}],
    }
    async with httpx.AsyncClient(base_url=VISION_URL, timeout=90, trust_env=False) as client:
        task = asyncio.create_task(client.post("/api/chat", json=payload))
        try:
            while not task.done():
                control.check()
                await asyncio.wait({task}, timeout=.35)
            response = task.result()
            if response.is_error:
                raise ValueError(f"Ollama HTTP {response.status_code}: {response.text[:400]}")
            body = response.json()
            content = body["message"]["content"].strip()
            if not content:
                raise ValueError(f"Ollama returned an empty description ({body.get('done_reason', 'unknown')})")
            result = json.loads(content)
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
    return result, body


async def ask_vision(images, control):
    prompt = (
        "These are ordered sampled frames from one FPV drone shot. Describe visible terrain, objects and "
        "composition in one short sentence. List up to three short visual tags. Give one short review cue "
        "about whether the main subject fits a narrow portrait crop. Avoid identifying exact maneuvers "
        "from stills. Respond with keys description, tags, review_cue."
    )
    result, body = await infer_vision(images, control, prompt, VISION_SCHEMA)
    return {
        "description": str(result["description"]).strip()[:250],
        "review_cue": str(result["review_cue"]).strip()[:180],
        "tags": [str(tag).strip()[:35] for tag in result["tags"][:3]],
        "inference_ms": round(body.get("total_duration", 0) / 1e6),
        "prompt_tokens": body.get("prompt_eval_count", 0),
    }


def vision_window(row, moment, work, control, dense):
    folder = work / moment["id"]
    folder.mkdir(exist_ok=True)
    first, last = moment["in_us"], moment["out_us"]
    if dense and last - first > 3 * US:
        first += (last - first - 3 * US) // 2
        last = first + 3 * US
    meta = row["meta"]
    graph = [*source_filters(meta, row["treatment"]),
             f"fps={min(2, 6 * US / max(1, last - first)):.6f}:start_time=0",
             "scale=384:384:force_original_aspect_ratio=decrease:force_divisible_by=2"]
    ffmpeg([
        "-threads", "4", *LOCAL_INPUT, "-ss", seconds(first), "-i", check_original(row), "-map", f'0:{meta["video_index"]}',
        "-t", seconds(last - first), "-vf", ",".join(graph), "-frames:v", "6", "-q:v", "5", "-threads:v", "1",
        folder / "%02d.jpg",
    ], control, "Sampling original frames")
    images = [base64.b64encode(path.read_bytes()).decode() for path in sorted(folder.glob("*.jpg"))]
    if not images:
        return None
    result = asyncio.run(ask_vision(images, control))
    return {**result, "sample_in_us": first, "sample_out_us": last, "frames": len(images)}


def get_cache(fingerprint, key):
    with db() as connection:
        row = connection.execute(
            "SELECT result FROM analyses WHERE fingerprint=? AND settings=?", (fingerprint, key)
        ).fetchone()
    return json.loads(row["result"]) if row else None


def put_cache(fingerprint, key, result):
    with db(write=True) as connection:
        connection.execute("INSERT OR REPLACE INTO analyses VALUES(?,?,?)", (fingerprint, key, pack(result)))


def analyze(row, mode, control, work):
    check_original(row)
    identity = row["fingerprint"]
    key = f'{MEASUREMENT_VERSION}:{row["treatment"]}:{SAMPLE_FPS}'
    moments = get_cache(identity, key)
    cached = moments is not None
    if moments is None:
        moments = measurements(row, control)
        put_cache(identity, key, moments)
    control.update(.66, "Motion measurements ready")
    sources = {moment["motion_source"] for moment in moments}
    result = {"mode": "lightweight", "requested_mode": mode, "moments": moments,
              "motion_cache_hit": cached, "motion_fps": SAMPLE_FPS, "model": None, "warning": None,
              "motion_source": sources.pop() if len(sources) == 1 else "mixed"}
    if mode == "lightweight":
        return result
    try:
        model = local_vision_model()
        if not model:
            result["warning"] = f"Local model {VISION_MODEL} is unavailable. Showing motion-based suggestions."
            return result
        vision_key = f'{key}:{VISION_VERSION}:{model["digest"]}:{VISION_LIMIT}'
        tagged = get_cache(identity, vision_key) or {}
        ranked = sorted(moments, key=lambda moment: max(moment["scores"]["action"], moment["scores"]["scenic"]), reverse=True)
        uncertain = [moment for moment in ranked if moment["confidence"] == "low"]
        options = []
        while ranked and len(options) < VISION_LIMIT:
            bucket = uncertain if uncertain and len(options) % 3 == 2 else ranked
            pick = bucket.pop(0)
            if any(min(pick["out_us"], entry["out_us"]) - max(pick["in_us"], entry["in_us"]) > US for entry in options):
                continue
            options.append(pick)
        for index, moment in enumerate(options):
            if moment["id"] in tagged:
                continue
            control.update(.67 + .3 * index / len(options), f"Local vision · sample {index + 1} of {len(options)}")
            try:
                observation = vision_window(row, moment, work, control, moment["confidence"] == "low" or moment["scores"]["action"] > .72)
            except httpx.TransportError as exc:
                print(f"Vision unavailable: {exc}", flush=True)
                break
            except (KeyError, TypeError, ValueError, RuntimeError) as exc:
                print(f'Skipped vision window {moment["id"]}: {exc}', flush=True)
                continue
            if observation:
                tagged[moment["id"]] = observation
                put_cache(identity, vision_key, tagged)
        for moment in moments:
            if observation := tagged.get(moment["id"]):
                moment["vision"] = observation
                moment["tags"] = list(dict.fromkeys([*moment["tags"], *observation["tags"]]))
        if tagged:
            result.update(mode="standard", model=VISION_MODEL, model_digest=model["digest"], vision_windows=len(tagged))
            if len(tagged) < len(options):
                result["warning"] = "Some windows have motion scores only. Run analysis again to retry local descriptions."
        else:
            result["warning"] = "The local vision model returned no usable descriptions. Showing motion-based suggestions."
    except (httpx.HTTPError, KeyError, TypeError, ValueError, RuntimeError) as exc:
        result["warning"] = "Local vision was unavailable during this analysis. Showing motion-based suggestions."
        print(f"Vision unavailable: {exc}", flush=True)
    return result
