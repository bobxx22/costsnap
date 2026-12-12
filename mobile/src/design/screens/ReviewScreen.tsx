/**
 * ReviewScreen — Verify or manually enter receipt fields before payment matching.
 * Supports: all confident fields, unsure fields highlighted in amber, and manual
 * entry without a photo (imageUri === null).
 */

import React, { useEffect, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Image } from "expo-image";
import * as Haptics from "expo-haptics";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ReceiptFields, ReviewScreenProps } from "../contract";
import { Button } from "../components/Button";
import { AlertIcon } from "../components/Icons";
import { PressableScale } from "../components/PressableScale";
import { ReceiptSlip } from "../components/ReceiptSlip";
import { SampleBadge } from "../components/SampleBadge";
import { ScreenHeader } from "../components/ScreenHeader";
import { theme } from "../theme";
import { isSampleReceipt, parseAmountInput } from "../utils/format";

type UnsureKey = ReceiptFields["unsure"][number];

const QUICK_CURRENCIES = ["UAH", "USD", "EUR", "GBP", "PLN"] as const;

function FieldLabel({ label, unsure, optional }: { label: string; unsure?: boolean; optional?: boolean }) {
  return (
    <View style={styles.fieldLabelRow}>
      <Text style={styles.fieldLabel}>
        {label}
        {optional ? <Text style={styles.optionalTag}> (optional)</Text> : null}
      </Text>
      {unsure ? (
        <View style={styles.unsureChip}>
          <AlertIcon size={12} color={theme.colors.warning} />
          <Text style={styles.unsureChipText}>Check</Text>
        </View>
      ) : null}
    </View>
  );
}

export function ReviewScreen({
  imageUri,
  fields,
  onChange,
  onConfirm,
  onRetake,
}: ReviewScreenProps) {
  const insets = useSafeAreaInsets();
  const isManual = imageUri === null;
  const isSample = isSampleReceipt(fields);

  const [amountDraft, setAmountDraft] = useState(
    Number.isFinite(fields.amount) && fields.amount > 0 ? String(fields.amount) : ""
  );
  // Whether the total in the field was typed here (and so is read with the currency's separators), or came in.
  const amountTyped = useRef(false);

  // Sync draft when fields object changes externally (e.g. switching gallery presets)
  useEffect(() => {
    const parsedDraft = parseAmountInput(amountDraft, fields.currency);
    if (Number.isFinite(fields.amount) && parsedDraft !== fields.amount && !(Number.isNaN(parsedDraft) && fields.amount === 0)) {
      amountTyped.current = false;
      setAmountDraft(fields.amount > 0 ? String(fields.amount) : "");
    }
  }, [fields.amount]);

  const isUnsure = (key: UnsureKey) => fields.unsure.includes(key);

  const patchField = <K extends keyof ReceiptFields>(
    key: K,
    value: ReceiptFields[K],
    clearUnsureKey?: UnsureKey
  ) => {
    const nextUnsure = clearUnsureKey
      ? fields.unsure.filter((item) => item !== clearUnsureKey)
      : fields.unsure;
    onChange({
      ...fields,
      [key]: value,
      unsure: nextUnsure,
    });
  };

  const handleAmountChange = (raw: string) => {
    const cleaned = raw.replace(/[^0-9.,\s]/g, "");
    amountTyped.current = true;
    setAmountDraft(cleaned);
    const parsed = parseAmountInput(cleaned, fields.currency);
    patchField("amount", Number.isFinite(parsed) ? parsed : 0, "amount");
  };

  /** A new currency; a total typed here is read again with it (three decimals, or a thousands group). */
  const patchCurrency = (code: string) => {
    const reparsed = amountTyped.current ? parseAmountInput(amountDraft, code) : NaN;
    onChange({
      ...fields,
      currency: code,
      amount: Number.isFinite(reparsed) ? reparsed : fields.amount,
      unsure: fields.unsure.filter((item) => item !== "currency"),
    });
  };

  const handleCurrencySelect = (code: string) => {
    void Haptics.selectionAsync().catch(() => {});
    patchCurrency(code);
  };

  const hasValidAmount = Number.isFinite(fields.amount) && fields.amount > 0;
  const hasValidDate = /^\d{4}-\d{2}-\d{2}$/.test(fields.date.trim());
  const hasValidCurrency = fields.currency.trim().length >= 3;
  const canConfirm = hasValidAmount && hasValidDate && hasValidCurrency;

  const validationReason = !hasValidAmount
    ? "Enter a receipt total above zero to continue."
    : !hasValidCurrency
      ? "Enter a 3-letter currency code (e.g. UAH, EUR, USD)."
      : !hasValidDate
        ? "Use YYYY-MM-DD format for the receipt date."
        : null;

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.headerWrap}>
        <ScreenHeader
          title={isManual ? "Enter receipt" : "Review receipt"}
          leftAction={{
            kind: "back",
            label: isManual ? "Back" : "Retake",
            onPress: onRetake,
          }}
          rightSlot={isSample ? <SampleBadge /> : null}
        />
      </View>

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {imageUri ? (
            <View style={styles.previewStrip}>
              <Image
                source={{ uri: imageUri }}
                style={styles.thumbnail}
                contentFit="cover"
                accessibilityLabel="Captured receipt thumbnail"
              />
              <View style={styles.previewInfo}>
                <Text style={styles.previewTitle}>Receipt captured</Text>
                <Text style={styles.previewSub}>
                  Correct any number below before matching against your wallet.
                </Text>
              </View>
              <Button
                label="Retake"
                onPress={onRetake}
                variant="secondary"
                compact
              />
            </View>
          ) : (
            <View style={styles.manualBanner}>
              <Text style={styles.manualTitle}>Manual entry</Text>
              <Text style={styles.manualSub}>
                Enter the total, currency, and time from your receipt to find the matching Solana payment.
              </Text>
            </View>
          )}

          {fields.unsure.length > 0 ? (
            <View style={styles.unsureBanner} accessibilityRole="alert">
              <AlertIcon size={18} color={theme.colors.warning} />
              <Text style={styles.unsureBannerText}>
                Check the highlighted fields before continuing: they were hard to read, or filled in for you.
              </Text>
            </View>
          ) : null}

          <ReceiptSlip showSecurityStripe>
            {/* Total & Currency */}
            <View style={styles.fieldGroup}>
              <FieldLabel label="Total paid" unsure={isUnsure("amount") || isUnsure("currency")} />
              <View style={styles.amountRow}>
                <TextInput
                  value={amountDraft}
                  onChangeText={handleAmountChange}
                  placeholder="0.00"
                  placeholderTextColor={theme.colors.textMuted}
                  keyboardType="decimal-pad"
                  returnKeyType="done"
                  accessibilityLabel="Receipt total amount"
                  style={[
                    styles.input,
                    styles.amountInput,
                    isUnsure("amount") && styles.inputUnsure,
                  ]}
                />
                <TextInput
                  value={fields.currency}
                  onChangeText={(txt) => patchCurrency(txt.toUpperCase().replace(/[^A-Z]/g, ""))}
                  placeholder="UAH"
                  placeholderTextColor={theme.colors.textMuted}
                  autoCapitalize="characters"
                  maxLength={5}
                  accessibilityLabel="Receipt currency code"
                  style={[
                    styles.input,
                    styles.currencyInput,
                    isUnsure("currency") && styles.inputUnsure,
                  ]}
                />
              </View>

              <View style={styles.chipRow}>
                {QUICK_CURRENCIES.map((code) => {
                  const active = fields.currency.trim().toUpperCase() === code;
                  return (
                    <PressableScale
                      key={code}
                      onPress={() => handleCurrencySelect(code)}
                      accessibilityRole="button"
                      accessibilityLabel={`Set currency to ${code}`}
                      accessibilityState={{ selected: active }}
                      contentStyle={[styles.currencyChip, active && styles.currencyChipActive]}
                    >
                      <Text style={[styles.currencyChipText, active && styles.currencyChipTextActive]}>
                        {code}
                      </Text>
                    </PressableScale>
                  );
                })}
              </View>
            </View>

            {/* Date & Time */}
            <View style={styles.twoCol}>
              <View style={[styles.fieldGroup, styles.colFlex]}>
                <FieldLabel label="Date" unsure={isUnsure("date")} />
                <TextInput
                  value={fields.date}
                  onChangeText={(txt) => patchField("date", txt, "date")}
                  placeholder="YYYY-MM-DD"
                  placeholderTextColor={theme.colors.textMuted}
                  keyboardType="numbers-and-punctuation"
                  maxLength={10}
                  accessibilityLabel="Receipt date in YYYY-MM-DD format"
                  style={[styles.input, styles.monoInput, isUnsure("date") && styles.inputUnsure]}
                />
              </View>

              <View style={[styles.fieldGroup, styles.colFlex]}>
                <FieldLabel label="Time" unsure={isUnsure("time")} optional />
                <TextInput
                  value={fields.time ?? ""}
                  onChangeText={(txt) =>
                    patchField("time", txt.trim().length === 0 ? null : txt, "time")
                  }
                  placeholder="HH:MM"
                  placeholderTextColor={theme.colors.textMuted}
                  keyboardType="numbers-and-punctuation"
                  maxLength={5}
                  accessibilityLabel="Receipt time in 24-hour HH:MM format"
                  style={[styles.input, styles.monoInput, isUnsure("time") && styles.inputUnsure]}
                />
              </View>
            </View>

            {/* Time zone */}
            <View style={styles.fieldGroup}>
              <FieldLabel label="Time zone" />
              <TextInput
                value={fields.timeZone}
                onChangeText={(txt) => patchField("timeZone", txt)}
                placeholder="Europe/Kyiv"
                placeholderTextColor={theme.colors.textMuted}
                autoCorrect={false}
                accessibilityLabel="Receipt time zone"
                style={[styles.input, styles.monoInput]}
              />
            </View>

            {/* Merchant */}
            <View style={[styles.fieldGroup, styles.lastGroup]}>
              <FieldLabel label="Merchant" unsure={isUnsure("merchant")} optional />
              <TextInput
                value={fields.merchant ?? ""}
                onChangeText={(txt) =>
                  patchField("merchant", txt.trim().length === 0 ? null : txt, "merchant")
                }
                placeholder="Venue or store name"
                placeholderTextColor={theme.colors.textMuted}
                accessibilityLabel="Merchant name"
                style={[styles.input, isUnsure("merchant") && styles.inputUnsure]}
              />
              <Text style={styles.privacyNote}>
                Only date, time, total, currency, and venue are read. Buyer name and card numbers are ignored.
              </Text>
            </View>
          </ReceiptSlip>
        </ScrollView>

        <View
          style={[
            styles.footer,
            { paddingBottom: Math.max(insets.bottom, theme.space.md) },
          ]}
        >
          {validationReason ? (
            <Text style={styles.validationText}>{validationReason}</Text>
          ) : null}
          <Button
            label="Find matching payment"
            onPress={onConfirm}
            disabled={!canConfirm}
            haptic="light"
          />
        </View>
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
  scrollContent: {
    paddingHorizontal: theme.space.md,
    paddingTop: theme.space.xs,
    paddingBottom: theme.space.xl,
    gap: theme.space.md,
  },
  previewStrip: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.md,
    padding: theme.space.sm,
    gap: theme.space.sm,
  },
  thumbnail: {
    width: 48,
    height: 60,
    borderRadius: theme.radius.xs,
    backgroundColor: theme.colors.surfaceElevated,
    borderWidth: 1,
    borderColor: theme.colors.border,
    flexShrink: 0,
  },
  previewInfo: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  previewTitle: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.bodySmall.fontSize,
    color: theme.colors.textPrimary,
  },
  previewSub: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.caption.fontSize,
    lineHeight: 16,
    color: theme.colors.textSecondary,
  },
  manualBanner: {
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.md,
    padding: theme.space.md,
    gap: 4,
  },
  manualTitle: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.bodySmall.fontSize,
    color: theme.colors.textPrimary,
  },
  manualSub: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.caption.fontSize,
    lineHeight: 17,
    color: theme.colors.textSecondary,
  },
  unsureBanner: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.space.sm,
    backgroundColor: theme.colors.warningDim,
    borderWidth: 1,
    borderColor: theme.colors.warningBorder,
    borderRadius: theme.radius.md,
    padding: theme.space.sm + 2,
  },
  unsureBannerText: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.caption.fontSize,
    lineHeight: 18,
    color: theme.colors.warning,
  },
  fieldGroup: {
    marginBottom: theme.space.md,
    gap: theme.space.xs,
  },
  lastGroup: {
    marginBottom: 0,
  },
  fieldLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.xs,
  },
  fieldLabel: {
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.textSecondary,
  },
  optionalTag: {
    color: theme.colors.textMuted,
    fontFamily: theme.fonts.sansRegular,
  },
  unsureChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: theme.radius.xs,
    backgroundColor: theme.colors.warningDim,
    borderWidth: 1,
    borderColor: theme.colors.warningBorder,
  },
  unsureChipText: {
    fontFamily: theme.fonts.monoMedium,
    fontSize: 10,
    color: theme.colors.warning,
  },
  amountRow: {
    flexDirection: "row",
    gap: theme.space.xs,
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
  amountInput: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fonts.monoSemiBold,
    fontSize: 22,
    fontVariant: ["tabular-nums"],
  },
  currencyInput: {
    width: 88,
    fontFamily: theme.fonts.monoSemiBold,
    fontSize: 16,
    textAlign: "center",
    flexShrink: 0,
  },
  monoInput: {
    fontFamily: theme.fonts.monoMedium,
    fontSize: theme.type.monoBody.fontSize,
    fontVariant: ["tabular-nums"],
  },
  inputUnsure: {
    borderColor: theme.colors.warning,
    backgroundColor: theme.colors.warningDim,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.space.xs,
    marginTop: 2,
  },
  currencyChip: {
    minHeight: 34,
    paddingHorizontal: theme.space.sm,
    borderRadius: theme.radius.xs,
    backgroundColor: theme.colors.surfaceInset,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  currencyChipActive: {
    backgroundColor: theme.colors.accentGreenDim,
    borderColor: theme.colors.accentGreenBorder,
  },
  currencyChipText: {
    fontFamily: theme.fonts.monoMedium,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.textSecondary,
  },
  currencyChipTextActive: {
    color: theme.colors.accentGreen,
  },
  twoCol: {
    flexDirection: "row",
    gap: theme.space.sm,
  },
  colFlex: {
    flex: 1,
    minWidth: 0,
  },
  privacyNote: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.micro.fontSize,
    lineHeight: 16,
    color: theme.colors.textMuted,
    marginTop: 2,
  },
  footer: {
    paddingHorizontal: theme.space.md,
    paddingTop: theme.space.sm,
    backgroundColor: theme.colors.bg,
    borderTopWidth: 1,
    borderTopColor: theme.colors.borderSubtle,
    gap: theme.space.xs,
  },
  validationText: {
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.warning,
    textAlign: "center",
  },
});
