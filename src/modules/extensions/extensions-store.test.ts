import { describe, expect, it } from "vitest";
import { isMcpEnabledForChat } from "./extensions-store";

describe("isMcpEnabledForChat", () => {
  it("allows a chat to enable a server that is disabled by default", () => {
    const server = { id: "one", enabled: false } as never;
    expect(isMcpEnabledForChat(server, [], undefined)).toBe(false);
    expect(isMcpEnabledForChat(server, [], ["one"])).toBe(true);
  });
});
