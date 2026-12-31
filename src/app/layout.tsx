import { CLINIC_NAME } from "@/lib/clinic";
import type { Metadata } from "next";
import { Geist } from "next/font/google";
import "./globals.css";
import { cn } from "@/lib/utils";
import { MotionRoot } from "@/components/ui/Motion";
import { Toaster } from "@/components/ui/sonner";

const geist = Geist({subsets:['latin'],variable:'--font-sans'});

export const metadata: Metadata = {
  title: `${CLINIC_NAME} — Agendamento`,
  description: "Agendamento de consultas para clínicas de saúde",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR" className={cn("h-full", "antialiased", "font-sans", geist.variable)}>
      <body className="min-h-full bg-gray-50 text-gray-900">
        <MotionRoot>{children}</MotionRoot>
        <Toaster position="bottom-right" richColors />
      </body>
    </html>
  );
}
