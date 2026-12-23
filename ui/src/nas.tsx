import {
  AlertCircle,
  ArrowLeft,
  FolderOpen,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Server,
  Shield,
  Trash2,
  Unplug,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "./model";
import "./nas.css";

export type NasProtocol = "smb" | "nfs";
export type SmbVersion = "" | "3.1.1" | "3.0" | "2.1" | "2.0";
export type NfsVersion = "" | "4.2" | "4.1" | "4.0" | "3";

export type NasShare = {
  id: string;
  name: string;
  protocol: NasProtocol;
  host: string;
  share_path: string;
  username: string;
  has_password: boolean;
  domain: string;
  smb_version: SmbVersion;
  nfs_version: NfsVersion;
  read_only: boolean;
  mount_opts: string;
  enabled: boolean;
  mounted: boolean;
  mount_path: string;
  last_error: string;
  media_count: number;
  created: number;
  updated: number;
};

type ShareFormState = {
  name: string;
  protocol: NasProtocol;
  host: string;
  share_path: string;
  username: string;
  password: string;
  clear_password: boolean;
  domain: string;
  smb_version: SmbVersion;
  nfs_version: NfsVersion;
  read_only: boolean;
  mount_opts: string;
  auto_mount: boolean;
};

const emptyForm: ShareFormState = {
  name: "",
  protocol: "smb",
  host: "",
  share_path: "",
  username: "",
  password: "",
  clear_password: false,
  domain: "",
  smb_version: "",
  nfs_version: "",
  read_only: true,
  mount_opts: "",
  auto_mount: true,
};

function shareToForm(share: NasShare): ShareFormState {
  return {
    name: share.name,
    protocol: share.protocol,
    host: share.host,
    share_path: share.share_path,
    username: share.username,
    password: "",
    clear_password: false,
    domain: share.domain,
    smb_version: share.smb_version,
    nfs_version: share.nfs_version,
    read_only: share.read_only,
    mount_opts: share.mount_opts,
    auto_mount: share.enabled,
  };
}

export function formatShareTarget(share: Pick<NasShare, "protocol" | "host" | "share_path">) {
  if (share.protocol === "smb") {
    return `//${share.host}/${share.share_path}`;
  }
  const host = share.host.includes(":") ? `[${share.host}]` : share.host;
  return `${host}:${share.share_path}`;
}

export function NasManagerDialog({
  close,
  onChanged,
  onSelectShare,
}: {
  close: () => void;
  onChanged?: (shares: NasShare[]) => void;
  onSelectShare?: (shareId: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [shares, setShares] = useState<NasShare[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [listError, setListError] = useState("");
  const [mode, setMode] = useState<"list" | "add" | "edit">("list");
  const [editing, setEditing] = useState<NasShare | null>(null);
  const [form, setForm] = useState<ShareFormState>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  async function refresh(silent = false) {
    if (!silent) setLoading(true);
    setListError("");
    try {
      const next = await api<NasShare[]>("/api/nas/shares");
      setShares(next);
      onChanged?.(next);
      return next;
    } catch (reason) {
      setListError(reason instanceof Error ? reason.message : String(reason));
      return null;
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  function updateField<K extends keyof ShareFormState>(key: K, value: ShareFormState[K]) {
    setForm(current => ({ ...current, [key]: value }));
  }

  function openAdd() {
    setEditing(null);
    setForm(emptyForm);
    setFormError("");
    setMode("add");
  }

  function openEdit(share: NasShare) {
    setEditing(share);
    setForm(shareToForm(share));
    setFormError("");
    setConfirmDeleteId(null);
    setMode("edit");
  }

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setFormError("");
    try {
      if (mode === "edit" && editing) {
        const payload = {
          name: form.name,
          protocol: form.protocol,
          host: form.host,
          share_path: form.share_path,
          username: form.protocol === "smb" ? form.username : "",
          password: form.protocol === "smb" ? (form.password ? form.password : null) : null,
          clear_password: form.protocol === "smb" ? form.clear_password : true,
          domain: form.protocol === "smb" ? form.domain : "",
          smb_version: form.protocol === "smb" ? form.smb_version : "",
          nfs_version: form.protocol === "nfs" ? form.nfs_version : "",
          read_only: form.read_only,
          mount_opts: form.mount_opts,
          enabled: form.auto_mount,
          auto_mount: form.auto_mount,
        };
        await api<NasShare>(`/api/nas/shares/${encodeURIComponent(editing.id)}`, "PUT", payload);
      } else {
        const payload = {
          name: form.name,
          protocol: form.protocol,
          host: form.host,
          share_path: form.share_path,
          username: form.protocol === "smb" ? form.username : "",
          password: form.protocol === "smb" ? form.password : "",
          domain: form.protocol === "smb" ? form.domain : "",
          smb_version: form.protocol === "smb" ? form.smb_version : "",
          nfs_version: form.protocol === "nfs" ? form.nfs_version : "",
          read_only: form.read_only,
          mount_opts: form.mount_opts,
          auto_mount: form.auto_mount,
        };
        await api<NasShare>("/api/nas/shares", "POST", payload);
      }
      await refresh(true);
      setMode("list");
      setEditing(null);
    } catch (reason) {
      setFormError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  }

  async function handleConnect(share: NasShare) {
    setBusyId(share.id);
    setListError("");
    try {
      await api<NasShare>(`/api/nas/shares/${encodeURIComponent(share.id)}/connect`, "POST");
      await refresh(true);
    } catch (reason) {
      setListError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusyId(null);
    }
  }

  async function handleDisconnect(share: NasShare) {
    setBusyId(share.id);
    setListError("");
    try {
      await api<NasShare>(`/api/nas/shares/${encodeURIComponent(share.id)}/disconnect`, "POST");
      await refresh(true);
    } catch (reason) {
      setListError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(share: NasShare) {
    setBusyId(share.id);
    setListError("");
    try {
      await api<{ ok: boolean }>(`/api/nas/shares/${encodeURIComponent(share.id)}`, "DELETE");
      setConfirmDeleteId(null);
      await refresh(true);
    } catch (reason) {
      setListError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <dialog
      ref={ref}
      className="dialog wide nas-dialog"
      onCancel={event => {
        event.preventDefault();
        close();
      }}
    >
      <header className="dialog-head">
        <h2>Network Storage (NAS)</h2>
        <button className="icon-btn" title="Close" aria-label="Close NAS manager" onClick={close}>
          <X size={19} />
        </button>
      </header>

      <div className="nas-body">
        {mode === "list" ? (
          <>
            <div className="nas-toolbar">
              <p className="hint">
                Mount SMB or NFS shares on your NAS to browse, prepare, and render footage directly without copying files.
              </p>
              <div className="nas-toolbar-actions">
                <button
                  type="button"
                  className="icon-btn"
                  title="Refresh share status"
                  aria-label="Refresh share status"
                  disabled={loading}
                  onClick={() => refresh()}
                >
                  <RefreshCw size={16} className={loading ? "nas-spin" : ""} />
                </button>
                <button type="button" className="btn primary compact" onClick={openAdd}>
                  <Plus size={15} /> Add NAS share
                </button>
              </div>
            </div>

            {listError && (
              <div className="nas-error" role="alert">
                <AlertCircle size={16} />
                <span>{listError}</span>
              </div>
            )}

            {loading ? (
              <p className="message">Checking connected NAS shares…</p>
            ) : shares.length === 0 ? (
              <div className="nas-empty">
                <div className="nas-empty-icon">
                  <Server size={20} />
                </div>
                <strong>No NAS shares connected yet</strong>
                <p className="hint">
                  Add a Synology, TrueNAS, Unraid, or generic SMB / NFS share to import drone footage in place.
                </p>
                <button type="button" className="btn primary" onClick={openAdd}>
                  <Plus size={16} /> Connect your first NAS share
                </button>
              </div>
            ) : (
              <div className="nas-list">
                {shares.map(share => {
                  const isBusy = busyId === share.id;
                  const statusTone = share.mounted ? "mounted" : share.last_error ? "error" : share.enabled ? "warn" : "";
                  const statusText = share.mounted
                    ? "Connected"
                    : share.last_error
                      ? "Connection failed"
                      : share.enabled
                        ? "Not mounted"
                        : "Disconnected";

                  return (
                    <article key={share.id} className={`nas-card${share.mounted ? " mounted" : ""}`}>
                      <div className="nas-card-head">
                        <div className="nas-card-title">
                          <span className={`nas-dot ${statusTone}`} aria-hidden="true" />
                          <strong>{share.name}</strong>
                          <span className={`nas-proto ${share.protocol}`}>{share.protocol.toUpperCase()}</span>
                          <span className="nas-ro-badge">{share.read_only ? "RO" : "RW"}</span>
                        </div>

                        <div className="nas-card-actions">
                          {share.mounted && onSelectShare && (
                            <button
                              type="button"
                              className="btn primary compact"
                              disabled={isBusy}
                              onClick={() => {
                                onSelectShare(share.id);
                                close();
                              }}
                            >
                              <FolderOpen size={14} /> Browse
                            </button>
                          )}
                          {share.mounted ? (
                            <button
                              type="button"
                              className="btn compact"
                              disabled={isBusy}
                              onClick={() => handleDisconnect(share)}
                            >
                              <Unplug size={14} /> {isBusy ? "Disconnecting…" : "Disconnect"}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn compact"
                              disabled={isBusy}
                              onClick={() => handleConnect(share)}
                            >
                              <Plug size={14} /> {isBusy ? "Connecting…" : "Connect"}
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon-btn"
                            title="Edit share"
                            aria-label={`Edit ${share.name}`}
                            disabled={isBusy}
                            onClick={() => openEdit(share)}
                          >
                            <Pencil size={15} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn danger"
                            title="Remove share"
                            aria-label={`Remove ${share.name}`}
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(confirmDeleteId === share.id ? null : share.id)}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      </div>

                      <div className="nas-target">{formatShareTarget(share)}</div>

                      <div className="nas-meta">
                        <span className={`nas-status-label ${statusTone}`}>{statusText}</span>
                        {share.protocol === "smb" && (
                          <span>
                            {share.username
                              ? `User: ${share.domain ? `${share.domain}\\` : ""}${share.username}`
                              : "Guest access"}
                          </span>
                        )}
                        {share.protocol === "smb" && share.smb_version && <span>SMB {share.smb_version}</span>}
                        {share.protocol === "nfs" && share.nfs_version && <span>NFS v{share.nfs_version}</span>}
                        {share.media_count > 0 && (
                          <span>
                            {share.media_count} imported {share.media_count === 1 ? "file" : "files"}
                          </span>
                        )}
                      </div>

                      {share.last_error && (
                        <div className="nas-error" role="alert">
                          <AlertCircle size={15} />
                          <span>{share.last_error}</span>
                        </div>
                      )}

                      {confirmDeleteId === share.id && (
                        <div className="nas-confirm">
                          <span>
                            {share.media_count > 0
                              ? `Referenced by ${share.media_count} project ${share.media_count === 1 ? "file" : "files"}. Proxies stay playable, but rendering requires the original share. Remove anyway?`
                              : `Unmount and remove "${share.name}"?`}
                          </span>
                          <div className="nas-confirm-actions">
                            <button
                              type="button"
                              className="btn compact"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="btn compact danger-fill"
                              disabled={isBusy}
                              onClick={() => handleDelete(share)}
                            >
                              {isBusy ? "Removing…" : "Remove share"}
                            </button>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}

            <footer className="dialog-actions">
              <button type="button" className="btn" onClick={close}>
                Done
              </button>
            </footer>
          </>
        ) : (
          <form className="nas-form" onSubmit={handleSave}>
            <div className="nas-form-head">
              <button
                type="button"
                className="icon-btn"
                title="Back to shares"
                aria-label="Back to shares"
                onClick={() => {
                  setMode("list");
                  setEditing(null);
                  setFormError("");
                }}
              >
                <ArrowLeft size={17} />
              </button>
              <h3>{mode === "edit" ? `Edit ${editing?.name}` : "Add NAS share"}</h3>
            </div>

            <div className="nas-proto-grid" role="radiogroup" aria-label="NAS protocol">
              <label className="nas-proto-option">
                <input
                  type="radio"
                  name="nas-protocol"
                  value="smb"
                  checked={form.protocol === "smb"}
                  onChange={() => updateField("protocol", "smb")}
                />
                <span>
                  <strong>SMB / CIFS</strong>
                  <small>Windows, Synology, TrueNAS, Unraid</small>
                </span>
              </label>
              <label className="nas-proto-option">
                <input
                  type="radio"
                  name="nas-protocol"
                  value="nfs"
                  checked={form.protocol === "nfs"}
                  onChange={() => updateField("protocol", "nfs")}
                />
                <span>
                  <strong>NFS</strong>
                  <small>Linux, Synology, TrueNAS exports</small>
                </span>
              </label>
            </div>

            <label>
              Display name
              <input
                autoFocus
                required
                maxLength={100}
                placeholder="Synology Drone Archive"
                value={form.name}
                onChange={event => updateField("name", event.target.value)}
              />
            </label>

            <div className="nas-field-pair">
              <label>
                NAS host or IP
                <input
                  required
                  maxLength={253}
                  placeholder="192.168.0.50"
                  value={form.host}
                  onChange={event => updateField("host", event.target.value)}
                />
              </label>
              <label>
                {form.protocol === "smb" ? "Share name / subpath" : "Export path"}
                <input
                  required
                  maxLength={500}
                  placeholder={form.protocol === "smb" ? "drone or media/fpv" : "/volume1/drone"}
                  value={form.share_path}
                  onChange={event => updateField("share_path", event.target.value)}
                />
              </label>
            </div>

            {form.protocol === "smb" ? (
              <>
                <div className="nas-field-pair">
                  <label>
                    Username (optional for guest)
                    <input
                      maxLength={128}
                      autoComplete="off"
                      placeholder="Leave blank for guest"
                      value={form.username}
                      onChange={event => updateField("username", event.target.value)}
                    />
                  </label>
                  <div className="nas-password-stack">
                    <label>
                      Password
                      <input
                        type="password"
                        maxLength={256}
                        autoComplete="new-password"
                        disabled={form.clear_password}
                        placeholder={
                          mode === "edit" && editing?.has_password
                            ? "•••••••• (leave blank to keep)"
                            : "Optional"
                        }
                        value={form.password}
                        onChange={event => updateField("password", event.target.value)}
                      />
                    </label>
                    {mode === "edit" && editing?.has_password && (
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={form.clear_password}
                          onChange={event => {
                            updateField("clear_password", event.target.checked);
                            if (event.target.checked) updateField("password", "");
                          }}
                        />
                        Clear saved password
                      </label>
                    )}
                  </div>
                </div>

                <div className="nas-field-pair">
                  <label>
                    Domain / Workgroup (optional)
                    <input
                      maxLength={128}
                      placeholder="WORKGROUP"
                      value={form.domain}
                      onChange={event => updateField("domain", event.target.value)}
                    />
                  </label>
                  <label>
                    SMB version
                    <select
                      value={form.smb_version}
                      onChange={event => updateField("smb_version", event.target.value as SmbVersion)}
                    >
                      <option value="">Auto (recommended)</option>
                      <option value="3.1.1">SMB 3.1.1</option>
                      <option value="3.0">SMB 3.0</option>
                      <option value="2.1">SMB 2.1</option>
                      <option value="2.0">SMB 2.0</option>
                    </select>
                  </label>
                </div>
              </>
            ) : (
              <div className="nas-field-pair">
                <label>
                  NFS version
                  <select
                    value={form.nfs_version}
                    onChange={event => updateField("nfs_version", event.target.value as NfsVersion)}
                  >
                    <option value="">Auto (recommended)</option>
                    <option value="4.2">NFS v4.2</option>
                    <option value="4.1">NFS v4.1</option>
                    <option value="4.0">NFS v4.0</option>
                    <option value="3">NFS v3</option>
                  </select>
                </label>
                <div style={{ display: "grid", alignContent: "end", paddingBottom: "8px" }}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={form.read_only}
                      onChange={event => updateField("read_only", event.target.checked)}
                    />
                    <Shield size={14} /> Mount read-only (recommended)
                  </label>
                </div>
              </div>
            )}

            <details className="nas-advanced">
              <summary>Advanced mount options</summary>
              <div className="nas-advanced-inner">
                {form.protocol === "smb" && (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={form.read_only}
                      onChange={event => updateField("read_only", event.target.checked)}
                    />
                    <Shield size={14} /> Mount read-only (protects original footage)
                  </label>
                )}
                <label>
                  Extra mount options (optional)
                  <input
                    maxLength={256}
                    placeholder={form.protocol === "smb" ? "e.g. cache=loose" : "e.g. rsize=1048576"}
                    value={form.mount_opts}
                    onChange={event => updateField("mount_opts", event.target.value)}
                  />
                </label>
                <p className="hint">
                  {form.protocol === "smb"
                    ? "Credentials are passed via a private 0600 file and never logged. Soft timeouts prevent hangs if the NAS goes offline."
                    : "NFS mounts automatically use nolock and soft timeouts for Docker container compatibility."}
                </p>
              </div>
            </details>

            <label className="check">
              <input
                type="checkbox"
                checked={form.auto_mount}
                onChange={event => updateField("auto_mount", event.target.checked)}
              />
              Connect and test mount on save
            </label>

            {formError && (
              <div className="nas-error" role="alert">
                <AlertCircle size={15} />
                <span>{formError}</span>
              </div>
            )}

            <footer className="dialog-actions">
              <button
                type="button"
                className="btn"
                disabled={saving}
                onClick={() => {
                  setMode("list");
                  setEditing(null);
                  setFormError("");
                }}
              >
                Cancel
              </button>
              <button className="btn primary" disabled={saving}>
                {saving
                  ? form.auto_mount
                    ? "Connecting…"
                    : "Saving…"
                  : form.auto_mount
                    ? "Save & Connect"
                    : "Save share"}
              </button>
            </footer>
          </form>
        )}
      </div>
    </dialog>
  );
}
