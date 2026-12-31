/** Suggestions for the admin. A clinic may type any other specialty. */
const COMMON = [
  "Cardiologia",
  "Clínica Geral",
  "Dermatologia",
  "Endocrinologia",
  "Fisioterapia",
  "Fonoaudiologia",
  "Ginecologia",
  "Neurologia",
  "Nutrição",
  "Odontologia",
  "Oftalmologia",
  "Optometria",
  "Ortopedia",
  "Otorrinolaringologia",
  "Pediatria",
  "Psicologia",
  "Psiquiatria",
  "Urologia",
];

const byName = (a: string, b: string) => a.localeCompare(b, "pt-BR");

/** Ignores case, accents and stray spaces, since people type specialties by hand. */
export const sameSpecialty = (a: string, b: string) =>
  a.trim().localeCompare(b.trim(), "pt-BR", { sensitivity: "base" }) === 0;

/** Each specialty once, in alphabetical order. */
export function uniqueSpecialties(names: string[]): string[] {
  const unique: string[] = [];
  for (const name of names.map((n) => n.trim()).filter(Boolean)) {
    if (!unique.some((u) => sameSpecialty(u, name))) unique.push(name);
  }
  return unique.sort(byName);
}

export const suggestedSpecialties = (inUse: string[]) => uniqueSpecialties([...inUse, ...COMMON]);
