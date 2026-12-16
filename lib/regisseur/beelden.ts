// Claude weigert een verzoek met méér dan 20 beelden zodra één ervan groter is dan 2000 px
// (fout 400, "many-image requests"). Grote eigen foto's van klanten zijn heel gewoon, dus na
// een tijdje liep elk gesprek met foto's vast en kreeg de klant geen antwoord meer
// (Sterrenrijk, 03-11-2026). Daarom sturen we alleen de nieuwste beelden mee; oudere worden
// een tekstregel met het adres. Het opgeslagen gesprek blijft ongewijzigd.

export const MAX_BEELDEN = 20;

// Claude weigert ook losse beelden boven 8000 px, en bij veel beelden al boven 2000-3000 px.
// Fotografen uploaden zulke foto's gewoon (Peter van Aalst, 03-12-2026: hele project vast).
// Foto's uit onze eigen opslag gaan daarom altijd verkleind mee via de beeldomzetting van
// Supabase: lange zijde hooguit 1568 px, wat Claude toch al als maximum aanhoudt.
const OPSLAG = "/storage/v1/object/public/";
export function verkleinUrl(url: string): string {
  try {
    const u = new URL(url);
    if (!u.hostname.endsWith(".supabase.co") || !u.pathname.startsWith(OPSLAG)) return url;
    if (!/\.(jpe?g|png|webp)$/i.test(u.pathname)) return url;
    u.pathname = u.pathname.replace(OPSLAG, "/storage/v1/render/image/public/");
    u.search = "?width=1568&height=1568&resize=contain";
    return u.toString();
  } catch {
    return url;
  }
}

type Blok = { type?: string; source?: { type?: string; url?: string }; content?: unknown };
type Bericht = { role: string; content: unknown };

export function beperkBeelden<T extends Bericht>(berichten: T[], max = MAX_BEELDEN): T[] {
  let teller = 0;
  const vervang = (blokken: Blok[]): Blok[] => {
    // Van achter naar voren: de nieuwste beelden blijven staan.
    const uit = [...blokken];
    for (let i = uit.length - 1; i >= 0; i--) {
      const b = uit[i];
      if (b?.type === "image") {
        teller++;
        if (teller > max) {
          const url = b.source?.type === "url" ? b.source.url : undefined;
          uit[i] = { type: "text", text: url ? `(Eerder getoond beeld: ${url})` : "(Eerder getoond beeld.)" } as Blok;
        } else if (b.source?.type === "url" && b.source.url) {
          uit[i] = { ...b, source: { ...b.source, url: verkleinUrl(b.source.url) } };
        }
      } else if (b?.type === "tool_result" && Array.isArray(b.content)) {
        uit[i] = { ...b, content: vervang(b.content as Blok[]) };
      }
    }
    return uit;
  };
  // Kosten (Sam, 16-12-2026: één klant kostte $26 in twee uur): schuift de grens bij elk nieuw
  // beeld op, dan verandert een ouder deel van het gesprek en moet de hele geschiedenis opnieuw
  // (duur) in de cache. Daarom vallen oudere beelden in vaste stappen van STAP berichten weg: het
  // begin van het gesprek blijft dan lange tijd letterlijk gelijk en wordt goedkoop hergebruikt.
  const grens = Math.max(0, Math.floor(berichten.length / STAP) * STAP - STAP);
  const alsTekst = (blokken: Blok[]): Blok[] =>
    blokken.map((b) =>
      b?.type === "image"
        ? ({ type: "text", text: b.source?.type === "url" && b.source.url ? `(Eerder getoond beeld: ${b.source.url})` : "(Eerder getoond beeld.)" } as Blok)
        : b?.type === "tool_result" && Array.isArray(b.content)
          ? { ...b, content: alsTekst(b.content as Blok[]) }
          : b,
    );
  const uit = [...berichten];
  for (let i = uit.length - 1; i >= 0; i--) {
    const m = uit[i];
    if (!Array.isArray(m.content)) continue;
    uit[i] = { ...m, content: i < grens ? alsTekst(m.content as Blok[]) : vervang(m.content as Blok[]) };
  }
  return uit;
}

const STAP = 10;
