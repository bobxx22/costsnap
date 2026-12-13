import { describe, expect, it } from "vitest";
import { commandOf, TEXTS } from "./telegram-bot";

// Chat ids, names and texts are made up.
const update = (message: Record<string, unknown>) => ({ update_id: 1, message: { message_id: 7, date: 1, ...message } });
const privateChat = { id: 4242, type: "private" };
const person = { id: 4242, is_bot: false, first_name: "Ann", username: "ann_example" };

describe("which messages the bot answers", () => {
  it("reads a command, its argument and the person's @name in a private chat", () => {
    expect(commandOf(update({ chat: privateChat, from: person, text: "/start AbCdEfGhIjKlMnOpQrStUvWx" }))).toEqual({
      chatId: 4242,
      username: "ann_example",
      command: "start",
      arg: "AbCdEfGhIjKlMnOpQrStUvWx",
    });
    expect(commandOf(update({ chat: privateChat, from: person, text: "/LAST@costsnap_test_bot" }))).toMatchObject({ command: "last", arg: "" });
    expect(commandOf(update({ chat: privateChat, from: { id: 4242, is_bot: false }, text: "  /help  " }))).toMatchObject({
      command: "help",
      username: null,
    });
  });

  it("reads plain text as no command, so it gets the short help", () => {
    expect(commandOf(update({ chat: privateChat, from: person, text: "hello there" }))).toMatchObject({ command: "", arg: "" });
  });

  it("ignores groups, channels, other bots, messages without text and anything that is not an update", () => {
    expect(commandOf(update({ chat: { id: -100, type: "group" }, from: person, text: "/last" }))).toBeNull();
    expect(commandOf(update({ chat: { id: -100, type: "supergroup" }, from: person, text: "/last" }))).toBeNull();
    expect(commandOf(update({ chat: { id: -100, type: "channel" }, text: "/last" }))).toBeNull();
    expect(commandOf(update({ chat: privateChat, from: { ...person, is_bot: true }, text: "/last" }))).toBeNull();
    expect(commandOf(update({ chat: privateChat, from: person, photo: [] }))).toBeNull();
    expect(commandOf({ update_id: 2, edited_message: { chat: privateChat, text: "/last" } })).toBeNull();
    expect(commandOf(null)).toBeNull();
    expect(commandOf("text")).toBeNull();
    expect(commandOf(update({ chat: { id: "4242", type: "private" }, from: person, text: "/last" }))).toBeNull();
  });

  it("keeps a weird @name out of the record", () => {
    expect(commandOf(update({ chat: privateChat, from: { ...person, username: "<b>x</b>" }, text: "/help" }))).toMatchObject({ username: null });
  });
});

describe("the bot's texts", () => {
  it("name the wallet shortened, in code, and the commands", () => {
    expect(TEXTS.linked("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU")).toBe(
      "Linked to wallet <code>7xKX…gAsU</code>. New proofs will arrive here. /last, /export, /unlink, /help",
    );
  });

  it("say how to get a new link", () => {
    expect(TEXTS.badCode).toMatch(/expired or was already used/);
    expect(TEXTS.badCode).toMatch(/Link Telegram/);
    expect(TEXTS.intro).toMatch(/Link Telegram/);
  });
});
