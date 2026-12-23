# Validation on this PC

Windows Docker Desktop, RTX 4070 with 12 GB of VRAM, FFmpeg 7.1.5, OpenCV 4.13, and Ollama 0.40.21. Measurements are from the local setup and include worker queue and polling overhead where applicable.

| Check | Result |
| --- | --- |
| DJI O4 and O4 Pro originals | Three 1440 × 1080 HEVC clips at 100 fps imported from the read-only folder. The 16.51 seconds of footage prepared in about 6.6 seconds using CUDA decode and NVENC. FFprobe detected two telemetry streams in each file. |
| Local vision | Qwen3-VL-4B-Instruct described all three sampled windows. The vision pass took about 23 seconds with motion measurements cached. Repeating the analysis with both caches populated took about 0.7 seconds. |
| Resource sample | The vision model was fully GPU-resident at an 8,192-token context. System GPU usage peaked at about 6.7 GiB during polling. Docker reported sampled peaks of about 6.5 GiB for Ollama and 164 MiB for the worker. |
| Resumable import | A 5,967,794,844-byte MOV resumed across an API restart at byte 4,303,355,904. The persisted file matched the original SHA-256. Cancelling its preparation and retrying through a worker restart produced a range-streamable NVENC proxy. |
| DJI sample exports | FFprobe verified 1920 × 1080, 240 frames and 8.000 seconds, plus 1080 × 1920, 150 frames and 5.000 seconds. Both were H.264 at 30 fps with matching AAC durations. |
| Framing and timing | A 60000/1001 fps color-bar fixture verified moving crop frames and fit background at preview and full portrait resolutions. A 2× shot and a 0.5× shot produced 120 frames with four seconds of audio and video. The same checks passed with NVENC and CPU encoding. |
| Audio and color | Test tones verified that music played under a muted source shot and looped through the edit. A tagged 10-bit HLG fixture and a 90° rotated copy produced correctly oriented BT.709 proxies. |
| Edit state | API checks verified favorite and exclusion handling, unchanged locked clips after regeneration, valid replacement timing, and rejection of stale revisions and invalid trims. Chrome checks covered project creation, upload, folder browsing, playback, portrait framing controls, split, undo/redo, save, music playback, render, and reload. |

These runs establish the ingest, edit, and export path on the available hardware. Suggestion recall against a human-labeled flight library, additional recording modes, and Gyroflow compatibility still require representative footage and review.
