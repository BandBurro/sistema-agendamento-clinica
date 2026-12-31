"use client";

import { useState } from "react";
import Link from "next/link";
import { AuthCard, authButtonClass, authInputClass } from "@/components/ui/AuthCard";
import { errorMessage } from "@/lib/api-error";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (res.ok) setSent(true);
      else setError(await errorMessage(res, "Não foi possível enviar o email."));
    } catch {
      setError("Erro de conexão.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthCard title="Recuperar acesso">
      {sent ? (
        <p role="status" className="text-sm text-gray-600">
          Se houver uma conta com este email, enviamos um link para você entrar. Confira também o
          spam.
        </p>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <label className="block text-sm font-medium text-gray-700 space-y-1.5">
            <span>Email</span>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoComplete="email"
              className={authInputClass}
            />
          </label>
          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}
          <button type="submit" disabled={loading} className={authButtonClass}>
            {loading ? "Enviando..." : "Enviar link"}
          </button>
        </form>
      )}
      <Link href="/login" className="block text-center text-sm text-indigo-600">
        Voltar ao login
      </Link>
    </AuthCard>
  );
}
