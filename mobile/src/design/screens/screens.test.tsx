/**
 * Render smoke tests for the screens that are new or changed in contract v3: every mock state renders without
 * crashing (demo and worst-case values), and the new controls call the right callback.
 */

import React from "react";
import { fireEvent, render } from "@testing-library/react-native";
import { describe, expect, it, vi } from "vitest";
import type {
  MatchScreenProps,
  ProofScreenProps,
  ResultScreenProps,
  SettingsScreenProps,
  WalletState,
} from "../contract";
import {
  candidates,
  deliveryError,
  errors,
  pastedCandidates,
  pastedSignature,
  pastedSignatureError,
  proof,
  proofStored,
  receiptKyivDinner,
  settingsStates,
  valuation,
  walletConnected,
  walletDisconnected,
  worstSettingsState,
  type SettingsState,
  type SettingsStateId,
} from "../mocks";
import { HistoryScreen } from "./HistoryScreen";
import { HomeScreen } from "./HomeScreen";
import { MatchScreen } from "./MatchScreen";
import { ProofScreen } from "./ProofScreen";
import { ResultScreen } from "./ResultScreen";
import { SettingsScreen } from "./SettingsScreen";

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

type Screen = Awaited<ReturnType<typeof render>>;

const walletConnecting: WalletState = { status: "connecting", address: null, label: null };

function settingsProps(state: SettingsState, overrides: Partial<SettingsScreenProps> = {}): SettingsScreenProps {
  return {
    ...state,
    onBack: vi.fn(),
    onSignIn: vi.fn(),
    onRefresh: vi.fn(),
    onDisconnect: vi.fn(),
    onVerifyIdentity: vi.fn(),
    onLinkTelegram: vi.fn(),
    onUnlinkTelegram: vi.fn(),
    onToggleTelegramAutoSend: vi.fn(),
    onChangeEmail: vi.fn(),
    onExport: vi.fn(),
    onExportToTelegram: vi.fn(),
    onOpenHistory: vi.fn(),
    onOpenPrivacy: vi.fn(),
    onOpenTerms: vi.fn(),
    ...overrides,
  };
}

function matchProps(overrides: Partial<MatchScreenProps> = {}): MatchScreenProps {
  return {
    receipt: receiptKyivDinner,
    state: "ready",
    candidates,
    selectedSignature: candidates[0].payment.signature,
    error: null,
    pastedSignature: null,
    onSelect: vi.fn(),
    onConfirm: vi.fn(),
    onRetry: vi.fn(),
    onBack: vi.fn(),
    onUseSignature: vi.fn(),
    onClearSignature: vi.fn(),
    ...overrides,
  };
}

function proofProps(overrides: Partial<ProofScreenProps> = {}): ProofScreenProps {
  return {
    proof,
    onShare: vi.fn(),
    onCopyLink: vi.fn(),
    onOpenExplorer: vi.fn(),
    onDone: vi.fn(),
    onEmail: vi.fn(),
    onSendTelegram: vi.fn(),
    delivery: "idle",
    deliveryError: null,
    ...overrides,
  };
}

/** Renders, runs the checks, then unmounts so the next render starts clean. */
async function renderThen(element: React.ReactElement, check: (screen: Screen) => void | Promise<void>) {
  const screen = await render(element);
  await check(screen);
  await screen.unmount();
}

describe("SettingsScreen", () => {
  const ids = Object.keys(settingsStates) as SettingsStateId[];

  it.each(ids)("renders the %s state with demo and worst-case values", async (id) => {
    for (const state of [settingsStates[id], worstSettingsState(settingsStates[id])]) {
      await renderThen(<SettingsScreen {...settingsProps(state)} />, (screen) => {
        expect(screen.getByText("Settings")).toBeTruthy();
        expect(screen.getByText("Wallet")).toBeTruthy();
        expect(screen.getByText("About")).toBeTruthy();
        expect(screen.getByText("Disconnect wallet")).toBeTruthy();
        if (state.error) expect(screen.getByText(state.error.message)).toBeTruthy();
        if (state.notice) expect(screen.getByText(state.notice)).toBeTruthy();
      });
    }
  });

  it("asks to sign in when signed out, and keeps the gated sections closed", async () => {
    const props = settingsProps(settingsStates.signed_out);
    await renderThen(<SettingsScreen {...props} />, async (screen) => {
      expect(
        screen.getByText(
          "Sign in with your wallet to see your checks, link Telegram and export your proofs. Signing in moves no funds."
        )
      ).toBeTruthy();
      expect(screen.queryByText("Export all proofs (ZIP)")).toBeNull();
      expect(screen.queryByText("Link Telegram")).toBeNull();
      await fireEvent.press(screen.getByText("Sign in with wallet"));
      expect(props.onSignIn).toHaveBeenCalledTimes(1);
    });
  });

  it("shows the sign-in button as busy while signing in", async () => {
    const props = settingsProps(settingsStates.signing_in);
    await renderThen(<SettingsScreen {...props} />, async (screen) => {
      await fireEvent.press(screen.getByText("Signing in…"));
      expect(props.onSignIn).not.toHaveBeenCalled();
    });
  });

  it("holds Disconnect while a sign-in runs, and offers it again after", async () => {
    const signingIn = settingsProps(settingsStates.signing_in);
    await renderThen(<SettingsScreen {...signingIn} />, async (screen) => {
      const disconnect = screen.getByRole("button", { name: "Disconnect wallet" });
      expect(disconnect.props.accessibilityState).toMatchObject({ disabled: true });
      await fireEvent.press(screen.getByText("Disconnect wallet"));
      expect(signingIn.onDisconnect).not.toHaveBeenCalled();
    });
    const signedOut = settingsProps(settingsStates.signed_out);
    await renderThen(<SettingsScreen {...signedOut} />, async (screen) => {
      await fireEvent.press(screen.getByText("Disconnect wallet"));
      expect(signedOut.onDisconnect).toHaveBeenCalledTimes(1);
    });
  });

  it("shows Seeker, a passed check and a linked Telegram chat when signed in", async () => {
    const props = settingsProps(settingsStates.signed_in);
    await renderThen(<SettingsScreen {...props} />, async (screen) => {
      expect(screen.getByText("Seeker owner, token #1234")).toBeTruthy();
      expect(screen.getByText("Passed on 11 Dec 2026")).toBeTruthy();
      expect(screen.getByText("Linked as @costsnap_demo")).toBeTruthy();
      expect(screen.getByText(/CostSnap holds 12 proofs of this wallet/)).toBeTruthy();
      expect(screen.queryByText("Verify with passport or ID")).toBeNull();

      await fireEvent.press(screen.getByRole("switch", { name: "Send each new proof" }));
      expect(props.onToggleTelegramAutoSend).toHaveBeenCalledWith(false);
      await fireEvent.press(screen.getByText("Export all proofs (ZIP)"));
      expect(props.onExport).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByText("Send the export to Telegram"));
      expect(props.onExportToTelegram).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByText("Unlink"));
      expect(props.onUnlinkTelegram).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByText("Refresh"));
      expect(props.onRefresh).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByText("Disconnect wallet"));
      expect(props.onDisconnect).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByText("All proofs"));
      expect(props.onOpenHistory).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByText("Privacy"));
      expect(props.onOpenPrivacy).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByText("Terms"));
      expect(props.onOpenTerms).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByLabelText("Go back"));
      expect(props.onBack).toHaveBeenCalledTimes(1);
    });
  });

  it("offers the first check and Telegram linking to a new account", async () => {
    const props = settingsProps(settingsStates.new_account);
    await renderThen(<SettingsScreen {...props} />, async (screen) => {
      expect(screen.getByText("No Seeker Genesis Token found in this wallet")).toBeTruthy();
      expect(screen.getByText("Not checked")).toBeTruthy();
      expect(screen.getByText("Not linked")).toBeTruthy();
      expect(screen.queryByText("Send the export to Telegram")).toBeNull();
      await fireEvent.press(screen.getByText("Verify with passport or ID"));
      expect(props.onVerifyIdentity).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByText("Link Telegram"));
      expect(props.onLinkTelegram).toHaveBeenCalledTimes(1);
      // Nothing held yet, so the export says why it cannot run.
      await fireEvent.press(screen.getByText("Export all proofs (ZIP)"));
      expect(props.onExport).not.toHaveBeenCalled();
      expect(screen.getByText(/nothing to export/)).toBeTruthy();
    });
  });

  it("words every identity status and hides the button while a check is in review", async () => {
    await renderThen(<SettingsScreen {...settingsProps(settingsStates.identity_pending)} />, (screen) => {
      expect(screen.getByText("Started, not finished yet")).toBeTruthy();
      expect(screen.getByText("Check again")).toBeTruthy();
    });
    await renderThen(<SettingsScreen {...settingsProps(settingsStates.identity_in_review)} />, (screen) => {
      expect(screen.getByText("In review at Didit")).toBeTruthy();
      expect(screen.queryByText("Check again")).toBeNull();
      expect(screen.queryByText("Verify with passport or ID")).toBeNull();
    });
    await renderThen(<SettingsScreen {...settingsProps(settingsStates.identity_declined)} />, (screen) => {
      expect(screen.getByText("Declined on 12 Dec 2026")).toBeTruthy();
      expect(screen.getByText("Check again")).toBeTruthy();
    });
    await renderThen(<SettingsScreen {...settingsProps(settingsStates.test_mode)} />, (screen) => {
      expect(screen.getByText("Test mode")).toBeTruthy();
      expect(screen.getByText("Passed on 13 Dec 2026")).toBeTruthy();
    });
  });

  it("shows features that are off as unavailable and does not call them", async () => {
    const props = settingsProps(settingsStates.features_off);
    await renderThen(<SettingsScreen {...props} />, async (screen) => {
      expect(screen.getAllByText("Not available right now").length).toBe(3);
      expect(screen.queryByText(/CostSnap holds/)).toBeNull();
      await fireEvent.press(screen.getByText("Verify with passport or ID"));
      await fireEvent.press(screen.getByText("Link Telegram"));
      await fireEvent.press(screen.getByText("Export all proofs (ZIP)"));
      expect(props.onVerifyIdentity).not.toHaveBeenCalled();
      expect(props.onLinkTelegram).not.toHaveBeenCalled();
      expect(props.onExport).not.toHaveBeenCalled();
    });
  });

  it("keeps the spinner on the busy export button and holds the other actions", async () => {
    const props = settingsProps(settingsStates.busy_export);
    await renderThen(<SettingsScreen {...props} />, async (screen) => {
      await fireEvent.press(screen.getByText("Preparing the ZIP…"));
      await fireEvent.press(screen.getByText("Send the export to Telegram"));
      expect(props.onExport).not.toHaveBeenCalled();
      expect(props.onExportToTelegram).not.toHaveBeenCalled();
    });
    await renderThen(<SettingsScreen {...settingsProps(settingsStates.busy_export_telegram)} />, (screen) => {
      expect(screen.getByText("Sending to Telegram…")).toBeTruthy();
    });
  });

  it("shows a loading line until the account arrives", async () => {
    await renderThen(<SettingsScreen {...settingsProps(settingsStates.loading_account)} />, (screen) => {
      expect(screen.getAllByText("Loading your account…").length).toBe(3);
      expect(screen.getByText("Refreshing…")).toBeTruthy();
    });
  });

  it("passes the email up trimmed and hints at an address that cannot work", async () => {
    const onChangeEmail = vi.fn();
    const props = settingsProps(settingsStates.signed_in, { onChangeEmail });
    await renderThen(<SettingsScreen {...props} />, async (screen) => {
      const input = screen.getByDisplayValue("books@example.com");
      await fireEvent.changeText(input, "  team@example.org ");
      expect(onChangeEmail).toHaveBeenLastCalledWith("team@example.org");
      expect(screen.queryByText(/Check the address/)).toBeNull();
      await fireEvent.changeText(input, "team@example");
      expect(onChangeEmail).toHaveBeenLastCalledWith("team@example");
      expect(screen.getByText(/Check the address/)).toBeTruthy();
    });
  });

  it("follows an email that changes from outside", async () => {
    const props = settingsProps({ ...settingsStates.signed_out, email: "" });
    const screen = await render(<SettingsScreen {...props} />);
    await screen.rerender(<SettingsScreen {...props} email="saved@example.com" />);
    expect(screen.getByDisplayValue("saved@example.com")).toBeTruthy();
    await screen.unmount();
  });
});

describe("HomeScreen", () => {
  const states: Array<[string, WalletState, boolean]> = [
    ["disconnected, empty", walletDisconnected, false],
    ["connecting", walletConnecting, false],
    ["connected, empty", walletConnected, false],
    ["connected, with proofs", walletConnected, true],
  ];

  it.each(states)("renders %s", async (_name, wallet, withProofs) => {
    await renderThen(
      <HomeScreen
        wallet={wallet}
        recentProofs={withProofs ? [proof, proofStored] : []}
        onConnect={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenHistory={vi.fn()}
        onScan={vi.fn()}
        onTrySample={vi.fn()}
        onOpenProof={vi.fn()}
      />,
      (screen) => {
        expect(screen.getByText("Recent proofs")).toBeTruthy();
        expect(screen.getByText("All proofs")).toBeTruthy();
      }
    );
  });

  it("opens Settings from the connected wallet chip, never connect", async () => {
    const onConnect = vi.fn();
    const onOpenSettings = vi.fn();
    const onOpenHistory = vi.fn();
    await renderThen(
      <HomeScreen
        wallet={walletConnected}
        recentProofs={[]}
        onConnect={onConnect}
        onOpenSettings={onOpenSettings}
        onOpenHistory={onOpenHistory}
        onScan={vi.fn()}
        onTrySample={vi.fn()}
        onOpenProof={vi.fn()}
      />,
      async (screen) => {
        await fireEvent.press(screen.getByLabelText("Wallet connected 7xKX…gAsU"));
        expect(onOpenSettings).toHaveBeenCalledTimes(1);
        expect(onConnect).not.toHaveBeenCalled();
        await fireEvent.press(screen.getByText("All proofs"));
        expect(onOpenHistory).toHaveBeenCalledTimes(1);
      }
    );
  });

  it("connects from the chip when no wallet is connected", async () => {
    const onConnect = vi.fn();
    const onOpenSettings = vi.fn();
    await renderThen(
      <HomeScreen
        wallet={walletDisconnected}
        recentProofs={[]}
        onConnect={onConnect}
        onOpenSettings={onOpenSettings}
        onOpenHistory={vi.fn()}
        onScan={vi.fn()}
        onTrySample={vi.fn()}
        onOpenProof={vi.fn()}
      />,
      async (screen) => {
        await fireEvent.press(screen.getByLabelText("Connect Solana wallet"));
        expect(onConnect).toHaveBeenCalledTimes(1);
        expect(onOpenSettings).not.toHaveBeenCalled();
      }
    );
  });
});

describe("HistoryScreen", () => {
  it.each([
    ["with proofs", [proof, proofStored]],
    ["empty", []],
  ])("renders %s and goes back from the header", async (_name, proofs) => {
    const onBack = vi.fn();
    await renderThen(
      <HistoryScreen proofs={proofs} onOpenProof={vi.fn()} onScan={vi.fn()} onBack={onBack} />,
      async (screen) => {
        expect(screen.getByText("Proof history")).toBeTruthy();
        await fireEvent.press(screen.getByLabelText("Go back"));
        expect(onBack).toHaveBeenCalledTimes(1);
      }
    );
  });
});

describe("MatchScreen", () => {
  const states: Array<[string, Partial<MatchScreenProps>]> = [
    ["loading", { state: "loading", candidates: [], selectedSignature: null }],
    ["ready", {}],
    ["empty", { state: "empty", candidates: [], selectedSignature: null, error: errors.no_payments }],
    ["error", { state: "error", candidates: [], selectedSignature: null, error: errors.rate_unavailable }],
    [
      "pasted, ready",
      { pastedSignature, candidates: pastedCandidates, selectedSignature: pastedCandidates[0].payment.signature },
    ],
    ["pasted, loading", { pastedSignature, state: "loading", candidates: [], selectedSignature: null }],
    [
      "pasted, error",
      { pastedSignature, state: "error", candidates: [], selectedSignature: null, error: pastedSignatureError },
    ],
  ];

  it.each(states)("renders %s", async (_name, overrides) => {
    const props = matchProps(overrides);
    await renderThen(<MatchScreen {...props} />, (screen) => {
      expect(screen.getByText("Match payment")).toBeTruthy();
      const lookupRow = props.pastedSignature
        ? "Paste another transaction signature"
        : "Know the payment? Paste its transaction signature";
      if (props.state === "loading") expect(screen.queryByText(lookupRow)).toBeNull();
      else expect(screen.getByText(lookupRow)).toBeTruthy();
      if (props.pastedSignature) expect(screen.getByText("Showing the transaction you pasted")).toBeTruthy();
      if (props.error) expect(screen.getByText(props.error.message)).toBeTruthy();
    });
  });

  it("looks up a pasted signature only when it is one, trimmed", async () => {
    const onUseSignature = vi.fn();
    await renderThen(<MatchScreen {...matchProps({ onUseSignature })} />, async (screen) => {
      await fireEvent.press(screen.getByText("Know the payment? Paste its transaction signature"));
      const input = screen.getByLabelText("Transaction signature");

      await fireEvent.changeText(input, "not-a-signature");
      expect(screen.getByText(/This is not a transaction signature yet/)).toBeTruthy();
      await fireEvent.press(screen.getByText("Look up"));
      expect(onUseSignature).not.toHaveBeenCalled();

      // 64 to 90 base58 characters; 0, O, I and l are not base58.
      await fireEvent.changeText(input, `${pastedSignature.slice(0, 60)}0OIl`);
      await fireEvent.press(screen.getByText("Look up"));
      expect(onUseSignature).not.toHaveBeenCalled();

      await fireEvent.changeText(input, `  ${pastedSignature}\n`);
      await fireEvent.press(screen.getByText("Look up"));
      expect(onUseSignature).toHaveBeenCalledWith(pastedSignature);
      // The field closes after a lookup.
      expect(screen.queryByLabelText("Transaction signature")).toBeNull();
    });
  });

  it("closes the signature field without a lookup", async () => {
    const onUseSignature = vi.fn();
    await renderThen(<MatchScreen {...matchProps({ onUseSignature })} />, async (screen) => {
      await fireEvent.press(screen.getByText("Know the payment? Paste its transaction signature"));
      await fireEvent.press(screen.getByLabelText("Close the signature field"));
      expect(screen.queryByLabelText("Transaction signature")).toBeNull();
      expect(onUseSignature).not.toHaveBeenCalled();
    });
  });

  it("goes back to the search around the receipt time", async () => {
    const onClearSignature = vi.fn();
    const props = matchProps({
      pastedSignature,
      candidates: pastedCandidates,
      selectedSignature: pastedCandidates[0].payment.signature,
      onClearSignature,
    });
    await renderThen(<MatchScreen {...props} />, async (screen) => {
      expect(screen.getByText("1 payment in this transaction")).toBeTruthy();
      expect(screen.getByText("Chosen by its transaction signature")).toBeTruthy();
      await fireEvent.press(screen.getByText("Search around the receipt time"));
      expect(onClearSignature).toHaveBeenCalledTimes(1);
    });
  });
});

describe("ResultScreen", () => {
  const states: ResultScreenProps["signing"][] = ["idle", "uploading", "awaiting_wallet", "sending", "error"];

  it.each(states)("renders the %s signing state", async (signing) => {
    await renderThen(
      <ResultScreen
        valuation={valuation}
        signing={signing}
        error={signing === "error" ? errors.sign_rejected : null}
        onSign={vi.fn()}
        onBack={vi.fn()}
      />,
      (screen) => {
        expect(screen.getByText("Price data by CoinGecko")).toBeTruthy();
      }
    );
  });

  it("shows the upload as a busy button that cannot sign yet", async () => {
    const onSign = vi.fn();
    await renderThen(
      <ResultScreen valuation={valuation} signing="uploading" error={null} onSign={onSign} onBack={vi.fn()} />,
      async (screen) => {
        await fireEvent.press(screen.getByText("Saving the receipt…"));
        expect(onSign).not.toHaveBeenCalled();
      }
    );
  });

  it("says what is public and that the receipt file stays private", async () => {
    await renderThen(
      <ResultScreen valuation={valuation} signing="idle" error={null} onSign={vi.fn()} onBack={vi.fn()} />,
      (screen) => {
        expect(
          screen.getByText(
            "Public on Solana for good: your wallet, the totals, times, payment, rate and the receipt's SHA-256. CostSnap keeps the receipt file privately as evidence; it is never public."
          )
        ).toBeTruthy();
      }
    );
  });

  it("says the bundled sample file is public and that nothing is uploaded for it", async () => {
    await renderThen(
      <ResultScreen valuation={valuation} signing="idle" error={null} sampleFile onSign={vi.fn()} onBack={vi.fn()} />,
      (screen) => {
        expect(
          screen.getByText(
            "Public on Solana for good: your wallet, the totals, times, payment, rate and the receipt's SHA-256. The sample receipt is a public file that comes with the app; nothing is uploaded."
          )
        ).toBeTruthy();
        expect(screen.queryByText(/it is never public/)).toBeNull();
      }
    );
  });
});

describe("ProofScreen", () => {
  const states: Array<[string, Partial<ProofScreenProps>]> = [
    ["idle, before escrow", {}],
    ["file held", { proof: proofStored }],
    ["opening email", { proof: proofStored, delivery: "emailing" }],
    ["sending to Telegram", { proof: proofStored, delivery: "sending_telegram" }],
    ["sent to Telegram", { proof: proofStored, delivery: "sent_telegram" }],
    ["delivery error", { proof: proofStored, deliveryError }],
    ["no Telegram linked", { proof: proofStored, onSendTelegram: null }],
  ];

  it.each(states)("renders %s", async (_name, overrides) => {
    const props = proofProps(overrides);
    await renderThen(<ProofScreen {...props} />, (screen) => {
      expect(screen.getByText("Proof signed on Solana")).toBeTruthy();
      if (props.deliveryError) expect(screen.getByText(props.deliveryError.message)).toBeTruthy();
      if (props.proof.fileStored) expect(screen.getByText("Receipt file held by CostSnap")).toBeTruthy();
      else expect(screen.queryByText("Receipt file held by CostSnap")).toBeNull();
      if (props.onSendTelegram === null) {
        expect(screen.queryByText("Send to Telegram")).toBeNull();
      }
    });
  });

  it("emails and sends to Telegram", async () => {
    const props = proofProps({ proof: proofStored });
    await renderThen(<ProofScreen {...props} />, async (screen) => {
      await fireEvent.press(screen.getByText("Email"));
      expect(props.onEmail).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByText("Send to Telegram"));
      expect(props.onSendTelegram).toHaveBeenCalledTimes(1);
    });
  });

  it("labels each delivery state and holds the busy button", async () => {
    const emailing = proofProps({ delivery: "emailing" });
    await renderThen(<ProofScreen {...emailing} />, async (screen) => {
      await fireEvent.press(screen.getByText("Opening email…"));
      expect(emailing.onEmail).not.toHaveBeenCalled();
    });
    const sending = proofProps({ delivery: "sending_telegram" });
    await renderThen(<ProofScreen {...sending} />, async (screen) => {
      await fireEvent.press(screen.getByText("Sending…"));
      expect(sending.onSendTelegram).not.toHaveBeenCalled();
    });
    await renderThen(<ProofScreen {...proofProps({ delivery: "sent_telegram" })} />, (screen) => {
      expect(screen.getByText("Sent to Telegram")).toBeTruthy();
    });
  });
});
