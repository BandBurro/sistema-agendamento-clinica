"use client";

import { useEffect, useState } from "react";
import type { PrivacyChannel } from "@/generated/prisma/client";
import { fetchAddressByCep } from "@/services/viacep";

/** Formata CEP: XXXXX-XXX */
function formatCEP(value: string): string {
  const digits = value.replace(/\D/g, "").slice(0, 8);
  if (digits.length > 5) {
    return digits.slice(0, 5) + "-" + digits.slice(5);
  }
  return digits;
}

/** Formata Telefone: (XX) XXXXX-XXXX */
function formatPhone(value: string): string {
  const digits = value.replace(/\D/g, "").slice(0, 11);
  if (digits.length === 0) return "";
  if (digits.length <= 2) return `(${digits}`;
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

/** A stored number, which may have a "+", a mask or no country code, as typed in the form. */
export function formatStoredPhone(stored: string): string {
  const digits = stored.replace(/\D/g, "");
  if (digits.length <= 11) return formatPhone(digits);
  return digits.startsWith("55") ? formatPhone(digits.slice(2)) : `+${digits}`;
}

interface Props {
  /** Edits this patient instead of registering a new one. */
  patientId?: string;
  onClose: () => void;
  onCreated: () => void;
}

const ACCEPTED_VIA: Record<PrivacyChannel, string> = {
  ONLINE: "pelo próprio paciente, no cadastro online",
  STAFF: "registrado pela equipe",
  WHATSAPP: "pelo WhatsApp",
};

type CepLookupStatus = "idle" | "loading" | "not-found";

export function NewPatientModal({ patientId, onClose, onCreated }: Props) {
  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
    phone: "",
    dateOfBirth: "",
    cep: "",
    logradouro: "",
    numero: "",
    complemento: "",
    bairro: "",
    cidade: "",
    uf: "",
  });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [cepStatus, setCepStatus] = useState<CepLookupStatus>("idle");

  const [loaded, setLoaded] = useState(!patientId);
  const [hasLogin, setHasLogin] = useState(false);
  const [privacy, setPrivacy] = useState<{ date: string; via: PrivacyChannel } | null>(null);
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    if (!patientId) return;
    let current = true;
    fetch(`/api/patients/${patientId}`)
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((saved) => {
        if (!current) return;
        setForm((f) => ({
          ...(Object.fromEntries(
            Object.keys(f).map((key) => [key, saved[key] ?? ""])
          ) as typeof f),
          phone: formatStoredPhone(saved.phone),
          cep: formatCEP(saved.cep ?? ""),
        }));
        setHasLogin(saved.hasLogin);
        setPrivacy(saved.privacy);
        setLoaded(true);
      })
      .catch(() => current && setError("Não foi possível carregar o paciente."));
    return () => {
      current = false;
    };
  }, [patientId]);

  async function handleCepBlur() {
    const digits = form.cep.replace(/\D/g, "");
    if (digits.length !== 8) {
      setCepStatus("idle");
      return;
    }
    setCepStatus("loading");
    const address = await fetchAddressByCep(digits);
    if (!address) {
      setCepStatus("not-found");
      return;
    }
    setForm((prev) => ({
      ...prev,
      logradouro: address.logradouro || prev.logradouro,
      complemento: address.complemento || prev.complemento,
      bairro: address.bairro || prev.bairro,
      cidade: address.localidade || prev.cidade,
      uf: address.uf || prev.uf,
    }));
    setCepStatus("idle");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const res = await fetch(patientId ? `/api/patients/${patientId}` : "/api/patients", {
        method: patientId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, ...(accepted && { privacyAccepted: true }) }),
      });

      if (!res.ok) {
        const data = await res.json();
        setError(data.error || "Erro ao salvar paciente.");
        return;
      }

      onCreated();
      onClose();
    } catch {
      setError("Erro de conexão.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="animate-in fade-in-0 duration-200 fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="rise bg-white rounded-lg shadow-xl w-full max-w-md max-h-full overflow-y-auto">
        <div className="flex items-start justify-between p-6 border-b border-gray-200">
          <h3 className="font-semibold text-gray-900 text-lg">
            {patientId ? "Dados do paciente" : "Novo Paciente"}
          </h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">×</button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="grid grid-cols-1 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">Nome completo</label>
              <input
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                required
                placeholder="João da Silva"
                className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">
                Email <span className="text-gray-400 font-normal">(opcional)</span>
              </label>
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                placeholder="paciente@email.com"
                disabled={hasLogin}
                className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {!patientId && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">
                Senha inicial{" "}
                <span className="text-gray-400 font-normal">(opcional, para usar o portal)</span>
              </label>
              <input
                type="password"
                value={form.password}
                onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                minLength={8}
                placeholder="8+ caracteres, com maiúscula e número"
                className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            )}

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">Telefone (WhatsApp)</label>
              <input
                type="tel"
                value={form.phone}
                onChange={(e) =>
                  setForm((f) => ({ ...f, phone: formatPhone(e.target.value) }))
                }
                required
                placeholder="(11) 99999-0000"
                className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">Data de nascimento</label>
              <input
                type="date"
                value={form.dateOfBirth}
                onChange={(e) => setForm((f) => ({ ...f, dateOfBirth: e.target.value }))}
                required
                className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <fieldset className="space-y-3 pt-2 border-t border-gray-100">
              <legend className="text-sm font-medium text-gray-700 pt-2">
                Endereço <span className="text-gray-400 font-normal">(opcional)</span>
              </legend>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">CEP</label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={form.cep}
                  onChange={(e) => {
                    setForm((f) => ({ ...f, cep: formatCEP(e.target.value) }));
                    if (cepStatus !== "idle") setCepStatus("idle");
                  }}
                  onBlur={handleCepBlur}
                  placeholder="01310-100"
                  maxLength={9}
                  className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                {cepStatus === "loading" && (
                  <p className="mt-1 text-xs text-gray-400">Buscando endereço…</p>
                )}
                {cepStatus === "not-found" && (
                  <p className="mt-1 text-xs text-amber-600">
                    CEP não encontrado — preencha os campos manualmente.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Logradouro</label>
                  <input
                    type="text"
                    value={form.logradouro}
                    onChange={(e) => setForm((f) => ({ ...f, logradouro: e.target.value }))}
                    className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Número</label>
                  <input
                    type="text"
                    value={form.numero}
                    onChange={(e) => setForm((f) => ({ ...f, numero: e.target.value }))}
                    className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Complemento</label>
                <input
                  type="text"
                  value={form.complemento}
                  onChange={(e) => setForm((f) => ({ ...f, complemento: e.target.value }))}
                  className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Bairro</label>
                <input
                  type="text"
                  value={form.bairro}
                  onChange={(e) => setForm((f) => ({ ...f, bairro: e.target.value }))}
                  className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Cidade</label>
                  <input
                    type="text"
                    value={form.cidade}
                    onChange={(e) => setForm((f) => ({ ...f, cidade: e.target.value }))}
                    className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">UF</label>
                  <input
                    type="text"
                    value={form.uf}
                    onChange={(e) => setForm((f) => ({ ...f, uf: e.target.value.toUpperCase() }))}
                    maxLength={2}
                    placeholder="SP"
                    className="w-full px-3 py-2 border border-control rounded-lg text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>
            </fieldset>

            {privacy ? (
              <p className="text-sm text-gray-500 pt-3 border-t border-gray-100">
                Aviso de privacidade aceito em {privacy.date.split("-").reverse().join("/")},{" "}
                {ACCEPTED_VIA[privacy.via]}.
              </p>
            ) : (
              loaded && (
                <div className="pt-3 border-t border-gray-100">
                  <label className="flex items-start gap-2.5 text-sm text-gray-700">
                    <input
                      type="checkbox"
                      checked={accepted}
                      onChange={(e) => setAccepted(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-indigo-600"
                    />
                    <span>
                      O paciente ou responsável leu e aceitou o{" "}
                      <a
                        href="/privacy"
                        target="_blank"
                        className="text-indigo-600 hover:text-indigo-700 font-medium underline"
                      >
                        aviso de privacidade
                      </a>
                    </span>
                  </label>
                  <p className="mt-1 ml-6.5 text-xs text-gray-500">
                    Marque só depois de mostrar o aviso à pessoa. Sem isso, o cadastro fica como
                    aceite pendente.
                  </p>
                </div>
              )
            )}
          </div>

          {error && (
            <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>
          )}

          <div className="flex gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 px-4 py-2.5 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={loading || !loaded}
              className="flex-1 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 disabled:bg-indigo-300 text-white font-medium py-2.5 rounded-md text-sm transition-colors"
            >
              {loading ? "Salvando..." : patientId ? "Salvar" : "Cadastrar Paciente"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
