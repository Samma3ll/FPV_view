export type DroneStatus = "ready" | "maintenance" | "grounded" | "retired";
export type BackupType = "diff_all" | "diff" | "dump_all" | "dump" | "custom";

export const DRONE_CLASSES = [
  '5" Freestyle',
  '3.5" Freestyle',
  '2.5" Freestyle',
  '3.5" Sub-250',
  '3" Cinewhoop',
  "Tinywhoop",
  '7" Long Range',
  "Toothpick",
  "Fixed Wing",
  "Other",
] as const;

export const CONSUMABLE_CATEGORIES = [
  "Props",
  "Batteries",
  "Straps & Pads",
  "Arms & Frame",
  "Motors",
  "Antennas",
  "Hardware & Screws",
  "Electronics",
  "Other",
] as const;

export const CONSUMABLE_UNITS = ["pcs", "sets", "pairs", "packs", "rolls", "bottles"] as const;

export type ElectronicKind = "fc" | "vtx" | "camera" | "esc" | "receiver" | "gps" | "other";
export type ElectronicState = "good" | "issue" | "faulty" | "retired";

export const ELECTRONIC_KINDS: Record<ElectronicKind, { label: string; short: string }> = {
  fc: { label: "Flight Controller", short: "FC" },
  vtx: { label: "VTX / Video", short: "VTX" },
  camera: { label: "Camera", short: "Cam" },
  esc: { label: "ESC", short: "ESC" },
  receiver: { label: "Receiver", short: "RX" },
  gps: { label: "GPS", short: "GPS" },
  other: { label: "Other", short: "Other" },
};

export const ELECTRONIC_STATES: Record<ElectronicState, { label: string; short: string; tone: "ready" | "warn" | "danger" | "muted" }> = {
  good: { label: "Working", short: "Working", tone: "ready" },
  issue: { label: "Has Issue", short: "Issue", tone: "warn" },
  faulty: { label: "Needs Repair", short: "Faulty", tone: "danger" },
  retired: { label: "Dead / Retired", short: "Dead", tone: "muted" },
};

export const STATUS_META: Record<DroneStatus, { label: string; short: string; tone: "ready" | "warn" | "danger" | "muted" }> = {
  ready: { label: "Airworthy", short: "Ready", tone: "ready" },
  maintenance: { label: "On Bench", short: "Bench", tone: "warn" },
  grounded: { label: "Grounded / Crash", short: "Grounded", tone: "danger" },
  retired: { label: "Retired", short: "Retired", tone: "muted" },
};

export type DroneSpecs = {
  frame: string;
  fc: string;
  fc_target: string;
  esc: string;
  motors: string;
  vtx: string;
  camera: string;
  receiver: string;
  battery_spec: string;
  prop_size: string;
  weight_g: number | null;
};

export const emptySpecs: DroneSpecs = {
  frame: "",
  fc: "",
  fc_target: "",
  esc: "",
  motors: "",
  vtx: "",
  camera: "",
  receiver: "",
  battery_spec: "",
  prop_size: "",
  weight_g: null,
};

export type BackupMeta = {
  manufacturer_id?: string;
  line_count?: number;
  command_count?: number;
  sections?: string[];
  pid_profiles?: string[];
  rate_profiles?: string[];
  sha?: string;
  portable_stripped?: number;
  portable_lines?: number;
};

export type BetaflightBackup = {
  id: string;
  drone_id: string;
  label: string;
  backup_type: BackupType;
  bf_version: string;
  board_target: string;
  mcu: string;
  craft_name: string;
  fc_label: string;
  notes: string;
  meta: BackupMeta;
  is_primary: boolean;
  created: number;
  content?: string;
  drone_name?: string;
  drone_status?: DroneStatus;
};

export type BlackboxLog = {
  id: string;
  drone_id: string;
  filename: string;
  size: number;
  sha256: string;
  source: "usb_msp" | "upload";
  firmware: string;
  craft_name: string;
  sessions: number;
  logged_at: string;
  notes: string;
  meta: Record<string, string>;
  created: number;
  download_url: string;
};

export type ElectronicIssue = {
  id: string;
  electronic_id: string;
  summary: string;
  resolved: boolean;
  created: number;
  resolved_at: number | null;
};

export type Electronic = {
  id: string;
  name: string;
  kind: ElectronicKind;
  state: ElectronicState;
  drone_id: string | null;
  drone_name: string | null;
  serial: string;
  spec: string;
  vendor: string;
  purchase_url: string;
  cost: number | null;
  location: string;
  notes: string;
  issues: ElectronicIssue[];
  open_issue_count: number;
  created: number;
  updated: number;
};

export type Drone = {
  id: string;
  name: string;
  callsign: string;
  category: string;
  status: DroneStatus;
  specs: DroneSpecs;
  notes: string;
  flights: number;
  last_flown: string;
  photo: string | null;
  created: number;
  updated: number;
  backup_count: number;
  primary_backup: BetaflightBackup | null;
  latest_backup: BetaflightBackup | null;
  consumable_ids: string[];
  consumable_count: number;
  electronic_ids?: string[];
  electronic_count?: number;
  electronic_issue_count?: number;
  blackbox_count?: number;
  backups?: BetaflightBackup[];
  blackbox_logs?: BlackboxLog[];
  electronics?: Electronic[];
};

export type Consumable = {
  id: string;
  name: string;
  category: string;
  quantity: number;
  unit: string;
  min_qty: number;
  spec: string;
  vendor: string;
  reorder_url: string;
  unit_cost: number | null;
  location: string;
  notes: string;
  drone_ids: string[];
  low_stock: boolean;
  created: number;
  updated: number;
};

export type OverviewProject = {
  id: string;
  created: number;
  updated: number;
  video_count: number;
  active_jobs: number;
  settings: {
    name: string;
    workflow: "auto" | "manual";
    style: "cinematic" | "freestyle" | "mixed";
    formats: ("landscape" | "portrait")[];
    drone_id?: string | null;
  };
};

export type Overview = {
  projects: OverviewProject[];
  active_jobs: number;
  fleet: {
    total: number;
    ready: number;
    maintenance: number;
    grounded: number;
    retired: number;
    without_backup: number;
  };
  drones: Drone[];
  backups: {
    total: number;
    recent: BetaflightBackup[];
  };
  consumables: {
    total_skus: number;
    total_units: number;
    low_stock_count: number;
    out_of_stock_count: number;
    total_value: number;
    low_stock_items: Consumable[];
  };
  electronics?: {
    total: number;
    installed: number;
    spare: number;
    working: number;
    attention_count: number;
    attention_items: Electronic[];
  };
};

export function backupTypeLabel(type: BackupType) {
  switch (type) {
    case "diff_all": return "diff all";
    case "diff": return "diff";
    case "dump_all": return "dump all";
    case "dump": return "dump";
    default: return "CLI snippet";
  }
}

export function formatDate(epochSeconds: number) {
  if (!epochSeconds) return "—";
  return new Date(epochSeconds * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function formatDateTime(epochSeconds: number) {
  if (!epochSeconds) return "—";
  return new Date(epochSeconds * 1000).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

export async function copyToClipboard(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  document.execCommand("copy");
  document.body.removeChild(area);
}

const PORTABLE_SKIP_PREFIXES = [
  "board_name ",
  "manufacturer_id ",
  "mcu_id ",
  "signature",
  "resource ",
  "timer ",
  "dma ",
  "mixer ",
  "mmix ",
  "smix ",
];

const PORTABLE_SKIP_SET_KEYS = new Set([
  "gyro_1_bustype", "gyro_1_spibus", "gyro_1_i2cbus", "gyro_1_i2c_address",
  "gyro_1_sensor_align", "gyro_1_align_roll", "gyro_1_align_pitch", "gyro_1_align_yaw",
  "gyro_2_bustype", "gyro_2_spibus", "gyro_2_sensor_align",
  "gyro_2_align_roll", "gyro_2_align_pitch", "gyro_2_align_yaw",
  "align_board_roll", "align_board_pitch", "align_board_yaw",
  "baro_bustype", "baro_spi_device", "baro_i2c_device", "baro_i2c_address",
  "mag_bustype", "mag_spi_device", "mag_i2c_device", "mag_i2c_address",
  "flash_spi_bus", "max7456_spi_bus", "sdcard_mode", "sdcard_spi_bus", "sdcard_dma",
  "blackbox_device", "adc_device", "system_hse_mhz", "pinio_config", "pinio_box",
  "current_meter", "battery_meter", "ibata_scale", "ibata_offset", "vbat_scale",
]);

export function buildPortableCli(content: string) {
  const lines = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const kept = [
    "# FPV View — Portable FC Swap Restore",
    "# Hardware-specific directives (board_name, mcu_id, resource, timer, dma, gyro/board alignment, SPI/I2C buses) were omitted.",
    "# Verify UART ports, motor order/direction, and gyro alignment after pasting into Betaflight CLI.",
    "",
  ];
  let stripped = 0;
  for (const raw of lines) {
    const trimmed = raw.trim();
    const lower = trimmed.toLowerCase();
    if (!trimmed) {
      kept.push(raw);
      continue;
    }
    if (PORTABLE_SKIP_PREFIXES.some(prefix => lower.startsWith(prefix))) {
      stripped += 1;
      continue;
    }
    if (lower.startsWith("set ")) {
      const match = lower.match(/^set\s+([a-z0-9_]+)\s*=/);
      if (match && PORTABLE_SKIP_SET_KEYS.has(match[1])) {
        stripped += 1;
        continue;
      }
    }
    kept.push(raw);
  }
  return { text: `${kept.join("\n").trimEnd()}\n`, stripped };
}

export function previewParseBetaflight(content: string) {
  const lines = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let backupType: BackupType = "custom";
  let bfVersion = "";
  let boardTarget = "";
  let mcu = "";
  let craftName = "";
  let commands = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const lower = line.toLowerCase();
    if (backupType === "custom") {
      if (lower === "# diff all" || lower === "diff all") backupType = "diff_all";
      else if (lower === "# diff" || lower === "diff") backupType = "diff";
      else if (lower === "# dump all" || lower === "dump all") backupType = "dump_all";
      else if (lower === "# dump" || lower === "dump") backupType = "dump";
    }
    if (!bfVersion && line.startsWith("#")) {
      const match = line.match(/(?:Betaflight|INAV|EmuFlight)\s*\/\s*([^\s(]+)(?:\s*\([^)]+\))?\s+([0-9]+\.[0-9]+[^\s]*)/i);
      if (match) { mcu = match[1]; bfVersion = match[2]; }
    }
    if (!craftName && line.startsWith("#")) {
      const match = line.match(/^#\s*name:\s*(.+)$/i);
      if (match) craftName = match[1].trim();
    }
    if (line.startsWith("#")) continue;
    commands += 1;
    if (lower.startsWith("board_name ")) boardTarget = line.split(/\s+/, 2)[1] ?? "";
    if (!craftName && lower.startsWith("set ")) {
      const match = line.match(/^set\s+(?:craft_name|name)\s*=\s*(.+)$/i);
      if (match) craftName = match[1].trim();
    }
  }
  return { backupType, bfVersion, boardTarget, mcu, craftName, commands, lines: lines.length };
}

export type DiffRow = { kind: "same" | "add" | "del"; line: string };

export function computeCliDiff(older: string, newer: string): { rows: DiffRow[]; added: number; removed: number } {
  const a = older.replace(/\r\n/g, "\n").split("\n");
  const b = newer.replace(/\r\n/g, "\n").split("\n");
  // Fast set-aware LCS for typical Betaflight diff sizes (up to ~1500 lines), fallback for huge full dumps
  if (a.length * b.length > 2_500_000) {
    const setA = new Set(a);
    const setB = new Set(b);
    const rows: DiffRow[] = [];
    let added = 0, removed = 0;
    for (const line of a) {
      if (!setB.has(line)) { rows.push({ kind: "del", line }); removed += 1; }
    }
    for (const line of b) {
      if (!setA.has(line)) { rows.push({ kind: "add", line }); added += 1; }
    }
    return { rows, added, removed };
  }
  const m = a.length;
  const n = b.length;
  const dp = new Uint32Array((m + 1) * (n + 1));
  const width = n + 1;
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i * width + j] = a[i] === b[j]
        ? dp[(i + 1) * width + (j + 1)] + 1
        : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)]);
    }
  }
  const rows: DiffRow[] = [];
  let i = 0, j = 0, added = 0, removed = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      rows.push({ kind: "same", line: a[i] });
      i += 1; j += 1;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
      rows.push({ kind: "del", line: a[i] });
      removed += 1; i += 1;
    } else {
      rows.push({ kind: "add", line: b[j] });
      added += 1; j += 1;
    }
  }
  while (i < m) { rows.push({ kind: "del", line: a[i++] }); removed += 1; }
  while (j < n) { rows.push({ kind: "add", line: b[j++] }); added += 1; }
  return { rows, added, removed };
}
