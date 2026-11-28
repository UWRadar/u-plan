import { normalizeName, type Campus, type Professor, type RatingResult } from "./model";

/**
 * The worker allows 20 RMP requests a minute and a lookup costs 2–6 of them, so only a few
 * instructors load automatically. The rest load when their badge is opened.
 */
export const AUTO_LOAD_LIMIT = 3;
export const LOOKUP_CONCURRENCY = 2;
export const MAX_CHOICES = 200;

export type SectionKind = "lecture" | "secondary" | "unknown";
export type LookupRequest = { name: string; campus: Campus; course?: string };
export type LookupState = { phase: "idle" | "loading" | "done" | "failed"; result?: RatingResult; chosen?: string };

/**
 * Classifies a MyPlan section row from its cell texts. Words such as "Lecture"/"Quiz" or
 * the UW type codes LC/QZ/LB win; otherwise a one-letter section ID (A) counts as a lecture
 * and a two-letter ID (AA) as a quiz or lab section.
 */
export function sectionKind(cells: string[]): SectionKind {
  const texts = cells.map(text => text.replace(/\s+/g, " ").trim()).filter(Boolean);
  const tokens = texts.flatMap(text => text.split(" "));
  const lecture = texts.some(text => /\blecture\b/i.test(text)) || tokens.includes("LC");
  const secondary = texts.some(text => /\b(?:quiz|lab|laboratory|discussion)\b/i.test(text)) || tokens.includes("QZ") || tokens.includes("LB");
  if (lecture !== secondary) return lecture ? "lecture" : "secondary";
  const id = texts.map(text => text.split(" ")[0]).find(token => /^[A-Z]{1,2}$/.test(token));
  return id ? (id.length === 1 ? "lecture" : "secondary") : "unknown";
}

/**
 * Picks the deduplicated keys to load without a click: lecture instructors first, then
 * unknown rows, in page order. Quiz/lab instructors wait for a click when any lecture row
 * was recognized.
 */
export function autoLoadKeys(entries: { key: string; kind: SectionKind }[], limit = AUTO_LOAD_LIMIT): string[] {
  const rank: Record<SectionKind, number> = { lecture: 0, unknown: 1, secondary: 2 };
  const best = new Map<string, number>();
  for (const { key, kind } of entries) best.set(key, Math.min(best.get(key) ?? Infinity, rank[kind]));
  let ordered = [...best].map(([key, priority], index) => ({ key, priority, index }))
    .sort((a, b) => a.priority - b.priority || a.index - b.index);
  if (ordered.some(entry => entry.priority === 0)) ordered = ordered.filter(entry => entry.priority < 2);
  return ordered.slice(0, limit).map(entry => entry.key);
}

export function lookupKey(name: string, campus: Campus, course?: string): string {
  return `${campus}|${normalizeName(name)}|${course ?? ""}`;
}

/** Budget failures and unavailable responses can be retried by reopening the badge. */
export function retryable(result: RatingResult): boolean {
  return result.status === "unavailable" || result.limited === true;
}

/**
 * One entry per instructor key, shared by every badge for that name. Loads are deduplicated,
 * run at most `concurrency` at a time (opened badges jump the queue), and only successful
 * results stick; a failed entry loads again on the next request.
 */
export function createLookupStore(run: (request: LookupRequest) => Promise<RatingResult>, concurrency = LOOKUP_CONCURRENCY) {
  type Entry = { state: LookupState; listeners: Set<() => void>; promise?: Promise<void> };
  const entries = new Map<string, Entry>();
  const waiting: (() => void)[] = [];
  let active = 0;

  function entry(key: string): Entry {
    let found = entries.get(key);
    if (!found) entries.set(key, found = { state: { phase: "idle" }, listeners: new Set() });
    return found;
  }
  function notify(found: Entry) { for (const listener of [...found.listeners]) listener(); }
  function acquire(urgent: boolean): Promise<void> {
    if (active < concurrency) { active++; return Promise.resolve(); }
    return new Promise(resolve => {
      const start = () => { active++; resolve(); };
      if (urgent) waiting.unshift(start); else waiting.push(start);
    });
  }
  function release() { active--; waiting.shift()?.(); }

  return {
    state(key: string): LookupState { return entry(key).state; },
    subscribe(key: string, listener: () => void): () => void {
      const found = entry(key);
      found.listeners.add(listener);
      return () => { found.listeners.delete(listener); };
    },
    load(key: string, request: LookupRequest, urgent = false): Promise<void> {
      const found = entry(key);
      if (found.promise) return found.promise;
      if (found.state.phase === "done") return Promise.resolve();
      found.state = { ...found.state, phase: "loading" };
      notify(found);
      found.promise = (async () => {
        await acquire(urgent);
        let result: RatingResult;
        try { result = await run(request); }
        catch { result = { status: "unavailable", source: "rmp", candidates: [] }; }
        finally { release(); }
        found.state = { ...found.state, phase: retryable(result) ? "failed" : "done", result };
        found.promise = undefined;
        notify(found);
      })();
      return found.promise;
    },
    choose(key: string, id: string | undefined) {
      const found = entry(key);
      found.state = { ...found.state, chosen: id };
      notify(found);
    },
  };
}

export type Choices = Record<string, { id: string; at: number }>;

/** Choices are remembered per campus, name and course subject (e.g. INFO). */
export function choiceKey(name: string, campus: Campus, course?: string): string {
  return `${campus}|${normalizeName(name)}|${course?.match(/^[A-Z&]+/)?.[0] ?? ""}`;
}

export function readChoices(value: unknown): Choices {
  const choices: Choices = {};
  if (!value || typeof value !== "object") return choices;
  for (const [key, choice] of Object.entries(value)) {
    if (/^(?:seattle|bothell|tacoma)\|/.test(key) && typeof choice?.id === "string" && choice.id.length <= 200 && typeof choice.at === "number") {
      choices[key] = { id: choice.id, at: choice.at };
    }
  }
  return choices;
}

/** Returns a copy with the choice set (or cleared), keeping the `max` most recent. */
export function withChoice(choices: Choices, key: string, id: string | undefined, now: number, max = MAX_CHOICES): Choices {
  const next: Choices = { ...choices };
  delete next[key];
  if (id) next[key] = { id, at: now };
  for (const old of Object.keys(next).sort((a, b) => next[b].at - next[a].at).slice(max)) delete next[old];
  return next;
}

/** The remembered candidate, if it is still one of the ambiguous matches. */
export function chosenProfessor(result: RatingResult | undefined, id: string | undefined): Professor | undefined {
  return id && result?.status === "ambiguous" ? result.candidates.find(p => p.id === id) : undefined;
}
