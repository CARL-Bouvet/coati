// Direct-download links of the local program's installers, picked for the
// user's system. The file names carry no version, so "releases/latest/download"
// stays a stable address (scripts/package.sh builds them). They install the
// program, and update an older one.

import { api } from "./browser-compat.js";

// A shell command, not text: it stays out of the locales. Pasted as is into sh, bash,
// zsh and fish (no bare parentheses, which fish reads as a command substitution): curl
// first, HTTPS only and TLS 1.2 or later; wget only when curl is absent (Ubuntu and Debian
// desktops have no curl), never after a curl failure: BusyBox wget checks no certificate.
// Behaviour pinned by broker/test/installers.test.ts.
export const INSTALL_COMMAND = "sh -c 'u=https://getcoati.com/install.sh; command -v curl >/dev/null && exec curl --proto =https --tlsv1.2 -fsSL $u; wget -qO- $u' | sh"; // i18n-allow: shell command
export const RELEASE_DOWNLOAD_BASE = "https://github.com/CARL-Bouvet/coati/releases/latest/download/";
export const INSTALL_DOC_URL = "https://github.com/CARL-Bouvet/coati/blob/main/docs/INSTALL.md#other-systems";
export const SNAP_DOC_URL = "https://github.com/CARL-Bouvet/coati/blob/main/docs/INSTALL.md#flatpak-or-snap";

// kind -> file per CPU family. Windows ships x64 only (Windows on ARM runs it).
const FILES = {
  windows: { x64: "Coati-Setup-windows-x64.exe", arm: "Coati-Setup-windows-x64.exe" },
  mac: { x64: "Coati-Setup-macos-x64.zip", arm: "Coati-Setup-macos-arm64.zip" },
  deb: { x64: "coati_amd64.deb", arm: "coati_arm64.deb" },
  rpm: { x64: "coati-x86_64.rpm", arm: "coati-aarch64.rpm" },
};
const KINDS_BY_OS = { windows: ["windows"], mac: ["mac"], linux: ["deb", "rpm"] };

// Button labels and the help for the warnings each system shows (locale keys).
const DOWNLOAD_LABELS = {
  windows: "setup_program_download_windows",
  mac_arm: "setup_program_download_mac_arm",
  mac_x64: "setup_program_download_mac_x64",
  deb: "setup_program_download_deb",
  rpm: "setup_program_download_rpm",
};
export const HELP_KEYS = {
  windows: ["setup_program_win_1", "setup_program_win_2", "setup_program_win_3"],
  mac: ["setup_program_mac_1", "setup_program_mac_2", "setup_program_mac_3", "setup_program_mac_4"],
};

/** The local program that answers is older than this extension: no `version` in its hello-ok
 * (every program before the field), or lower numeric dot parts (a suffix such as "-rc.3" is ignored). */
export function programOutdated(version) {
  if (typeof version !== "string") return true;
  const parts = (text) => text.split("-")[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
  const have = parts(version);
  const want = parts(api.runtime.getManifest().version);
  for (let i = 0; i < Math.max(have.length, want.length); i++) {
    const diff = (have[i] ?? 0) - (want[i] ?? 0);
    if (diff) return diff < 0;
  }
  return false;
}

/** Every « Update » of an older program: Settings' local program line (options/program-step.js),
 * which gives this system's way to update it, in a new tab like the panel's other ways into Settings. */
export function openProgramUpdate() {
  api.tabs.create({ url: api.runtime.getURL("options.html#setup-program") });
}

/** runtime.getPlatformInfo() -> { os: "windows"|"mac"|"linux"|null, arch: "arm"|"x64" }.
 * Chrome says "arm64", Firefox "arm" for any ARM; everything else is x64. */
export function platformFromInfo(info) {
  const os = { win: "windows", mac: "mac", linux: "linux" }[info?.os] ?? null;
  return { os, arch: /^(arm|aarch64)/i.test(String(info?.arch ?? "")) ? "arm" : "x64" };
}

/** This computer: { os, arch: "arm"|"x64"|null }. The CPU comes from Chromium's
 * client hint when there is one, else from getPlatformInfo. arch null: unknown. */
export async function detectPlatform() {
  const info = await api.runtime.getPlatformInfo().catch(() => null);
  const hint = await navigator.userAgentData?.getHighEntropyValues?.(["architecture"]).catch(() => null);
  const arch = hint?.architecture || info?.arch;
  return { os: platformFromInfo(info).os, arch: arch ? platformFromInfo({ arch }).arch : null };
}

/** The installers for a system: [{ kind, label, url }] — one for Windows, one
 * for macOS (both chips when arch is unknown), two for Linux (.deb, .rpm),
 * none when the system is unknown. `label`: locale key. */
export function programDownloads(os, arch) {
  return (KINDS_BY_OS[os] ?? []).flatMap((kind) =>
    (arch ? [arch] : kind === "mac" ? ["arm", "x64"] : ["x64"]).map((family) => ({
      kind,
      label: DOWNLOAD_LABELS[kind === "mac" ? `mac_${family}` : kind],
      url: RELEASE_DOWNLOAD_BASE + FILES[kind][family],
    })),
  );
}
