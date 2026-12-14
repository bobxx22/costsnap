/**
 * Walks the preview gallery through every screen and every state, with the Demo and the Worst-case data,
 * and fails on any crash or React error.
 */

import React from "react";
import { fireEvent, render } from "@testing-library/react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Gallery } from "./Gallery";

// These packages import the Expo runtime, which cannot load under Node; the screens only need stand-ins.
// Vitest hoists vi.mock above the imports, so the screens get them.
vi.mock("expo-haptics", () => ({
  impactAsync: vi.fn(async () => {}),
  notificationAsync: vi.fn(async () => {}),
  selectionAsync: vi.fn(async () => {}),
  ImpactFeedbackStyle: { Light: "light", Medium: "medium", Heavy: "heavy" },
  NotificationFeedbackType: { Success: "success", Warning: "warning", Error: "error" },
}));
vi.mock("expo-linear-gradient", async () => {
  const { View } = await import("react-native");
  return { LinearGradient: View };
});
vi.mock("expo-image", async () => {
  const { View } = await import("react-native");
  return { Image: View };
});

const SCREENS = [
  "Result",
  "Match",
  "Review",
  "Home",
  "Settings",
  "Capture",
  "Reading",
  "Proof",
  "History",
  "Errors",
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Gallery", () => {
  it("renders every screen in every state with demo and worst-case data", async () => {
    const consoleError = vi.spyOn(console, "error");
    const screen = await render(<Gallery />);
    let rendered = 0;

    for (const dataset of ["demo", "worst"]) {
      await fireEvent.press(screen.getByTestId(`gallery-dataset-${dataset}`));
      for (const key of SCREENS) {
        await fireEvent.press(screen.getByTestId(`gallery-screen-${key}`));
        const variantIds = screen
          .queryAllByTestId(/^gallery-variant-/)
          .map((node) => String(node.props.testID).replace("gallery-variant-", ""));
        // A screen with one state shows no state strip.
        for (const id of variantIds.length > 0 ? variantIds : [null]) {
          if (id) await fireEvent.press(screen.getByTestId(`gallery-variant-${id}`));
          expect(screen.getByText("CostSnap Gallery")).toBeTruthy();
          rendered += 1;
        }
      }
    }

    // 10 screens with 50 states in all (Errors has one), each with both datasets.
    expect(rendered).toBe(100);
    expect(consoleError).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("shows the new v3 states", async () => {
    const screen = await render(<Gallery />);

    await fireEvent.press(screen.getByTestId("gallery-screen-Settings"));
    expect(screen.getByText("Sign in with wallet")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("gallery-variant-signed_in"));
    expect(screen.getByText("Seeker owner, token #1234")).toBeTruthy();
    // The switch and the email field are live in the preview.
    await fireEvent.press(screen.getByRole("switch", { name: "Send each new proof" }));
    expect(screen.getByText("onToggleTelegramAutoSend(false)")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Send each new proof" }).props.accessibilityState).toMatchObject({
      checked: false,
    });
    await fireEvent.changeText(screen.getByDisplayValue("books@example.com"), "team@example.org");
    expect(screen.getByDisplayValue("team@example.org")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("gallery-dataset-worst"));
    expect(
      screen.getByDisplayValue("accounts.payable.department+costsnap-receipts@very-long-company-domain.example.com")
    ).toBeTruthy();
    expect(screen.getByText("Seeker owner, token #987654321")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("gallery-screen-Match"));
    await fireEvent.press(screen.getByTestId("gallery-variant-pasted"));
    expect(screen.getByText("Showing the transaction you pasted")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("gallery-screen-Proof"));
    await fireEvent.press(screen.getByTestId("gallery-variant-sent_telegram"));
    // The state chip has the same words; the button is found by what it says to a screen reader.
    expect(screen.getByLabelText("Sent to Telegram. Send the proof again")).toBeTruthy();
    expect(screen.getByText("Receipt file held by CostSnap")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("gallery-screen-Result"));
    await fireEvent.press(screen.getByTestId("gallery-variant-uploading"));
    expect(screen.getByText("Saving the receipt…")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("gallery-variant-sample_file"));
    expect(screen.getByText(/The sample receipt is a public file that comes with the app; nothing is uploaded\./)).toBeTruthy();

    await screen.unmount();
  });
});
