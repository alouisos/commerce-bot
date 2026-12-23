/** @jsxImportSource preact */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookingConfig, WidgetConfig } from "../../src/shared/widget-protocol";
import { App } from "../src/ui/App";
import { API, config } from "./fixtures";

const booking: BookingConfig = {
  clinicName: "Smile Clinic",
  clinicPhone: "+30 210 123 4567",
  privacyUrl: "https://clinic.test/privacy",
  strings: {
    intro: "Request an appointment",
    name: "Full name",
    email: "Email",
    phone: "Phone",
    bestTime: "Best time to call",
    optional: "optional",
    review: "Check your details",
    check: "Review",
    edit: "Edit",
    send: "Send request",
    sending: "Sending…",
    done: "Thanks, we received your request.",
    doneCall: "Need us sooner? Call",
    notice: "We will use your details only to contact you.",
    privacy: "Privacy policy",
    error: "Could not send. Try again.",
    invalidPhone: "Enter a valid phone number",
  },
};
// As the server sends it: the greeting is the site's own for the language, or the form's intro.
const cfg: WidgetConfig = {
  ...config,
  language: "el",
  greeting: { message: "Request an appointment", imageUrl: null },
  booking,
  proactivity: "off",
  emailCapture: false,
};

type Call = { url: URL; init?: RequestInit };
function stub(status = 201, hold?: Promise<void>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push({ url, init });
    if (url.pathname.endsWith("/booking")) {
      if (hold) await hold;
      return new Response("{}", { status });
    }
    return new Response("{}", { status: 404 });
  });
  return calls;
}

async function openForm() {
  fireEvent.click(screen.getByLabelText("Open chat"));
  await screen.findByRole("dialog");
}
function fill(phone = "+30 694 123 4567") {
  fireEvent.input(screen.getByLabelText(/Full name/), { target: { value: " Maria P " } });
  fireEvent.input(screen.getByLabelText(/Email/), { target: { value: "maria@x.gr" } });
  fireEvent.input(screen.getByLabelText(/Phone/), { target: { value: phone } });
  fireEvent.input(screen.getByLabelText(/Best time/), { target: { value: "mornings" } });
}
const isPrompt = (c: Call) => c.url.pathname.endsWith("/prompt");
const submit = () => fireEvent.submit(screen.getByRole("button", { name: "Review" }).closest("form")!);

beforeEach(() => sessionStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("booking form", () => {
  it("shows the form, not the composer", async () => {
    stub();
    render(<App config={cfg} apiBase={API} siteKey="pk_test" store={sessionStorage} />);
    await openForm();
    expect(screen.getByText("Request an appointment")).toBeTruthy();
    expect(screen.queryByPlaceholderText("Type a message")).toBeNull();
    expect((screen.getByLabelText(/Email/) as HTMLInputElement).autocomplete).toBe("email");
    expect((screen.getByLabelText(/Phone/) as HTMLInputElement).autocomplete).toBe("tel");
    expect((screen.getByLabelText(/Full name/) as HTMLInputElement).autocomplete).toBe("name");
    expect(screen.getByText("Privacy policy").getAttribute("href")).toBe("https://clinic.test/privacy");
  });

  it("rejects a bad phone with the message and stays on the form", async () => {
    stub();
    render(<App config={cfg} apiBase={API} siteKey="pk_test" store={sessionStorage} />);
    await openForm();
    fill("12345");
    submit();
    const phone = screen.getByLabelText(/Phone/) as HTMLInputElement;
    expect(await screen.findByText("Enter a valid phone number")).toBeTruthy();
    expect(phone.getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByText("Check your details")).toBeNull();
    expect((phone.getRootNode() as Document | ShadowRoot).activeElement).toBe(phone);
  });

  it("reviews the typed values and Edit keeps them", async () => {
    stub();
    render(<App config={cfg} apiBase={API} siteKey="pk_test" store={sessionStorage} />);
    await openForm();
    fill();
    submit();
    expect(await screen.findByText("Check your details")).toBeTruthy();
    expect(screen.getByText("+30 694 123 4567")).toBeTruthy();
    expect(screen.getByText("maria@x.gr")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect((screen.getByLabelText(/Phone/) as HTMLInputElement).value).toBe("+30 694 123 4567");
    expect((screen.getByLabelText(/Best time/) as HTMLInputElement).value).toBe("mornings");
  });

  it("sends the typed phone and the language, then shows done with a tel link", async () => {
    const calls = stub();
    render(<App config={cfg} apiBase={API} siteKey="pk_test" store={sessionStorage} />);
    await openForm();
    fill();
    submit();
    fireEvent.click(await screen.findByRole("button", { name: "Send request" }));
    expect(await screen.findByText("Thanks, we received your request.")).toBeTruthy();
    const post = calls.find((c) => c.url.pathname.endsWith("/booking"))!;
    expect(post.url.searchParams.get("key")).toBe("pk_test");
    const body = JSON.parse(String(post.init?.body));
    expect(body).toMatchObject({ key: "pk_test", name: "Maria P", email: "maria@x.gr", phone: "+30 694 123 4567", bestTime: "mornings", language: "el" });
    expect(typeof body.sid).toBe("string");
    expect(screen.getByText("+30 210 123 4567").closest("a")!.getAttribute("href")).toBe("tel:+302101234567");
  });

  it("shows the error and keeps the values when sending fails", async () => {
    stub(500);
    render(<App config={cfg} apiBase={API} siteKey="pk_test" store={sessionStorage} />);
    await openForm();
    fill();
    submit();
    fireEvent.click(await screen.findByRole("button", { name: "Send request" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not send. Try again.");
    expect(screen.getByText("+30 694 123 4567")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect((screen.getByLabelText(/Email/) as HTMLInputElement).value).toBe("maria@x.gr");
  });

  it("posts once on a double click", async () => {
    let release!: () => void;
    const calls = stub(201, new Promise<void>((r) => (release = r)));
    render(<App config={cfg} apiBase={API} siteKey="pk_test" store={sessionStorage} />);
    await openForm();
    fill();
    submit();
    const send = await screen.findByRole("button", { name: "Send request" });
    fireEvent.click(send);
    fireEvent.click(send);
    release();
    await screen.findByText("Thanks, we received your request.");
    expect(calls.filter((c) => c.url.pathname.endsWith("/booking"))).toHaveLength(1);
  });

  it("makes no suggestion or conversation requests and shows no bubble, even with chat defaults", async () => {
    const calls = stub();
    const full: WidgetConfig = { ...cfg, proactivity: "active", emailCapture: true };
    const tracker = { summary: () => ({ intent: "browsing", confidence: 1 }) } as never;
    vi.useFakeTimers();
    sessionStorage.setItem("concierge.cid", "c1");
    render(<App config={full} apiBase={API} siteKey="pk_test" store={sessionStorage} tracker={tracker} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.queryByText("Request an appointment")).toBeNull();
    fireEvent.click(screen.getByLabelText("Open chat"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    vi.useRealTimers();
    expect(calls.filter((c) => isPrompt(c) || c.url.pathname.endsWith("/conversation"))).toHaveLength(0);
    expect(screen.queryByText(/personalised recommendations/)).toBeNull();
  });

  it("does not let a whitespace-only name reach review", async () => {
    stub();
    render(<App config={cfg} apiBase={API} siteKey="pk_test" store={sessionStorage} />);
    await openForm();
    fill();
    fireEvent.input(screen.getByLabelText(/Full name/), { target: { value: "   " } });
    submit();
    expect(screen.queryByText("Check your details")).toBeNull();
  });

  it("focuses the name field on open", async () => {
    stub();
    render(<App config={cfg} apiBase={API} siteKey="pk_test" store={sessionStorage} />);
    await openForm();
    const name = screen.getByLabelText(/Full name/);
    expect((name.getRootNode() as Document).activeElement).toBe(name);
  });

  it("shows the site's greeting for the language as the intro", async () => {
    stub();
    const greeted: WidgetConfig = { ...cfg, greeting: { message: "Welcome to Smile! Leave your details.", imageUrl: null } };
    render(<App config={greeted} apiBase={API} siteKey="pk_test" store={sessionStorage} />);
    await openForm();
    expect(screen.getByText("Welcome to Smile! Leave your details.")).toBeTruthy();
    expect(screen.queryByText("Request an appointment")).toBeNull();
  });

  it("falls back to the form's intro when the greeting is empty", async () => {
    stub();
    render(<App config={{ ...cfg, greeting: { message: "", imageUrl: null } }} apiBase={API} siteKey="pk_test" store={sessionStorage} />);
    await openForm();
    expect(screen.getByText("Request an appointment")).toBeTruthy();
  });

  it("sends English for a language without booking copy, so the email matches the form", async () => {
    const calls = stub();
    render(<App config={{ ...cfg, language: "de" }} apiBase={API} siteKey="pk_test" store={sessionStorage} />);
    await openForm();
    fill();
    submit();
    fireEvent.click(await screen.findByRole("button", { name: "Send request" }));
    await screen.findByText("Thanks, we received your request.");
    const post = calls.find((c) => c.url.pathname.endsWith("/booking"))!;
    expect(JSON.parse(String(post.init?.body)).language).toBe("en");
  });

  it("titles the panel with the clinic's name, not the bot's", async () => {
    stub();
    render(<App config={cfg} apiBase={API} siteKey="pk_test" store={sessionStorage} />);
    await openForm();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Smile Clinic");
    expect(screen.queryByText(config.botName)).toBeNull();
  });

  it("on a phone, the bar shows no 'continue our conversation' preview", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("479"), media: q, addEventListener() {}, removeEventListener() {} }));
    stub();
    render(<App config={cfg} apiBase={API} siteKey="pk_test" store={sessionStorage} />);
    await openForm();
    const dialog = screen.getByRole("dialog");
    const grabber = dialog.querySelector<HTMLButtonElement>(".grabber")!;
    fireEvent.keyDown(grabber, { key: "ArrowDown" });
    fireEvent.keyDown(grabber, { key: "ArrowDown" });
    expect(dialog.dataset.sheet).toBe("mini");
    expect(screen.queryByTestId("sheet-preview")).toBeNull();
    expect(screen.queryByText(config.strings.continueChat)).toBeNull();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Smile Clinic");
  });
});
