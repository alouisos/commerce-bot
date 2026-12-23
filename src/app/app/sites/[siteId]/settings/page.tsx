import { asc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { accounts, siteGreetings } from "@/db/schema";
import { chosenModel, isModelChoice, type ModelChoice } from "@/lib/ai/models";
import { env } from "@/lib/env";
import { registrableHost, sendingDomainRecords } from "@/lib/email/domain";
import { planStatus } from "@/lib/plans";
import { ownerAiBlocked } from "@/lib/usage/meter";
import { getStoreConnectionSummary } from "@/lib/sales/connections";
import { loadSite } from "../load-site";
import { BookingForm } from "./booking-form";
import { BuyerEmailsForm } from "./buyer-emails-form";
import { DeleteSiteForm } from "./delete-site-form";
import { emailLogoUrl } from "@/lib/email/render";
import { emailPreviewHtml } from "@/lib/email/preview";
import { EmailBrandingForm } from "./email-branding-form";
import { EmailSettingsForm } from "./email-settings-form";
import { GreetingImageForm } from "./greeting-image-form";
import { SendingDomain } from "./sending-domain";
import { StoreConnection } from "./store-connection";
import { SettingsForm } from "./settings-form";
import { SettingsNav } from "./settings-nav";
import { SiteDetailsForm } from "./site-details-form";

/** The stored model choice, else the server default when that is one of the choices. */
function modelInEffect(stored: string | null): ModelChoice | null {
  const model = chosenModel(stored, env.CHAT_MODEL);
  return isModelChoice(model) ? model : null;
}

export default async function SettingsPage({ params }: PageProps<"/app/sites/[siteId]/settings">) {
  const { siteId } = await params;
  const site = await loadSite(siteId);
  const rows = await db
    .select()
    .from(siteGreetings)
    .where(eq(siteGreetings.siteId, site.id))
    .orderBy(asc(siteGreetings.language));
  const [account] = await db.select().from(accounts).where(eq(accounts.id, site.accountId));
  const canAutoSend = planStatus(account, new Date()).limits.autoSendEmails;
  const records =
    site.sendingDomainStatus === "pending" || site.sendingDomainStatus === "failed"
      ? await sendingDomainRecords(site)
      : [];
  const store = await getStoreConnectionSummary(site.id);
  const byLang = new Map(rows.map((r) => [r.language, r.message]));
  const defaults = ["el", "en"].map((language) => ({ language, message: byLang.get(language) ?? "" }));
  const extra = rows.filter((r) => !["el", "en"].includes(r.language)).map((r) => ({ language: r.language, message: r.message }));

  const isBooking = site.purpose === "booking";
  const paused = site.buyerEmails !== "off" && (await ownerAiBlocked(account));

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-2xl">Settings</h2>
      <div className="settings">
        <SettingsNav booking={site.purpose === "booking"} domainStatus={site.sendingDomain ? site.sendingDomainStatus : "none"} store={store?.status ?? null} />
        <div className="settings-main">
          <div className="settings-cluster">
            <BookingForm
              siteId={site.id}
              initial={{
                purpose: site.purpose,
                bookingsEmail: site.bookingsEmail ?? "",
                clinicPhone: site.clinicPhone,
                clinicAddress: site.clinicAddress,
                clinicWebsite: site.clinicWebsite ?? "",
                privacyUrl: site.privacyUrl ?? "",
              }}
            />
          </div>
          <div className="settings-cluster">
            <SiteDetailsForm siteId={site.id} name={site.name} baseUrl={site.baseUrl} />
          </div>
          <div className="settings-cluster">
            {/* Remount on a URL change: its allowed-origins field is uncontrolled and the origins were re-derived. */}
            <SettingsForm
              key={site.baseUrl}
              siteId={site.id}
              booking={isBooking}
              initial={{
                botName: site.botName,
                accentColor: site.accentColor,
                corner: site.corner,
                proactivity: site.proactivity,
                sourceWeight: site.sourceWeight,
                answerStyle: site.answerStyle,
                chatModel: modelInEffect(site.chatModel),
                suggestionModel: modelInEffect(site.suggestionModel),
                defaultLanguage: site.defaultLanguage,
                guardrails: site.guardrails,
                personality: site.personality,
                personalityNotes: site.personalityNotes,
                allowedOrigins: site.allowedOrigins,
                greetings: [...defaults, ...extra],
              }}
            />
            <GreetingImageForm siteId={site.id} hasImage={!!site.greetingImageKey} version={site.greetingImageKey ?? ""} />
          </div>
          <div className="settings-cluster">
            <EmailSettingsForm
              siteId={site.id}
              siteName={site.name}
              canAutoSend={canAutoSend}
              domain={site.sendingDomain}
              booking={isBooking}
              initial={{
                emailMode: site.emailMode,
                emailIntervalDays: site.emailIntervalDays,
                emailMaxPerPerson: site.emailMaxPerPerson,
                emailFromName: site.emailFromName ?? "",
                emailFromLocal: site.emailFromLocal,
                retentionMonths: site.retentionMonths,
                consentMode: site.consentMode,
                emailAsk: site.emailAsk,
              }}
            />
            {!isBooking && (
              <>
                <EmailBrandingForm
                  siteId={site.id}
                  logoUrl={site.emailLogoKey ? emailLogoUrl(site.id, site.emailLogoKey) : null}
                  postalAddress={site.postalAddress}
                  previewHtml={emailPreviewHtml(site)}
                />
                <SendingDomain
                  siteId={site.id}
                  domain={site.sendingDomain}
                  status={site.sendingDomainStatus}
                  suggested={registrableHost(site.baseUrl)}
                  fromLocal={site.emailFromLocal}
                  records={records}
                  dmarc={site.dmarcStatus}
                  pausedReason={site.emailPausedAt ? site.emailPauseReason : null}
                />
                <BuyerEmailsForm siteId={site.id} mode={site.buyerEmails} canAutoSend={canAutoSend} paused={paused} />
              </>
            )}
          </div>
          {!isBooking && (
            <div className="settings-cluster">
              <StoreConnection siteId={site.id} defaultUrl={new URL(site.baseUrl).origin} summary={store} />
            </div>
          )}
          <div className="settings-cluster">
            <DeleteSiteForm siteId={site.id} name={site.name} />
          </div>
        </div>
      </div>
    </div>
  );
}
