export type CliPullCommand = "diff all" | "diff" | "dump all";

export type UsbPullStage = "selecting" | "opening" | "entering_cli" | "reading" | "closing";

export type UsbPullProgress = {
  stage: UsbPullStage;
  bytes: number;
  lines: number;
};

export type UsbPullResult = {
  command: CliPullCommand;
  content: string;
  bytes: number;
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

export function webSerialSupport(): { supported: true } | { supported: false; reason: string } {
  if (typeof window === "undefined") {
    return { supported: false, reason: "Web Serial is only available in a browser." };
  }
  if (!window.isSecureContext) {
    return { supported: false, reason: "USB pull requires localhost (http://127.0.0.1:8765) or HTTPS." };
  }
  if (!getWebSerial()) {
    return { supported: false, reason: "USB pull requires Chrome, Edge, or Brave (Web Serial API)." };
  }
  return { supported: true };
}

export function cleanBetaflightCliOutput(raw: string, command: CliPullCommand): string {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");

  // Drop CLI entry banner / command echo preamble before the actual output starts.
  let startIndex = 0;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const lower = trimmed.toLowerCase();
    if (
      lower === `# ${command}` ||
      lower === "# diff all" ||
      lower === "# diff" ||
      lower === "# dump all" ||
      lower === "# dump" ||
      lower === "# version" ||
      lower.startsWith("# betaflight /") ||
      lower.startsWith("# inav /")
    ) {
      startIndex = i;
      break;
    }
  }

  let sliced = lines.slice(startIndex);

  // Strip trailing CLI prompts (`#`, `# `) and any echoed `exit` command.
  while (sliced.length > 0) {
    const tail = sliced[sliced.length - 1].trim();
    if (tail === "" || tail === "#" || tail.toLowerCase() === "# exit" || tail.toLowerCase() === "exit") {
      sliced.pop();
    } else {
      break;
    }
  }

  // Filter stray control characters (except tab/newline) that can appear on VCP connect.
  sliced = sliced.map(line => line.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ""));

  const body = sliced.join("\n").trim();
  if (!body) return "";

  const firstLower = sliced[0]?.trim().toLowerCase() ?? "";
  if (!firstLower.startsWith("# diff") && !firstLower.startsWith("# dump")) {
    return `# ${command}\n\n${body}\n`;
  }
  return `${body}\n`;
}

function hasCliPrompt(text: string): boolean {
  const cleaned = text.replace(/\r/g, "");
  return /(?:^|\n)# ?$/.test(cleaned);
}

function looksComplete(text: string, command: CliPullCommand): boolean {
  if (!hasCliPrompt(text)) return false;
  const lower = text.toLowerCase();
  if (command.startsWith("diff") || command.startsWith("dump")) {
    return lower.includes("batch end") || /\nsave\s*\n# ?$/.test(lower);
  }
  return true;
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

function friendlySerialError(reason: unknown): Error {
  if (reason instanceof DOMException) {
    if (reason.name === "NetworkError" || reason.name === "InvalidStateError") {
      return new Error("Could not open the USB port. Disconnect Betaflight Configurator (or any other serial app) and try again.");
    }
    if (reason.name === "SecurityError") {
      return new Error("Browser denied access to the serial port.");
    }
    if (reason.name === "AbortError") {
      return new Error("USB backup cancelled.");
    }
  }
  if (reason instanceof Error) return reason;
  return new Error(String(reason));
}

/**
 * Connects to a Betaflight flight controller over Web Serial, enters CLI mode,
 * captures `diff all` / `diff` / `dump all`, exits CLI cleanly, and returns the cleaned text.
 * Returns `null` if the user cancels the browser's port picker dialog.
 */
export async function pullBetaflightCli(
  command: CliPullCommand = "diff all",
  options: {
    onProgress?: (progress: UsbPullProgress) => void;
    signal?: AbortSignal;
  } = {},
): Promise<UsbPullResult | null> {
  const support = webSerialSupport();
  if (!support.supported) {
    throw new Error(support.reason);
  }
  const serial = getWebSerial()!;
  const { onProgress, signal } = options;

  onProgress?.({ stage: "selecting", bytes: 0, lines: 0 });
  let port: WebSerialPort;
  try {
    port = await serial.requestPort();
  } catch (reason) {
    if (reason instanceof DOMException && reason.name === "NotFoundError") {
      return null;
    }
    throw friendlySerialError(reason);
  }

  const startedAt = performance.now();
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  let opened = false;
  let enteredCli = false;

  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8");

  let buffer = "";
  let totalBytes = 0;
  let lastDataAt = 0;
  let readDone = false;
  let readError: unknown = null;

  const emit = (stage: UsbPullStage) => {
    onProgress?.({
      stage,
      bytes: totalBytes,
      lines: buffer ? buffer.split("\n").length : 0,
    });
  };

  try {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    emit("opening");
    await port.open({ baudRate: 115200, bufferSize: 65536 });
    opened = true;

    // Assert DTR so STM32/AT32 USB VCP firmware knows a terminal is attached.
    await port.setSignals?.({ dataTerminalReady: true, requestToSend: false }).catch(() => {});
    await sleep(160, signal);

    if (!port.readable || !port.writable) {
      throw new Error("Flight controller serial streams are unavailable.");
    }

    reader = port.readable.getReader();
    writer = port.writable.getWriter();

    const readLoop = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            totalBytes += value.byteLength;
            buffer += decoder.decode(value, { stream: true });
            lastDataAt = performance.now();
          }
        }
      } catch (err) {
        readError = err;
      } finally {
        readDone = true;
      }
    })();

    const onAbort = () => {
      void reader?.cancel().catch(() => {});
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      // 1. Enter Betaflight CLI mode by sending '#'.
      emit("entering_cli");
      await writer.write(encoder.encode("#"));

      const cliDeadline = performance.now() + 2600;
      let retried = false;
      while (performance.now() < cliDeadline) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        if (readDone) break;
        if (buffer.includes("Entering CLI Mode") || hasCliPrompt(buffer)) {
          enteredCli = true;
          break;
        }
        if (!retried && performance.now() > cliDeadline - 1600) {
          retried = true;
          await writer.write(encoder.encode("\r\n#\r\n"));
        }
        await sleep(60, signal);
      }

      if (!enteredCli) {
        throw new Error(
          "Flight controller did not enter Betaflight CLI mode. Make sure it is powered via USB, running Betaflight (not DFU bootloader), and not open in Betaflight Configurator.",
        );
      }

      // Brief settle after banner before sending command.
      await sleep(120, signal);

      // 2. Capture command output.
      buffer = "";
      totalBytes = 0;
      lastDataAt = performance.now();
      emit("reading");
      await writer.write(encoder.encode(`${command}\r\n`));

      const idleTimeoutMs = command === "dump all" ? 1400 : 850;
      const hardDeadline = performance.now() + 25_000;
      let completeSince = 0;

      while (performance.now() < hardDeadline) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        if (readDone) break;

        emit("reading");
        const now = performance.now();
        if (totalBytes > 0) {
          if (looksComplete(buffer, command)) {
            if (!completeSince) completeSince = now;
            if (now - completeSince >= 260) break;
          } else {
            completeSince = 0;
            if (now - lastDataAt >= idleTimeoutMs && hasCliPrompt(buffer)) {
              break;
            }
            if (now - lastDataAt >= idleTimeoutMs * 2.2) {
              break;
            }
          }
        }
        await sleep(80, signal);
      }

      if (readError) {
        throw readError;
      }

      // Silence, a timeout, or a disconnected port can leave a plausible-looking
      // partial dump. Only the final CLI prompt proves the command finished.
      if (!hasCliPrompt(buffer)) {
        throw new Error(`Incomplete Betaflight output for "${command}". The flight controller did not return to its CLI prompt. Reconnect USB and try again.`);
      }

      const flushTail = decoder.decode();
      if (flushTail) buffer += flushTail;

      const cleaned = cleanBetaflightCliOutput(buffer, command);
      if (!cleaned || cleaned.split("\n").length < 4) {
        throw new Error(`No Betaflight output received for "${command}". Check your USB cable and try again.`);
      }

      // 3. Exit CLI cleanly (reboots FC back into normal flight/MSP mode without saving).
      emit("closing");
      try {
        await writer.write(encoder.encode("exit\r\n"));
        await sleep(120);
      } catch {
        // Expected if FC resets VCP immediately on exit.
      }

      return {
        command,
        content: cleaned,
        bytes: totalBytes,
        durationMs: Math.round(performance.now() - startedAt),
      };
    } finally {
      signal?.removeEventListener("abort", onAbort);
      try { await reader?.cancel(); } catch { /* ignore on VCP reset */ }
      try { reader?.releaseLock(); } catch { /* ignore */ }
      try { writer?.releaseLock(); } catch { /* ignore */ }
      await readLoop.catch(() => {});
    }
  } catch (reason) {
    // If we entered CLI mode and errored mid-stream, still try to exit CLI cleanly.
    if (enteredCli && opened && port.writable && !port.writable.locked) {
      const cleanupWriter = port.writable.getWriter();
      try {
        await cleanupWriter.write(encoder.encode("exit\r\n"));
      } catch { /* ignore */ } finally {
        try { cleanupWriter.releaseLock(); } catch { /* ignore */ }
      }
    }
    throw friendlySerialError(reason);
  } finally {
    if (opened) {
      try { await port.close(); } catch { /* ignore on FC reboot */ }
    }
  }
}

/**
 * Enters Betaflight CLI over Web Serial and runs `msc` so the FC reboots as a USB Mass Storage drive.
 * Returns `false` if the user cancels the browser port picker, `true` if `msc` was sent.
 */
export async function rebootFcToMsc(): Promise<boolean> {
  const support = webSerialSupport();
  if (!support.supported) throw new Error(support.reason);
  const serial = getWebSerial()!;

  let port: WebSerialPort;
  try {
    port = await serial.requestPort();
  } catch (reason) {
    if (reason instanceof DOMException && reason.name === "NotFoundError") return false;
    throw friendlySerialError(reason);
  }

  let opened = false;
  let writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  const encoder = new TextEncoder();
  try {
    await port.open({ baudRate: 115200 });
    opened = true;
    await port.setSignals?.({ dataTerminalReady: true, requestToSend: false }).catch(() => {});
    await sleep(160);
    if (!port.writable) throw new Error("Flight controller serial stream unavailable.");
    writer = port.writable.getWriter();
    await writer.write(encoder.encode("#"));
    await sleep(320);
    await writer.write(encoder.encode("msc\r\n"));
    await sleep(200);
    return true;
  } catch (reason) {
    throw friendlySerialError(reason);
  } finally {
    try { writer?.releaseLock(); } catch { /* ignore */ }
    if (opened) {
      try { await port.close(); } catch { /* ignore on USB reboot */ }
    }
  }
}
