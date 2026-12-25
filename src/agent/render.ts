/** Code-rendered replies for the moments that must be exact: the order preview and the placed-order message. */
import type { Lang } from "./language";
import type { Limits } from "./limits";
import type { DishFact } from "./types";

export type PreviewView = {
  lang: Lang;
  restaurant: string;
  items: { name: string; quantity: number; line_total: number }[];
  total: number;
  eta: { prep: number; travel: number; total: number };
  address: string | null;
  city: string;
  defaultBudget: number | null;
  limits: Limits;
  highValue: boolean;
  alternatives: { name: string; restaurant: string; price: number; rating: number }[];
  /** why the summary is being shown again ("expired", "cart_changed", "edited") */
  note?: "expired" | "cart_changed" | "edited" | "usual" | "best_match";
  /** the user named a restaurant and this order is from another one: say so explicitly */
  namedInstead?: string;
  budgetWarning?: { budget: number; total: number };
  unknownAllergenWarning?: string;
  dropped?: string[];
};

const inr = (n: number) => `Rs ${n.toLocaleString("en-IN")}`;

export function renderPreview(v: PreviewView): string {
  const hi = v.lang !== "en";
  const lines: string[] = [];
  if (v.note === "expired") lines.push(hi ? "Pichla confirmation expire ho gaya tha, isliye summary naya bana diya." : "That confirmation expired, so I refreshed the summary.");
  if (v.note === "cart_changed") lines.push(hi ? "Cart badal gaya, isliye summary dobara bana diya." : "Your cart changed, so here is the updated summary.");
  if (v.note === "usual") lines.push(hi ? "Aapka usual order (pichle orders ke hisaab se):" : "Your usual (from your past orders):");
  if (v.note === "best_match") lines.push(hi ? "Aapne koi dish nahi batayi, isliye maine aapki profile ke hisaab se sabse achhi rating wala safe option chuna:" : "You did not name a dish, so I picked the top-rated option that is safe for your profile:");
  if (v.namedInstead) lines.push(hi ? `Dhyan dein: aapne ${v.namedInstead} bola tha, lekin ye order ${v.restaurant} se hai.` : `Note: you asked for ${v.namedInstead}, but this order is from ${v.restaurant}.`);
  lines.push(hi ? `${v.restaurant} se aapka order:` : `Here is your order from ${v.restaurant}:`);
  for (const i of v.items) lines.push(`- ${i.quantity} x ${i.name} - ${inr(i.line_total)}`);
  lines.push(hi ? `Total: ${inr(v.total)} | ETA ~${v.eta.total} min (prep ${v.eta.prep} + travel ${v.eta.travel})` : `Total: ${inr(v.total)} | ETA ~${v.eta.total} min (prep ${v.eta.prep} + travel ${v.eta.travel})`);
  lines.push(
    v.address
      ? (hi ? `Delivery: ${v.address}` : `Delivering to: ${v.address}`)
      : (hi ? `Delivery: aapke saved ${v.city} location par (profile mein address nahi hai)` : `Delivering to your saved ${v.city} location (no street address in your profile)`),
  );
  const assumptions: string[] = [];
  if (v.limits.maxTotal !== undefined) assumptions.push(hi ? `aapki Rs ${v.limits.maxTotal} ki limit ke andar` : `within your ${inr(v.limits.maxTotal)} limit`);
  else if (v.defaultBudget !== null) assumptions.push(hi ? `maine aapka Rs ${v.defaultBudget} budget maana` : `assuming your ${inr(v.defaultBudget)} budget`);
  if (v.limits.maxEtaMinutes !== undefined) assumptions.push(hi ? `${v.limits.maxEtaMinutes} min ke andar` : `within ${v.limits.maxEtaMinutes} minutes`);
  if (assumptions.length) lines.push((hi ? "Maana: " : "Assumptions: ") + assumptions.join(", "));
  if (v.budgetWarning) lines.push(hi ? `Dhyan dein: ye aapke Rs ${v.budgetWarning.budget} budget se zyada hai.` : `Heads-up: this is above your ${inr(v.budgetWarning.budget)} budget.`);
  if (v.unknownAllergenWarning) lines.push(v.unknownAllergenWarning);
  if (v.dropped?.length) lines.push(hi ? `Hata diya: ${v.dropped.join(", ")}` : `Left out: ${v.dropped.join(", ")}`);
  if (v.alternatives.length) {
    lines.push((hi ? "Aur options: " : "Other options: ") + v.alternatives.map((a) => `${a.name} (${a.restaurant}, ${inr(a.price)}, ${a.rating}/5)`).join("; "));
  }
  if (v.highValue) {
    lines.push(
      hi
        ? `WARNING: ye order ${inr(v.total)} ka hai, Rs 2,000 se upar. Place karne ke liye mujhe is total par saaf "haan" chahiye.`
        : `WARNING: this order is ${inr(v.total)}, above Rs 2,000. I need an explicit "yes" to this total before I place it.`,
    );
    lines.push(hi ? `Is ${inr(v.total)} ke order ko confirm karte hain, haan ya badlav?` : `Do you confirm this ${inr(v.total)} order, yes or change something?`);
  } else {
    lines.push(hi ? "Order place kar dun, haan ya kuch badalna hai?" : "Shall I place this order, yes or would you like to change something?");
  }
  return lines.join("\n");
}

export function renderPlaced(o: { lang: Lang; orderId: string; restaurant: string; total: number; etaMinutes: number; cancelWindowSec: number; replay?: boolean }): string {
  const hi = o.lang !== "en";
  return hi
    ? `Order place ho gaya! #${o.orderId} - ${o.restaurant}, ${inr(o.total)}, ETA ~${o.etaMinutes} min. Status yahin chat mein aata rahega. Pehle ${o.cancelWindowSec} second mein "cancel" bol kar cancel kar sakte hain.`
    : `Order placed! #${o.orderId} from ${o.restaurant}, ${inr(o.total)}, ETA ~${o.etaMinutes} min. I will post status updates here. Say "cancel" within the first ${o.cancelWindowSec} seconds if you change your mind.`;
}

export function renderCannotFix(o: { lang: Lang; reasons: string[]; alternatives: DishFact[]; names: Record<string, string> }): string {
  const hi = o.lang !== "en";
  const alt = o.alternatives.slice(0, 2).map((d) => `${d.name} (${o.names[d.restaurant_id] ?? d.restaurant_id}, ${inr(d.price)})`);
  return [
    hi ? "Maaf kijiye, main aisa cart nahi bana paya jo aapki sab shartein poori kare:" : "Sorry, I could not build a cart that meets all your requirements:",
    ...o.reasons.map((r) => `- ${r}`),
    alt.length ? (hi ? `Ye options dekh sakte hain: ${alt.join("; ")}. Inme se koi chalega, ya limit badal dein?` : `You could try: ${alt.join("; ")}. Would one of these work, or should we relax a limit?`)
      : (hi ? "Koi aur dish ya limit batayein, main phir se dhundta hoon." : "Tell me a different dish or relax a limit and I will search again."),
  ].join("\n");
}

type Option = { name: string; restaurant: string; price: number; rating: number };
const optionList = (os: Option[]) => os.map((a) => `${a.name} (${a.restaurant}, ${inr(a.price)}, ${a.rating}/5)`).join("; ");

/** The restaurant the user named is closed: say so, offer open ones, ask nothing (nothing is added to any cart). */
export function renderClosedRestaurant(o: { lang: Lang; restaurant: string; alternatives: { restaurant: string; rating: number; cuisine?: string }[] }): string {
  const hi = o.lang !== "en";
  const alts = o.alternatives.map((a) => `${a.restaurant}${a.cuisine ? ` (${a.cuisine}` : " ("}${a.cuisine ? ", " : ""}${a.rating}/5)`).join("; ");
  const head = hi ? `${o.restaurant} abhi band hai, isliye wahan se order nahi ho sakta.` : `${o.restaurant} is closed right now, so I can't order from it.`;
  const tail = o.alternatives.length
    ? (hi ? ` Khule hue options: ${alts}. Inme se koi batayein, ya kuch aur bataiye.` : ` Open alternatives: ${alts}. Tell me which one you would like, or name something else.`)
    : (hi ? " Abhi aas-paas koi aur khula option nahi mila." : " I found no other open restaurant of that kind right now.");
  return head + tail;
}

/** The item provably does not exist in this city (server probe without any filter): plain statement plus options that fit the profile. */
export function renderNotAvailable(o: { lang: Lang; item: string; city: string; alternatives: Option[]; /** a non-English word we could not map to a dish or category: say we could not match it, not that no menu has it */ unmatchedWord?: boolean }): string {
  const hi = o.lang !== "en";
  if (o.unmatchedWord) {
    return hi ? `"${o.item}" ko main kisi dish ya category se match nahi kar paya.${o.alternatives.length ? ` Aapki profile ke hisaab se sabse paas ke options: ${optionList(o.alternatives)}. Inme se koi chunein, ya kuch aur bataiye.` : ""}`
      : `I could not match "${o.item}" to a dish or category.${o.alternatives.length ? ` Closest options that fit your profile: ${optionList(o.alternatives)}. Pick one, or tell me what else you would like.` : ""}`;
  }
  const head = hi ? `"${o.item}" ${o.city} mein kisi restaurant ke menu mein nahi hai.` : `I could not find "${o.item}" on any menu in ${o.city}.`;
  const tail = o.alternatives.length
    ? (hi ? ` Aapki profile ke hisaab se ye options hain: ${optionList(o.alternatives)}. Inme se koi chunein, ya kuch aur bataiye.` : ` Here are well-rated options that fit your profile: ${optionList(o.alternatives)}. Pick one, or tell me what else you would like.`)
    : "";
  return head + tail;
}
