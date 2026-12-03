import { readFileSync, existsSync } from "node:fs";
import { parse } from "yaml";

export interface Metric {
  name: string;
  description: string;
  sql?: string;
  notes?: string;
}
export interface GlossaryEntry {
  term: string;
  meaning: string;
}
export interface Knowledge {
  metrics: Metric[];
  glossary: GlossaryEntry[];
  rules: string[];
}

export function loadKnowledge(path: string): Knowledge {
  if (!existsSync(path)) return { metrics: [], glossary: [], rules: [] };
  const raw = (parse(readFileSync(path, "utf8")) ?? {}) as Partial<Knowledge>;
  return { metrics: raw.metrics ?? [], glossary: raw.glossary ?? [], rules: raw.rules ?? [] };
}

const tokens = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1);

/**
 * Keyword search over metrics and glossary. Simple on purpose: the knowledge file is small and
 * curated, and the result goes straight into the model's context, so precision beats cleverness.
 */
export function searchKnowledge(k: Knowledge, query: string, limit = 5) {
  const q = new Set(tokens(query));
  const score = (text: string) => tokens(text).reduce((n, t) => n + (q.has(t) ? 1 : 0), 0);

  const metrics = k.metrics
    .map((m) => ({ item: m, s: score(`${m.name.replaceAll("_", " ")} ${m.name} ${m.description} ${m.notes ?? ""}`) * 2 }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.item);
  const glossary = k.glossary
    .map((g) => ({ item: g, s: score(`${g.term} ${g.meaning}`) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.item);

  // Rules are short and always relevant, so they are returned with every search.
  return { metrics, glossary, rules: k.rules };
}
