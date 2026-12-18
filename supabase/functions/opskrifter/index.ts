// Supabase Edge Function: "opskrifter"
// Henter opskrifter fra Spoonacular, så API-nøglen aldrig kommer ud i appen.
// Kræver en secret ved navn SPOONACULAR_KEY (Edge Functions → Secrets).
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
    ingredients: (r.extendedIngredients ?? r.nutrition?.ingredients ?? [])
      .map((i: any) => String(i.original ?? `${i.amount ?? ""} ${i.unit ?? ""} ${i.name ?? ""}`).trim())
      .slice(0, 25),
    steps: (r.analyzedInstructions?.[0]?.steps ?? []).map((s: any) => String(s.step)).slice(0, 20),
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

  // 2) Søg hos Spoonacular med den hemmelige nøgle
  const key = Deno.env.get("SPOONACULAR_KEY");
  if (!key) return json(req, { error: "nokey" }, 500);
  let body: any = {};
  try { body = await req.json(); } catch { /* tom */ }
  const q = String(body.q ?? "").slice(0, 100);
  const max = Math.max(100, Math.min(2000, Number(body.maxCalories) || 0)) || 0;
  const offset = Math.max(0, Math.min(900, Number(body.offset) || 0));

  const url = new URL("https://api.spoonacular.com/recipes/complexSearch");
  url.search = new URLSearchParams({
    query: q,
    excludeIngredients: EXCLUDE,
    addRecipeInformation: "true",
    addRecipeInstructions: "true",
    addRecipeNutrition: "true",
    fillIngredients: "true",
    number: "8",
    offset: String(offset),
    sort: q ? "meta-score" : "popularity",
    ...(body.maxCalories ? { maxCalories: String(max) } : {}),
  }).toString();

  const r = await fetch(url, { headers: { "x-api-key": key } });
  if (r.status === 402) return json(req, { error: "quota" }, 429);
  if (!r.ok) return json(req, { error: "upstream", status: r.status }, 502);
  const data = await r.json();
  return json(req, {
    total: data.totalResults ?? 0,
    offset,
    results: (data.results ?? []).map(slim),
    quotaLeft: r.headers.get("X-API-Quota-Left"),
  });
});
