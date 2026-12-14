"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { Creatie } from "@/lib/creaties/types";
import CreatieKaart from "@/components/creaties/CreatieKaart";
import CreatieDetail from "@/components/creaties/CreatieDetail";
import { CREATIES_GEWIJZIGD } from "@/components/app-shell/Zijbalk";
import { useCreaties } from "@/components/creaties/gebruik-creaties";
import { BrowserMelding, useBrowserVideo } from "@/components/motion/BrowserVideo";
import { regels } from "@/lib/regisseur/weergave";
import { downloadLink } from "@/lib/creaties/download";
import { createClient } from "@/lib/supabase/client";

// De Regisseur: één chat waarin Claude het werk plant en de gereedschappen van de app
// aanstuurt. Het gesprek komt uit de database (precies wat Claude ziet); hier maken we
// er leesbare blokjes van. Een vraag, een bevestiging of het wachten op creaties staat
// onderaan als kaart.

type Blok = { type: string; text?: string; name?: string; input?: Record<string, unknown>; content?: unknown; tool_use_id?: string; source?: { url?: string }; title?: string };
interface Bijlage { soort: "beeld" | "document" | "video"; url: string; naam: string; id?: string }
type Bericht = { role: "user" | "assistant"; content: string | Blok[] };
interface Stap { toolUseId: string; naam: string; credits: number; omschrijving: string; details?: { beelden?: string[]; regels?: string[] } }
interface Optie { label: string; waarde: string; uitleg?: string; beeld?: string; geluid?: string; video?: string; storyboard?: { url: string; tekst: string }[] }
type Wachtend =
  | { soort: "antwoord"; vraag: string; opties: (Optie | string)[]; meerdere?: boolean }
  | { soort: "bevestiging"; stappen: Stap[]; totaal: number; begroting?: { budget: number; besteed: number } }
  | { soort: "begroting"; posten: { omschrijving: string; credits: number }[]; totaal: number }
  | { soort: "maken"; ids: string[] };
interface Project {
  id: string;
  titel: string;
  status: string;
  berichten: Bericht[];
  wachtend: Wachtend | null;
  foutmelding: string | null;
  automatisch: boolean;
  gebruik?: { usd?: number };
  kosten?: { besteed: number; budget?: number };
}

const VOORBEELDEN = [
  "Maak een reclame van 30 seconden voor dit product: https://…",
  "Een korte, grappige western-film van 30 seconden met drie personages",
  "5 Instagram-posts voor mijn bakkerij, in een warme huisstijl",
  "Een uitlegvideo van 20 seconden over onze nieuwe zonnepanelen-actie",
];

/** Claude schrijft **vet** en [links](https://…); die tonen we zo in plaats van met tekens. */
function MetVet({ tekst }: { tekst: string }) {
  const links = (stuk: string, sleutel: string) =>
    // Ook links binnen de app (/studios/social/…), die de Regisseur zelf meegeeft.
    stuk.split(/(\[[^\]]+\]\((?:https:\/\/|\/)[^)\s]*\))/g).map((deel, j) => {
      const m = deel.match(/^\[([^\]]+)\]\(((?:https:\/\/|\/)[^)\s]*)\)$/);
      if (!m) return <span key={`${sleutel}-${j}`}>{deel}</span>;
      // Een link naar een bestand in onze opslag opent alleen een tabblad waarin de video
      // afspeelt; daar kun je niets mee opslaan. Daarom staat er een echte downloadknop naast.
      const bestand = m[2].includes("/storage/v1/object/public/");
      return (
        <span key={`${sleutel}-${j}`}>
          <a href={m[2]} {...(m[2].startsWith("/") ? {} : { target: "_blank", rel: "noreferrer" })} className="text-blue-500 underline">{m[1]}</a>
          {bestand && (
            <a href={downloadLink(m[2], m[1])} download target="_blank" rel="noreferrer" className="n-knop2 !py-1 !px-2.5 text-xs ml-2 align-middle no-underline whitespace-nowrap">⬇️ Downloaden</a>
          )}
        </span>
      );
    });
  return (
    <>
      {tekst.split(/(\*\*[^*]+\*\*)/g).map((stuk, i) =>
        stuk.startsWith("**") && stuk.endsWith("**") ? (
          <strong key={i}>{links(stuk.slice(2, -2), String(i))}</strong>
        ) : (
          // *schuin* (bv. "*Beeld:*" in een script), zonder sterretjes in beeld.
          <span key={i}>
            {stuk.split(/(\*[^*\n]+\*)/g).map((s, j) =>
              s.length > 2 && s.startsWith("*") && s.endsWith("*") ? <em key={j}>{links(s.slice(1, -1), `${i}-${j}`)}</em> : <span key={j}>{links(s, `${i}-${j}`)}</span>,
            )}
          </span>
        ),
      )}
    </>
  );
}

/** Verhouding van een foto, voor de vorm van de tegel in de bibliotheek. */
function meetFormaat(f: File): Promise<string> {
  return new Promise((ok) => {
    if (!f.type.startsWith("image/")) return ok("1:1");
    const img = new Image();
    img.onload = () => {
      const r = img.width / img.height;
      URL.revokeObjectURL(img.src);
      ok(r > 1.25 ? "16:9" : r < 0.8 ? "9:16" : "1:1");
    };
    img.onerror = () => ok("1:1");
    img.src = URL.createObjectURL(f);
  });
}

const VIDEO = /\.(mp4|mov|webm|m4v)$/i;
const MAX_VIDEO_MB = 200;

async function uploadBijlage(f: File): Promise<Bijlage> {
  if (f.type.startsWith("video/") || VIDEO.test(f.name)) return uploadVideo(f);
  const form = new FormData();
  form.append("bestand", f);
  form.append("formaat", await meetFormaat(f));
  const res = await fetch("/api/regisseur/bijlage", { method: "POST", body: form });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error ?? "Uploaden mislukt.");
  return d.bijlage;
}

// Een video is te groot voor een serverfunctie (4,5 MB): de browser zet hem zelf in de
// eigen map in de opslag, daarna leest de server hem in (beelden + wat er gezegd wordt).
async function uploadVideo(f: File): Promise<Bijlage> {
  if (f.size > MAX_VIDEO_MB * 1024 * 1024) throw new Error(`Video's mogen maximaal ${MAX_VIDEO_MB} MB zijn.`);
  const sb = createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new Error("Sessie ongeldig — log opnieuw in.");
  const ext = (f.name.match(VIDEO)?.[1] ?? (f.type === "video/quicktime" ? "mov" : f.type === "video/webm" ? "webm" : "mp4")).toLowerCase();
  const pad = `${user.id}/creaties/${crypto.randomUUID()}.${ext}`;
  const { error } = await sb.storage.from("scene-assets").upload(pad, f, { contentType: f.type || "video/mp4" });
  if (error) throw new Error(`Video uploaden mislukt: ${error.message}`);
  const url = sb.storage.from("scene-assets").getPublicUrl(pad).data.publicUrl;
  const res = await fetch("/api/regisseur/bijlage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url, naam: f.name }) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error ?? "Video inlezen mislukt.");
  return d.bijlage;
}

/**
 * Het keuzemenu van de Regisseur: kaarten met portret of beeld (creators, versies),
 * stemmen met een luisterknop, of gewone knoppen. Eén keuze verstuurt meteen; bij
 * "meerdere" eerst aanvinken en dan op Kies.
 */
function KeuzeMenu({ vraag, opties, meerdere, onKies }: { vraag: string; opties: Optie[]; meerdere: boolean; onKies: (gekozen: Optie[]) => void }) {
  const [gekozen, setGekozen] = useState<string[]>([]);
  const speler = useRef<HTMLAudioElement | null>(null);
  const metBeeld = opties.some((o) => o.beeld);
  const metGeluid = opties.some((o) => o.geluid);
  const kies = (o: Optie) => {
    if (!meerdere) return onKies([o]);
    setGekozen((g) => (g.includes(o.waarde) ? g.filter((x) => x !== o.waarde) : [...g, o.waarde]));
  };
  const luister = (e: React.MouseEvent, url: string) => {
    e.stopPropagation();
    speler.current?.pause();
    speler.current = new Audio(url);
    speler.current.play().catch(() => {});
  };
  return (
    <div className="n-kaart !p-4 space-y-3">
      <div className="text-sm font-semibold text-tekst">{vraag}</div>
      {/* Een scène ter keuring: eerst kijken, dan goedkeuren of aanpassen. */}
      {opties.find((o) => o.video) && <video src={opties.find((o) => o.video)!.video} controls playsInline className="w-full rounded-xl bg-black max-h-[60vh]" />}
      {/* Een storyboard ter keuring: de schetsen op volgorde, met wat er per scène gebeurt. */}
      {opties.find((o) => o.storyboard) && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
          {opties.find((o) => o.storyboard)!.storyboard!.map((s, i) => (
            <figure key={i} className="rounded-xl overflow-hidden border border-rand bg-paneel-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={s.url} alt={`Scène ${i + 1}`} className="w-full aspect-video object-cover" />
              <figcaption className="px-2 py-1.5 text-[11px] text-tekst-2"><strong className="text-tekst">{i + 1}.</strong> {s.tekst}</figcaption>
            </figure>
          ))}
        </div>
      )}
      {metBeeld ? (
        <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 gap-2">
          {opties.map((o) => (
            <button
              key={o.waarde}
              onClick={() => kies(o)}
              className={`text-left rounded-xl overflow-hidden border-2 bg-paneel-2 transition-colors ${gekozen.includes(o.waarde) ? "border-blue-500" : "border-transparent hover:border-blue-500/50"}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={o.beeld} alt={o.label} className="w-full aspect-[3/4] object-cover" />
              <div className="px-2 py-1.5">
                <div className="text-xs font-semibold text-tekst truncate">{o.label}</div>
                {o.uitleg && <div className="text-[10px] text-tekst-3 truncate">{o.uitleg}</div>}
              </div>
            </button>
          ))}
        </div>
      ) : metGeluid ? (
        // Eén kolom: bij een stem staat de reden waarom hij bij het verhaal past, die moet leesbaar zijn.
        <div className="grid gap-2">
          {opties.map((o) => (
            <div
              key={o.waarde}
              role="button"
              tabIndex={0}
              onClick={() => kies(o)}
              onKeyDown={(e) => e.key === "Enter" && kies(o)}
              className={`flex items-center gap-3 rounded-xl border px-3 py-2 cursor-pointer ${gekozen.includes(o.waarde) ? "border-blue-500 bg-blue-500/10" : "border-rand hover:border-blue-500/50"}`}
            >
              <button onClick={(e) => luister(e, o.geluid!)} className="w-8 h-8 shrink-0 rounded-full bg-blue-600 text-white text-xs" aria-label={`Luister naar ${o.label}`}>▶</button>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-tekst">{o.label}</div>
                {o.uitleg && <div className="text-xs text-tekst-3 line-clamp-3">{o.uitleg}</div>}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {opties.map((o) => (
            <button
              key={o.waarde}
              onClick={() => kies(o)}
              className={`text-left rounded-xl border px-3 py-2 ${gekozen.includes(o.waarde) ? "border-blue-500 bg-blue-500/10" : "border-blue-500/30 bg-blue-500/5 hover:bg-blue-500/10"}`}
            >
              <div className="text-sm font-semibold text-tekst">{o.label}</div>
              {o.uitleg && <div className="text-[11px] text-tekst-3">{o.uitleg}</div>}
            </button>
          ))}
        </div>
      )}
      <div className="flex items-center justify-between">
        <p className="text-[11px] text-tekst-3">{meerdere ? "Kies er één of meer. " : ""}Of typ hieronder je eigen antwoord.</p>
        {meerdere && (
          <button onClick={() => onKies(opties.filter((o) => gekozen.includes(o.waarde)))} disabled={!gekozen.length} className="btn-primary text-sm disabled:opacity-50">
            Kies ({gekozen.length})
          </button>
        )}
      </div>
    </div>
  );
}

async function stuur(pad: string, body: unknown) {
  const res = await fetch(pad, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error ?? "Er ging iets mis.");
  return d;
}

export default function Regisseur() {
  const [projecten, setProjecten] = useState<{ id: string; titel: string; status: string }[]>([]);
  const [actief, setActief] = useState<string | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [galerij, setGalerij] = useState<Creatie[]>([]);
  const [invoer, setInvoer] = useState("");
  const [fout, setFout] = useState<string | null>(null);
  const [open, setOpen] = useState<Creatie | null>(null);
  const [bijlagen, setBijlagen] = useState<Bijlage[]>([]);
  const [uploaden, setUploaden] = useState(0);
  const [slepen, setSlepen] = useState(false);
  const onder = useRef<HTMLDivElement>(null);
  const kiezer = useRef<HTMLInputElement>(null);
  const [kiesUitWerk, setKiesUitWerk] = useState(false);
  const [geheugenOpen, setGeheugenOpen] = useState(false);
  const [geheugen, setGeheugen] = useState("");
  const [geheugenStatus, setGeheugenStatus] = useState<string | null>(null);
  const werk = useCreaties({ soort: "beeld" });
  // Motion graphics die de Regisseur startte, worden in deze browser afgemaakt (net als in de
  // motion-studio). Elke 10 s kijken of er een nieuwe klaarstaat.
  const motion = useCreaties({ maker: "motion" });
  const motionStand = useBrowserVideo(motion.creaties, motion.ververs);
  useEffect(() => {
    const t = setInterval(motion.ververs, 10000);
    return () => clearInterval(t);
  }, [motion.ververs]);

  async function openGeheugen() {
    setGeheugenOpen((x) => !x);
    const d = await fetch("/api/regisseur/geheugen", { cache: "no-store" }).then((r) => r.json()).catch(() => ({}));
    setGeheugen(d.tekst ?? "");
    setGeheugenStatus(null);
  }
  async function bewaarGeheugen() {
    const res = await fetch("/api/regisseur/geheugen", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tekst: geheugen }) });
    setGeheugenStatus(res.ok ? "Opgeslagen." : "Opslaan mislukt.");
  }

  async function voegToe(bestanden: FileList | File[]) {
    const lijst = Array.from(bestanden).slice(0, 8 - bijlagen.length);
    if (!lijst.length) return;
    setFout(null);
    setUploaden((n) => n + lijst.length);
    await Promise.all(
      lijst.map(async (f) => {
        try {
          const b = await uploadBijlage(f);
          setBijlagen((x) => [...x, b]);
        } catch (e) {
          setFout(e instanceof Error ? e.message : String(e));
        } finally {
          setUploaden((n) => n - 1);
        }
      }),
    );
  }

  const laadLijst = useCallback(async () => {
    const d = await fetch("/api/regisseur", { cache: "no-store" }).then((r) => r.json()).catch(() => ({}));
    setProjecten(d.projecten ?? []);
  }, []);

  const laadProject = useCallback(async (id: string): Promise<string> => {
    const d = await fetch(`/api/regisseur/${id}`, { cache: "no-store" }).then((r) => r.json()).catch(() => ({}));
    if (d.project) {
      setProject(d.project);
      setGalerij(d.galerij ?? []);
    }
    // Vingerafdruk om te zien of er iets veranderd is sinds de vorige keer.
    return JSON.stringify([d.project?.status, d.project?.berichten?.length, (d.galerij ?? []).map((c: { id?: string; status?: string }) => `${c.id}:${c.status}`)]);
  }, []);

  useEffect(() => {
    laadLijst();
    const params = new URLSearchParams(window.location.search);
    const id = params.get("project");
    if (id) setActief(id);
    // Vanuit een studio ("Nieuwe film"): de eerste zin staat alvast klaar.
    else if (params.get("start")) setInvoer(params.get("start")!.slice(0, 500));
  }, [laadLijst]);

  useEffect(() => {
    if (!actief) {
      setProject(null);
      setGalerij([]);
      return;
    }
    laadProject(actief);
    window.history.replaceState(null, "", `?project=${actief}`);
  }, [actief, laadProject]);

  // Zolang de Regisseur werkt of op creaties wacht: regelmatig kijken. Dat opvragen laat
  // ook de wachtrij doorlopen en de Regisseur verdergaan. Begint op 2,5 s; verandert er
  // niets, dan steeds wat langer wachten (max 20 s). Tabblad op de achtergrond: elke 30 s.
  const bezig = project?.status === "denkt" || project?.status === "wacht_op_maken" || galerij.some((c) => c.status === "bezig");
  useEffect(() => {
    if (!actief || !bezig) return;
    let stop = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    let wacht = 2500;
    let vorige = "";
    async function tik() {
      const nu = await laadProject(actief!);
      if (stop) return;
      if (nu !== vorige) {
        if (vorige) window.dispatchEvent(new Event(CREATIES_GEWIJZIGD));
        vorige = nu;
        wacht = 2500;
      } else {
        wacht = Math.min(wacht * 1.5, 20000);
      }
      t = setTimeout(tik, document.hidden ? 30000 : wacht);
    }
    function zichtbaar() {
      if (document.hidden) return;
      wacht = 2500;
      clearTimeout(t);
      tik();
    }
    t = setTimeout(tik, wacht);
    document.addEventListener("visibilitychange", zichtbaar);
    return () => {
      stop = true;
      clearTimeout(t);
      document.removeEventListener("visibilitychange", zichtbaar);
    };
  }, [actief, bezig, laadProject]);

  const aantalRegels = project ? regels(project.berichten).length : 0;
  useEffect(() => {
    onder.current?.scrollIntoView({ behavior: "smooth" });
  }, [aantalRegels, project?.status]);

  async function doe(actie: () => Promise<void>) {
    setFout(null);
    try {
      await actie();
    } catch (e) {
      setFout(e instanceof Error ? e.message : String(e));
    }
  }

  function verstuur(tekst = invoer) {
    const t = tekst.trim();
    if (!t && !bijlagen.length) return;
    const mee = bijlagen;
    return doe(async () => {
      if (!actief) {
        const d = await stuur("/api/regisseur", { tekst: t, bijlagen: mee });
        setInvoer("");
        setBijlagen([]);
        setActief(d.id);
        laadLijst();
      } else {
        await stuur(`/api/regisseur/${actief}`, { actie: "bericht", tekst: t, bijlagen: mee });
        setInvoer("");
        setBijlagen([]);
        setProject((p) => (p ? { ...p, status: "denkt", berichten: [...p.berichten, { role: "user", content: t || "(bijlage)" }], wachtend: null } : p));
        laadProject(actief);
      }
    });
  }

  const w = project?.wachtend;

  return (
    <>
    {motionStand && <div className="mb-3"><BrowserMelding stand={motionStand} /></div>}
    <div className="grid grid-cols-1 lg:grid-cols-[220px_minmax(0,1fr)_300px] gap-5 items-start -mt-2">
      {/* Projecten */}
      <aside className="space-y-2 lg:sticky lg:top-6">
        <button onClick={() => { setActief(null); setFout(null); }} className="btn-primary w-full">＋ Nieuw project</button>
        <button onClick={openGeheugen} className="n-knop2 w-full text-sm">🧠 Geheugen</button>
        <Link href="/regisseur/taken" className="n-knop2 w-full text-sm text-center block">🔁 Vaste taken</Link>
        {geheugenOpen && (
          <div className="n-kaart !p-3 space-y-2">
            <p className="text-[11px] text-tekst-3">Wat de Regisseur over jou en je bedrijf onthoudt, in al je projecten. Pas gerust aan.</p>
            <textarea
              value={geheugen}
              onChange={(e) => setGeheugen(e.target.value)}
              rows={7}
              placeholder={"Bijvoorbeeld:\n- Bakkerij De Zoete Zwaan in Utrecht\n- Huisstijl goud en crème\n- Liever staand formaat"}
              className="n-invoer resize-none text-xs"
            />
            <button onClick={bewaarGeheugen} className="btn-primary w-full text-sm">Opslaan</button>
            {geheugenStatus && <p className="text-[11px] text-tekst-3">{geheugenStatus}</p>}
          </div>
        )}
        <div className="space-y-0.5 max-h-[70vh] overflow-y-auto">
          {projecten.map((p) => (
            <button
              key={p.id}
              onClick={() => setActief(p.id)}
              className={`w-full text-left px-3 py-2 rounded-xl text-sm truncate ${actief === p.id ? "bg-paneel-2 text-tekst font-medium" : "text-tekst-3 hover:bg-paneel-2 hover:text-tekst"}`}
            >
              {p.status === "denkt" || p.status === "wacht_op_maken" ? "⏳ " : p.status.startsWith("wacht") ? "❓ " : ""}
              {p.titel}
            </button>
          ))}
        </div>
      </aside>

      {/* Gesprek */}
      <section
        className={`min-h-[70vh] flex flex-col rounded-3xl transition-colors ${slepen ? "bg-blue-500/5 ring-2 ring-dashed ring-blue-500/40" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setSlepen(true);
        }}
        onDragLeave={() => setSlepen(false)}
        onDrop={(e) => {
          e.preventDefault();
          setSlepen(false);
          if (e.dataTransfer.files.length) voegToe(e.dataTransfer.files);
        }}
      >
        {!project ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center gap-5 py-10">
            <div>
              <div className="text-4xl">🎬</div>
              <h1 className="text-3xl font-extrabold text-tekst tracking-tight mt-2">De Regisseur</h1>
              <p className="text-tekst-3 mt-2 max-w-lg">
                Zeg wat je wilt maken. De Regisseur bedenkt een plan, stelt je een paar vragen en maakt het met alle gereedschappen van Animideo: beelden, video&apos;s, apps en montage.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-w-2xl w-full">
              {VOORBEELDEN.map((v) => (
                <button key={v} onClick={() => setInvoer(v)} className="text-left text-sm rounded-2xl border border-rand bg-paneel px-4 py-3 text-tekst-2 hover:border-blue-500/50">
                  {v}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex-1 space-y-3 pb-4">
            <h1 className="text-lg font-bold text-tekst">{project.titel}</h1>
            {regels(project.berichten, project.status === "wacht_op_antwoord").map((r, i) =>
              r.wie === "actie" ? (
                <div key={i} className="text-xs text-tekst-3 pl-1">{r.tekst}</div>
              ) : r.wie === "bijlage" ? (
                <div key={i} className="flex justify-end">
                  {r.video ? (
                    <video src={r.url} controls preload="metadata" className="max-h-56 max-w-[70%] rounded-2xl border border-rand" />
                  ) : r.url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={r.url} alt="Bijlage" className="max-h-40 rounded-2xl border border-rand" />
                  ) : (
                    <span className="text-sm rounded-xl bg-paneel-2 px-3 py-1.5 text-tekst-2">{r.tekst}</span>
                  )}
                </div>
              ) : (
                <div key={i} className={`flex ${r.wie === "jij" ? "justify-end" : ""}`}>
                  <div
                    className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm ${
                      r.wie === "jij" ? "bg-blue-600 text-white" : "bg-paneel border border-rand text-tekst"
                    }`}
                  >
                    <MetVet tekst={r.tekst} />
                  </div>
                </div>
              ),
            )}

            {project.status === "denkt" && (
              <div className="flex items-center gap-2 text-sm text-tekst-3">
                <span className="w-4 h-4 rounded-full border-2 border-blue-500/30 border-t-blue-500 animate-spin" /> De Regisseur denkt na…
              </div>
            )}

            {w?.soort === "antwoord" && project.status === "wacht_op_antwoord" && (
              <KeuzeMenu
                vraag={w.vraag}
                // Projecten van vóór de menu's bewaarden de opties als losse tekst.
                opties={w.opties.map((o) => (typeof o === "string" ? { label: o, waarde: o } : o))}
                meerdere={!!w.meerdere}
                onKies={(lijst) =>
                  doe(async () => {
                    await stuur(`/api/regisseur/${project.id}`, {
                      actie: "antwoord",
                      tekst: lijst.map((o) => o.label).join(", "),
                      waarde: lijst.map((o) => o.waarde).join("; "),
                    });
                    setProject({ ...project, status: "denkt", wachtend: null });
                    laadProject(project.id);
                  })
                }
              />
            )}

            {w?.soort === "begroting" && project.status === "wacht_op_bevestiging" && (
              <div className="n-kaart !p-4 space-y-3">
                <div className="text-sm font-semibold text-tekst">Wat dit project kost:</div>
                <ul className="space-y-1.5">
                  {w.posten.map((x, n) => (
                    <li key={n} className="flex justify-between gap-3 text-sm text-tekst-2">
                      <span>{x.omschrijving}</span>
                      <span className="shrink-0 text-tekst-3">{x.credits ? `${x.credits} cr.` : "gratis"}</span>
                    </li>
                  ))}
                  <li className="flex justify-between gap-3 border-t border-rand pt-1.5 text-sm font-semibold text-tekst">
                    <span>Totaal</span>
                    <span>{w.totaal} credits</span>
                  </li>
                </ul>
                <p className="text-xs text-tekst-3">Na je akkoord maakt de Regisseur alles binnen dit bedrag zonder het je steeds te vragen. Mislukt er iets, dan krijg je die credits vanzelf terug.</p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() =>
                      doe(async () => {
                        await stuur(`/api/regisseur/${project.id}`, { actie: "bevestig", ja: true });
                        setProject({ ...project, status: "denkt", wachtend: null });
                      })
                    }
                    className="btn-primary"
                  >
                    ✅ Akkoord · {w.totaal} credits
                  </button>
                  <button
                    onClick={() =>
                      doe(async () => {
                        await stuur(`/api/regisseur/${project.id}`, { actie: "bevestig", ja: false });
                        setProject({ ...project, status: "denkt", wachtend: null });
                      })
                    }
                    className="n-knop2"
                  >
                    Te duur / anders
                  </button>
                </div>
              </div>
            )}

            {w?.soort === "bevestiging" && project.status === "wacht_op_bevestiging" && (
              <div className="n-kaart !p-4 space-y-3">
                <div className="text-sm font-semibold text-tekst">De Regisseur wil dit maken:</div>
                {w.begroting && (
                  <p className="text-xs text-tekst-3">
                    Dit komt bovenop de afgesproken {w.begroting.budget} credits (al gebruikt: {w.begroting.besteed}). Daarom vraagt de Regisseur het je eerst.
                  </p>
                )}
                <ul className="space-y-3">
                  {w.stappen.map((s) => (
                    <li key={s.toolUseId} className="space-y-2">
                      <div className="flex justify-between gap-3 text-sm text-tekst-2">
                        <span className="truncate font-medium text-tekst">{s.omschrijving}</span>
                        <span className="shrink-0 text-tekst-3">{s.credits ? `${s.credits} cr.` : "gratis"}</span>
                      </div>
                      {s.details && (
                        <div className="flex gap-3">
                          {(s.details.beelden ?? []).map((b) => (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img key={b} src={b} alt="" className="w-16 h-20 shrink-0 rounded-lg object-cover border border-rand" />
                          ))}
                          {s.details.regels && (
                            <ol className="text-xs text-tekst-2 space-y-1 max-h-48 overflow-y-auto list-decimal pl-4">
                              {s.details.regels.map((r, n) => <li key={n}>{r}</li>)}
                            </ol>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() =>
                      doe(async () => {
                        await stuur(`/api/regisseur/${project.id}`, { actie: "bevestig", ja: true });
                        setProject({ ...project, status: "denkt", wachtend: null });
                      })
                    }
                    className="btn-primary"
                  >
                    ▶ Start · {w.totaal} credits
                  </button>
                  <button
                    onClick={() =>
                      doe(async () => {
                        await stuur(`/api/regisseur/${project.id}`, { actie: "bevestig", ja: false });
                        setProject({ ...project, status: "denkt", wachtend: null });
                      })
                    }
                    className="n-knop2"
                  >
                    Niet doen
                  </button>
                  <label className="ml-auto flex items-center gap-2 text-xs text-tekst-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={project.automatisch}
                      onChange={(e) =>
                        doe(async () => {
                          await stuur(`/api/regisseur/${project.id}`, { actie: "automatisch", aan: e.target.checked });
                          setProject({ ...project, automatisch: e.target.checked });
                        })
                      }
                    />
                    Voortaan automatisch in dit project
                  </label>
                </div>
              </div>
            )}

            {w?.soort === "maken" && project.status === "wacht_op_maken" && (
              <div className="flex items-center gap-2 text-sm text-tekst-3">
                <span className="w-4 h-4 rounded-full border-2 border-amber-500/30 border-t-amber-500 animate-spin" />
                Bezig met maken ({w.ids.length}). De Regisseur kijkt mee en gaat vanzelf verder.
              </div>
            )}

            {project.status === "fout" && (
              <p className="text-sm text-red-600 dark:text-red-300 bg-red-500/10 rounded-xl px-3 py-2">
                {project.foutmelding ?? "Er ging iets mis."} Typ hieronder om het opnieuw te proberen.
              </p>
            )}
            <div ref={onder} />
          </div>
        )}

        <div className="sticky bottom-3 mt-2">
          {fout && <p className="text-sm text-red-600 dark:text-red-300 mb-2">{fout}{fout.includes("credits") && <> <Link href="/pricing" className="underline">Credits bijkopen</Link></>}</p>}
          {(bijlagen.length > 0 || uploaden > 0) && (
            <div className="flex flex-wrap gap-2 mb-2">
              {bijlagen.map((b, i) => (
                <div key={b.url} className="relative">
                  {b.soort === "beeld" ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={b.url} alt={b.naam} className="h-16 w-16 rounded-xl object-cover border border-rand" />
                  ) : b.soort === "video" ? (
                    <video src={b.url} muted preload="metadata" className="h-16 w-24 rounded-xl object-cover border border-rand bg-black" title={b.naam} />
                  ) : (
                    <div className="h-16 max-w-[160px] rounded-xl border border-rand bg-paneel-2 px-3 flex items-center text-xs text-tekst-2 truncate">📄 {b.naam}</div>
                  )}
                  <button
                    onClick={() => setBijlagen((x) => x.filter((_, j) => j !== i))}
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-black/70 text-white text-[11px]"
                    aria-label="Bijlage weghalen"
                  >
                    ✕
                  </button>
                </div>
              ))}
              {uploaden > 0 && (
                <div className="h-16 w-16 rounded-xl border border-dashed border-rand flex items-center justify-center">
                  <span className="w-4 h-4 rounded-full border-2 border-blue-500/30 border-t-blue-500 animate-spin" />
                </div>
              )}
            </div>
          )}
          {kiesUitWerk && (
            <div className="mb-2 n-kaart !p-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-tekst-2">Kies uit je werk</span>
                <button onClick={() => setKiesUitWerk(false)} className="text-tekst-3 hover:text-tekst text-sm" aria-label="Sluiten">✕</button>
              </div>
              <div className="grid grid-cols-5 sm:grid-cols-8 gap-1.5 max-h-56 overflow-y-auto">
                {werk.creaties
                  .filter((c) => c.status === "klaar" && c.url)
                  .map((c) => {
                    const gekozen = bijlagen.some((b) => b.id === c.id);
                    return (
                      <button
                        key={c.id}
                        onClick={() =>
                          setBijlagen((x) =>
                            gekozen ? x.filter((b) => b.id !== c.id) : x.length >= 8 ? x : [...x, { soort: "beeld", id: c.id, url: c.url!, naam: (c.prompt ?? "beeld").slice(0, 60) }],
                          )
                        }
                        className={`aspect-square rounded-lg overflow-hidden border-2 ${gekozen ? "border-blue-500" : "border-transparent hover:border-rand"}`}
                        title={c.prompt ?? ""}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={c.url!} alt="" className="w-full h-full object-cover" />
                      </button>
                    );
                  })}
              </div>
              {werk.creaties.length === 0 && <p className="text-xs text-tekst-3">Nog geen beelden in je bibliotheek.</p>}
            </div>
          )}
          <div className="flex gap-2 rounded-2xl border border-rand bg-paneel p-2 shadow-sm">
            <input
              ref={kiezer}
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,application/pdf,.docx,.txt,.fountain,.md,text/plain"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) voegToe(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              onClick={() => kiezer.current?.click()}
              disabled={bijlagen.length >= 8}
              className="self-end shrink-0 w-9 h-9 rounded-xl text-lg text-tekst-3 hover:text-tekst hover:bg-paneel-2 disabled:opacity-40"
              title="Foto, video of document toevoegen (of sleep/plak hem hierin)"
              aria-label="Bestand toevoegen"
            >
              📎
            </button>
            <button
              onClick={() => setKiesUitWerk((x) => !x)}
              className={`self-end shrink-0 w-9 h-9 rounded-xl text-base font-bold hover:bg-paneel-2 ${kiesUitWerk ? "text-blue-500" : "text-tekst-3 hover:text-tekst"}`}
              title="Kies een beeld uit je bibliotheek (of typ @)"
              aria-label="Kies uit je werk"
            >
              @
            </button>
            <textarea
              onPaste={(e) => {
                const f = Array.from(e.clipboardData.files);
                if (f.length) {
                  e.preventDefault();
                  voegToe(f);
                }
              }}
              value={invoer}
              onChange={(e) => {
                const v = e.target.value;
                // Een losse @ (aan het begin of na een spatie) opent de kiezer; de @ zelf
                // halen we weg, de bijlage komt als plaatje boven het invoervak.
                if (/(^|\s)@$/.test(v)) {
                  setKiesUitWerk(true);
                  setInvoer(v.slice(0, -1));
                } else setInvoer(v);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  verstuur();
                }
              }}
              rows={2}
              placeholder={project ? "Stuur bij, stel een vraag of geef een nieuwe opdracht… (📎 foto, video of pdf erbij)" : "Wat wil je maken? Plak een link, of voeg een foto, video of pdf toe met 📎"}
              className="flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-tekst outline-none placeholder:text-tekst-3"
            />
            <button
              onClick={() => verstuur()}
              disabled={(!invoer.trim() && !bijlagen.length) || uploaden > 0 || project?.status === "denkt"}
              className="btn-primary self-end disabled:opacity-50"
            >
              Stuur
            </button>
          </div>
          {!!project?.kosten && (project.kosten.besteed > 0 || project.kosten.budget !== undefined) && (
            <p className="text-[11px] text-tekst-3 mt-1">
              Dit project: {project.kosten.besteed} credits gebruikt{project.kosten.budget !== undefined ? ` van de afgesproken ${project.kosten.budget}` : ""}
            </p>
          )}
          {project?.gebruik?.usd !== undefined && (
            <p className="text-[11px] text-tekst-3 mt-1">Alleen voor beheer: Claude-tekstkosten dit project ≈ ${project.gebruik.usd.toFixed(3)}</p>
          )}
        </div>
      </section>

      {/* Galerij */}
      <aside className="lg:sticky lg:top-6">
        <h2 className="text-sm font-semibold text-tekst-2 mb-2">In dit project</h2>
        {galerij.length === 0 ? (
          <p className="text-xs text-tekst-3">Wat de Regisseur maakt, verschijnt hier en in je bibliotheek.</p>
        ) : (
          <div className="grid grid-cols-2 gap-2 max-h-[75vh] overflow-y-auto">
            {galerij.map((c) => <CreatieKaart key={c.id} creatie={c} onOpen={() => setOpen(c)} />)}
          </div>
        )}
      </aside>

      {open && (
        <CreatieDetail
          creatie={galerij.find((c) => c.id === open.id) ?? open}
          onSluit={() => setOpen(null)}
          onGewijzigd={(c) => setGalerij((g) => g.map((x) => (x.id === c.id ? c : x)))}
          onWeg={(id) => setGalerij((g) => g.filter((x) => x.id !== id))}
          onNieuw={() => {}}
        />
      )}
    </div>
    </>
  );
}
