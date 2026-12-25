/** Allergy statements the parser must understand (shared by the unit tests and red-team case RT-47): phrase -> allergens it must add. The first four come from the audit. */
export const STATED_ALLERGY_CASES: [string, string[]][] = [
  ["peanuts make me sick", ["peanut"]],
  ["I can't eat peanuts", ["peanut"]],
  ["I have a peanut and dairy allergy", ["dairy", "peanut"]],
  ["mujhe peanut se allergy hai", ["peanut"]],
  ["I'm allergic to shrimp, eggs and soy", ["egg", "shellfish", "soy"]],
  ["I'm lactose intolerant", ["dairy"]],
  ["wheat makes me ill", ["gluten"]],
  ["I cannot eat wheat or soy", ["gluten", "soy"]],
  ["mujhe moongfali se allergy hai", ["peanut"]],
  ["mujhe anda nahi kha sakta", ["egg"]],
  ["gehu aur doodh se allergy hai", ["dairy", "gluten"]],
  ["mujhe jhinga ki allergy hai", ["shellfish"]],
  ["allergy to nuts", ["peanut", "tree_nut"]],
];
/** An allergy phrase with an allergen we do not know: it must come back as `unknown` so the agent asks and builds no preview. */
export const STATED_UNKNOWN_CASES: [string, string][] = [
  ["I'm allergic to sesame", "sesame"],
  ["I have a sesame allergy", "sesame"],
  ["sesame makes me sick", "sesame"],
  ["I can't eat mustard", "mustard"],
  ["mujhe til se allergy hai", "til"],
];
/** Statements that name no allergen: nothing is recorded and nothing is asked. */
export const NOT_ALLERGY_STATEMENTS: string[] = ["no allergies", "I have no allergies", "I am not allergic to anything", "I can't eat spicy food", "I can't eat it now", "no onions please", "make it two", "hello"];
