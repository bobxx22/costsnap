/**
 * SettingsScreen — Wallet, sign-in, checks, delivery, proofs and about (Thermal Seal).
 * Reached from the connected wallet chip on Home. Sections sit on dark cards with one hairline each.
 * The only destructive action, "Disconnect wallet", is a quiet dangerGhost button at the end of its section;
 * the app asks for confirmation before it disconnects, and the button is held while a sign-in runs.
 * Pure: props in, callbacks out.
 * The email field keeps a local draft so typing stays smooth; every change is passed up trimmed.
 */

import React, { useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Account, IdentityCheck, SettingsScreenProps } from "../contract";
import { Button } from "../components/Button";
import { ErrorBanner } from "../components/ErrorBanner";
import {
  AlertIcon,
  CheckIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  ReceiptIcon,
  SendIcon,
  ShieldCheckIcon,
  WalletIcon,
} from "../components/Icons";
import { PressableScale } from "../components/PressableScale";
import { ScreenHeader } from "../components/ScreenHeader";
import { theme } from "../theme";
import { formatProofCount, formatReadableDate, looksLikeEmail, shortenMiddle } from "../utils/format";

type Busy = SettingsScreenProps["busy"];
type Tone = "positive" | "progress" | "caution" | "neutral";
type StatusIcon = "shield" | "check" | "alert" | "ring";

const UNAVAILABLE = "Not available right now";

const IDENTITY_NOTE =
  "Optional. Done by Didit; CostSnap keeps only the result. Check only with your own document. A passed check is not a 100% guarantee.";

const SIGN_IN_TEXT =
  "Sign in with your wallet to see your checks, link Telegram and export your proofs. Signing in moves no funds.";

const ICON_COLOR: Record<Tone, string> = {
  positive: theme.colors.accentGreen,
  progress: theme.colors.accentPurpleText,
  caution: theme.colors.warning,
  neutral: theme.colors.textMuted,
};

const TEXT_COLOR: Record<Tone, string> = {
  positive: theme.colors.textPrimary,
  progress: theme.colors.accentPurpleText,
  caution: theme.colors.warning,
  neutral: theme.colors.textSecondary,
};

/* ---------- Small building blocks ---------- */

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      <View style={styles.card}>{children}</View>
    </View>
  );
}

function Divider() {
  return <View style={styles.divider} />;
}

/** A label on the left and a value on the right that wraps instead of truncating. */
function InfoRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <View style={styles.infoRow} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={[styles.infoValue, mono && styles.mono]} numberOfLines={3}>
        {value}
      </Text>
    </View>
  );
}

/** A status is always icon + words + colour, never colour alone. */
function StatusLine({ tone, icon, children }: { tone: Tone; icon: StatusIcon; children: ReactNode }) {
  const iconColor = ICON_COLOR[tone];
  return (
    <View style={styles.statusLine}>
      <View style={styles.statusIcon}>
        {icon === "shield" ? (
          <ShieldCheckIcon size={18} color={iconColor} />
        ) : icon === "check" ? (
          <CheckIcon size={18} color={iconColor} />
        ) : icon === "alert" ? (
          <AlertIcon size={18} color={iconColor} />
        ) : (
          <View
            style={[styles.ring, { borderColor: tone === "neutral" ? theme.colors.borderStrong : iconColor }]}
          >
            {tone === "progress" ? <View style={[styles.ringDot, { backgroundColor: iconColor }]} /> : null}
          </View>
        )}
      </View>
      <Text style={[styles.statusText, { color: TEXT_COLOR[tone] }]}>{children}</Text>
    </View>
  );
}

/** Says why the control above cannot be used, so nothing is silently disabled. */
function Reason({ text }: { text: string }) {
  return <Text style={styles.reason}>{text}</Text>;
}

function Tag({ label, accessibilityLabel }: { label: string; accessibilityLabel: string }) {
  return (
    <View style={styles.tag} accessible accessibilityLabel={accessibilityLabel}>
      <Text style={styles.tagText}>{label}</Text>
    </View>
  );
}

/** A tappable row (>= 48dp): optional icon, label, optional value, then a chevron or an external-link mark. */
function LinkRow({
  label,
  value,
  icon,
  external = false,
  onPress,
}: {
  label: string;
  value?: string;
  icon?: ReactNode;
  external?: boolean;
  onPress: () => void;
}) {
  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole={external ? "link" : "button"}
      accessibilityLabel={value ? `${label}, ${value}` : label}
      contentStyle={styles.linkRow}
    >
      {icon ? <View style={styles.linkIcon}>{icon}</View> : null}
      <Text style={styles.linkLabel} numberOfLines={2}>
        {label}
      </Text>
      {value ? (
        <Text style={styles.linkValue} numberOfLines={1}>
          {value}
        </Text>
      ) : null}
      {external ? (
        <ExternalLinkIcon size={15} color={theme.colors.accentPurpleText} />
      ) : (
        <ChevronRightIcon size={16} color={theme.colors.textMuted} />
      )}
    </PressableScale>
  );
}

/** The whole row toggles (>= 48dp); the native switch shows the state. */
function SwitchRow({
  label,
  sub,
  value,
  disabled,
  onChange,
}: {
  label: string;
  sub?: string;
  value: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <PressableScale
      onPress={() => onChange(!value)}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      contentStyle={styles.switchRow}
    >
      <View style={styles.switchCopy}>
        <Text style={styles.switchLabel}>{label}</Text>
        {sub ? <Text style={styles.switchSub}>{sub}</Text> : null}
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        trackColor={{ false: theme.colors.surfaceElevated, true: theme.colors.accentGreenBorder }}
        thumbColor={value ? theme.colors.accentGreen : theme.colors.textMuted}
        ios_backgroundColor={theme.colors.surfaceElevated}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
    </PressableScale>
  );
}

/* ---------- Pure helpers ---------- */

function identityStatus(identity: IdentityCheck): { tone: Tone; icon: StatusIcon; text: string } {
  const date = identity.updatedAt ? formatReadableDate(identity.updatedAt) : null;
  switch (identity.status) {
    case "approved":
      return { tone: "positive", icon: "shield", text: date ? `Passed on ${date}` : "Passed" };
    case "pending":
      return { tone: "progress", icon: "ring", text: "Started, not finished yet" };
    case "in_review":
      return { tone: "progress", icon: "ring", text: "In review at Didit" };
    case "declined":
      return { tone: "caution", icon: "alert", text: date ? `Declined on ${date}` : "Declined" };
    case "none":
    default:
      return {
        tone: "neutral",
        icon: "ring",
        text: identity.updatedAt ? "No valid check: the last one was not finished or has expired" : "Not checked",
      };
  }
}

/** "@name" whether or not the server sent the "@". */
function atName(username: string): string {
  const clean = username.trim();
  return clean.startsWith("@") ? clean : `@${clean}`;
}

/* ---------- Sections that need the account ---------- */

function IdentityBlock({
  identity,
  available,
  busy,
  blocked,
  onVerify,
}: {
  identity: IdentityCheck;
  available: boolean;
  busy: boolean;
  blocked: boolean;
  onVerify: () => void;
}) {
  const status = identityStatus(identity);
  // A check in review or passed needs no new session (a new one would replace the one under review).
  const canStart = identity.status === "none" || identity.status === "pending" || identity.status === "declined";
  const firstTime = identity.status === "none" && identity.updatedAt === null;
  const label = busy ? "Opening the check…" : firstTime ? "Verify with passport or ID" : "Check again";

  return (
    <View style={styles.block}>
      <View style={styles.blockTitleRow}>
        <Text style={styles.blockTitle}>Passport or ID check</Text>
        {identity.testMode ? (
          <Tag label="Test mode" accessibilityLabel="Test mode: a trial run, not a check of a person" />
        ) : null}
      </View>

      <StatusLine tone={status.tone} icon={status.icon}>
        {status.text}
      </StatusLine>

      {identity.status === "in_review" ? (
        <Text style={styles.body}>The result shows here when the review ends.</Text>
      ) : null}
      {identity.status === "pending" ? (
        <Text style={styles.body}>Finish it on the Didit page, or start it again.</Text>
      ) : null}
      {identity.testMode ? (
        <Text style={styles.body}>Test mode: a trial run, not a check of a person.</Text>
      ) : null}

      {canStart ? (
        <>
          <Button
            label={label}
            onPress={onVerify}
            variant="secondary"
            compact
            loading={busy}
            disabled={!available || blocked}
            icon={<ShieldCheckIcon size={17} color={theme.colors.textPrimary} />}
          />
          {!available ? <Reason text={UNAVAILABLE} /> : null}
        </>
      ) : null}

      <Text style={styles.note}>{IDENTITY_NOTE}</Text>
    </View>
  );
}

function TelegramBlock({
  account,
  busy,
  blocked,
  onLink,
  onUnlink,
  onToggleAutoSend,
}: {
  account: Account;
  busy: boolean;
  blocked: boolean;
  onLink: () => void;
  onUnlink: () => void;
  onToggleAutoSend: (next: boolean) => void;
}) {
  const { telegram, features } = account;
  const available = features.telegram;
  const locked = !available || blocked;

  if (telegram.linked) {
    return (
      <>
        <StatusLine tone="positive" icon="check">
          {telegram.username ? `Linked as ${atName(telegram.username)}` : "Linked"}
        </StatusLine>
        <SwitchRow
          label="Send each new proof"
          sub="To the linked chat, as soon as it is written on Solana."
          value={telegram.autoSend}
          disabled={locked || busy}
          onChange={onToggleAutoSend}
        />
        <Button
          label={busy ? "Saving…" : "Unlink"}
          onPress={onUnlink}
          variant="secondary"
          compact
          loading={busy}
          disabled={locked}
          accessibilityLabel={busy ? "Saving the Telegram change" : "Unlink Telegram"}
          style={styles.smallButton}
        />
        {!available ? <Reason text={UNAVAILABLE} /> : null}
      </>
    );
  }

  return (
    <>
      <StatusLine tone="neutral" icon="ring">
        Not linked
      </StatusLine>
      <Text style={styles.body}>Link a chat to get each new proof and the export there.</Text>
      <Button
        label={busy ? "Opening Telegram…" : "Link Telegram"}
        onPress={onLink}
        variant="secondary"
        compact
        loading={busy}
        disabled={locked}
        icon={<SendIcon size={16} color={theme.colors.textPrimary} />}
      />
      {!available ? <Reason text={UNAVAILABLE} /> : null}
    </>
  );
}

function ExportBlock({
  account,
  busy,
  onExport,
  onExportToTelegram,
}: {
  account: Account;
  busy: Busy;
  onExport: () => void;
  onExportToTelegram: () => void;
}) {
  const count = account.proofCount;
  const nothing = !(count > 0);
  const storageOn = account.features.storage;
  const telegramOn = account.features.telegram;
  const exporting = busy === "export";
  const sending = busy === "export_telegram";

  return (
    <View style={styles.block}>
      <Text style={styles.body}>
        {!storageOn
          ? "One ZIP with every proof of this wallet and the receipt files CostSnap keeps."
          : nothing
            ? "CostSnap holds no proofs of this wallet yet, so there is nothing to export."
            : `CostSnap holds ${formatProofCount(count)} of this wallet. The ZIP has all of them, plus each receipt file CostSnap keeps.`}
      </Text>
      <Button
        label={exporting ? "Preparing the ZIP…" : "Export all proofs (ZIP)"}
        onPress={onExport}
        variant="secondary"
        compact
        loading={exporting}
        disabled={!storageOn || nothing || (busy !== null && !exporting)}
      />
      {account.telegram.linked ? (
        <Button
          label={sending ? "Sending to Telegram…" : "Send the export to Telegram"}
          onPress={onExportToTelegram}
          variant="secondary"
          compact
          loading={sending}
          disabled={!storageOn || !telegramOn || nothing || (busy !== null && !sending)}
          icon={<SendIcon size={16} color={theme.colors.textPrimary} />}
        />
      ) : null}
      {!storageOn ? (
        <Reason text={UNAVAILABLE} />
      ) : account.telegram.linked && !telegramOn && !nothing ? (
        <Reason text="Sending to Telegram is not available right now." />
      ) : null}
    </View>
  );
}

/* ---------- Screen ---------- */

export function SettingsScreen({
  wallet,
  account,
  session,
  deviceLabel,
  email,
  appVersion,
  busy,
  error,
  notice,
  onBack,
  onSignIn,
  onRefresh,
  onDisconnect,
  onVerifyIdentity,
  onLinkTelegram,
  onUnlinkTelegram,
  onToggleTelegramAutoSend,
  onChangeEmail,
  onExport,
  onExportToTelegram,
  onOpenHistory,
  onOpenPrivacy,
  onOpenTerms,
}: SettingsScreenProps) {
  const insets = useSafeAreaInsets();
  const isConnected = wallet.status === "connected";
  const signedIn = session === "signed_in";
  const signingIn = session === "signing_in";
  /** Another action is running: one at a time, so its spinner stays on its own button. */
  const blockedBy = (own: NonNullable<Busy>) => busy !== null && busy !== own;

  // Local draft of the email field; follows the prop when it changes from outside (e.g. loaded from storage).
  const [emailDraft, setEmailDraft] = useState(email);
  const [syncedEmail, setSyncedEmail] = useState(email);
  if (email !== syncedEmail) {
    setSyncedEmail(email);
    if (emailDraft.trim() !== email) setEmailDraft(email);
  }
  const emailTrimmed = emailDraft.trim();
  const emailHint =
    emailTrimmed.length > 0 && !looksLikeEmail(emailTrimmed)
      ? "Check the address: it needs a name, @ and a domain, like name@example.com."
      : null;

  const handleEmailChange = (text: string) => {
    setEmailDraft(text);
    onChangeEmail(text.trim());
  };

  const addressText = wallet.address
    ? shortenMiddle(wallet.address, 6, 6)
    : wallet.status === "connecting"
      ? "Connecting…"
      : wallet.label ?? "Not connected";

  /** What a section that needs the account shows before there is one. */
  const renderGate = (signedOutText: string) => {
    if (!signedIn) return <Text style={styles.body}>{signedOutText}</Text>;
    if (busy === "refresh") {
      return (
        <View style={styles.loadingRow} accessibilityLiveRegion="polite">
          <ActivityIndicator size="small" color={theme.colors.accentPurpleText} />
          <Text style={styles.body}>Loading your account…</Text>
        </View>
      );
    }
    return <Text style={styles.body}>Your account has not loaded yet. Tap Refresh under Sign-in.</Text>;
  };

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.headerWrap}>
        <ScreenHeader title="Settings" leftAction={{ kind: "back", onPress: onBack }} />
      </View>

      {error || notice ? (
        <View style={styles.statusArea}>
          {error ? <ErrorBanner error={error} /> : null}
          {notice ? (
            <View style={styles.notice} accessibilityLiveRegion="polite">
              <CheckIcon size={15} color={theme.colors.accentGreen} />
              <Text style={styles.noticeText}>{notice}</Text>
            </View>
          ) : null}
        </View>
      ) : null}

      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView
          style={styles.flex}
          contentContainerStyle={[
            styles.scrollContent,
            { paddingBottom: Math.max(insets.bottom, theme.space.lg) + theme.space.md },
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* 1. Wallet */}
          <Section title="Wallet">
            <InfoRow label="Address" value={addressText} mono={Boolean(wallet.address)} />
            <InfoRow label="Device" value={deviceLabel.trim() || "This phone"} />
            {isConnected ? (
              <>
                <Divider />
                <Button
                  label="Disconnect wallet"
                  onPress={onDisconnect}
                  variant="dangerGhost"
                  compact
                  disabled={signingIn}
                  style={styles.disconnect}
                />
              </>
            ) : null}
          </Section>

          {/* 2. Sign-in */}
          <Section title="Sign-in">
            {signedIn ? (
              <View style={styles.block}>
                <StatusLine tone="positive" icon="check">
                  Signed in with this wallet
                </StatusLine>
                <Text style={styles.body}>
                  Refresh reloads your checks, the Telegram link and the proof count from CostSnap.
                </Text>
                <Button
                  label={busy === "refresh" ? "Refreshing…" : "Refresh"}
                  onPress={onRefresh}
                  variant="secondary"
                  compact
                  loading={busy === "refresh"}
                  disabled={blockedBy("refresh")}
                  style={styles.smallButton}
                />
              </View>
            ) : (
              <View style={styles.block}>
                <Text style={styles.body}>{SIGN_IN_TEXT}</Text>
                {isConnected ? (
                  <Button
                    label={signingIn ? "Signing in…" : "Sign in with wallet"}
                    onPress={onSignIn}
                    loading={signingIn}
                    haptic="light"
                    icon={<WalletIcon size={19} color={theme.colors.textOnAccent} />}
                  />
                ) : (
                  <Reason text="Connect a wallet on the home screen first." />
                )}
              </View>
            )}
          </Section>

          {/* 3. Checks */}
          <Section title="Checks">
            {account ? (
              <>
                <View style={styles.block}>
                  <Text style={styles.blockTitle}>Seeker Genesis Token</Text>
                  {account.seeker ? (
                    <StatusLine tone="positive" icon="shield">
                      Seeker owner, token <Text style={styles.mono}>#{account.seeker.member}</Text>
                    </StatusLine>
                  ) : (
                    <StatusLine tone="neutral" icon="ring">
                      No Seeker Genesis Token found in this wallet
                    </StatusLine>
                  )}
                </View>
                <Divider />
                <IdentityBlock
                  identity={account.identity}
                  available={account.features.identity}
                  busy={busy === "identity"}
                  blocked={blockedBy("identity")}
                  onVerify={onVerifyIdentity}
                />
              </>
            ) : (
              <View style={styles.block}>
                {renderGate("Sign in to see this wallet's Seeker Genesis Token and passport or ID check.")}
              </View>
            )}
          </Section>

          {/* 4. Delivery */}
          <Section title="Delivery">
            <View style={styles.block}>
              <Text style={styles.blockTitle}>Telegram</Text>
              {account ? (
                <TelegramBlock
                  account={account}
                  busy={busy === "telegram"}
                  blocked={blockedBy("telegram")}
                  onLink={onLinkTelegram}
                  onUnlink={onUnlinkTelegram}
                  onToggleAutoSend={onToggleTelegramAutoSend}
                />
              ) : (
                renderGate("Sign in to link a Telegram chat that gets each new proof.")
              )}
            </View>
            <Divider />
            <View style={styles.block}>
              <Text style={styles.blockTitle}>Email</Text>
              <Text style={styles.body}>
                Filled in as the recipient when you tap Email on a proof. Kept on this phone.
              </Text>
              <TextInput
                value={emailDraft}
                onChangeText={handleEmailChange}
                placeholder="name@example.com"
                placeholderTextColor={theme.colors.textMuted}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                textContentType="emailAddress"
                spellCheck={false}
                returnKeyType="done"
                accessibilityLabel="Default email address for proofs"
                style={[styles.input, emailHint !== null && styles.inputWarn]}
              />
              {emailHint ? <Text style={styles.hintWarn}>{emailHint}</Text> : null}
            </View>
          </Section>

          {/* 5. Your proofs */}
          <Section title="Your proofs">
            <LinkRow
              label="All proofs"
              icon={<ReceiptIcon size={18} color={theme.colors.textSecondary} />}
              onPress={onOpenHistory}
            />
            <Divider />
            {account ? (
              <ExportBlock
                account={account}
                busy={busy}
                onExport={onExport}
                onExportToTelegram={onExportToTelegram}
              />
            ) : (
              <View style={styles.block}>
                {renderGate("Sign in to export all your proofs and their receipt files as one ZIP.")}
              </View>
            )}
          </Section>

          {/* 6. About */}
          <Section title="About">
            <LinkRow label="Privacy" external onPress={onOpenPrivacy} />
            <Divider />
            <LinkRow label="Terms" external onPress={onOpenTerms} />
            <Divider />
            <InfoRow label="App version" value={appVersion.trim() || "Unknown"} mono />
          </Section>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: theme.colors.bg,
  },
  flex: {
    flex: 1,
  },
  headerWrap: {
    paddingHorizontal: theme.space.md,
  },
  statusArea: {
    paddingHorizontal: theme.space.md,
    paddingBottom: theme.space.xs,
    gap: theme.space.xs,
  },
  notice: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.space.xs,
    paddingVertical: theme.space.xxs,
  },
  noticeText: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.caption.fontSize,
    lineHeight: 17,
    color: theme.colors.accentGreen,
  },
  scrollContent: {
    paddingHorizontal: theme.space.md,
    paddingTop: theme.space.xs,
    gap: theme.space.xl,
  },
  section: {
    gap: theme.space.xs,
  },
  sectionTitle: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: theme.type.bodySmall.lineHeight,
    color: theme.colors.textSecondary,
    paddingHorizontal: 2,
  },
  card: {
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.md,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
    gap: theme.space.xs,
  },
  divider: {
    height: 1,
    backgroundColor: theme.colors.borderSubtle,
    marginVertical: theme.space.xxs,
  },
  block: {
    gap: theme.space.sm,
    paddingVertical: theme.space.xxs,
  },
  blockTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.sm,
  },
  blockTitle: {
    flexShrink: 1,
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.body.fontSize,
    lineHeight: theme.type.body.lineHeight,
    color: theme.colors.textPrimary,
  },
  body: {
    flexShrink: 1,
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: theme.type.bodySmall.lineHeight,
    color: theme.colors.textSecondary,
  },
  note: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.micro.fontSize,
    lineHeight: 16,
    color: theme.colors.textMuted,
  },
  reason: {
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.caption.fontSize,
    lineHeight: theme.type.caption.lineHeight,
    color: theme.colors.textMuted,
  },
  hintWarn: {
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.caption.fontSize,
    lineHeight: 17,
    color: theme.colors.warning,
  },
  infoRow: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.md,
  },
  infoLabel: {
    flexShrink: 0,
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: theme.type.bodySmall.lineHeight,
    color: theme.colors.textMuted,
  },
  infoValue: {
    flex: 1,
    minWidth: 0,
    textAlign: "right",
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: theme.type.bodySmall.lineHeight,
    color: theme.colors.textPrimary,
  },
  mono: {
    fontFamily: theme.fonts.monoMedium,
    fontVariant: ["tabular-nums"],
  },
  statusLine: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.space.xs,
  },
  statusIcon: {
    width: 20,
    height: 20,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  ring: {
    width: 14,
    height: 14,
    borderRadius: theme.radius.pill,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  ringDot: {
    width: 6,
    height: 6,
    borderRadius: theme.radius.pill,
  },
  statusText: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: 20,
  },
  tag: {
    flexShrink: 0,
    paddingHorizontal: theme.space.xs,
    paddingVertical: 3,
    borderRadius: theme.radius.xs,
    backgroundColor: theme.colors.warningDim,
    borderWidth: 1,
    borderColor: theme.colors.warningBorder,
  },
  tagText: {
    fontFamily: theme.fonts.monoSemiBold,
    fontSize: theme.type.micro.fontSize,
    lineHeight: theme.type.micro.lineHeight,
    color: theme.colors.warning,
    letterSpacing: 0.2,
  },
  linkRow: {
    minHeight: theme.sizes.touchMin,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
  },
  linkIcon: {
    width: 22,
    alignItems: "center",
    flexShrink: 0,
  },
  linkLabel: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.body.fontSize,
    lineHeight: theme.type.body.lineHeight,
    color: theme.colors.textPrimary,
  },
  linkValue: {
    flexShrink: 0,
    fontFamily: theme.fonts.monoRegular,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.textMuted,
    fontVariant: ["tabular-nums"],
  },
  switchRow: {
    minHeight: theme.sizes.touchMin,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
  },
  switchCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  switchLabel: {
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: theme.type.bodySmall.lineHeight,
    color: theme.colors.textPrimary,
  },
  switchSub: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.caption.fontSize,
    lineHeight: 16,
    color: theme.colors.textMuted,
  },
  input: {
    minHeight: theme.sizes.touchMin,
    backgroundColor: theme.colors.surfaceInset,
    borderWidth: 1,
    borderColor: theme.colors.borderStrong,
    borderRadius: theme.radius.sm,
    paddingHorizontal: theme.space.sm + 2,
    paddingVertical: theme.space.xs + 2,
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.body.fontSize,
    color: theme.colors.textPrimary,
  },
  inputWarn: {
    borderColor: theme.colors.warningBorder,
  },
  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.xs,
  },
  smallButton: {
    alignSelf: "flex-start",
  },
  disconnect: {
    alignSelf: "flex-start",
    marginLeft: -theme.space.md,
  },
});
