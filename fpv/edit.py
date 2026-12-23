import math
import time
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from .db import decoded, pack, uid
from . import review

Format = Literal["landscape", "portrait"]
FORMATS = ("landscape", "portrait")
MIN_CLIP = 100_000
US = 1_000_000
POINT_WINDOW = 4 * US


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Settings(Model):
    name: str = Field(min_length=1, max_length=100)
    workflow: Literal["auto", "manual"] = "auto"
    style: Literal["cinematic", "freestyle", "mixed"] = "mixed"
    landscape: int = Field(default=90, ge=3, le=1800)
    portrait: int = Field(default=30, ge=3, le=600)
    formats: list[Format] = Field(default_factory=lambda: list(FORMATS), min_length=1, max_length=2)
    analysis: Literal["standard", "lightweight"] = "standard"
    flight_bookends: bool = False
    proxy_height: Literal[720, 1080] = 720
    proxy_fps: Literal[24, 30, 60] = 30
    proxy_mbps: int = Field(default=5, ge=4, le=8)
    music: str | None = None
    music_level: float = Field(default=0.45, ge=0, le=1)
    drone_id: str | None = None


class Keyframe(Model):
    at_us: int = Field(ge=0)
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class Clip(Model):
    id: str = Field(min_length=1, max_length=64)
    media: str
    in_us: int = Field(ge=0)
    out_us: int = Field(ge=0)
    speed: float = Field(default=1, ge=0.25, le=4)
    gain: float = Field(default=1, ge=0, le=2)
    framing: Literal["crop", "fit"] = "crop"
    crop: list[Keyframe] = Field(default_factory=list, max_length=32)
    locked: bool = False
    reason: str = Field(default="Manual selection", max_length=400)
    candidate: str | None = None
    timeline_us: int = Field(default=0, ge=0)
    transition: Literal["cut"] = "cut"


def duration(clip):
    return round((clip["out_us"] - clip["in_us"]) / clip["speed"])


def frame_number(at_us):
    return round(at_us * 30 / US)


def catalog(connection, project):
    return {
        row["id"]: decoded(row, "meta")
        for row in connection.execute("SELECT * FROM media WHERE project=? AND meta IS NOT NULL", (project,))
    }


def current(connection, project, format):
    row = connection.execute(
        "SELECT * FROM edits WHERE project=? AND format=? ORDER BY version DESC LIMIT 1", (project, format)
    ).fetchone()
    return decoded(row, "clips") if row else {"format": format, "version": 0, "clips": [], "label": "", "created": 0}


def validate(clips, media):
    position = 0
    seen = set()
    normalized = []
    for value in clips:
        clip = Clip.model_validate(value).model_dump()
        item = media.get(clip["media"])
        if not item or item["kind"] != "video":
            raise ValueError("A clip references unavailable video")
        if clip["id"] in seen:
            raise ValueError("Clip IDs must be unique")
        seen.add(clip["id"])
        length = clip["out_us"] - clip["in_us"]
        if length < MIN_CLIP or clip["out_us"] > item["meta"]["duration_us"]:
            raise ValueError("Clip trim is outside the source or shorter than 0.10 seconds")
        end = position + duration(clip)
        if frame_number(end) <= frame_number(position):
            raise ValueError("Clip is shorter than one output frame at this speed")
        keys = sorted(clip["crop"], key=lambda key: key["at_us"])
        if len({key["at_us"] for key in keys}) != len(keys) or (keys and keys[-1]["at_us"] > length):
            raise ValueError("Crop keyframes must have distinct times inside the source trim")
        if end > 3600 * US:
            raise ValueError("An edit can be up to one hour")
        clip.update(crop=keys, timeline_us=position)
        normalized.append(clip)
        position = end
    return normalized


def save(connection, project, format, previous, clips, label):
    normalized = validate(clips, catalog(connection, project))
    version = previous + 1
    connection.execute(
        "INSERT INTO edits(project, format, version, label, clips, created) VALUES(?,?,?,?,?,?)",
        (project, format, version, label, pack(normalized), time.time()),
    )
    return current(connection, project, format)


def interval_overlaps(item, clip, pad=0):
    return (
        item["media"] == clip["media"] and item["in_us"] < clip["out_us"] + pad
        and item["out_us"] > clip["in_us"] - pad
    )


def available_ranges(options, occupied, pad=150_000):
    by_media = {}
    for clip in occupied:
        by_media.setdefault(clip["media"], []).append((clip["in_us"] - pad, clip["out_us"] + pad))
    for option in options:
        ranges = [(option["in_us"], option["out_us"])]
        for before, after in by_media.get(option["media"], []):
            parts = []
            for start, end in ranges:
                if end <= before or start >= after:
                    parts.append((start, end))
                else:
                    if start < before:
                        parts.append((start, before))
                    if end > after:
                        parts.append((after, end))
            ranges = parts
            if not ranges:
                break
        for start, end in ranges:
            point = option.get("point_us")
            if end - start >= MIN_CLIP and (point is None or start <= point < end):
                yield {**option, "id": f'{option["id"]}:{start}:{end}', "in_us": start, "out_us": end}


def similarity(left, right):
    if not left or not right:
        return 0
    return sum(a * b for a, b in zip(left, right)) / (
        math.sqrt(sum(a * a for a in left) * sum(b * b for b in right)) or 1
    )


def mark_option(mark, source_duration, moments, manual):
    start, end = mark["start_us"], mark["end_us"]
    point = None
    if mark["kind"] == "point":
        point = start
        length = min(source_duration, POINT_WINDOW)
        start = min(max(0, point - length // 2), source_duration - length)
        end = start + length
    else:
        end = min(end, source_duration)
    def overlap(moment):
        return min(end, moment["out_us"]) - max(start, moment["in_us"])

    matching = (moment for moment in moments if not manual or overlap(moment) > 0)
    nearest = max(matching, key=lambda moment: max(0, overlap(moment)), default={})
    priority = mark["priority"]
    label = {"favorite": "Favorite", "point": "Marked point", "range": "Marked range"}[mark["kind"]]
    return {
        **nearest, "id": mark["id"], "in_us": start, "out_us": end, "point_us": point,
        "tags": [label, *nearest.get("tags", [])],
        "reason": f"{label} marked as high priority." if priority == "high" else (
            "Marked as a favorite" if mark["kind"] == "favorite" else f"{label} selected for the draft."
        ),
        "priority": priority, "favorite": mark["kind"] == "favorite",
        "mark_id": mark["id"] if manual else None,
    }


def candidates(connection, project, include_events=False, manual=False):
    rows = connection.execute(
        """SELECT m.id, m.name, m.meta, a.result, f.result AS flight_events FROM media m
        LEFT JOIN media_analysis a ON m.id=a.media
        LEFT JOIN media_flight_events f ON m.id=f.media
        WHERE m.project=? AND m.kind='video' AND m.proxy IS NOT NULL ORDER BY m.created, m.id""", (project,),
    )
    marks_by_media = {}
    corrections = review.corrections(connection, project)
    for mark in connection.execute(
        "SELECT k.* FROM marks k JOIN media m ON m.id=k.media WHERE m.project=? ORDER BY k.start_us, k.id",
        (project,),
    ):
        marks_by_media.setdefault(mark["media"], []).append(mark)
    result = []
    for source_order, row in enumerate(rows):
        item = decoded(row, "meta", "result", "flight_events")
        marks = marks_by_media.get(item["id"], [])
        saved = corrections.get(item["id"], {})
        moments = [review.apply(moment, saved) for moment in (item["result"] or {}).get("moments", [])]
        moments = [moment for moment in moments if moment.get("review_state") != "rejected"]
        events = []
        if include_events:
            events = [review.apply(event, saved) for event in (item["flight_events"] or {}).get("events", [])]
            events = [event for event in events if event.get("review_state") != "rejected"]
        options = [*events] if manual else [*moments, *events]
        kinds = ("favorite", "point", "range") if manual else ("favorite",)
        options.extend(
            mark_option(mark, item["meta"]["duration_us"], moments, manual) for mark in marks if mark["kind"] in kinds
        )
        blockers = [
            {"media": item["id"], "in_us": mark["start_us"], "out_us": mark["end_us"]}
            for mark in marks if mark["kind"] == "exclude"
        ]
        for option in options:
            candidate = {
                **option, "id": f'{item["id"]}:{option["id"]}', "media": item["id"], "name": item["name"],
                "source_order": source_order,
            }
            result.extend(available_ranges([candidate], blockers, pad=0))
    return result


def rank(option, style, format):
    scores = option.get("scores", {})
    action, scenic = {"cinematic": (0.18, 0.47), "freestyle": (0.53, 0.12), "mixed": (0.35, 0.3)}[style]
    return (
        2 * bool(option.get("favorite") or option.get("mark_id")) + 2 * (option.get("priority") == "high")
        + action * scores.get("action", .5)
        + scenic * scores.get("scenic", .5) + .19 * scores.get("technical", .5)
        - .12 * scores.get("redundancy", .5)
        + (.26 if format == "portrait" else .05) * scores.get("portrait", .5)
    )


def make_clip(option, length, format):
    length = min(length, option["out_us"] - option["in_us"])
    start = option["in_us"] + (option["out_us"] - option["in_us"] - length) // 2
    if (point := option.get("point_us")) is not None:
        start = min(max(option["in_us"], point - length // 2), option["out_us"] - length)
    focus = option.get("focus", .5) if format == "portrait" else .5
    description = option.get("vision", {}).get("description")
    reason = f'{option["reason"]} {description}' if description else option["reason"]
    return Clip(
        id=uid(), media=option["media"], in_us=start, out_us=start + length,
        crop=[Keyframe(at_us=0, x=focus, y=.5)], candidate=option["id"], reason=reason[:400],
    ).model_dump()


def replacements(options, settings, format, clip, existing):
    source_length = clip["out_us"] - clip["in_us"]
    eligible = [
        option for option in available_ranges(options, existing, pad=0 if settings.get("workflow") == "manual" else 150_000)
        if option["out_us"] - option["in_us"] >= source_length
    ]
    eligible.sort(key=lambda option: rank(option, settings["style"], format), reverse=True)
    return eligible[:12]


def flight_bookend(events, occupied, limit, format, opening_media=None):
    for option in sorted(
        available_ranges(events, occupied, pad=200_000),
        key=lambda item: item["strength"] + (.10 if item["media"] == opening_media else 0),
        reverse=True,
    ):
        at = option["event_us"]
        lead, follow = {
            "takeoff": (150_000, 550_000), "landing": (500_000, 25_000), "crash": (500_000, 25_000),
        }[option["event"]]
        if at - option["in_us"] < lead or option["out_us"] - at < follow:
            continue
        length = min(limit, option["out_us"] - option["in_us"])
        if length < lead + follow:
            continue
        before = min(800_000, length - follow) if option["event"] == "takeoff" else max(lead, length - 800_000)
        earliest = max(option["in_us"], at + follow - length)
        latest = min(at - lead, option["out_us"] - length)
        start = min(latest, max(earliest, at - before))
        return make_clip({**option, "in_us": start, "out_us": start + length}, length, format)
    return None


def placed_flight_event(clip, options, kinds):
    return next((
        option["event"] for option in options
        if option.get("event") in kinds and option["media"] == clip["media"]
        and option["in_us"] <= option["event_us"] < option["out_us"]
        and clip["in_us"] <= option["event_us"] < clip["out_us"]
    ), None)


def draft(options, settings, format, existing):
    manual = settings.get("workflow") == "manual"
    events = [option for option in options if option.get("event")] if settings.get("flight_bookends") else []
    options = [option for option in options if not option.get("event")]
    last_lock = max((index for index, clip in enumerate(existing) if clip["locked"]), default=-1)
    fixed = existing[:last_lock + 1]
    used_marks = {
        option["mark_id"] for option in options
        if option.get("mark_id") and any(
            (clip.get("candidate") or "").startswith(f'{option["media"]}:{option["mark_id"]}:')
            and interval_overlaps(option, clip)
            for clip in fixed if clip["locked"]
        )
    }
    # Fill an unlocked slot at the same duration so approved clips keep their timeline positions.
    for index, clip in enumerate(fixed):
        if clip["locked"]:
            continue
        choices = replacements(
            [option for option in options if option.get("mark_id") not in used_marks], settings, format, clip, fixed,
        )
        if choices:
            replacement = make_clip(choices[0], clip["out_us"] - clip["in_us"], format)
            fixed[index] = replacement | {"speed": clip["speed"], "gain": clip["gain"]}
            if mark := choices[0].get("mark_id"):
                used_marks.add(mark)
    remaining = settings[format] * US - sum(duration(clip) for clip in fixed)
    ordered = sorted(options, key=lambda option: rank(option, settings["style"], format), reverse=True)
    chosen = []
    used = fixed.copy()
    opening, ending = None, None
    if events and remaining >= US and len(fixed) < 150:
        budget = min(3_500_000, remaining // 3)
        if not fixed:
            opening = flight_bookend([event for event in events if event["event"] == "takeoff"], used, budget, format)
            if opening:
                used.append(opening)
                remaining -= duration(opening)
        ending = flight_bookend(
            [event for event in events if event["event"] != "takeoff"], used, budget, format,
            opening["media"] if opening else None,
        )
        if ending:
            used.append(ending)
            remaining -= duration(ending)
    preferred = (4 if format == "portrait" else 7 if settings["style"] == "cinematic" else 6) * US
    for _ in range(min(120, 150 - len(used))):
        if remaining < MIN_CLIP:
            break
        available = [
            option for option in available_ranges(ordered, used, pad=0 if manual else 200_000)
            if option.get("mark_id") not in used_marks
            and (remaining < US or option["out_us"] - option["in_us"] >= US or option.get("favorite") or option.get("mark_id"))
        ]
        if not available:
            break
        def weighted(option):
            duplicate = max((similarity(option.get("signature"), other.get("signature")) for other, _ in chosen), default=0)
            return rank(option, settings["style"], format) - .45 * max(0, (duplicate - .88) / .12)
        option = max(available, key=lambda item: (weighted(item), item["out_us"] - item["in_us"]) if manual else (weighted(item), 0))
        length = remaining if option.get("mark_id") else min(remaining, preferred)
        clip = make_clip(option, length, format)
        chosen.append((option, clip))
        used.append(clip)
        if mark := option.get("mark_id"):
            used_marks.add(mark)
        remaining -= duration(clip)

    if manual:
        chosen.sort(key=lambda pair: (pair[0]["source_order"], pair[1]["in_us"]))
    elif len(chosen) > 2:
        first = [chosen.pop(0)] if opening is None else []
        last = []
        if ending is None:
            closing = min(chosen, key=lambda pair: pair[0].get("scores", {}).get("action", .5) - .5 * pair[0].get("scores", {}).get("scenic", .5))
            chosen.remove(closing)
            last.append(closing)
        chosen.sort(key=lambda pair: pair[0].get("scores", {}).get("action", .5))
        chosen = [*first, *chosen, *last]
    return [*fixed, *([opening] if opening else []), *(clip for _, clip in chosen), *([ending] if ending else [])]
