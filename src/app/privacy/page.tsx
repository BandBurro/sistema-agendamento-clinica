import type { Metadata } from "next";
import { Brand } from "@/components/ui/Brand";
import { CLINIC_NAME } from "@/lib/clinic";
import { PRIVACY_VERSION } from "@/lib/privacy-notice";

export const metadata: Metadata = { title: "Aviso de privacidade" };

/**
 * Describes what this system does with patients' data. A lawyer has not
 * reviewed it: each clinic must, before going live. Any change to the text
 * needs a new PRIVACY_VERSION.
 */
const SECTIONS: [string, string[]][] = [
  [
    "Quais dados guardamos",
    [
      "Nome, telefone, data de nascimento e, se você informar, email e endereço.",
      "Seus agendamentos e as observações da equipe, que podem incluir informações de saúde.",
      "As mensagens trocadas com a clínica pelo WhatsApp quando a assistente virtual está ligada.",
    ],
  ],
  [
    "Para que usamos",
    [
      "Marcar, lembrar, remarcar e cancelar suas consultas.",
      "Preparar e registrar o seu atendimento.",
      "Avisar você pelo WhatsApp ou por email sobre as suas consultas e a sua conta.",
    ],
  ],
  [
    "Quem tem acesso",
    [
      "A equipe da clínica, cada pessoa com o seu próprio acesso. As alterações ficam registradas.",
      "Os serviços que fazem o sistema funcionar: hospedagem, banco de dados, email e WhatsApp.",
      "Se você conversar com a assistente virtual, o serviço de inteligência artificial que escreve as respostas recebe a conversa e os dados necessários para marcar a consulta.",
    ],
  ],
  [
    "Seus direitos",
    [
      "Você pode pedir à recepção uma cópia dos seus dados, a correção ou a remoção deles.",
      "Na remoção, o que identifica você é apagado. O registro de que houve uma consulta fica, sem o seu nome.",
      "A clínica pode precisar manter alguns registros quando a lei exige.",
      "Para não receber mais respostas da assistente virtual, envie PARAR pelo WhatsApp.",
    ],
  ],
];

export default function PrivacyPage() {
  return (
    <div className="min-h-screen bg-gray-50 px-4 py-10">
      <article className="rise max-w-2xl mx-auto bg-white rounded-2xl border border-gray-200 p-6 sm:p-10 space-y-6">
        <Brand />
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Aviso de privacidade</h1>
          <p className="text-sm text-gray-500 mt-1">
            Como {CLINIC_NAME} cuida dos seus dados. Versão de{" "}
            {PRIVACY_VERSION.split("-").reverse().join("/")}.
          </p>
        </div>
        {SECTIONS.map(([title, items]) => (
          <section key={title}>
            <h2 className="text-base font-semibold text-gray-900">{title}</h2>
            <ul className="mt-2 list-disc pl-5 space-y-1.5 text-sm text-gray-700">
              {items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        ))}
        <p className="text-sm text-gray-700">
          Para qualquer pedido ou dúvida sobre os seus dados, fale com a recepção da clínica.
        </p>
      </article>
    </div>
  );
}
