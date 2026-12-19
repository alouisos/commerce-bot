// A sample follow-up email for the settings page: the real template with the shop's brand and invented text.
import type { Site } from "@/db/schema";
import { emailBrand, renderEmail } from "./render";

const SAMPLE = {
  en: {
    subject: "A few ideas for what you were looking for",
    body: (shop: string, url: string) =>
      `Hi Maria,\n\nThanks for chatting with us yesterday. You said you were looking for something gentle for every day, so here is where I'd start.\n\n[Our everyday favourites](${url}) are a good first step, and the team at ${shop} is happy to answer anything else.\n\nJust reply to this email if you have a question.\n\n${shop}`,
  },
  el: {
    subject: "Μερικές ιδέες για αυτό που ψάχνατε",
    body: (shop: string, url: string) =>
      `Γεια σας Μαρία,\n\nΕυχαριστούμε για τη χθεσινή συζήτηση. Είπατε ότι ψάχνετε κάτι ήπιο για κάθε μέρα, οπότε θα ξεκινούσα από εδώ.\n\n[Τα αγαπημένα μας για κάθε μέρα](${url}) είναι ένα καλό πρώτο βήμα, και η ομάδα του ${shop} θα χαρεί να απαντήσει σε ό,τι άλλο θέλετε.\n\nΑπαντήστε σε αυτό το email αν έχετε κάποια ερώτηση.\n\n${shop}`,
  },
};

export function emailPreviewHtml(site: Pick<Site, "id" | "name" | "accentColor" | "emailLogoKey" | "postalAddress" | "baseUrl" | "defaultLanguage">): string {
  const language = site.defaultLanguage === "el" ? "el" : "en";
  const sample = SAMPLE[language];
  const url = site.baseUrl;
  return renderEmail({
    body: sample.body(site.name, url),
    links: [url],
    messageId: "00000000-0000-0000-0000-000000000000",
    ref: "preview",
    brand: emailBrand(site),
    subject: sample.subject,
    unsubscribeUrl: "#",
    imageUrl: () => null,
    language,
  }).html;
}
