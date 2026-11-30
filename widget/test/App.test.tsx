/** @jsxImportSource preact */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/ui/App";
import { API, config, mockFetch } from "./fixtures";
import type { WidgetConfig } from "../../src/shared/widget-protocol";
import { EXIT_MS } from "../src/ui/presence";

function mount(cfg: WidgetConfig = config, register?: (a: { open(): void; close(): void }) => void) {
  return render(<App config={cfg} apiBase={API} siteKey="pk_test" store={sessionStorage} register={register} />);
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function openPanel() {
  fireEvent.click(screen.getByLabelText("Open chat"));
  return screen.findByRole("dialog");
}

async function send(text: string) {
  const ta = screen.getByPlaceholderText("Type a message") as HTMLTextAreaElement;
  fireEvent.input(ta, { target: { value: text } });
  fireEvent.keyDown(ta, { key: "Enter" });
}

beforeEach(() => {
  sessionStorage.clear();
  document.body.style.cssText = "";
  document.documentElement.style.cssText = "";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("teaser", () => {
  it("appears after 1.5s, dismisses on scroll, and never reappears this session", async () => {
    vi.useFakeTimers();
    mount();
    expect(screen.queryByText("Hi, ask me anything")).toBeNull();
    await advance(1500);
    expect(screen.getByText("Hi, ask me anything")).toBeTruthy();
    await act(async () => {
      window.dispatchEvent(new Event("scroll"));
    });
    await advance(EXIT_MS);
    expect(screen.queryByText("Hi, ask me anything")).toBeNull();
    cleanup();
    mount();
    await advance(5000);
    expect(screen.queryByText("Hi, ask me anything")).toBeNull();
  });

  it("never moves focus", async () => {
    vi.useFakeTimers();
    const before = document.activeElement;
    mount();
    await advance(1500);
    expect(screen.getByText("Hi, ask me anything")).toBeTruthy();
    expect(document.activeElement).toBe(before);
  });

  it("removes its window listeners on dismiss", async () => {
    vi.useFakeTimers();
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    mount();
    await advance(1500);
    const types = ["scroll", "pointerdown", "keydown"];
    for (const t of types) {
      expect(add.mock.calls.some((c) => c[0] === t && (c[2] as AddEventListenerOptions)?.once && (c[2] as AddEventListenerOptions)?.passive)).toBe(true);
    }
    await act(async () => {
      window.dispatchEvent(new Event("pointerdown"));
    });
    for (const t of types) expect(remove.mock.calls.some((c) => c[0] === t)).toBe(true);
  });

  it("pointerdown then click on the teaser opens the panel; pointerdown elsewhere still dismisses", async () => {
    vi.useFakeTimers();
    mount();
    await advance(1500);
    const t = screen.getByText("Hi, ask me anything").closest("button")!;
    await act(async () => {
      t.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
    });
    expect(screen.getByText("Hi, ask me anything")).toBeTruthy();
    fireEvent.click(t);
    expect(screen.getByRole("dialog")).toBeTruthy();
    cleanup();
    sessionStorage.clear();
    mount();
    await advance(1500);
    await act(async () => {
      t.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
      window.dispatchEvent(new Event("pointerdown"));
    });
    await advance(EXIT_MS);
    expect(screen.queryByText("Hi, ask me anything")).toBeNull();
  });

  it("clicking it opens the panel", async () => {
    vi.useFakeTimers();
    mount();
    await advance(1500);
    fireEvent.click(screen.getByText("Hi, ask me anything"));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("panel", () => {
  it("opens with the textarea focused, shows the disclosure, and Escape returns focus to the launcher", async () => {
    vi.stubGlobal("fetch", mockFetch({}).fn);
    mount();
    const launcher = screen.getByLabelText("Open chat");
    expect(launcher.getAttribute("aria-expanded")).toBe("false");
    expect(launcher.querySelector("svg")).toBeTruthy();
    const dialog = await openPanel();
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(launcher.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(config.strings.disclosure)).toBeTruthy();
    const ta = screen.getByPlaceholderText("Type a message") as HTMLTextAreaElement;
    expect(ta.getAttribute("maxlength")).toBe("2000");
    await waitFor(() => expect(document.activeElement).toBe(ta));
    fireEvent.keyDown(ta, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(launcher);
  });

  it("traps Tab inside the panel", async () => {
    vi.stubGlobal("fetch", mockFetch({}).fn);
    mount();
    const dialog = await openPanel();
    const focusables = Array.from(dialog.querySelectorAll<HTMLElement>("button, textarea, a[href]")).filter(
      (e) => !(e as HTMLButtonElement).disabled,
    );
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    first.focus();
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it("sends, shows typing, streams text and announces the completed message", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    const enc = new TextEncoder();
    const m = mockFetch({
      chat: () =>
        new Response(
          new ReadableStream({
            async start(c) {
              c.enqueue(enc.encode('data: {"type":"start","cid":"c1"}\n\ndata: {"type":"delta","text":"Hel"}\n\n'));
              await gate;
              c.enqueue(enc.encode('data: {"type":"delta","text":"lo **you**"}\n\ndata: {"type":"done","messageId":"m1","images":[]}\n\n'));
              c.close();
            },
          }),
          { status: 200 },
        ),
    });
    vi.stubGlobal("fetch", m.fn);
    mount();
    await openPanel();
    await send("hi there");
    expect(screen.getByText("hi there")).toBeTruthy();
    await screen.findByText("Hel");
    expect(screen.getByTestId("typing")).toBeTruthy();
    expect((screen.getByLabelText("Send") as HTMLButtonElement).disabled).toBe(true);
    const live = document.querySelector('[aria-live="polite"]')!;
    expect(live.textContent).not.toContain("Hel");
    finish();
    await waitFor(() => expect(live.textContent).toContain("Hello you"));
    expect(live.querySelector("strong")!.textContent).toBe("you");
    expect(screen.queryByTestId("typing")).toBeNull();
    expect(sessionStorage.getItem("concierge.cid")).toBe("c1");
    const call = m.calls.find((c) => c.url.pathname.endsWith("/chat"))!;
    expect(call.url.searchParams.get("key")).toBe("pk_test");
    const body = JSON.parse(call.init!.body as string);
    expect(body.message).toBe("hi there");
    expect(body.sid).toMatch(/^[A-Za-z0-9_-]{8,100}$/);
    expect(body.cid).toBeNull();
  });

  it("shift+enter does not send", async () => {
    const m = mockFetch({});
    vi.stubGlobal("fetch", m.fn);
    mount();
    await openPanel();
    const ta = screen.getByPlaceholderText("Type a message");
    fireEvent.input(ta, { target: { value: "x" } });
    fireEvent.keyDown(ta, { key: "Enter", shiftKey: true });
    expect(m.calls.filter((c) => c.url.pathname.endsWith("/chat")).length).toBe(0);
  });

  it("shows fallback text and the lead form on a fallback event, then thanks after submit", async () => {
    const m = mockFetch({ chat: [{ type: "fallback", cid: "c2", text: "server text" }] });
    vi.stubGlobal("fetch", m.fn);
    mount();
    await openPanel();
    await send("question");
    await screen.findByText(config.strings.fallback);
    fireEvent.input(screen.getByLabelText("Your email"), { target: { value: "a@b.co" } });
    fireEvent.input(screen.getByLabelText("Your question"), { target: { value: "help me" } });
    fireEvent.submit(screen.getByLabelText("Your email").closest("form")!);
    await screen.findByText(config.strings.leadThanks);
    const lead = m.calls.find((c) => c.url.pathname.endsWith("/lead"))!;
    expect(lead.url.searchParams.get("key")).toBe("pk_test");
    expect(JSON.parse(lead.init!.body as string)).toMatchObject({ email: "a@b.co", message: "help me", cid: "c2" });
  });

  it("treats a stream with no terminal event as a fallback", async () => {
    vi.stubGlobal("fetch", mockFetch({ chat: [{ type: "start", cid: "c3" }, { type: "delta", text: "par" }] }).fn);
    mount();
    await openPanel();
    await send("q");
    await screen.findByText(config.strings.fallback);
    expect(screen.queryByText("par")).toBeNull();
  });

  it("treats 429 and network failures as a fallback", async () => {
    vi.stubGlobal("fetch", mockFetch({ chat: () => new Response("{}", { status: 429 }) }).fn);
    mount();
    await openPanel();
    await send("q");
    await screen.findByText(config.strings.fallback);
    cleanup();
    sessionStorage.clear();
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
    mount();
    await openPanel();
    await send("q");
    await screen.findByText(config.strings.fallback);
  });

  it("restores the stored conversation on open", async () => {
    sessionStorage.setItem("concierge.sid", "sid-aaaaaaaa");
    sessionStorage.setItem("concierge.cid", "c-old");
    const m = mockFetch({
      conversation: {
        messages: [
          { id: "1", role: "visitor", content: "earlier question", images: [], kind: "chat" },
          { id: "2", role: "bot", content: "earlier answer", images: [], kind: "chat" },
        ],
      },
    });
    vi.stubGlobal("fetch", m.fn);
    mount();
    await openPanel();
    await screen.findByText("earlier answer");
    expect(screen.getByText("earlier question")).toBeTruthy();
    const req = m.calls.find((c) => c.url.pathname.endsWith("/conversation"))!;
    expect(req.url.searchParams.get("sid")).toBe("sid-aaaaaaaa");
    expect(req.url.searchParams.get("cid")).toBe("c-old");
    expect(req.url.searchParams.get("key")).toBe("pk_test");
  });

  it("opens straight to the form in fallback mode and sends no chat request", async () => {
    const m = mockFetch({});
    vi.stubGlobal("fetch", m.fn);
    mount({ ...config, mode: "fallback" });
    await openPanel();
    expect(screen.getByLabelText("Your email")).toBeTruthy();
    expect(screen.getByText(config.strings.fallback)).toBeTruthy();
    expect(screen.queryByPlaceholderText("Type a message")).toBeNull();
    expect(m.calls.filter((c) => c.url.pathname.endsWith("/chat")).length).toBe(0);
  });

  it("shows the powered-by link only when showBadge", async () => {
    vi.stubGlobal("fetch", mockFetch({}).fn);
    mount();
    await openPanel();
    expect(screen.getByText("Powered by Concierge")).toBeTruthy();
    cleanup();
    mount({ ...config, showBadge: false });
    await openPanel();
    expect(screen.queryByText("Powered by Concierge")).toBeNull();
  });

  it("exposes open/close to the host API", async () => {
    vi.stubGlobal("fetch", mockFetch({}).fn);
    let api!: { open(): void; close(): void };
    mount(config, (a) => (api = a));
    await waitFor(() => expect(api).toBeTruthy());
    act(() => api.open());
    expect(screen.getByRole("dialog")).toBeTruthy();
    act(() => api.close());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

});

describe("phone bottom sheet", () => {
  const scrollTo = (y: number) => Object.defineProperty(window, "scrollY", { value: y, configurable: true });
  afterEach(() => scrollTo(0));
  const phone = () =>
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("479"), media: q, addEventListener() {}, removeEventListener() {} }));

  it("opens half-height and non-modal, focusing the sheet rather than the message box", async () => {
    phone();
    vi.stubGlobal("fetch", mockFetch({}).fn);
    document.documentElement.style.overflow = "scroll";
    mount();
    const dialog = await openPanel();
    expect(dialog.dataset.sheet).toBe("peek");
    expect(dialog.getAttribute("aria-modal")).toBe("false");
    await waitFor(() => expect(document.activeElement).toBe(dialog));
    // The page above stays scrollable.
    expect(document.documentElement.style.overflow).toBe("scroll");
    expect(screen.getByLabelText(config.strings.expandChat)).toBeTruthy();
  });

  it("typing takes the whole screen and locks the page; shrinking or closing gives it back", async () => {
    phone();
    vi.stubGlobal("fetch", mockFetch({}).fn);
    document.documentElement.style.overflow = "scroll";
    mount();
    const dialog = await openPanel();
    fireEvent.focus(screen.getByPlaceholderText("Type a message"));
    expect(dialog.dataset.sheet).toBe("full");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.documentElement.style.overflow).toBe("hidden");
    fireEvent.click(screen.getByLabelText(config.strings.shrinkChat));
    expect(dialog.dataset.sheet).toBe("peek");
    expect(document.documentElement.style.overflow).toBe("scroll");
    fireEvent.focus(screen.getByPlaceholderText("Type a message"));
    fireEvent.keyDown(screen.getByPlaceholderText("Type a message"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.documentElement.style.overflow).toBe("scroll");
  });

  it("scrolling the page shrinks the half sheet to the bar; the handle grows it back", async () => {
    phone();
    vi.stubGlobal("fetch", mockFetch({}).fn);
    mount();
    const dialog = await openPanel();
    await act(async () => {
      scrollTo(20);
      window.dispatchEvent(new Event("scroll"));
    });
    expect(dialog.dataset.sheet).toBe("peek");
    await act(async () => {
      scrollTo(120);
      window.dispatchEvent(new Event("scroll"));
    });
    expect(dialog.dataset.sheet).toBe("mini");
    expect(screen.getByTestId("sheet-preview").textContent).toBe(config.strings.continueChat);
    fireEvent.click(screen.getByLabelText(config.strings.expandChat));
    expect(dialog.dataset.sheet).toBe("peek");
  });

  it("a tap on the handle always brings the sheet to half: from the bar, from full, and at half it stays", async () => {
    phone();
    vi.stubGlobal("fetch", mockFetch({}).fn);
    mount();
    const dialog = await openPanel();
    const grabber = () => dialog.querySelector<HTMLButtonElement>(".grabber")!;
    fireEvent.click(grabber());
    expect(dialog.dataset.sheet).toBe("peek");
    fireEvent.focus(screen.getByPlaceholderText("Type a message"));
    expect(dialog.dataset.sheet).toBe("full");
    expect(grabber().getAttribute("aria-label")).toBe(config.strings.shrinkChat);
    fireEvent.click(grabber());
    expect(dialog.dataset.sheet).toBe("peek");
    await act(async () => {
      scrollTo(120);
      window.dispatchEvent(new Event("scroll"));
    });
    expect(dialog.dataset.sheet).toBe("mini");
    expect(grabber().getAttribute("aria-label")).toBe(config.strings.expandChat);
    fireEvent.click(grabber());
    expect(dialog.dataset.sheet).toBe("peek");
    // A tap on the header does the same.
    fireEvent.focus(screen.getByPlaceholderText("Type a message"));
    fireEvent.click(dialog.querySelector(".header")!);
    expect(dialog.dataset.sheet).toBe("peek");
  });

  it("arrow keys on the handle grow and shrink the sheet one height", async () => {
    phone();
    vi.stubGlobal("fetch", mockFetch({}).fn);
    mount();
    const dialog = await openPanel();
    const grabber = dialog.querySelector<HTMLButtonElement>(".grabber")!;
    fireEvent.keyDown(grabber, { key: "ArrowUp" });
    expect(dialog.dataset.sheet).toBe("full");
    fireEvent.keyDown(grabber, { key: "ArrowDown" });
    fireEvent.keyDown(grabber, { key: "ArrowDown" });
    expect(dialog.dataset.sheet).toBe("mini");
  });

  describe("dragging the handle", () => {
    const H = 800;
    beforeEach(() => Object.defineProperty(window, "innerHeight", { value: H, configurable: true }));
    afterEach(() => Object.defineProperty(window, "innerHeight", { value: 768, configurable: true }));

    /** Drags the handle of a sheet `from` px tall by `dy` (negative is up) and lets go. */
    function drag(dialog: HTMLElement, from: number, dy: number) {
      dialog.getBoundingClientRect = () => ({ height: from }) as DOMRect;
      const grabber = dialog.querySelector<HTMLButtonElement>(".grabber")!;
      fireEvent.pointerDown(grabber, { clientY: 500, button: 0, pointerId: 1 });
      fireEvent.pointerMove(grabber, { clientY: 500 + dy / 2, pointerId: 1 });
      fireEvent.pointerMove(grabber, { clientY: 500 + dy, pointerId: 1 });
      fireEvent.pointerUp(grabber, { clientY: 500 + dy, pointerId: 1 });
      // The click a mouse sends after the drag is not a tap.
      fireEvent.click(grabber);
    }

    it("follows the finger and stays where it is let go between the bar and the top", async () => {
      phone();
      vi.stubGlobal("fetch", mockFetch({}).fn);
      mount();
      const dialog = await openPanel();
      drag(dialog, 440, -160);
      expect(dialog.dataset.sheet).toBe("peek");
      expect(dialog.style.height).toBe("600px");
      expect(dialog.getAttribute("aria-modal")).toBe("false");
      drag(dialog, 600, 350);
      expect(dialog.dataset.sheet).toBe("peek");
      expect(dialog.style.height).toBe("250px");
    });

    it("snaps to the bar near the bottom and to the whole screen near the top", async () => {
      phone();
      vi.stubGlobal("fetch", mockFetch({}).fn);
      document.documentElement.style.overflow = "scroll";
      mount();
      const dialog = await openPanel();
      drag(dialog, 440, 340); // 100px: within 48px of the 64px bar
      expect(dialog.dataset.sheet).toBe("mini");
      expect(dialog.style.height).toBe("");
      drag(dialog, 64, -700); // 764px: within 48px of the 800px screen
      expect(dialog.dataset.sheet).toBe("full");
      expect(dialog.style.height).toBe("");
      expect(dialog.getAttribute("aria-modal")).toBe("true");
      expect(document.documentElement.style.overflow).toBe("hidden");
      drag(dialog, 800, 400);
      expect(dialog.dataset.sheet).toBe("peek");
      expect(dialog.style.height).toBe("400px");
      expect(document.documentElement.style.overflow).toBe("scroll");
    });

    it("a tap, typing or scrolling the page after a drag goes back to the standard heights", async () => {
      phone();
      vi.stubGlobal("fetch", mockFetch({}).fn);
      mount();
      const dialog = await openPanel();
      drag(dialog, 440, -160);
      expect(dialog.style.height).toBe("600px");
      fireEvent.click(dialog.querySelector(".grabber")!);
      expect(dialog.dataset.sheet).toBe("peek");
      expect(dialog.style.height).toBe("");

      drag(dialog, 440, -160);
      fireEvent.focus(screen.getByPlaceholderText("Type a message"));
      expect(dialog.dataset.sheet).toBe("full");
      expect(dialog.style.height).toBe("");

      drag(dialog, 800, 500);
      expect(dialog.style.height).toBe("300px");
      await act(async () => {
        scrollTo(120);
        window.dispatchEvent(new Event("scroll"));
      });
      expect(dialog.dataset.sheet).toBe("mini");
      expect(dialog.style.height).toBe("");
    });
  });

  it("a wide screen keeps the floating, modal panel", async () => {
    vi.stubGlobal("fetch", mockFetch({}).fn);
    mount();
    const dialog = await openPanel();
    expect(dialog.dataset.sheet).toBeUndefined();
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(screen.queryByLabelText(config.strings.expandChat)).toBeNull();
  });
});
