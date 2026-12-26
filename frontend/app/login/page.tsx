"use client";

// Operator sign-in. Layout and form design ported from Musaykah's AuthForm
// (feature/incident-review-ui); the simulated sign-in is replaced by Firebase Auth.
// No sign-up: operator accounts and roles are created by an administrator.
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FirebaseError } from "firebase/app";
import { ArrowRight, Eye, EyeOff, Loader2, Lock, Mail } from "lucide-react";
import Logo from "@/components/Logo";
import AuthShowcase from "@/components/AuthShowcase";
import ThemeToggle from "@/components/ThemeToggle";
import { useAuth } from "@/components/AuthProvider";

const input =
  "h-12 w-full rounded-xl border border-slate-300 bg-white pl-11 pr-4 text-base text-slate-900 outline-none transition focus:border-ui-accent focus:ring-4 focus:ring-ui-accent/25 aria-invalid:border-ui-danger sm:text-sm dark:border-white/15 dark:bg-white/5 dark:text-white";

function signInMessage(err: unknown): string {
  if (err instanceof FirebaseError) {
    if (["auth/invalid-credential", "auth/wrong-password", "auth/user-not-found", "auth/invalid-email"].includes(err.code)) {
      return "Email or password is incorrect.";
    }
    if (err.code === "auth/network-request-failed") {
      return "We can’t reach the sign-in service. Check your connection and try again.";
    }
    if (err.code === "auth/too-many-requests") return "Too many attempts. Wait a moment and try again.";
    if (err.code === "auth/user-disabled") return "This account has been disabled.";
  }
  return "We couldn’t sign you in. Try again in a moment.";
}

/** Where to go after signing in: the phone camera screen when it sent people here, otherwise the dashboard. */
function nextPage(): string {
  return new URLSearchParams(window.location.search).get("next") === "/camera" ? "/camera" : "/dashboard";
}

export default function LoginPage() {
  const { state, signIn, signOut } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Already signed in and sent here from the phone camera screen: go straight back to it.
  useEffect(() => {
    if (state.status === "signed-in" && nextPage() === "/camera") router.replace("/camera");
  }, [state.status, router]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError("Enter a valid email address.");
    if (!password) return setError("Enter your password.");

    setBusy(true);
    try {
      await signIn(email.trim(), password);
      router.push(nextPage());
    } catch (err) {
      setError(signInMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="relative min-h-screen bg-slate-50 text-slate-900 transition-colors dark:bg-ui-page dark:text-white">
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -top-40 left-1/2 h-[500px] w-[700px] -translate-x-1/2 rounded-full bg-ui-solid/10 blur-3xl" />
      </div>

      <div className="relative mx-auto grid min-h-screen max-w-[1400px] lg:grid-cols-2">
        <AuthShowcase />

        <section className="flex flex-col px-5 py-6 sm:px-10">
          <div className="flex items-center justify-between">
            <Link href="/" className="inline-flex h-11 items-center lg:invisible">
              <Logo className="text-[22px]" />
            </Link>
            <ThemeToggle />
          </div>

          <div className="flex flex-1 items-center justify-center py-8">
            <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white/80 p-6 shadow-2xl shadow-slate-200/60 backdrop-blur-xl dark:border-white/10 dark:bg-ui-side/90 dark:shadow-black/40 sm:p-10">
              <div className="flex items-start justify-between gap-3">
                <h1 className="text-3xl font-bold tracking-tight">Operator sign in</h1>
              </div>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
                Use the account your administrator created for you.
              </p>

              {state.status === "config-error" ? (
                <p role="alert" className="mt-8 rounded-xl border border-ui-danger-line bg-ui-danger-bg px-4 py-3 text-sm text-ui-danger-text">
                  Sign-in isn’t available right now. Contact your administrator.
                </p>
              ) : state.status === "signed-in" ? (
                <div className="mt-8 space-y-4 text-sm" data-testid="login-signed-in">
                  <p>
                    You’re signed in as <strong>{state.email}</strong>.
                  </p>
                  <div className="flex flex-wrap gap-3">
                    <Link
                      href="/dashboard"
                      className="inline-flex items-center gap-2 rounded-xl bg-ui-solid px-4 py-2.5 font-semibold text-ui-on-solid hover:brightness-110"
                    >
                      Open dashboard <ArrowRight className="h-4 w-4" />
                    </Link>
                    <button
                      type="button"
                      onClick={() => void signOut()}
                      className="rounded-xl border border-slate-300 px-4 py-2.5 font-semibold dark:border-white/15"
                    >
                      Sign out
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSubmit} className="mt-8 space-y-4" noValidate>
                  <div>
                    <label htmlFor="login-email" className="mb-1.5 block text-sm font-medium">Email address</label>
                    <div className="relative">
                      <Mail aria-hidden className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500 dark:text-slate-400" />
                      <input
                        id="login-email"
                        type="email"
                        aria-invalid={!!error}
                        aria-describedby={error ? "login-error" : undefined}
                        autoComplete="username"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className={input}
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="login-password" className="mb-1.5 block text-sm font-medium">Password</label>
                    <div className="relative">
                      <Lock aria-hidden className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500 dark:text-slate-400" />
                      <input
                        id="login-password"
                        type={showPw ? "text" : "password"}
                        aria-invalid={!!error}
                        aria-describedby={error ? "login-error" : undefined}
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className={`${input} pr-12`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPw((s) => !s)}
                        aria-label={showPw ? "Hide password" : "Show password"}
                        className="absolute right-0.5 top-0.5 flex size-11 items-center justify-center rounded-lg text-slate-500 transition hover:text-ui-accent dark:text-slate-400"
                      >
                        {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>

                  {error && (
                    <div id="login-error" role="alert" className="rounded-xl border border-ui-danger-line bg-ui-danger-bg px-4 py-3 text-sm text-ui-danger-text">
                      {error}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={busy || state.status === "loading"}
                    className="group flex w-full items-center justify-center gap-2 rounded-xl bg-ui-solid py-3.5 text-sm font-semibold text-slate-900 shadow-lg shadow-ui-solid/20 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    {busy ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-label="Signing in" />
                    ) : (
                      <>
                        Sign in
                        <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
                      </>
                    )}
                  </button>
                </form>
              )}

              <p className="mt-7 text-center text-sm text-slate-600 dark:text-slate-400">
                No account? Ask your SpectriX Ai administrator.
              </p>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
