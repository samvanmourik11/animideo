// Welkomstmail na het aanmaken van een account. Mislukt het versturen, dan
// blijft de aanmelding gewoon slagen: de mail is een extraatje, geen voorwaarde.

const AFZENDER = "Animideo <noreply@jouwanimatievideo.nl>";
const APP = "https://ai.animideo.com";

export async function mailWelkom(aan: string): Promise<string | null> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return "RESEND_API_KEY ontbreekt";
  const text = `Welkom bij Animideo!

Je account is klaar. Je logt in met dit e-mailadres (${aan}) en het wachtwoord dat je net hebt gekozen.

Inloggen: ${APP}/login

Zo begin je:
1. Kies in het menu wat je wilt maken: een video, een beeld of een uitlegvideo.
2. Beschrijf je idee in gewone woorden; Animideo doet de rest.
3. Alles wat je maakt vind je terug onder "Mijn werk".

Wachtwoord vergeten? Dat herstel je hier: ${APP}/wachtwoord-vergeten

Vragen? Beantwoord gewoon deze mail of mail naar info@jouwanimatievideo.nl.

Veel plezier met maken!
Team Animideo`;
  const html = `<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;color:#0f172a;line-height:1.55">
<h2 style="margin:0 0 12px">Welkom bij Animideo!</h2>
<p>Je account is klaar. Je logt in met dit e-mailadres en het wachtwoord dat je net hebt gekozen.</p>
<p style="margin:24px 0"><a href="${APP}/login" style="background:#1c72ed;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">Naar Animideo</a></p>
<p style="margin:0 0 6px;font-weight:600">Zo begin je</p>
<ol style="margin:0 0 16px;padding-left:20px">
<li>Kies in het menu wat je wilt maken: een video, een beeld of een uitlegvideo.</li>
<li>Beschrijf je idee in gewone woorden; Animideo doet de rest.</li>
<li>Alles wat je maakt vind je terug onder "Mijn werk".</li>
</ol>
<p style="font-size:14px;color:#475569">Wachtwoord vergeten? <a href="${APP}/wachtwoord-vergeten" style="color:#1c72ed">Herstel het hier</a>.<br>Vragen? Beantwoord gewoon deze mail.</p>
<p>Veel plezier met maken!<br>Team Animideo</p></div>`;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: AFZENDER, to: [aan], reply_to: "info@jouwanimatievideo.nl", subject: "Welkom bij Animideo – je account is klaar", text, html }),
    });
    if (res.ok) return null;
    return `Resend ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`;
  } catch (e) {
    return String(e);
  }
}
