// Supabase Edge Function: "opskrifter"
// Henter opskrifter fra Spoonacular, så API-nøglen aldrig kommer ud i appen.
// Kræver en secret ved navn SPOONACULAR_KEY (Edge Functions → Secrets).
// Valgfrit: secret DEEPL_KEY giver danske titler, ingredienser og fremgangsmåde.
// Funktionen svarer kun til brugere, der er logget ind i din Madlog.

const ALLOWED_ORIGINS = ["https://jona1411.github.io", "http://localhost:8765"];
const EXCLUDE = "mushroom,mushrooms,champignon,shiitake,portobello";

function cors(req: Request) {
  const o = req.headers.get("Origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(o) ? o : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json" } });

// ---------- danske mål og °C ----------
const dk = (n: number) => String(n).replace(".", ",");
function amountUnit(amount: number, unit: string): string {
  const u = unit.toLowerCase().replace(/\.$/, "");
  if (["ml", "milliliter", "milliliters"].includes(u)) {
    if (amount >= 100) return `${dk(Math.round(amount / 50) / 2)} dl`;
    return `${Math.round(amount)} ml`;
  }
  if (["l", "liter", "liters"].includes(u)) return `${dk(Math.round(amount * 10) / 10)} l`;
  if (["g", "gram", "grams"].includes(u)) return `${amount >= 20 ? Math.round(amount / 5) * 5 : Math.round(amount)} g`;
  if (["kg", "kilogram", "kilograms"].includes(u)) return `${dk(Math.round(amount * 10) / 10)} kg`;
  if (["tsp", "tsps", "teaspoon", "teaspoons", "t"].includes(u)) return `${dk(Math.round(amount * 4) / 4)} tsk`;
  if (["tbsp", "tbsps", "tablespoon", "tablespoons", "tbs", "tb"].includes(u)) return `${dk(Math.round(amount * 2) / 2)} spsk`;
  if (["pinch", "pinches"].includes(u)) return `${dk(Math.round(amount))} knivspids`;
  const a = amount >= 10 ? Math.round(amount) : Math.round(amount * 10) / 10;
  return `${dk(a)}${unit ? " " + unit : ""}`;
}
function ingredientLine(i: any): string {
  const m = i?.measures?.metric;
  const name = String(i.nameClean || i.name || "").trim();
  if (m && typeof m.amount === "number" && name) return `${amountUnit(m.amount, String(m.unitShort || m.unitLong || ""))} ${name}`.trim();
  return String(i.original ?? name).trim();
}
function metricText(t: string): string {
  return t
    .replace(/(\d{3})\s*(?:°|º|degrees?)?\s*F(?:ahrenheit)?\b/gi, (_, f) => `${Math.round(((Number(f) - 32) * 5) / 9 / 10) * 10} °C`)
    .replace(/(\d+(?:\.\d+)?)(?:\s|-)?(?:inch(?:es)?|")(?=\W|$)/gi, (_, n) => `${dk(Math.round(Number(n) * 2.54 * 2) / 2)} cm`)
    .replace(/(\d+(?:\.\d+)?)\s*(?:lbs?|pounds?)\b/gi, (_, n) => `${Math.round((Number(n) * 453.6) / 50) * 50} g`)
    .replace(/(\d+(?:\.\d+)?)\s*(?:oz|ounces?)\b/gi, (_, n) => `${Math.round((Number(n) * 28.35) / 5) * 5} g`);
}

// ---------- oversættelse med DeepL (valgfri: secret DEEPL_KEY) ----------
const DEEPL = Deno.env.get("DEEPL_KEY") ?? "";
const fixUnits = (t: string) => t.replace(/\btsp\b\.?/gi, "tsk").replace(/\btbsp\b\.?/gi, "spsk");
async function translate(texts: string[]): Promise<string[] | null> {
  if (!DEEPL || !texts.length) return null;
  const host = DEEPL.trim().endsWith(":fx") ? "https://api-free.deepl.com" : "https://api.deepl.com";
  const out: string[] = [];
  for (let i = 0; i < texts.length; i += 50) {
    const r = await fetch(`${host}/v2/translate`, {
      method: "POST",
      headers: { Authorization: `DeepL-Auth-Key ${DEEPL.trim()}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        text: texts.slice(i, i + 50),
        source_lang: "EN",
        target_lang: "DA",
        context: "Madopskrift. Brug almindelige danske køkkenord og mål som g, dl, spsk og tsk.",
      }),
    });
    if (!r.ok) return null;
    const j = await r.json();
    out.push(...j.translations.map((t: any) => fixUnits(String(t.text))));
  }
  return out;
}

const nutrient = (r: any, name: string) =>
  Math.round(r?.nutrition?.nutrients?.find((n: any) => n.name === name)?.amount ?? 0);

function slim(r: any) {
  return {
    id: r.id,
    title: String(r.title ?? "").slice(0, 120),
    image: typeof r.image === "string" && r.image.startsWith("https://") ? r.image : "",
    servings: r.servings ?? 1,
    minutes: r.readyInMinutes ?? 0,
    kcal: nutrient(r, "Calories"),
    protein: nutrient(r, "Protein"),
    ingredients: (r.extendedIngredients ?? r.nutrition?.ingredients ?? []).map(ingredientLine).filter(Boolean).slice(0, 25),
    steps: (r.analyzedInstructions?.[0]?.steps ?? []).map((s: any) => metricText(String(s.step))).slice(0, 20),
    url: typeof r.sourceUrl === "string" && r.sourceUrl.startsWith("http") ? r.sourceUrl : "",
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "method" }, 405);

  // 1) Kun brugere, der er logget ind
  const auth = req.headers.get("Authorization") ?? "";
  const apikey = req.headers.get("apikey") ?? "";
  if (!auth.startsWith("Bearer ")) return json(req, { error: "login" }, 401);
  const who = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {
    headers: { Authorization: auth, apikey },
  });
  if (!who.ok) return json(req, { error: "login" }, 401);

  let body: any = {};
  try { body = await req.json(); } catch { /* tom */ }

  // 2a) Oversæt én opskrifts ingredienser og fremgangsmåde
  if (body.action === "translate") {
    const ing = (Array.isArray(body.ingredients) ? body.ingredients : []).slice(0, 25).map((x: unknown) => String(x).slice(0, 300));
    const st = (Array.isArray(body.steps) ? body.steps : []).slice(0, 20).map((x: unknown) => String(x).slice(0, 1200));
    const t = await translate([...ing, ...st]);
    if (!t) return json(req, { da: false, ingredients: ing, steps: st, reason: DEEPL ? "deepl" : "nokey" });
    return json(req, { da: true, ingredients: t.slice(0, ing.length), steps: t.slice(ing.length) });
  }

  // 2b) Søg hos Spoonacular med den hemmelige nøgle
  const key = Deno.env.get("SPOONACULAR_KEY");
  if (!key) return json(req, { error: "nokey" }, 500);
  const q = String(body.q ?? "").slice(0, 100);
  const max = Math.max(100, Math.min(2000, Number(body.maxCalories) || 0)) || 0;
  const min = Math.max(0, Math.min(max || 2000, Number(body.minCalories) || 0));
  const offset = Math.max(0, Math.min(900, Number(body.offset) || 0));
  const number = Math.max(1, Math.min(10, Number(body.number) || 8));
  const clean = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^a-z ,-]/g, "").slice(0, 200);
  const exclude = [EXCLUDE, clean(body.exclude)].filter(Boolean).join(",");
  const sort = ["random", "popularity", "meta-score", "healthiness"].includes(body.sort) ? body.sort : (q ? "meta-score" : "popularity");
  const type = ["main course", "breakfast", "salad", "soup", "snack"].includes(body.type) ? body.type : "";
  const diet = ["vegetarian", "pescetarian", "vegan"].includes(body.diet) ? body.diet : "";

  const url = new URL("https://api.spoonacular.com/recipes/complexSearch");
  url.search = new URLSearchParams({
    query: q,
    excludeIngredients: exclude,
    addRecipeInformation: "true",
    addRecipeInstructions: "true",
    addRecipeNutrition: "true",
    fillIngredients: "true",
    number: String(number),
    offset: String(offset),
    sort,
    ...(type ? { type } : {}),
    ...(diet ? { diet } : {}),
    ...(max ? { maxCalories: String(max) } : {}),
    ...(min ? { minCalories: String(min) } : {}),
  }).toString();

  const r = await fetch(url, { headers: { "x-api-key": key } });
  if (r.status === 402) return json(req, { error: "quota" }, 429);
  if (!r.ok) return json(req, { error: "upstream", status: r.status }, 502);
  const data = await r.json();
  const results = (data.results ?? []).map(slim);
  const titles = await translate(results.map((x: any) => x.title));
  if (titles) results.forEach((x: any, i: number) => { x.titleEn = x.title; x.title = titles[i]; });
  return json(req, {
    total: data.totalResults ?? 0,
    offset,
    results,
    translated: !!titles,
    quotaLeft: r.headers.get("X-API-Quota-Left"),
  });
});
