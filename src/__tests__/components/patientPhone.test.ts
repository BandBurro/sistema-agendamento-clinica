import { formatStoredPhone } from "@/components/ui/NewPatientModal";
import { toStoredPhone } from "@/lib/phone";

it.each([
  ["+5511999990002", "5511999990002"],
  ["5511999990002", "5511999990002"],
  ["(11) 99999-0002", "5511999990002"],
  ["551133334444", "551133334444"],
  ["5555998765432", "5555998765432"],
  ["+351912345678", "351912345678"],
])("opening and saving %s keeps the number", (stored, saved) => {
  expect(toStoredPhone(formatStoredPhone(stored))).toBe(saved);
});
