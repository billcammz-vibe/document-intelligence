"use client";

import { useState } from "react";
import { Sparkles } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { createClient } from "@/lib/supabase/client";

const INPUT =
  "mt-1 w-full rounded-lg border border-zinc-300 px-3 py-2.5 text-sm outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100";

export default function LoginPage() {
  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const signingUp = mode === "sign-up";

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const credentials = {
      email: String(form.get("email")),
      password: String(form.get("password")),
    };

    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const { auth } = createClient();
      const { data, error: authError } = signingUp
        ? await auth.signUp(credentials)
        : await auth.signInWithPassword(credentials);
      if (authError) throw authError;
      if (data.session) {
        // Full page load, so nothing cached for a previous user survives.
        window.location.assign("/");
        return;
      }
      setNote("Check your email to confirm your account, then sign in.");
      setMode("sign-in");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
    setBusy(false);
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-4">
      <h1 className="flex items-center gap-2 text-xl font-semibold text-zinc-900">
        <Sparkles className="h-5 w-5 text-indigo-600" aria-hidden />
        Document Intelligence
      </h1>
      <p className="mt-1 text-sm text-zinc-500">
        {signingUp ? "Create an account" : "Sign in"} to ask questions about your PDFs.
      </p>

      <form
        onSubmit={(e) => void submit(e)}
        className="mt-6 space-y-4 rounded-xl border border-zinc-200 bg-white p-5"
      >
        <label className="block text-sm font-medium text-zinc-700">
          Email
          <input name="email" type="email" autoComplete="email" required className={INPUT} />
        </label>
        <label className="block text-sm font-medium text-zinc-700">
          Password
          <input
            name="password"
            type="password"
            autoComplete={signingUp ? "new-password" : "current-password"}
            minLength={signingUp ? 6 : undefined}
            required
            className={INPUT}
          />
        </label>

        {error && (
          <p role="alert" className="rounded-md bg-red-50 px-2.5 py-1.5 text-xs text-red-700">
            {error}
          </p>
        )}
        {note && (
          <p role="status" className="text-xs text-zinc-600">
            {note}
          </p>
        )}

        <button
          type="submit"
          disabled={busy}
          className="flex h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:cursor-wait disabled:opacity-60"
        >
          {busy && <Spinner />}
          {signingUp ? "Create account" : "Sign in"}
        </button>
      </form>

      <button
        type="button"
        onClick={() => {
          setMode(signingUp ? "sign-in" : "sign-up");
          setError(null);
          setNote(null);
        }}
        className="mt-4 text-sm font-medium text-indigo-600 hover:underline"
      >
        {signingUp ? "Already have an account? Sign in" : "New here? Create an account"}
      </button>
    </main>
  );
}
