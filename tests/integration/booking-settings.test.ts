import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { sites } from "@/db/schema";
import { ValidationError } from "@/lib/errors";
import { updateBookingSettings } from "@/lib/site-settings";
import { resetDb } from "../helpers/db";
import { makeAccount, makeSite } from "../helpers/factories";

beforeEach(async () => {
  await resetDb();
});

const reload = async (id: string) => (await db.select().from(sites).where(eq(sites.id, id)))[0];

const valid = {
  purpose: "booking",
  bookingsEmail: "desk@clinic.example",
  clinicPhone: "+30 210 123 4567",
  clinicAddress: "1 Main St, Athens",
  clinicWebsite: "https://clinic.example",
  privacyUrl: "https://clinic.example/privacy",
};

describe("booking settings", () => {
  it("round-trips the settings", async () => {
    const site = await makeSite((await makeAccount()).id);
    await updateBookingSettings(site.id, valid);
    expect(await reload(site.id)).toMatchObject(valid);
  });

  it("stores empty optional fields as null", async () => {
    const site = await makeSite((await makeAccount()).id);
    await updateBookingSettings(site.id, { ...valid, bookingsEmail: "", clinicWebsite: " ", privacyUrl: "" });
    expect(await reload(site.id)).toMatchObject({ bookingsEmail: null, clinicWebsite: null, privacyUrl: null });
  });

  it("refuses booking mode without a clinic phone", async () => {
    const site = await makeSite((await makeAccount()).id);
    await expect(updateBookingSettings(site.id, { ...valid, clinicPhone: "  " })).rejects.toThrow(
      "Add the clinic's phone number before turning on booking mode.",
    );
    expect((await reload(site.id)).purpose).toBe("assistant");
  });

  it("allows assistant mode with an empty phone", async () => {
    const site = await makeSite((await makeAccount()).id);
    await updateBookingSettings(site.id, { ...valid, purpose: "assistant", clinicPhone: "" });
    expect((await reload(site.id)).purpose).toBe("assistant");
  });

  it("refuses an invalid bookings email, website and privacy URL", async () => {
    const site = await makeSite((await makeAccount()).id);
    await expect(updateBookingSettings(site.id, { ...valid, bookingsEmail: "nope" })).rejects.toBeInstanceOf(ValidationError);
    await expect(updateBookingSettings(site.id, { ...valid, clinicWebsite: "ftp://x.example" })).rejects.toBeInstanceOf(ValidationError);
    await expect(updateBookingSettings(site.id, { ...valid, privacyUrl: "javascript:alert(1)" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("refuses an unknown purpose", async () => {
    const site = await makeSite((await makeAccount()).id);
    await expect(updateBookingSettings(site.id, { ...valid, purpose: "shop" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("switching back to assistant leaves guardrails and personality alone", async () => {
    const site = await makeSite((await makeAccount()).id);
    await db.update(sites).set({ guardrails: "Never discuss prices", personality: "friendly", personalityNotes: "warm" }).where(eq(sites.id, site.id));
    await updateBookingSettings(site.id, valid);
    await updateBookingSettings(site.id, { ...valid, purpose: "assistant" });
    expect(await reload(site.id)).toMatchObject({
      purpose: "assistant",
      guardrails: "Never discuss prices",
      personality: "friendly",
      personalityNotes: "warm",
    });
  });
});
