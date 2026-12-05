import { describe, expect, it } from "vitest";
import { updateActionDisabled, updateActionLabel } from "@/lib/update-action";
import type { UpdateActionState } from "@/lib/update-action";

const base: UpdateActionState = {
  installing: false,
  downloading: false,
  downloadProgress: null,
  prepared: false,
  hasInstaller: true,
};

describe("update action", () => {
  it("starts with an explicit install action rather than a forced download", () => {
    expect(updateActionLabel(base)).toBe("Install update");
    expect(updateActionDisabled(base)).toBe(false);
  });

  it("reports download progress and blocks repeat clicks", () => {
    const downloading = { ...base, downloading: true, downloadProgress: 42 };
    expect(updateActionLabel(downloading)).toBe("Downloading 42%");
    expect(updateActionDisabled(downloading)).toBe(true);
  });

  it("switches to restart only after a verified installer is staged", () => {
    expect(updateActionLabel({ ...base, prepared: true })).toBe("Restart to install");
    expect(updateActionLabel({ ...base, installing: true })).toBe("Restarting Veyra…");
  });

  it("disables installation when the release has no downloadable asset", () => {
    const unavailable = { ...base, hasInstaller: false };
    expect(updateActionLabel(unavailable)).toBe("Installer unavailable");
    expect(updateActionDisabled(unavailable)).toBe(true);
  });
});
