# FPV View

FPV View is a local-first FPV pilot command center and video editor. It combines a **Homepage** dashboard, a **Drone Hangar** (fleet catalogue, hardware build sheets, consumables inventory, and Betaflight CLI backups for fast flight controller swaps), and a GPU-accelerated **Video Editor** with direct **SMB / NFS NAS share** support.

Open [FPV View](http://127.0.0.1:8765) on the Docker host once started.

## Highlights

- **Homepage Dashboard**: Fleet readiness at a glance, recent edit projects, low-stock consumables watchlist with quick restock buttons, and one-click access to recent Betaflight backups.
- **Drone Hangar & Build Sheets**: Catalogue your quads with photos, status (`Airworthy`, `On Bench`, `Grounded`, `Retired`), flight counter, and full component specs (frame, FC, board target, ESC, motors, VTX, camera, receiver, battery, props, weight, and bench notes).
- **Betaflight CLI Backups & Fast FC Swaps**:
  - **Direct USB Pull (`diff all` / `dump all`)**: Pull a read-only CLI backup straight from your flight controller over USB via Web Serial (Chrome/Edge on `http://127.0.0.1:8765`, with board-target mismatch protection and clean CLI exit) — no Betaflight Configurator or Docker USB passthrough required.
  - Upload or paste `diff all`, `diff`, `dump all`, or `dump` outputs — automatically parses Betaflight version, board target, MCU, craft name, and config sections.
  - Pin a **Golden Restore** snapshot per quad.
  - Switch between **Same FC (Full Restore)** and **Different FC Swap (Portable Tune)** mode (automatically strips board-specific `board_name`, `resource`, `timer`, `dma`, gyro alignment, and SPI/I2C bus lines for safe cross-FC restoration).
  - Built-in line-by-line **Diff Viewer** to compare any two backups of a quad, plus one-click copy and `.txt` download.
- **Blackbox Flight Logs & Verified Flash Erase**:
  - Pull onboard Betaflight Blackbox Dataflash logs directly over USB (`MSP_DATAFLASH_SUMMARY` / `MSP_DATAFLASH_READ` via Web Serial) with live progress, automatic `.bbl` header parsing (flight count, firmware, craft name), SHA-256 disk verification, and confirmed `MSP_DATAFLASH_ERASE` flash cleanup only after the log is verified saved.
  - Also supports manual `.bbl`/`.bfl` file uploads and one-click FC reboot to USB Mass Storage (`msc`).
- **Consumables & Spares Inventory**: Track props, LiPos, straps, arms, motors, antennas, and hardware with low-stock alerts, storage bins, reorder links, quick `-1` / `+1` / `+5` stock adjusters, and drone compatibility linking.
- **Local Video Editor**:
  - Separate landscape (`16:9`) and portrait (`9:16`) timelines with Auto (local OpenCV motion + optional Ollama vision model + DJI orientation telemetry) and Manual marking workflows.
  - **Direct SMB & NFS NAS Editing**: Connect to SMB/CIFS or NFS shares on your NAS directly from the editor (`NAS Shares` or `Browse folder`) and edit footage in place without duplicating files.

## Run on Windows with Docker Desktop

From this directory, copy `.env.example` to `.env` if needed, then build and start the GPU-enabled stack (tested with RTX 4070):

```powershell
docker compose -f compose.yaml -f compose.gpu.yaml --profile vision up --build -d --wait
docker compose exec -T vision ollama pull qwen3-vl:4b-instruct
```

The model download is only needed on first setup. For footage processing without a GPU or vision model, start with:

```powershell
docker compose up --build -d --wait
```

and select **Motion only** in project settings.

### Storage & NAS Shares

- Projects, hangar fleet, Betaflight backups, consumables, uploads, proxies, and exports are persisted in the `fpv-view_workspace` Docker volume.
- Local folder imports mount `FPV_IMPORT_DIR` (defaults to `./imports`) read-only into `/imports`.
- SMB and NFS NAS shares configured in the UI are mounted read-only by default inside `app` and `worker` under `/mnt/nas/<share_id>` (using `cifs-utils` and `nfs-common` with `SYS_ADMIN` for mounting and `DAC_READ_SEARCH` required by the SMB helper). SMB credentials are never returned by the API and are passed to `mount.cifs` via ephemeral `0600` files.

## Open from another device on the LAN

Set `FPV_LAN_IP` in `.env` to your PC's IPv4 address on a trusted local network and enable the `lan` profile:

```powershell
docker compose -f compose.yaml -f compose.gpu.yaml --profile vision --profile lan up --build -d --wait
```

> Note: Devices that can reach `FPV_LAN_IP` can open and edit projects and hangar records without signing in. Only enable `--profile lan` on a trusted private network.

## Development

Frontend (`ui/`):

```powershell
cd ui
npm ci
npm run build
```

Backend (`fpv/`): FastAPI + SQLite (WAL mode) + background worker (`python -m fpv.worker`).
