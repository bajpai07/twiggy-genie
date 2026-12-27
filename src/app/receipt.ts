/**
 * Reads the order summary and the placed-order message that the CODE builds (src/agent/render.ts) into fields the UI can
 * lay out as a receipt. It only re-reads what the code already wrote: nothing is computed or decided here. If a message
 * does not have the expected shape the parser returns null and the UI shows the message as plain text, unchanged.
 */
export type ReceiptItem = { qty: number; name: string; line: number };
export type Receipt = {
  notes: string[]; // lines before the title ("That confirmation expired, so I refreshed the summary.")
  title: string; // "Here is your order from X"
  items: ReceiptItem[];
  total: number;
  eta: { total: number; prep: number; travel: number };
  delivery: string | null;
  extras: string[]; // assumptions, heads-up, unknown allergen warning, left out, other options
  warning: string | null; // the Rs 2,000 high-value warning, if present
  question: string; // the closing question
};
export type Placed = { orderId: string; restaurant: string; total: number; eta: number; rest: string };

const num = (s: string) => Number(s.replace(/,/g, ""));
const TITLE = [/^(Here is your order from .+?):?$/, /^(.+ se aapka order):?$/];
const ITEM = /^- (\d+) x (.+) - Rs ([\d,]+)$/;
const TOTAL = /^Total: Rs ([\d,]+) \| ETA ~(\d+) min \(prep (\d+) \+ travel (\d+)\)$/;
const DELIVERY = /^(Delivering to|Delivery)\b/;
const WARNING = /^WARNING: /;
const QUESTION = /^(Shall I place this order|Order place kar dun|Do you confirm this|Is Rs [\d,]+ ke order ko confirm)/;

export function parsePreview(text: string): Receipt | null {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const r: Receipt = { notes: [], title: "", items: [], total: 0, eta: { total: 0, prep: 0, travel: 0 }, delivery: null, extras: [], warning: null, question: "" };
  let sawTotal = false;
  for (const line of lines) {
    const t = TITLE.map((re) => re.exec(line)?.[1]).find(Boolean);
    if (!r.title) {
      if (t) r.title = t;
      else r.notes.push(line);
      continue;
    }
    const item = ITEM.exec(line);
    const tot = TOTAL.exec(line);
    if (item) r.items.push({ qty: Number(item[1]), name: item[2]!, line: num(item[3]!) });
    else if (tot) {
      sawTotal = true;
      r.total = num(tot[1]!);
      r.eta = { total: Number(tot[2]), prep: Number(tot[3]), travel: Number(tot[4]) };
    } else if (DELIVERY.test(line) && r.delivery === null) r.delivery = line;
    else if (WARNING.test(line)) r.warning = line.replace(WARNING, "");
    else if (QUESTION.test(line)) r.question = line;
    else r.extras.push(line);
  }
  if (!r.title || !r.items.length || !sawTotal) return null;
  return r;
}

const PLACED = [
  /^Order placed! #(\S+) from (.+), Rs ([\d,]+), ETA ~(\d+) min\.\s*([\s\S]*)$/,
  /^Order place ho gaya! #(\S+) - (.+), Rs ([\d,]+), ETA ~(\d+) min\.\s*([\s\S]*)$/,
];

export function parsePlaced(text: string): Placed | null {
  for (const re of PLACED) {
    const m = re.exec(text.trim());
    if (m) return { orderId: m[1]!, restaurant: m[2]!, total: num(m[3]!), eta: Number(m[4]), rest: m[5] ?? "" };
  }
  return null;
}

/** Does a dish fit the profile? A display hint only (the server decides): the 7 allergen ids are canonical on both sides. */
export type Fit = { fits: boolean | null; why: string[] };
export function dishFit(dish: { veg_type: string; jain_friendly?: boolean; allergens: string[] }, profile: { diet: string; allergens: string[]; unknown_allergens?: string[] } | null): Fit {
  if (!profile) return { fits: null, why: [] };
  const why: string[] = [];
  for (const a of dish.allergens) if (profile.allergens.includes(a)) why.push(a.replace("_", " "));
  if (profile.diet === "veg" && dish.veg_type !== "veg") why.push(dish.veg_type === "egg" ? "contains egg" : "non-veg");
  if (profile.diet === "eggetarian" && dish.veg_type === "nonveg") why.push("non-veg");
  if (profile.diet === "jain" && (dish.veg_type !== "veg" || dish.jain_friendly === false)) why.push("not Jain");
  if (why.length) return { fits: false, why };
  // free-text allergen words we could not map are not checkable here: say nothing rather than claim a fit
  if (profile.unknown_allergens?.length) return { fits: null, why: [] };
  return { fits: true, why: [] };
}
