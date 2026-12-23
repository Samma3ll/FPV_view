import asyncio
import base64
from itertools import pairwise

import cv2
import httpx
import numpy as np

from .analysis import get_cache, infer_vision, local_vision_model, motion, put_cache
from .db import DATA
from .edit import US
from .media import LOCAL_INPUT, check_original, ffmpeg, seconds, source_filters

MOTION_VERSION = "flight-motion-v4"
VERSION = "flight-events-v4"
RATE = 12
WIDTH, HEIGHT = 192, 108
LABELS = {"takeoff": "Takeoff", "landing": "Landing", "crash": "Crash"}
OBSERVATIONS = {"rises_from_surface": "takeoff", "controlled_touchdown": "landing", "uncontrolled_impact": "crash"}
EVENT_SCHEMA = {
    "type": "object",
    "properties": {
        "event": {"enum": [*OBSERVATIONS, "none"]},
        "confidence": {"enum": ["high", "moderate", "low"]},
        "frame": {"type": "integer", "minimum": 1, "maximum": 6},
        "evidence": {"type": "string"},
    },
    "required": ["event", "confidence", "frame", "evidence"],
}


def scan_motion(row, source, start, end, control, work):
    meta = row["meta"]
    path = work / "flight-motion.gray"
    ffmpeg([
        "-threads", "4", *LOCAL_INPUT, "-ss", seconds(start), "-i", source, "-map", f'0:{meta["video_index"]}',
        "-t", seconds(end - start), "-vf", f"fps={RATE},scale={WIDTH}:{HEIGHT}:flags=fast_bilinear",
        "-pix_fmt", "gray", "-threads:v", "1", "-f", "rawvideo", path,
    ], control, "Reading flight motion")
    raw = np.frombuffer(path.read_bytes(), np.uint8)
    frames = raw[:len(raw) // (WIDTH * HEIGHT) * (WIDTH * HEIGHT)].reshape((-1, HEIGHT, WIDTH))
    values = []
    for index, (previous, current) in enumerate(pairwise(frames)):
        if index % RATE == 0:
            control.check()
        shift, turn, zoom, _ = motion(previous, current)
        change = float(cv2.absdiff(previous, current).mean())
        energy = shift + .30 * turn + .16 * abs(zoom) + .07 * change
        values.append((energy, turn, change))
    return np.array(values)


def transitions(values, start, family):
    before_len, after_len = RATE, round(1.25 * RATE)
    min_before = RATE // 3 if family == "opening" else before_len
    min_after = RATE // 3 if family == "ending" else after_len
    if len(values) < min_before + min_after:
        return []
    options = []
    for index in range(min_before, len(values) - min_after + 1):
        ahead = values[index:index + after_len, 0]
        behind = values[max(0, index - before_len):index, 0]
        still, moving = (behind, ahead) if family == "opening" else (ahead, behind)
        steady = float(np.quantile(still, .75))
        energy = float(np.median(moving))
        if steady > .95 or energy < max(1.1, steady * 2.6):
            continue
        abrupt = float(values[max(0, index - 5):index + 5, 1].max())
        strength = min(1., (energy - steady) / 5) * .68 + max(0., 1 - steady / .95) * .32
        strength *= min(1., .75 + .25 * len(still) / RATE)
        options.append({
            "at": start + round((index + 1) * US / RATE), "family": family,
            "steady": round(steady, 2), "energy": round(energy, 2), "turn": round(abrupt, 1),
            "strength": round(strength, 3), "terminal": False,
        })
    return options


def propose(row, source, moments, control, work):
    length = row["meta"]["duration_us"]
    if length < 1_300_000:
        return []
    start_limit = min(length, 24 * US)
    end_start = max(0, length - 26 * US)
    head = scan_motion(row, source, 0, start_limit, control, work)
    tail = head if start_limit == length else scan_motion(row, source, end_start, length, control, work)
    endings = transitions(tail, end_start, "ending")
    # A recording can stop at impact before there is time to measure a stationary tail.
    if len(tail) >= 2 * RATE:
        recent = tail[-RATE:]
        previous = tail[-3 * RATE:-RATE]
        change = float(recent[:, 2].max())
        prior_change = float(np.median(previous[:, 2]))
        turn = float(recent[:, 1].max())
        energy = float(np.quantile(previous[:, 0], .75))
        quiet = min(float(np.median(recent[index:index + 3, 0])) for index in range(len(recent) - 2))
        settling = quiet <= energy * .62 and energy - quiet >= 1
        impact_motion = turn >= 12 and energy >= 3
        if settling or impact_motion:
            abrupt = change > max(10, prior_change * 1.35) or turn >= 12.
            strongest = int(np.argmax(recent[:, 2] + recent[:, 1]))
            at = (length - round((RATE - strongest - 1) * US / RATE) - 40_000
                  if impact_motion and abrupt else length - 570_000)
            endings.append({"at": at, "family": "ending", "energy": round(energy, 2), "steady": None,
                            "turn": round(turn, 1), "strength": .77 if impact_motion else .54,
                            "terminal": True, "settling": settling})

    # Revisit a strong in-flight stop suggested by existing motion windows.
    interior = [
        (before["scores"]["action"], after["in_us"])
        for before, after in pairwise(moments)
        if 24 * US < after["in_us"] < end_start - 6 * US
        and before["scores"]["action"] >= .48 and after["scores"]["action"] <= .13
    ]
    for _, at in sorted(interior, reverse=True)[:1]:
        begin, end = max(0, at - 5 * US), min(length, at + 8 * US)
        local = scan_motion(row, source, begin, end, control, work)
        endings.extend(option for option in transitions(local, begin, "ending") if option["turn"] >= 9)

    proposals = []
    for options in (transitions(head, 0, "opening"), endings):
        picked = []
        for option in sorted(options, key=lambda item: (-item["strength"], item["at"])):
            if all(abs(option["at"] - other["at"]) >= 2 * US for other in picked):
                picked.append(option)
            if len(picked) == 2:
                break
        proposals.extend(picked)
    return proposals


def event_frames(row, source, candidate, control, work):
    end = row["meta"]["duration_us"]
    at = candidate["at"]
    offsets = (-1.45, -.88, -.38, .08, .55, 1.20)
    positions = sorted({max(0, min(end - 30_000, at + round(offset * US))) for offset in offsets})
    frames, filenames = [], []
    meta = row["meta"]
    for index, position in enumerate(positions):
        frame = work / f"event-{index}.jpg"
        filters = [*source_filters(meta, row["treatment"]),
                   "scale=384:384:force_original_aspect_ratio=decrease:force_divisible_by=2"]
        ffmpeg([
            "-threads", "3", *LOCAL_INPUT, "-ss", seconds(position), "-i", source, "-map", f'0:{meta["video_index"]}',
            "-vf", ",".join(filters), "-frames:v", "1", "-q:v", "4", "-threads:v", "1", frame,
        ], control, "Sampling flight event")
        frames.append(base64.b64encode(frame.read_bytes()).decode())
        filenames.append(frame)
    return positions, frames, filenames


def classify(row, source, candidate, control, work):
    # Require independent motion evidence before applying a crash label.
    impact_motion = candidate["turn"] >= 12 and candidate["energy"] >= 3
    if candidate["family"] == "opening":
        choices = "Choose rises_from_surface for a grounded view changing into sustained flight away from the surface, or none."
        labels = ["rises_from_surface"]
    else:
        choices = ""
        labels = []
        if not candidate["terminal"] or candidate.get("settling"):
            choices = ("Choose controlled_touchdown for a controlled approach followed by visible contact or settling at "
                       "the surface. A brief change of camera angle during a controlled touchdown is common. "
                       "Someone getting larger in frame is insufficient unless the drone reaches the ground.")
            labels.append("controlled_touchdown")
        if impact_motion:
            choices += (" The motion tracker found a sharp rotation during fast movement. Choose uncontrolled_impact "
                        "only if the camera visibly hits ground, vegetation, or an obstacle during a tumble or uncontrolled descent.")
            labels.append("uncontrolled_impact")
        choices += " Select the first visible contact frame."
    if not labels:
        return None
    positions, images, files = event_frames(row, source, candidate, control, work)
    frame_times = ", ".join(seconds(at) for at in positions)
    prompt = (
        f"These {len(images)} chronological frames are from one continuous FPV recording. Source times in seconds: "
        f"{frame_times}. {choices} A bank or roll that stays in flight, a camera pickup, a near-ground pass, and a "
        "recording that cuts off during ordinary flight are none. Choose none when the physical transition is unclear. Return the "
        "one-based frame of first visible transition, confidence, and a brief description of the visible change."
    )
    schema = {**EVENT_SCHEMA, "properties": {**EVENT_SCHEMA["properties"], "event": {"enum": [*labels, "none"]}}}
    prediction, _ = asyncio.run(infer_vision(images, control, prompt, schema))
    if prediction["event"] not in labels or prediction["confidence"] not in ("moderate", "high"):
        return None
    event = OBSERVATIONS[prediction["event"]]
    if event == "landing" and candidate["terminal"] and prediction["confidence"] != "high":
        return None
    frame = max(0, min(len(positions) - 1, int(prediction["frame"]) - 1))
    at = positions[frame]
    if abs(at - candidate["at"]) > 900_000:
        at = candidate["at"]
    evidence = str(prediction["evidence"]).strip()[:230]
    if not evidence:
        return None
    image = files[min(len(files) - 1, frame + 1)]
    return event, at, prediction["confidence"], evidence, image


def moment_for(row, candidate, event, at, confidence, evidence, image=None):
    before, after = (800_000, 2_500_000) if event == "takeoff" else (2_550_000, 950_000)
    identifier = f"flight-{event}-{at}"
    result = {
        "id": identifier, "event": event, "event_us": at,
        "in_us": max(0, at - before), "out_us": min(row["meta"]["duration_us"], at + after),
        "tags": [LABELS[event] if image else f"Possible {event}"],
        "reason": f'{LABELS[event]}. {evidence}' if image else f'Possible {event}. {evidence}',
        "focus": .5, "confidence": confidence,
        "strength": round(min(1., candidate["strength"] * .30 + (.70 if confidence == "high" else .45)), 3),
        "scores": {"technical": .65, "action": .8 if event == "crash" else .5, "scenic": .45,
                   "portrait": .6, "redundancy": 0.},
    }
    if image:
        folder = DATA / "cache" / f'{row["fingerprint"][:24]}-{VERSION}-{row["treatment"]}'
        folder.mkdir(exist_ok=True)
        target = folder / f"{identifier}.jpg"
        image.replace(target)
        result["thumb"] = str(target.relative_to(DATA))
    return result


def scan(row, mode, moments, control, work):
    source = check_original(row)
    model = None
    warning = None
    if mode == "standard":
        try:
            model = local_vision_model()
        except (httpx.HTTPError, KeyError, TypeError, ValueError):
            pass
        if not model:
            warning = "Local vision unavailable. Showing possible flight events from motion."
    fingerprint = row["fingerprint"]
    basis = "with-motion-windows" if moments else "boundaries"
    motion_key = f'{MOTION_VERSION}:{row["treatment"]}:{basis}'
    vision_key = f'{motion_key}:{VERSION}:{model["digest"] if model else "motion-only"}'
    cached = get_cache(fingerprint, vision_key)
    if cached is not None and not warning:
        control.update(.95, "Flight events loaded from cache")
        return cached
    control.update(.05, "Scanning for takeoff and touchdown")
    proposals = get_cache(fingerprint, motion_key)
    if proposals is None:
        proposals = propose(row, source, moments, control, work)
        put_cache(fingerprint, motion_key, proposals)
    events = []
    reviewed = 0
    for index, candidate in enumerate(proposals):
        control.update(.40 + .14 * index, "Reviewing flight event")
        if model:
            try:
                observation = classify(row, source, candidate, control, work)
                reviewed += 1
            except (httpx.HTTPError, KeyError, TypeError, ValueError, RuntimeError) as exc:
                warning = "Some flight events could only be checked using motion."
                print(f"Flight event vision unavailable: {exc}", flush=True)
            else:
                if observation:
                    events.append(moment_for(row, candidate, *observation))
                continue
        if not candidate["terminal"] and candidate["strength"] >= .58 and candidate["steady"] <= .60:
            event = "takeoff" if candidate["family"] == "opening" else "landing"
            evidence = ("A steady view starts moving and continues to move." if event == "takeoff"
                        else "Motion slows and the view stays steady.")
            events.append(moment_for(row, candidate, event, candidate["at"], "moderate", evidence))
    result = {"events": sorted(events, key=lambda item: item["event_us"]), "requested_mode": mode,
              "mode": "standard" if model else "lightweight", "reviewed": reviewed, "warning": warning}
    if not warning:
        put_cache(fingerprint, vision_key, result)
    return result
