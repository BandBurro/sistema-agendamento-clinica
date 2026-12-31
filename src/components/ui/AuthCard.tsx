import { Brand } from "./Brand";

/** Centred card for the account pages reached from an email or the login page. */
export function AuthCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-8 bg-gray-50 px-4">
      <Brand />
      <div className="rise w-full max-w-sm bg-white rounded-2xl border border-gray-200 shadow-sm p-8 space-y-4">
        <h1 className="text-lg font-semibold text-gray-900">{title}</h1>
        {children}
      </div>
    </div>
  );
}

export const authInputClass =
  "w-full px-3.5 py-2.5 border border-control rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-gray-50";
export const authButtonClass =
  "w-full bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-300 text-white font-medium py-2.5 rounded-md text-sm transition-colors";
