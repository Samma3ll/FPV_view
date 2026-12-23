import math
import struct
import subprocess

import numpy as np

from .edit import US
from .media import LOCAL_INPUT, subprocess_end


def varint(data, offset):
    value = 0
    for shift in range(0, 70, 7):
        if offset >= len(data):
            break
        byte = data[offset]
        offset += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, offset
    raise ValueError("Invalid DJI metadata varint")


def fields(data):
    offset = 0
    while offset < len(data):
        tag, offset = varint(data, offset)
        number, wire = tag >> 3, tag & 7
        if not number:
            raise ValueError("Invalid DJI metadata field")
        if wire == 0:
            _, offset = varint(data, offset)
            continue
        if wire == 2:
            size, offset = varint(data, offset)
        elif wire in (1, 5):
            size = 8 if wire == 1 else 4
        else:
            raise ValueError("Unsupported DJI metadata field")
        end = offset + size
        if end > len(data):
            raise ValueError("Truncated DJI metadata field")
        yield number, wire, data[offset:end]
        offset = end


def message(data, number):
    return next((value for field, wire, value in fields(data) if field == number and wire == 2), b"")


def packet_orientation(packet):
    # DJI ProductMeta -> FrameMeta -> FrameMetaOfIMU. The single-frame
    # attitude is either direct or wrapped in a DeviceMultiAttitude.
    # Layout reference: gyroflow/telemetry-parser, src/dji/dvtm_library.proto.
    imu = message(message(memoryview(packet), 3), 3)
    fused = message(imu, 2)
    attitude = message(imu, 4) or message(fused, 1) or fused
    readings = [value for field, wire, value in fields(attitude) if field == 3 and wire == 2]
    if not readings:
        return None
    quat = [0.] * 4
    for field, wire, value in fields(readings[len(readings) // 2]):
        if 1 <= field <= 4 and wire == 5:
            quat[field - 1] = struct.unpack("<f", value)[0]
    norm = math.hypot(*quat)
    if .9 <= norm <= 1.1:
        return tuple(component / norm for component in quat)
    return None


def read_orientations(source, stream, start_us, total, control):
    command = [
        "ffprobe", "-v", "error", *LOCAL_INPUT, "-select_streams", str(stream),
        "-show_entries", "packet=pts_time,size,pos", "-of", "csv=p=0", str(source),
    ]
    times, orientations = [], []
    with source.open("rb") as media, subprocess.Popen(command, stdout=subprocess.PIPE, text=True) as process:
        file_size = source.stat().st_size
        try:
            for index, line in enumerate(process.stdout):
                if index % 256 == 0:
                    control.check()
                try:
                    pts, size, offset, *_ = line.split(",")
                    at = float(pts) - start_us / US
                    size, offset = int(size), int(offset)
                    if not -.2 <= at <= total / US + .2 or (times and at <= times[-1]):
                        continue
                    if not 0 < size <= 256 * 1024 or not 0 <= offset <= file_size - size:
                        continue
                    media.seek(offset)
                    quat = packet_orientation(media.read(size))
                except ValueError:
                    continue
                if quat is not None:
                    times.append(at)
                    orientations.append(quat)
            if process.wait():
                return [], []
        finally:
            subprocess_end(process)
    return times, orientations


def rotation_samples(times, orientations, total, fps):
    """Estimate degrees of rotation per video sample, leaving gaps as NaN."""
    at = np.arange(math.ceil(total * fps / US)) / fps
    if len(times) < 3 or len(at) < 2:
        return None
    times = np.asarray(times)
    quats = np.asarray(orientations)
    # A short baseline smooths orientation jitter. Use each packet's video PTS
    # instead of the camera clock so slowed recordings stay aligned to playback.
    left = np.clip(np.searchsorted(times, at - .06, side="right") - 1, 0, len(times) - 1)
    right = np.minimum(np.searchsorted(times, at + .06), len(times) - 1)
    dt = times[right] - times[left]
    gaps = np.r_[0, np.cumsum(np.diff(times) > .10)]
    valid = (dt >= .04) & (times[left] <= at + .025) & (times[right] >= at - .025)
    valid &= (at - times[left] <= .13) & (times[right] - at <= .13) & (gaps[left] == gaps[right])
    dot = np.abs(np.einsum("ij,ij->i", quats[left], quats[right]))
    degrees = np.rad2deg(2 * np.arccos(np.clip(dot, 0., 1.)))
    rate = np.full(at.size, np.nan)
    rate[valid] = degrees[valid] / dt[valid] / fps
    # Extreme jumps in a fused track are more likely to be sensor glitches.
    rate[rate > 2000 / fps] = np.nan
    return rate if np.isfinite(rate).any() else None


def dji_rotation(source, meta, fps, control):
    stream = next((track["index"] for track in meta.get("telemetry", []) if track.get("codec") == "djmd"), None)
    if stream is None:
        return None
    control.update(.01, "Reading embedded DJI motion")
    total = meta["duration_us"]
    try:
        times, orientations = read_orientations(source, stream, meta.get("track_start_us", 0), total, control)
    except OSError as exc:
        print(f"DJI motion unavailable: {exc}", flush=True)
        return None
    return rotation_samples(times, orientations, total, fps)
