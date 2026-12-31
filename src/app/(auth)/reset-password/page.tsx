"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AuthCard, authButtonClass, authInputClass } from "@/components/ui/AuthCard";
import { errorMessage } from "@/lib/api-error";

function ResetPasswordForm() {
  const token = useSearchParams().get("token");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) {
      setError("As senhas não conferem");
      return;
    }
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      if (res.ok) setDone(true);
      else setError(await errorMessage(res, "Não foi possível mudar a senha."));
    } catch {
      setError("Erro de conexão.");
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <>
        <p role="status" className="text-sm text-gray-600">
          Senha alterada.
        </p>
        <Link href="/login" className={`${authButtonClass} block text-center`}>
          Entrar
        </Link>
      </>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {(
        [
          ["Nova senha", password, setPassword],
          ["Confirme a senha", confirm, setConfirm],
        ] as const
      ).map(([label, value, set]) => (
        <label key={label} className="block text-sm font-medium text-gray-700 space-y-1.5">
          <span>{label}</span>
          <input
            type="password"
            value={value}
            onChange={(e) => set(e.target.value)}
            required
            autoComplete="new-password"
            className={authInputClass}
          />
        </label>
      ))}
      <p className="text-xs text-gray-500">Ao menos 8 caracteres, uma maiúscula e um número.</p>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <button type="submit" disabled={loading || !token} className={authButtonClass}>
        {loading ? "Salvando..." : "Salvar senha"}
      </button>
      <Link href="/forgot-password" className="block text-center text-sm text-indigo-600">
        Pedir um novo link
      </Link>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <AuthCard title="Escolha uma nova senha">
      <Suspense>
        <ResetPasswordForm />
      </Suspense>
    </AuthCard>
  );
}
