import { webSerialSupport } from "./bf-serial";

const MSP_API_VERSION = 1;
const MSP_FC_VARIANT = 2;
const MSP_FC_VERSION = 3;
const MSP_BOARD_INFO = 4;
const MSP_NAME = 10;
const MSP_DATAFLASH_SUMMARY = 70;
const MSP_DATAFLASH_READ = 71;
const MSP_DATAFLASH_ERASE = 72;

export type DataflashSummary = {
  ready: boolean;
  supported: boolean;
  sectors: number;
  totalSize: number;
  usedSize: number;
};

export type FcIdentity = {
  variant: string;
  fcVersion: string;
  apiVersion: string;
  apiMajor: number;
  apiMinor: number;
  boardId: string;
  boardName: string;
  craftName: string;
  dataflash: DataflashSummary;
};

export type DataflashReadProgress = {
  bytesRead: number;
  totalBytes: number;
  bytesPerSec: number;
};

export type DataflashReadResult = {
  data: Uint8Array;
  sha256: string;
  durationMs: number;
};

interface WebSerialPort {
  open(options: { baudRate: number; bufferSize?: number }): Promise<void>;
  close(): Promise<void>;
  setSignals?(signals: { dataTerminalReady?: boolean; requestToSend?: boolean }): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

interface WebSerial {
  requestPort(options?: { filters?: { usbVendorId?: number; usbProductId?: number }[] }): Promise<WebSerialPort>;
}

function getWebSerial(): WebSerial | null {
  if (typeof navigator === "undefined") return null;
  return (navigator as Navigator & { serial?: WebSerial }).serial ?? null;
}

export function crc8DvbS2(data: Uint8Array, start = 0, end = data.length): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc ^= data[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x80) ? (((crc << 1) ^ 0xd5) & 0xff) : ((crc << 1) & 0xff);
    }
  }
  return crc;
}

export function encodeMspV2(cmd: number, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
  const len = payload.length;
  const frame = new Uint8Array(9 + len);
  frame[0] = 0x24; // '$'
  frame[1] = 0x58; // 'X'
  frame[2] = 0x3c; // '<'
  frame[3] = 0x00; // flag
  frame[4] = cmd & 0xff;
  frame[5] = (cmd >> 8) & 0xff;
  frame[6] = len & 0xff;
  frame[7] = (len >> 8) & 0xff;
  if (len > 0) frame.set(payload, 8);
  frame[8 + len] = crc8DvbS2(frame, 3, 8 + len);
  return frame;
}

export type MspFrame = {
  cmd: number;
  payload: Uint8Array;
  error: boolean;
};

type ParseState =
  | "IDLE"
  | "HEADER_START"
  | "V1_DIR"
  | "V1_LEN"
  | "V1_CMD"
  | "V1_JUMBO_LO"
  | "V1_JUMBO_HI"
  | "V1_PAYLOAD"
  | "V1_CRC"
  | "V2_DIR"
  | "V2_FLAG"
  | "V2_CMD_LO"
  | "V2_CMD_HI"
  | "V2_LEN_LO"
  | "V2_LEN_HI"
  | "V2_PAYLOAD"
  | "V2_CRC";

export class MspParser {
  private state: ParseState = "IDLE";
  private error = false;
  private cmd = 0;
  private len = 0;
  private offset = 0;
  private payload = new Uint8Array(0);
  private checksum = 0;
  private isJumbo = false;
  private onFrame: (frame: MspFrame) => void;

  constructor(onFrame: (frame: MspFrame) => void) {
    this.onFrame = onFrame;
  }

  private crc8Byte(byte: number) {
    this.checksum ^= byte;
    for (let i = 0; i < 8; i++) {
      this.checksum = (this.checksum & 0x80) ? (((this.checksum << 1) ^ 0xd5) & 0xff) : ((this.checksum << 1) & 0xff);
    }
  }

  feed(chunk: Uint8Array) {
    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i];
      switch (this.state) {
        case "IDLE":
          if (b === 0x24) this.state = "HEADER_START"; // '$'
          break;
        case "HEADER_START":
          if (b === 0x58) this.state = "V2_DIR"; // 'X'
          else if (b === 0x4d) this.state = "V1_DIR"; // 'M'
          else this.state = b === 0x24 ? "HEADER_START" : "IDLE";
          break;

        // MSP v1 (with jumbo frame support)
        case "V1_DIR":
          if (b === 0x3e || b === 0x21) { // '>' or '!'
            this.error = b === 0x21;
            this.state = "V1_LEN";
          } else {
            this.state = "IDLE";
          }
          break;
        case "V1_LEN":
          this.len = b;
          this.isJumbo = b === 255;
          this.checksum = b;
          this.state = "V1_CMD";
          break;
        case "V1_CMD":
          this.cmd = b;
          this.checksum ^= b;
          this.offset = 0;
          if (this.isJumbo) {
            this.state = "V1_JUMBO_LO";
          } else if (this.len === 0) {
            this.payload = new Uint8Array(0);
            this.state = "V1_CRC";
          } else {
            this.payload = new Uint8Array(this.len);
            this.state = "V1_PAYLOAD";
          }
          break;
        case "V1_JUMBO_LO":
          this.len = b;
          this.checksum ^= b;
          this.state = "V1_JUMBO_HI";
          break;
        case "V1_JUMBO_HI":
          this.len |= b << 8;
          this.checksum ^= b;
          this.payload = new Uint8Array(this.len);
          this.offset = 0;
          this.state = this.len === 0 ? "V1_CRC" : "V1_PAYLOAD";
          break;
        case "V1_PAYLOAD":
          this.payload[this.offset++] = b;
          this.checksum ^= b;
          if (this.offset >= this.len) this.state = "V1_CRC";
          break;
        case "V1_CRC":
          if (b === (this.checksum & 0xff)) {
            this.onFrame({ cmd: this.cmd, payload: this.payload, error: this.error });
          }
          this.state = "IDLE";
          break;

        // MSP v2
        case "V2_DIR":
          if (b === 0x3e || b === 0x21) {
            this.error = b === 0x21;
            this.checksum = 0;
            this.state = "V2_FLAG";
          } else {
            this.state = "IDLE";
          }
          break;
        case "V2_FLAG":
          this.crc8Byte(b);
          this.state = "V2_CMD_LO";
          break;
        case "V2_CMD_LO":
          this.cmd = b;
          this.crc8Byte(b);
          this.state = "V2_CMD_HI";
          break;
        case "V2_CMD_HI":
          this.cmd |= b << 8;
          this.crc8Byte(b);
          this.state = "V2_LEN_LO";
          break;
        case "V2_LEN_LO":
          this.len = b;
          this.crc8Byte(b);
          this.state = "V2_LEN_HI";
          break;
        case "V2_LEN_HI":
          this.len |= b << 8;
          this.crc8Byte(b);
          this.payload = new Uint8Array(this.len);
          this.offset = 0;
          this.state = this.len === 0 ? "V2_CRC" : "V2_PAYLOAD";
          break;
        case "V2_PAYLOAD":
          this.payload[this.offset++] = b;
          this.crc8Byte(b);
          if (this.offset >= this.len) this.state = "V2_CRC";
          break;
        case "V2_CRC":
          if (b === this.checksum) {
            this.onFrame({ cmd: this.cmd, payload: this.payload, error: this.error });
          }
          this.state = "IDLE";
          break;
      }
    }
  }
}

export function parseDataflashSummary(payload: Uint8Array): DataflashSummary {
  if (payload.length < 13) {
    throw new Error("Unexpected MSP_DATAFLASH_SUMMARY response length");
  }
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const flags = view.getUint8(0);
  return {
    ready: (flags & 1) !== 0,
    supported: (flags & 2) !== 0,
    sectors: view.getUint32(1, true),
    totalSize: view.getUint32(5, true),
    usedSize: view.getUint32(9, true),
  };
}

export function parseDataflashReadChunk(
  payload: Uint8Array,
  expectedAddress: number,
  useLegacyFormat: boolean,
): Uint8Array {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  if (payload.length < (useLegacyFormat ? 4 : 7)) {
    throw new Error("Truncated MSP_DATAFLASH_READ response");
  }
  const replyAddress = view.getUint32(0, true);
  if (replyAddress !== expectedAddress) {
    throw new Error(`Flash address mismatch (got ${replyAddress}, expected ${expectedAddress})`);
  }
  if (useLegacyFormat) {
    return payload.subarray(4);
  }
  const dataSize = view.getUint16(4, true);
  const isCompressed = view.getUint8(6);
  if (isCompressed !== 0) {
    throw new Error("Flight controller returned compressed flash data unexpectedly");
  }
  if (7 + dataSize > payload.length) {
    throw new Error("Flash chunk size exceeded packet length");
  }
  return payload.subarray(7, 7 + dataSize);
}

function decodeAscii(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes).replace(/\0+$/, "").trim();
}

function parseBoardInfo(payload: Uint8Array): { boardId: string; boardName: string } {
  const boardId = payload.length >= 4 ? decodeAscii(payload.subarray(0, 4)) : "";
  let boardName = "";
  if (payload.length > 9) {
    const targetNameLen = payload[8];
    const targetEnd = 9 + targetNameLen;
    const targetName = targetEnd <= payload.length ? decodeAscii(payload.subarray(9, targetEnd)) : "";
    let parsedBoard = "";
    if (targetEnd < payload.length) {
      const boardNameLen = payload[targetEnd];
      const boardEnd = targetEnd + 1 + boardNameLen;
      if (boardEnd <= payload.length) {
        parsedBoard = decodeAscii(payload.subarray(targetEnd + 1, boardEnd));
      }
    }
    boardName = parsedBoard || targetName;
  }
  return { boardId, boardName };
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  if (!crypto.subtle) {
    throw new Error("Secure Web Crypto API is unavailable for checksum verification.");
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const hashBuffer = await crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(hashBuffer), b => b.toString(16).padStart(2, "0")).join("");
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function friendlyMspError(reason: unknown): Error {
  if (reason instanceof DOMException) {
    if (reason.name === "NetworkError" || reason.name === "InvalidStateError") {
      return new Error("Could not open the USB port. Close or disconnect Betaflight Configurator first, then try again.");
    }
    if (reason.name === "SecurityError") {
      return new Error("Browser denied access to the serial port.");
    }
    if (reason.name === "AbortError") {
      return new Error("Operation cancelled.");
    }
  }
  return reason instanceof Error ? reason : new Error(String(reason));
}

class MspTimeoutError extends Error {}

export class MspSession {
  private port: WebSerialPort;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private parser: MspParser;
  private readLoop: Promise<void> | null = null;
  private closed = false;
  private disconnected: Error | null = null;
  private pending: {
    cmd: number;
    resolve: (frame: MspFrame) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  public identity: FcIdentity | null = null;

  private constructor(port: WebSerialPort) {
    this.port = port;
    this.parser = new MspParser(frame => {
      if (this.pending && this.pending.cmd === frame.cmd) {
        const waiter = this.pending;
        this.pending = null;
        clearTimeout(waiter.timer);
        if (frame.error) {
          waiter.reject(new Error(`Flight controller rejected MSP command ${frame.cmd}`));
        } else {
          waiter.resolve(frame);
        }
      }
    });
  }

  /**
   * Opens a Web Serial MSP session to a Betaflight FC and queries its identity + dataflash summary.
   * Returns `null` if the user cancels the browser's port picker.
   */
  static async connect(): Promise<MspSession | null> {
    const support = webSerialSupport();
    if (!support.supported) throw new Error(support.reason);
    const serial = getWebSerial()!;

    let port: WebSerialPort;
    try {
      port = await serial.requestPort();
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === "NotFoundError") return null;
      throw friendlyMspError(reason);
    }

    const session = new MspSession(port);
    try {
      await port.open({ baudRate: 115200, bufferSize: 65536 });
      await port.setSignals?.({ dataTerminalReady: true, requestToSend: false }).catch(() => {});
      await sleep(160);

      if (!port.readable || !port.writable) {
        throw new Error("Flight controller serial streams are unavailable.");
      }
      session.reader = port.readable.getReader();
      session.writer = port.writable.getWriter();
      session.startReadLoop();

      const api = await session.request(MSP_API_VERSION, undefined, 2200);
      const apiMajor = api.payload[1] ?? 0;
      const apiMinor = api.payload[2] ?? 0;

      // The session has one response waiter, so serialize identity requests.
      const variantRes = await session.request(MSP_FC_VARIANT, undefined, 1500).catch(() => null);
      const versionRes = await session.request(MSP_FC_VERSION, undefined, 1500).catch(() => null);
      const boardRes = await session.request(MSP_BOARD_INFO, undefined, 1500).catch(() => null);
      const nameRes = await session.request(MSP_NAME, undefined, 1500).catch(() => null);
      const summaryRes = await session.request(MSP_DATAFLASH_SUMMARY, undefined, 2000).catch(() => null);

      if (!summaryRes) {
        throw new Error("Could not read Blackbox dataflash status from this flight controller.");
      }

      const variant = variantRes ? decodeAscii(variantRes.payload) : "BTFL";
      const fcVersion = versionRes && versionRes.payload.length >= 3
        ? `${versionRes.payload[0]}.${versionRes.payload[1]}.${versionRes.payload[2]}`
        : "";
      const { boardId, boardName } = boardRes
        ? parseBoardInfo(boardRes.payload)
        : { boardId: "", boardName: "" };
      const craftName = nameRes ? decodeAscii(nameRes.payload) : "";
      const dataflash = parseDataflashSummary(summaryRes.payload);

      session.identity = {
        variant,
        fcVersion,
        apiVersion: `${apiMajor}.${apiMinor}`,
        apiMajor,
        apiMinor,
        boardId,
        boardName,
        craftName,
        dataflash,
      };
      return session;
    } catch (reason) {
      await session.close();
      throw friendlyMspError(reason);
    }
  }

  private startReadLoop() {
    this.readLoop = (async () => {
      let failure = new Error("USB serial connection disconnected.");
      try {
        while (!this.closed && this.reader) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            this.parser.feed(value);
          }
        }
      } catch (err) {
        failure = friendlyMspError(err);
      } finally {
        if (!this.closed) this.disconnected = failure;
        if (!this.closed && this.pending) {
          const waiter = this.pending;
          this.pending = null;
          clearTimeout(waiter.timer);
          waiter.reject(failure);
        }
      }
    })();
  }

  async request(cmd: number, payload?: Uint8Array, timeoutMs = 2000): Promise<MspFrame> {
    if (this.disconnected) throw this.disconnected;
    if (this.closed || !this.writer) throw new Error("USB serial connection is closed.");
    if (this.pending) throw new Error("Another MSP request is already in progress.");

    const frame = encodeMspV2(cmd, payload);
    return new Promise<MspFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending === waiter) {
          this.pending = null;
          reject(new MspTimeoutError(`Flight controller timed out on MSP command ${cmd}. Make sure it is running Betaflight (not DFU or CLI).`));
        }
      }, timeoutMs);
      const waiter = { cmd, resolve, reject, timer };
      this.pending = waiter;
      this.writer!.write(frame).catch(err => {
        if (this.pending === waiter) {
          this.pending = null;
          clearTimeout(timer);
          reject(friendlyMspError(err));
        }
      });
    });
  }

  async getDataflashSummary(): Promise<DataflashSummary> {
    const res = await this.request(MSP_DATAFLASH_SUMMARY, undefined, 2500);
    const summary = parseDataflashSummary(res.payload);
    if (this.identity) this.identity.dataflash = summary;
    return summary;
  }

  async readDataflash(
    options: {
      onProgress?: (progress: DataflashReadProgress) => void;
      signal?: AbortSignal;
    } = {},
  ): Promise<DataflashReadResult> {
    const { onProgress, signal } = options;
    const summary = await this.getDataflashSummary();
    if (!summary.supported || summary.totalSize === 0) {
      throw new Error("This flight controller does not report an onboard Blackbox Dataflash chip.");
    }
    if (!summary.ready) {
      throw new Error("Onboard Blackbox flash is currently busy (erasing or initializing). Try again in a moment.");
    }
    if (summary.usedSize === 0) {
      throw new Error("Onboard Blackbox flash is empty (0 bytes used).");
    }

    const useLegacy = Boolean(
      this.identity && (this.identity.apiMajor < 1 || (this.identity.apiMajor === 1 && this.identity.apiMinor < 41)),
    );
    const totalBytes = summary.usedSize;
    const blockSize = useLegacy ? 128 : 4096;
    const chunks: Uint8Array[] = [];
    let address = 0;
    const startedAt = performance.now();
    let lastEmit = 0;

    onProgress?.({ bytesRead: 0, totalBytes, bytesPerSec: 0 });

    while (address < totalBytes) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

      const remaining = totalBytes - address;
      const ask = Math.min(blockSize, remaining);
      const reqPayload = useLegacy ? new Uint8Array(4) : new Uint8Array(7);
      const reqView = new DataView(reqPayload.buffer);
      reqView.setUint32(0, address, true);
      if (!useLegacy) {
        reqView.setUint16(4, ask, true);
        reqView.setUint8(6, 0); // allowCompression = 0 (raw .bbl bytes)
      }

      let chunkData: Uint8Array | null = null;
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        try {
          const reply = await this.request(MSP_DATAFLASH_READ, reqPayload, 2500);
          chunkData = parseDataflashReadChunk(reply.payload, address, useLegacy);
          break;
        } catch (err) {
          lastErr = err;
          await sleep(100, signal);
        }
      }
      if (!chunkData) throw friendlyMspError(lastErr);
      if (chunkData.length === 0) {
        throw new Error(`Incomplete Blackbox download (${address} of ${totalBytes} bytes). FC flash was not erased.`);
      }
      if (!useLegacy && chunkData.length > ask) {
        throw new Error("Flight controller returned more Blackbox bytes than requested.");
      }

      // Legacy reads always return 128 bytes, including padding on the last block.
      const copy = new Uint8Array(Math.min(chunkData.length, remaining));
      copy.set(chunkData.subarray(0, copy.length));
      chunks.push(copy);
      address += copy.length;

      const now = performance.now();
      if (now - lastEmit >= 120 || address >= totalBytes) {
        lastEmit = now;
        const elapsedSec = Math.max(0.05, (now - startedAt) / 1000);
        onProgress?.({
          bytesRead: Math.min(address, totalBytes),
          totalBytes,
          bytesPerSec: Math.round(address / elapsedSec),
        });
      }
    }

    const totalCollected = chunks.reduce((acc, item) => acc + item.length, 0);
    if (totalCollected !== totalBytes) {
      throw new Error(`Incomplete Blackbox download (${totalCollected} of ${totalBytes} bytes). FC flash was not erased.`);
    }
    const combined = new Uint8Array(totalCollected);
    let writeAt = 0;
    for (const part of chunks) {
      combined.set(part, writeAt);
      writeAt += part.length;
    }

    const sha256 = await sha256Hex(combined);
    return {
      data: combined,
      sha256,
      durationMs: Math.round(performance.now() - startedAt),
    };
  }

  async eraseDataflash(
    options: {
      onProgress?: (elapsedSec: number) => void;
      signal?: AbortSignal;
    } = {},
  ): Promise<DataflashSummary> {
    const { onProgress, signal } = options;
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    await this.request(MSP_DATAFLASH_ERASE, undefined, 4000);
    const startedAt = performance.now();
    const deadline = startedAt + 120_000;

    await sleep(500, signal);
    while (performance.now() < deadline) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const elapsedSec = Math.max(1, Math.round((performance.now() - startedAt) / 1000));
      onProgress?.(elapsedSec);
      try {
        const summary = await this.getDataflashSummary();
        if (summary.ready && summary.usedSize === 0) {
          return summary;
        }
      } catch (reason) {
        if (this.closed || this.disconnected || !(reason instanceof MspTimeoutError)) throw reason;
        // Some SPI flash chips briefly pause MSP replies while bulk erasing; keep polling.
      }
      await sleep(500, signal);
    }
    throw new Error("Timed out waiting for flash erase to finish. Check the FC before flying.");
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.pending) {
      const waiter = this.pending;
      this.pending = null;
      clearTimeout(waiter.timer);
      waiter.reject(new Error("USB session closed."));
    }
    try { await this.reader?.cancel(); } catch { /* ignore */ }
    try { this.reader?.releaseLock(); } catch { /* ignore */ }
    try { this.writer?.releaseLock(); } catch { /* ignore */ }
    await this.readLoop?.catch(() => {});
    try { await this.port.close(); } catch { /* ignore */ }
  }
}
