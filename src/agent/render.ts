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
  note?: "expired" | "cart_changed" | "edited" | "usual";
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
