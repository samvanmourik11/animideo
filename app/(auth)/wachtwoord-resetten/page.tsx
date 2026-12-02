"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";

export default function ResetPasswordPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [sessionReady, setSessionReady] = useState(false);
  const [linkInvalid, setLinkInvalid] = useState(false);
  // Code uit de resetmail (via /auth/confirm); wordt pas ingewisseld bij het opslaan.
  const [tokenHash, setTokenHash] = useState<string | null>(null);

  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("token_hash");
    if (code) {
      setTokenHash(code);
      setSessionReady(true);
      return;
    }
    const supabase = createClient();
    let cancelled = false;

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (cancelled) return;
      if (session) setSessionReady(true);
    });

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (cancelled) return;
      if (event === "PASSWORD_RECOVERY" || (event === "SIGNED_IN" && session)) {
        setSessionReady(true);
      }
    });

    const timeout = setTimeout(() => {
      if (cancelled) return;
      setSessionReady((ready) => {
        if (!ready) setLinkInvalid(true);
        return ready;
      });
    }, 4000);

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
      clearTimeout(timeout);
    };
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (password.length < 8) {
      setError("Wachtwoord moet minstens 8 tekens zijn.");
      return;
    }
    if (password !== confirm) {
      setError("Wachtwoorden komen niet overeen.");
      return;
    }
    setLoading(true);

    const supabase = createClient();
    if (tokenHash) {
      const { error: codeFout } = await supabase.auth.verifyOtp({ type: "recovery", token_hash: tokenHash });
      if (codeFout) {
        setLoading(false);
        setLinkInvalid(true);
        return;
      }
    }
    const { error } = await supabase.auth.updateUser({ password });

    if (error) {
      setError(
        /different from the old/i.test(error.message) ? "Dit is je huidige wachtwoord. Kies een ander wachtwoord, of log gewoon in met dit wachtwoord."
        : /weak|at least|characters/i.test(error.message) ? "Dit wachtwoord is te zwak. Kies een langer wachtwoord met letters en cijfers."
        : /session|expired|invalid/i.test(error.message) ? "De link is verlopen. Vraag een nieuwe reset-link aan."
        : "Opslaan lukte niet. Probeer het opnieuw of mail naar info@jouwanimatievideo.nl."
      );
      setLoading(false);
      return;
    }

    router.push("/ontdek");
    router.refresh();
  }

  if (linkInvalid) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4"
        style={{ backgroundImage: "radial-gradient(ellipse 80% 60% at 50% -10%, rgba(239,68,68,0.12) 0%, transparent 70%)" }}>
        <div className="w-full max-w-sm text-center">
          <div className="text-5xl mb-4">⚠️</div>
          <h1 className="text-2xl font-bold text-tekst mb-2">Link verlopen of ongeldig</h1>
          <div className="card shadow-[0_8px_30px_rgba(15,23,42,0.08)]">
            <p className="text-tekst-2 text-sm">
              Deze reset-link werkt niet meer: hij is al gebruikt of ouder dan een uur. Vraag een nieuwe link aan en gebruik de nieuwste mail.
            </p>
          </div>
          <Link href="/wachtwoord-vergeten" className="btn-primary inline-block w-full mt-5">
            Nieuwe reset-link aanvragen
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4"
      style={{ backgroundImage: "radial-gradient(ellipse 80% 60% at 50% -10%, rgba(59,130,246,0.18) 0%, transparent 70%)" }}>
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <h1 className="text-3xl font-extrabold tracking-tight text-tekst mb-1">
            Nieuw wachtwoord
          </h1>
          <p className="text-tekst-3 text-sm">Kies een nieuw wachtwoord voor je account</p>
        </div>

        <div className="card shadow-[0_8px_30px_rgba(15,23,42,0.08)]">
          {!sessionReady ? (
            <p className="text-tekst-3 text-sm text-center py-6">Reset-link controleren…</p>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="label">Nieuw wachtwoord</label>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    className="input pr-11"
                    placeholder="Min. 8 tekens"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    minLength={8}
                    required
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-tekst-3 hover:text-tekst transition-colors text-sm"
                    tabIndex={-1}
                  >
                    {showPassword ? "Verberg" : "Toon"}
                  </button>
                </div>
              </div>
              <div>
                <label className="label">Bevestig wachtwoord</label>
                <input
                  type={showPassword ? "text" : "password"}
                  className="input"
                  placeholder="Herhaal je wachtwoord"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  minLength={8}
                  required
                />
              </div>

              {error && (
                <p className="text-red-600 text-sm bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                  {error}
                </p>
              )}

              <button type="submit" className="btn-primary w-full mt-2" disabled={loading}>
                {loading ? "Opslaan…" : "Wachtwoord opslaan →"}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
