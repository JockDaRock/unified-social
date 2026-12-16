// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TikTokFields } from "../src/pages/TikTokFields.jsx";

afterEach(cleanup);

const MSG =
  "TikTok sign-in is missing video.publish — click Reconnect on this account in Setup (in the workspace that holds it).";
const BLOCKED = {
  mode: "direct",
  requested: "direct",
  fallback: true,
  blocked: true,
  message: MSG,
};
const account = { id: 5, platform: "tiktok", handle: "someone", tiktokPostMode: BLOCKED };

describe("Direct Post blocked when the sign-in lacks video.publish", () => {
  it("shows the Reconnect message in the post editor instead of the inbox note", () => {
    render(<TikTokFields tt={{}} setTt={vi.fn()} account={account} creatorState={{}} media={[]} />);
    expect(screen.getByTestId("tt-fallback").textContent).toMatch(
      /missing video\.publish — click Reconnect/,
    );
    expect(screen.queryByTestId("tt-inbox-mode")).toBeNull();
    expect(screen.queryByTestId("tt-privacy")).toBeNull();
  });
});
