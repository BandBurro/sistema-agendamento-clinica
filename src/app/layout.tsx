import type { Metadata } from "next";
import { Geist } from "next/font/google";
import "./globals.css";
import { cn } from "@/lib/utils";
import { Toaster } from "@/components/ui/sonner";

const geist = Geist({subsets:['latin'],variable:'--font-sans'});

export const metadata: Metadata = {
  title: "Clínica Dental — Sistema de Agendamento",
  description: "Sistema de agendamento para clínica odontológica",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR" className={cn("h-full", "antialiased", "font-sans", geist.variable)}>
      <body className="min-h-full bg-gray-50 text-gray-900">
        {children}
        <Toaster position="bottom-right" richColors />
      </body>
    </html>
  );
}
