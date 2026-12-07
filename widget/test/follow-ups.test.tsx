/** @jsxImportSource preact */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/ui/App";
import { API, config, sseBody } from "./fixtures";
import type { ChatEvent } from "../../src/shared/widget-protocol";

function mount() {
  return render(<App config={config} apiBase={API} siteKey="pk_test" store={sessionStorage} />);
}

async function openPanel() {
  fireEvent.click(screen.getByLabelText("Open chat"));
  return screen.findByRole("dialog");
}

function type(text: string) {
  const ta = screen.getByPlaceholderText("Type a message") as HTMLTextAreaElement;
  fireEvent.input(ta, { target: { value: text } });
  fireEvent.keyDown(ta, { key: "Enter" });
}

const reply = (text: string, followUps?: unknown): ChatEvent[] => [
  { type: "start", cid: "c1" },
  { type: "delta", text },
  { type: "done", messageId: `m-${text}`, images: [], ...(followUps === undefined ? {} : { followUps }) } as ChatEvent,
];

/** Answers each chat request with the next scripted reply, and keeps what was sent. */
function stubChat(replies: ChatEvent[][], conversation: unknown = { messages: [] }) {
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname.endsWith("/chat")) {
      sent.push(JSON.parse(init!.body as string).message);
      return new Response(sseBody(replies.shift() ?? []), { status: 200 });
    }
    if (url.pathname.endsWith("/conversation")) return new Response(JSON.stringify(conversation), { status: 200 });
    return new Response(null, { status: 204 });
  });
  return sent;
}

const group = () => screen.queryByRole("group", { name: config.strings.followUps });

beforeEach(() => sessionStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("follow-up questions", () => {
  it("show as buttons under the reply; tapping one asks it, and they go until the next reply brings its own", async () => {
    const sent = stubChat([reply("Try the argan oil.", ["How do I use it?", "Is it vegan?"]), reply("Twice a week.")]);
    mount();
    await openPanel();
    type("dry hair?");
    await screen.findByText("Try the argan oil.");
    const buttons = within(await screen.findByRole("group", { name: config.strings.followUps })).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["How do I use it?", "Is it vegan?"]);

    fireEvent.click(screen.getByRole("button", { name: "How do I use it?" }));
    await screen.findByText("Twice a week.");
    expect(sent).toEqual(["dry hair?", "How do I use it?"]);
    // The tapped question is the visitor's message; the new reply has no questions, so there are no buttons.
    expect(screen.getAllByText("How do I use it?")).toHaveLength(1);
    expect(group()).toBeNull();
  });

  it("are hidden while the visitor's next message is being answered", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const replies = [reply("First.", ["More?"])];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (!url.pathname.endsWith("/chat")) return new Response(null, { status: 204 });
      const next = replies.shift();
      if (next) return new Response(sseBody(next), { status: 200 });
      await gate;
      return new Response(sseBody(reply("Second.", ["Again?"])), { status: 200 });
    });
    mount();
    await openPanel();
    type("hi");
    await screen.findByRole("button", { name: "More?" });
    type("something else");
    await waitFor(() => expect(group()).toBeNull());
    release();
    await screen.findByRole("button", { name: "Again?" });
    expect(screen.queryByRole("button", { name: "More?" })).toBeNull();
  });

  it("ignore anything that isn't a short list of text, and an older bundle's done without them", async () => {
    stubChat([reply("One.", [42, "", "Real?", { x: 1 }, "Two?", "Three?", "Four?"]), reply("Plain.")]);
    mount();
    await openPanel();
    type("a");
    await screen.findByText("One.");
    expect(within(await screen.findByRole("group", { name: config.strings.followUps })).getAllByRole("button").map((b) => b.textContent)).toEqual(["Real?", "Two?", "Three?"]);
    type("b");
    await screen.findByText("Plain.");
    expect(group()).toBeNull();
  });

  it("come back with a restored conversation, for its latest reply only", async () => {
    sessionStorage.setItem("concierge.sid", "sid-aaaaaaaa");
    sessionStorage.setItem("concierge.cid", "c-old");
    stubChat([], {
      messages: [
        { id: "1", role: "visitor", content: "q1", images: [], kind: "chat" },
        { id: "2", role: "bot", content: "a1", images: [], kind: "chat", followUps: ["Old?"] },
        { id: "3", role: "visitor", content: "q2", images: [], kind: "chat" },
        { id: "4", role: "bot", content: "a2", images: [], kind: "chat", followUps: ["Newest?"] },
      ],
    });
    mount();
    await openPanel();
    await screen.findByText("a2");
    expect(within(await screen.findByRole("group", { name: config.strings.followUps })).getAllByRole("button").map((b) => b.textContent)).toEqual(["Newest?"]);
  });

  it("never show after a fallback", async () => {
    stubChat([[{ type: "fallback", cid: "c2", text: "x" }]], { messages: [] });
    mount();
    await openPanel();
    type("q");
    await screen.findByText(config.strings.fallback);
    expect(group()).toBeNull();
  });
});
