/**
 * plak_logo: zet het échte logo van de klant pixel-perfect op een beeld.
 *
 * Een AI-beeldmodel tekent een logo altijd na en maakt er dus iets anders van (letters,
 * vormen, kleuren). Klanten bleven daarom opnieuw genereren en verbrandden tientallen
 * credits (support-ticket Marc, 15-12-2026: "bijna 100 credits"). Nu maakt de AI alleen
 * de scène met een lege plek, en plakken wij het originele bestand er zelf op. Gratis.
 */
import sharp from "sharp";
import { createServiceClient } from "@/lib/supabase/service";
import { uploadNaarOpslag } from "@/lib/creaties/wachtrij";

export const POSITIES = ["midden", "linksboven", "rechtsboven", "linksonder", "rechtsonder", "boven", "onder"] as const;
export type Positie = (typeof POSITIES)[number];

/** Linkerbovenhoek van het logo, met 5% marge vanaf de rand. */
export function plek(pos: Positie, bw: number, bh: number, lw: number, lh: number) {
  const m = Math.round(Math.min(bw, bh) * 0.05);
  const x = pos.includes("links") ? m : pos.includes("rechts") ? bw - lw - m : Math.round((bw - lw) / 2);
  const y = pos.includes("boven") ? m : pos.includes("onder") ? bh - lh - m : Math.round((bh - lh) / 2);
  return { left: Math.max(0, x), top: Math.max(0, y) };
}

/** Vrije plek: het midden van het logo op x% / y% van het beeld, binnen de randen gehouden. */
export function vrijePlek(x: unknown, y: unknown, bw: number, bh: number, lw: number, lh: number) {
  const px = Number(x), py = Number(y);
  if (!Number.isFinite(px) || !Number.isFinite(py) || x == null || y == null) return undefined;
  const midX = (Math.min(100, Math.max(0, px)) / 100) * bw;
  const midY = (Math.min(100, Math.max(0, py)) / 100) * bh;
  return {
    left: Math.round(Math.min(bw - lw, Math.max(0, midX - lw / 2))),
    top: Math.round(Math.min(bh - lh, Math.max(0, midY - lh / 2))),
  };
}

/**
 * Maakt alleen het witte vlak dat aan de rand vastzit doorzichtig (vullen vanaf de rand).
 * Eerst maakten we élke witte pixel doorzichtig; dan verdween ook wit ín het logo, zoals de
 * witte M in een rond beeldmerk (gezien bij de eerste proef, 15-12-2026).
 */
export function wegVanRand(data: Buffer | Uint8Array, w: number, h: number) {
  const wit = (i: number) => data[i * 4] > 235 && data[i * 4 + 1] > 235 && data[i * 4 + 2] > 235;
  const gezien = new Uint8Array(w * h);
  const stapel: number[] = [];
  for (let x = 0; x < w; x++) stapel.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) stapel.push(y * w, y * w + w - 1);
  while (stapel.length) {
    const i = stapel.pop()!;
    if (gezien[i] || !wit(i)) continue;
    gezien[i] = 1;
    data[i * 4 + 3] = 0;
    const x = i % w;
    if (x > 0) stapel.push(i - 1);
    if (x < w - 1) stapel.push(i + 1);
    if (i >= w) stapel.push(i - w);
    if (i < w * (h - 1)) stapel.push(i + w);
  }
}

/**
 * Het plakken zelf, zonder opslag: beeld + logo erin, PNG eruit. Ook gebruikt door de
 * beeld-chat van een scene (support-ticket Marc 16-12-2026: in een bestaand project
 * tekende het chatvak het logo nog na).
 */
export async function logoOpBeeld(
  beeldBuf: Buffer,
  logoBuf: Buffer,
  opties: { positie?: string; grootte?: number; achtergrond_weg?: boolean; x?: number; y?: number },
): Promise<Buffer> {
  const pos = (POSITIES as readonly string[]).includes(String(opties.positie)) ? (opties.positie as Positie) : "rechtsonder";
  const grootte = Math.min(80, Math.max(5, Number(opties.grootte) || 20)) / 100;
  const beeld = sharp(beeldBuf).rotate();
  const { width: bw = 1024, height: bh = 1024 } = await beeld.metadata();
  let logo = sharp(logoBuf).rotate().ensureAlpha();
  // Een logo als jpg heeft meestal een witte vlakte eromheen: die maken we doorzichtig.
  if (opties.achtergrond_weg) {
    const { data, info } = await logo.raw().toBuffer({ resolveWithObject: true });
    wegVanRand(data, info.width, info.height);
    logo = sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).trim();
  }
  const lw = Math.round(bw * grootte);
  const klaar = await logo.resize({ width: lw, height: Math.round(bh * 0.6), fit: "inside", withoutEnlargement: false }).png().toBuffer();
  const lm = await sharp(klaar).metadata();
  return beeld
    .composite([{ input: klaar, ...(vrijePlek(opties.x, opties.y, bw, bh, lm.width ?? lw, lm.height ?? lw) ?? plek(pos, bw, bh, lm.width ?? lw, lm.height ?? lw)) }])
    .png()
    .toBuffer();
}

/** Heeft het logo al een doorzichtige achtergrond? Zo nee, dan halen we het witte vlak weg. */
export async function heeftDoorzichtigheid(logoBuf: Buffer): Promise<boolean> {
  const m = await sharp(logoBuf).metadata();
  if (!m.hasAlpha) return false;
  const { data } = await sharp(logoBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) return true;
  return false;
}

export async function haal(url: string): Promise<Buffer> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Bestand niet op te halen (${r.status}).`);
  return Buffer.from(await r.arrayBuffer());
}

/** Plakt het logo op het beeld; maakt een nieuwe creatie (gratis) en geeft id + adres terug. */
export async function plakLogo(
  userId: string,
  beeldUrl: string,
  logoUrl: string,
  opties: { positie?: string; grootte?: number; achtergrond_weg?: boolean; x?: number; y?: number },
): Promise<{ id: string; url: string }> {
  const pos = (POSITIES as readonly string[]).includes(String(opties.positie)) ? (opties.positie as Positie) : "rechtsonder";
  const beeldBuf = await haal(beeldUrl);
  const { width: bw = 1024, height: bh = 1024 } = await sharp(beeldBuf).rotate().metadata();
  const uit = await logoOpBeeld(beeldBuf, await haal(logoUrl), opties);
  const url = await uploadNaarOpslag(userId, uit, "png", "image/png");

  const verhouding = bw / bh;
  const formaat = Math.abs(verhouding - 1) < 0.1 ? "1:1" : verhouding < 1 ? "9:16" : "16:9";
  const { data, error } = await createServiceClient()
    .from("creaties")
    .insert({
      user_id: userId, soort: "beeld", status: "klaar", maker: "upload", prompt: "Beeld met origineel logo",
      invoer: { formaat, bron: beeldUrl, logo: logoUrl, positie: pos }, url, credits: 0, klaar_op: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(error?.message ?? "Opslaan mislukt.");
  return { id: data.id, url };
}
