import { CREDIT_PAKKETTEN, PLAN_CREDITS } from "@/lib/credit-costs";
import { addCredits } from "@/lib/credits";
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { verwerkGratisWeek } from "@/lib/gratis-week";
import { isTeruggeboekt, verwerkAchterstandBetaling, verwerkTerugboeking } from "@/lib/achterstand";

const MOLLIE_BASE = "https://api.mollie.com/v2";



// De eerste betaling ís de eerste maand. Een abonnement zonder startDate begint
// bij Mollie vandaag en incasseert meteen nóg een maand (VIG, 15-12-2026: 2x €99).
// Daarom start de doorlopende incasso altijd pas een maand na de eerste betaling.
function overEenMaand(): string {
  const d = new Date();
  d.setMonth(d.getMonth() + 1);
  return d.toISOString().slice(0, 10);
}

const PLAN_AMOUNT: Record<string, string> = {
  starter: "49.00",
  pro: "99.00",
  agency: "249.00",
};

const PLAN_DESCRIPTION: Record<string, string> = {
  starter: "Animideo (JouwAnimatieVideo), Starter",
  pro: "Animideo (JouwAnimatieVideo), Pro",
  agency: "Animideo (JouwAnimatieVideo), Agency",
};

// Mollie webhooks are publicly accessible — no auth required
export async function POST(req: NextRequest) {
  const apiKey = process.env.MOLLIE_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "Mollie niet geconfigureerd" }, { status: 500 });

  const body = await req.formData().catch(() => null);
  const paymentId = body?.get("id") as string | null;

  if (!paymentId) {
    return NextResponse.json({ error: "Geen payment ID ontvangen" }, { status: 400 });
  }

  // Fetch payment details from Mollie
  const paymentRes = await fetch(`${MOLLIE_BASE}/payments/${paymentId}`, {
    headers: { "Authorization": `Bearer ${apiKey}` },
  });

  if (!paymentRes.ok) {
    return NextResponse.json({ error: "Kon betaling niet ophalen" }, { status: 500 });
  }

  const payment = await paymentRes.json();
  const { status, metadata, sequenceType, mandateId, customerId } = payment;

  let userId            = metadata?.userId          as string | undefined;
  let planId            = metadata?.planId          as string | undefined;
  const isGuest         = metadata?.isGuest         as boolean | undefined;
  const guestCheckoutId = metadata?.guestCheckoutId as string | undefined;
  const isCursus        = metadata?.isCursus        as boolean | undefined;
  const isTrial         = metadata?.isTrial         as boolean | undefined;
  const isTraject       = metadata?.isTraject       as boolean | undefined;

  const supabase = createServiceClient();

  // ── Terugboeking (SEPA-storno) ────────────────────────────────────────────
  // Mollie roept deze webhook opnieuw aan als er op een betaling wordt
  // teruggeboekt; de status blijft dan "paid" en alleen `amountChargedBack`
  // loopt op (hoofdletter B — de oude controle hieronder schreef het met een
  // kleine b en zag daardoor nooit één terugboeking). Daarom staat dit vóór alle
  // andere takken: anders leest de rest een storno als geslaagde betaling.
  if (isTeruggeboekt(payment)) {
    try {
      await verwerkTerugboeking(paymentId);
    } catch (e) {
      // De dagelijkse sweep (cron/achterstand) pakt hem alsnog op.
      console.error("[webhook] terugboeking verwerken mislukt:", e instanceof Error ? e.message : String(e));
    }
    return NextResponse.json({ received: true });
  }

  // ── Betaling van een openstaand bedrag via de betaallink ──────────────────
  if (metadata?.achterstand) {
    await verwerkAchterstandBetaling(payment);
    return NextResponse.json({ received: true });
  }

  // ── Losse credits (eenmalig, alleen abonnees) ────────────────────────────
  // Mollie roept de webhook vaker aan voor dezelfde betaling; het transactielogboek met het
  // betalings-id erin voorkomt dat de credits twee keer worden bijgeschreven.
  if (metadata?.creditPakket) {
    const pakket = CREDIT_PAKKETTEN.find((p) => p.id === metadata.creditPakket);
    if (status === "paid" && userId && pakket) {
      const reden = `Losse credits gekocht (${paymentId})`;
      const { count } = await supabase
        .from("credit_transactions")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .eq("reason", reden);
      if (!count) await addCredits(userId, pakket.credits, reden, { service: true });
    }
    return NextResponse.json({ received: true });
  }

  // ── Starttraject (eenmalige betaling €246 → 3000 credits) ────────────────
  // Volledig geïsoleerd: markeer de checkout als betaald en stop. Geen
  // abonnement/mandaat. De 3000 credits worden bij claim-checkout toegekend
  // zodra de klant na registratie inlogt. Raakt géén bestaande abonnee-logica.
  if (isTraject && guestCheckoutId) {
    if (status === "paid") {
      await supabase
        .from("pending_checkouts")
        .update({ status: "paid" })
        .eq("id", guestCheckoutId);
    }
    return NextResponse.json({ received: true });
  }

  // ── Gratis week: verificatie terugstorten + abonnement over 7 dagen ─────
  if (metadata?.gratisWeek) {
    await verwerkGratisWeek(payment);
    return NextResponse.json({ received: true });
  }

  // ── Guest checkout (no account yet) ──────────────────────────────────────
  if (isGuest && guestCheckoutId && planId) {
    if (status === "paid" && sequenceType === "first") {
      // Resolve mandate
      let resolvedMandateId: string | null = mandateId as string | null;
      if (!resolvedMandateId && customerId) {
        const mandatesRes = await fetch(`${MOLLIE_BASE}/customers/${customerId}/mandates`, {
          headers: { "Authorization": `Bearer ${apiKey}` },
        });
        if (mandatesRes.ok) {
          const mandatesData = await mandatesRes.json();
          const validMandate = (mandatesData._embedded?.mandates ?? []).find(
            (m: { status: string }) => m.status === "valid"
          );
          resolvedMandateId = validMandate?.id ?? null;
        }
      }

      // Create recurring subscription
      const subBody: Record<string, unknown> = {
        amount: { currency: "EUR", value: PLAN_AMOUNT[planId] },
        times: null,
        interval: "1 month",
        description: PLAN_DESCRIPTION[planId],
        webhookUrl: `${process.env.NEXT_PUBLIC_APP_URL}/api/mollie/webhook`,
        metadata: { planId, guestCheckoutId, isGuest: true },
      };
      if (resolvedMandateId) subBody.mandateId = resolvedMandateId;
      if (isTrial) {
        // €1 trial: full €49/m starts 7 days later
        const start = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        subBody.startDate = start.toISOString().slice(0, 10);
      } else if (isCursus) {
        // First month was €1; recurring billing of full price starts 30 days later
        const start = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
        subBody.startDate = start.toISOString().slice(0, 10);
      } else {
        subBody.startDate = overEenMaand();
      }

      let subscriptionId: string | null = null;
      const subRes = await fetch(`${MOLLIE_BASE}/customers/${customerId}/subscriptions`, {
        method: "POST",
        headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(subBody),
      });
      if (subRes.ok) {
        const sub = await subRes.json();
        subscriptionId = sub.id;
      }

      // Mark checkout as paid + store subscription
      await supabase
        .from("pending_checkouts")
        .update({ status: "paid", mollie_subscription_id: subscriptionId })
        .eq("id", guestCheckoutId);
      return NextResponse.json({ received: true });
    }

    // Een betaalde maandverlenging van een abonnement dat als gast begon. Hier stond
    // een kale `return` voor élke gastbetaling, ook voor de verlengingen: 72 betaalde
    // maanden bij 41 klanten zonder één credit erbij (gevonden 15-09-2026). De
    // metadata heeft geen userId, want het account bestond bij de aanmelding nog
    // niet; het account vinden we via het e-mailadres van de checkout.
    if (!(status === "paid" && sequenceType === "recurring")) {
      return NextResponse.json({ received: true });
    }
    const { data: checkout } = await supabase
      .from("pending_checkouts")
      .select("email")
      .eq("id", guestCheckoutId)
      .maybeSingle();
    if (checkout?.email) {
      const { data: account } = await supabase
        .from("profiles")
        .select("id")
        .ilike("email", checkout.email.replace(/[\\%_]/g, "\\$&"))
        .maybeSingle();
      userId = account?.id ?? userId;
    }
    // Geen account gevonden? Dan probeert de terugval via het Mollie-customer-id
    // hieronder het nog; lukt ook dat niet, dan valt er niets bij te schrijven.
  }

  // Vervolgbetalingen dragen de metadata van de ABONNEMENTS-aanmaak, en bij een
  // gast-checkout bestond het account toen nog niet — daar zit dus geen userId in.
  // Zonder deze terugval viel elke maandelijkse verlenging stil uit de webhook en
  // werden de credits nooit ververst (51 betaalde vervolgmaanden, 2 verversingen).
  // Daarom: klant opzoeken via het Mollie-customer-id op het profiel.
  if ((!userId || !planId) && customerId) {
    const { data: prof } = await supabase
      .from("profiles")
      .select("id, plan")
      .eq("mollie_customer_id", customerId)
      .maybeSingle();
    if (prof) {
      userId = userId ?? prof.id;
      // Plan uit de metadata is leidend; anders het plan dat op het profiel staat.
      planId = planId ?? (prof.plan && prof.plan !== "free" ? prof.plan : "starter");
    }
  }

  if (!userId || !planId) {
    // Could be a test ping from Mollie — just return 200
    return NextResponse.json({ received: true });
  }

  // ── Successful first payment: create subscription + update profile ────────
  if (status === "paid" && sequenceType === "first") {
    // mandateId may not be directly on the payment for SEPA — fetch from customer mandates
    let resolvedMandateId = mandateId as string | null;
    if (!resolvedMandateId && customerId) {
      const mandatesRes = await fetch(`${MOLLIE_BASE}/customers/${customerId}/mandates`, {
        headers: { "Authorization": `Bearer ${apiKey}` },
      });
      if (mandatesRes.ok) {
        const mandatesData = await mandatesRes.json();
        const validMandate = (mandatesData._embedded?.mandates ?? []).find(
          (m: { status: string; id: string }) => m.status === "valid"
        );
        resolvedMandateId = validMandate?.id ?? null;
      }
    }

    // Mollie meldt dezelfde betaling soms vaker: dan niet nog een abonnement maken.
    const startReden = `Abonnement gestart: ${planId} (${paymentId})`;
    const { count: alGestart } = await supabase
      .from("credit_transactions")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("reason", startReden);
    if (alGestart) return NextResponse.json({ received: true });

    // Upgrade van een betaald abonnement: wat er nog staat is al betaald en blijft
    // staan, de nieuwe maandbundel komt erbij (zoals bij elke andere app).
    const bundel = PLAN_CREDITS[planId] ?? 100;
    const { data: huidig } = await supabase
      .from("profiles")
      .select("credits, plan")
      .eq("id", userId)
      .maybeSingle();
    const wasBetaald = !!huidig?.plan && huidig.plan !== "free";
    const credits = (wasBetaald ? huidig?.credits ?? 0 : 0) + bundel;

    // Create recurring subscription
    const subBody: Record<string, unknown> = {
      amount: { currency: "EUR", value: PLAN_AMOUNT[planId] },
      times: null, // unlimited
      interval: "1 month",
      description: PLAN_DESCRIPTION[planId],
      webhookUrl: `${process.env.NEXT_PUBLIC_APP_URL}/api/mollie/webhook`,
      metadata: { userId, planId },
    };
    if (resolvedMandateId) subBody.mandateId = resolvedMandateId;
    subBody.startDate = overEenMaand();

    const subRes = await fetch(`${MOLLIE_BASE}/customers/${customerId}/subscriptions`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(subBody),
    });

    let subscriptionId: string | null = null;
    if (subRes.ok) {
      const sub = await subRes.json();
      subscriptionId = sub.id;
    }

    await supabase
      .from("profiles")
      .update({
        plan: planId,
        credits,
        subscription_status: "active",
        mollie_subscription_id: subscriptionId,
        credits_reset_date: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      })
      .eq("id", userId);

    await supabase.from("credit_transactions").insert({
      user_id: userId,
      amount: bundel,
      reason: startReden,
    });

    return NextResponse.json({ received: true });
  }

  // ── Successful recurring payment: renew credits ───────────────────────────
  if (status === "paid" && sequenceType === "recurring") {
    // Een teruggeboekte incasso blijft "paid" en wordt opnieuw gemeld: nooit bijschrijven.
    if (Number(payment.amountChargedBack?.value ?? 0) > 0) {
      return NextResponse.json({ received: true });
    }

    // Eén vernieuwing per betaling. Mollie kan dezelfde betaling meer dan eens melden;
    // een vernieuwing die ná het betaalmoment al geboekt is, hoort bij déze betaling.
    // Tien minuten speling voor klokverschil tussen Mollie en de database.
    const betaaldOp = new Date(payment.paidAt ?? Date.now()).getTime();
    const { data: alGeboekt } = await supabase
      .from("credit_transactions")
      .select("id")
      .eq("user_id", userId)
      .like("reason", "Credits vernieuwd%")
      .gte("created_at", new Date(betaaldOp - 10 * 60 * 1000).toISOString())
      .limit(1);
    if (alGeboekt?.length) {
      return NextResponse.json({ received: true });
    }

    // Bij elke betaalde maand de volledige maandbundel erbij, zonder plafond (Sam,
    // 15-09-2026). Hier stond een grens van twee maandbundels; wie betaalt, krijgt
    // de credits van die maand, ook als hij de maand ervoor weinig gebruikte.
    const bundel = PLAN_CREDITS[planId] ?? 100;
    const { data: prof } = await supabase
      .from("profiles")
      .select("credits")
      .eq("id", userId)
      .maybeSingle();
    const credits = (prof?.credits ?? 0) + bundel;

    await supabase
      .from("profiles")
      .update({
        credits,
        credits_reset_date: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      })
      .eq("id", userId);

    await supabase.from("credit_transactions").insert({
      user_id: userId,
      amount: bundel,
      reason: `Credits vernieuwd: ${planId}`,
    });

    return NextResponse.json({ received: true });
  }

  // ── Cancelled subscription ────────────────────────────────────────────────
  if (status === "canceled" || status === "expired") {
    await supabase
      .from("profiles")
      .update({
        plan: "free",
        // Credits blijven staan: die zijn al betaald. Opzeggen stopt alleen
        // nieuwe maandbundels, het bestaande saldo blijft bruikbaar.
        subscription_status: "canceled",
        mollie_subscription_id: null,
        credits_reset_date: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      })
      .eq("id", userId);
  }

  return NextResponse.json({ received: true });
}
