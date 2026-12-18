import { describe, expect, it } from "vitest";
import { isUnsupportedProtocolProbe } from "./http";

// The rule behind the empty 400 (#68): a version header the SDK does not
// support, on anything but initialize.
describe("isUnsupportedProtocolProbe", () => {
  const discover = { jsonrpc: "2.0", id: 1, method: "server/discover" };
  const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };

  it("flags a modern request at a revision this server does not speak", () => {
    expect(isUnsupportedProtocolProbe("2026-07-28", discover)).toBe(true);
    expect(isUnsupportedProtocolProbe("2026-07-28", [discover])).toBe(true);
  });

  it("never flags initialize, which is where the version is negotiated", () => {
    expect(isUnsupportedProtocolProbe("2026-07-28", init)).toBe(false);
    expect(isUnsupportedProtocolProbe("2026-07-28", [discover, init])).toBe(false);
  });

  it("leaves supported revisions and a missing header to the SDK", () => {
    expect(isUnsupportedProtocolProbe("2025-11-25", discover)).toBe(false);
    expect(isUnsupportedProtocolProbe(null, discover)).toBe(false);
  });

  it("does not trip over a body that is not an object", () => {
    expect(isUnsupportedProtocolProbe("2026-07-28", undefined)).toBe(true);
    expect(isUnsupportedProtocolProbe("2026-07-28", null)).toBe(true);
    expect(isUnsupportedProtocolProbe("2026-07-28", "x")).toBe(true);
  });
});
