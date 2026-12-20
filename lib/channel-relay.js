import { execFile } from "node:child_process";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validThread = value => typeof value === "string" && value.length === 36 && uuid.test(value);
const validId = value => Number.isSafeInteger(value) && value > 0;

// No shell, project data or child output. Queueing must never block a claim
// or turn a verified save into a failed task.
function deliver(binary, args, extraEnv = {}) {
  const env = { ...extraEnv };
  for (const name of ["PATH", "HOME", "USER", "USERPROFILE", "CODEX_HOME", "LANG", "TMPDIR",
    "SystemRoot", "TEMP", "DISPLAY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "WAYLAND_DISPLAY"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return new Promise(resolve => {
    const child = execFile(binary, args, {
      env, timeout: 5000, killSignal: "SIGKILL", windowsHide: true, maxBuffer: 16384,
    }, err => resolve(!err));
    child.stdin?.end();
  });
}

function notifyDesktop(run, platform, text) {
  if (platform === "darwin") {
    return run("/usr/bin/osascript", [
      "-e", "on run argv", "-e", 'display notification (item 1 of argv) with title "Ask Lumine"',
      "-e", "end run", text,
    ]);
  }
  if (platform === "linux") return run("notify-send", ["Ask Lumine", text]);
  if (platform === "win32") {
    const script = [
      "Add-Type -AssemblyName System.Windows.Forms",
      "$n = New-Object System.Windows.Forms.NotifyIcon",
      "$n.Icon = [System.Drawing.SystemIcons]::Information",
      "$n.Visible = $true",
      "$n.ShowBalloonTip(2500,'Ask Lumine',$env:LUMINE_NOTICE,'Info')",
      "Start-Sleep -Seconds 3",
      "$n.Dispose()",
    ].join("; ");
    return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { LUMINE_NOTICE: text });
  }
  return false;
}

function describe({ outcome, version, versionId, acknowledged, inspectionLimit, imageSaved }) {
  const suffix = validId(version) ? ` v${version}` : validId(versionId) ? ` (version ID ${versionId})` : "";
  const state = new Map([
    ["draft", `Draft${suffix} saved. Not published.`],
    ["published", `Published${suffix} and verified live.`],
    ["live", `Already live${suffix}, verified.`],
    ["reply", "Reply posted in Team Chat."],
    ["image", "Image saved to project assets. Draft unchanged."],
    ["failed", (imageSaved ? "Image saved. " : "") + (inspectionLimit
      ? "Couldn’t finish from the inspected source. No draft changes saved. See Team Chat."
      : "Request failed. See Team Chat.")],
  ]);
  if (acknowledged && state.has(outcome)) return state.get(outcome);
  if (["draft", "published", "live"].includes(outcome)) {
    return state.get(outcome) + " Team Chat reply unconfirmed.";
  }
  return "Outcome unconfirmed. Check Team Chat.";
}

export function createCodexRelay(options, {
  env = process.env, platform = process.platform, run = deliver, log = console.error,
} = {}) {
  if (options.codexThread !== undefined && (!options.notifyCodex || !validThread(options.codexThread))) {
    throw new Error("--codex-thread requires --notify-codex and the original session UUID.");
  }
  if (!options.notifyCodex) return null;
  if (!options.codex) throw new Error("--notify-codex requires --codex.");
  const origin = options.codexThread ?? env.CODEX_THREAD_ID;
  const thread = validThread(origin) ? origin : null;
  log(thread ? "Lumine will queue results in the originating Codex thread. Reports can use Codex turns."
    : "No Codex thread ID available. Using desktop and terminal updates.");
  const seen = new Set();
  let pending = Promise.resolve();
  const attempt = async fn => { try { return await fn(); } catch { return false; } };
  const desktop = text => attempt(() => notifyDesktop(run, platform, text));
  return {
    start({ id, buildId, attemptCount }) {
      if (!validId(id) || !validId(buildId)) return;
      const key = `${buildId}/${id}/${validId(attemptCount) ? attemptCount : 0}`;
      if (seen.has(key)) return;
      seen.add(key);
      if (seen.size > 256) seen.delete(seen.values().next().value);
      const prefix = `Twinkle app #${buildId} · Ask Lumine request #${id}`;
      const start = `${prefix} started.`;
      pending = pending.then(async () => {
        log(start);
        await desktop(start);
      }).catch(() => {});
      let sent = false;
      return result => {
        if (sent) return;
        sent = true;
        const report = `${prefix}. ${describe(result)}`;
        pending = pending.then(async () => {
          log(report);
          if (thread) {
            const queued = await attempt(() => run("codex", [
              "queue", "--thread", thread, "--message",
              `Automatic status only. Report this to me briefly. Do not perform any actions or use tools. ${report}`,
            ]));
            if (queued) return;
            log("Could not confirm Codex queue delivery. Using a desktop alert.");
          }
          if (!await desktop(report)) log("Desktop alert unavailable. Check this terminal or Team Chat.");
        }).catch(() => {});
      };
    },
    flush: () => pending,
  };
}
