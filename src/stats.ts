import { namesMatch, normalizeName, validCourseCode } from "./model";
import type { CacheEntry } from "./storage-cache";

// Public 华大课友 course statistics. The endpoint sends `Access-Control-Allow-Origin: *`,
// so the extension needs no host permission to read it.
export const CLUB_ORIGIN = "https://uwclassmate.com";
export const STATS_TTL = 6 * 60 * 60_000;
export const STATS_FAILURE_TTL = 5 * 60_000;
const MAX_PROFESSORS = 100;

export type ClubMetrics = {
  reviewCount: number | null;
  /** 0–4 */
  averageGPA: number | null;
  /** 1–5, higher is heavier */
  workload: number | null;
  /** 1–5, higher is harder grading */
  grading: number | null;
  /** 1–5, higher is harder */
  difficulty: number | null;
};
export type ClubProfessor = ClubMetrics & { name: string; latestTerm: string | null };
export type CourseStats = { code: string; course: ClubMetrics; professors: ClubProfessor[]; url: string };
export type StatsResult = { status: "found"; stats: CourseStats } | { status: "missing" } | { status: "unavailable" };
export type StatsCache = {
  get(key: string): Promise<CacheEntry<StatsResult> | undefined>;
  set(key: string, entry: CacheEntry<StatsResult>): Promise<void>;
};

export function statsUrl(code: string): string {
  return `${CLUB_ORIGIN}/api/public/courses/${encodeURIComponent(code)}/stats`;
}

/** The course page that the review iframe already loads. */
export function courseUrl(code: string): string {
  return `${CLUB_ORIGIN}/CourseDetail/${encodeURIComponent(code)}`;
}

export function statsCacheKey(code: string): string {
  return `stats:v1:${code}`;
}

function bounded(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f]/.test(value)) return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}

function metrics(raw: unknown): ClubMetrics {
  const m = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const reviewCount = typeof m.reviewCount === "number" && Number.isSafeInteger(m.reviewCount) && m.reviewCount >= 0 ? m.reviewCount : null;
  return {
    reviewCount,
    averageGPA: bounded(m.averageGPA, 0, 4),
    workload: bounded(m.workload, 1, 5),
    grading: bounded(m.grading, 1, 5),
    difficulty: bounded(m.difficulty, 1, 5),
  };
}

/** Only links back to uwclassmate.com are used; anything else falls back to the course page. */
function clubLink(value: unknown, code: string): string {
  if (typeof value === "string") {
    try {
      const url = new URL(value);
      if (url.protocol === "https:" && url.origin === CLUB_ORIGIN) return url.href;
    } catch { /* fall through */ }
  }
  return courseUrl(code);
}

export function parseCourseStats(raw: unknown, code: string): CourseStats | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  if (body.code !== undefined && (typeof body.code !== "string" || body.code.replace(/\s/g, "").toUpperCase() !== code)) return null;
  const seen = new Set<string>();
  const professors: ClubProfessor[] = [];
  for (const entry of Array.isArray(body.professors) ? body.professors.slice(0, MAX_PROFESSORS) : []) {
    const name = text((entry as { name?: unknown } | null)?.name, 100);
    if (!name || seen.has(normalizeName(name))) continue;
    seen.add(normalizeName(name));
    professors.push({ name, latestTerm: text((entry as { latestTerm?: unknown }).latestTerm, 40), ...metrics(entry) });
  }
  return { code, course: metrics(body.course), professors, url: clubLink(body.url, code) };
}

/**
 * Finds the club record for a MyPlan instructor with the RMP name matcher. A unique exact
 * match wins; otherwise a unique initial-only match ("A. Chen") is accepted.
 */
export function matchClubProfessor(name: string, professors: ClubProfessor[]): ClubProfessor | null {
  const graded = professors.map(p => ({ p, match: namesMatch(name, p.name) ?? namesMatch(p.name, name) }));
  const exact = graded.filter(g => g.match === "exact");
  if (exact.length) return exact.length === 1 ? exact[0].p : null;
  const possible = graded.filter(g => g.match === "possible");
  return possible.length === 1 ? possible[0].p : null;
}

export function validStatsRequest(value: unknown): value is { code: string } {
  return Boolean(value) && typeof value === "object" && validCourseCode((value as { code?: unknown }).code);
}

export function createStatsProvider(cache: StatsCache, fetcher: typeof fetch = fetch, clock = Date.now) {
  const pending = new Map<string, Promise<StatsResult>>();

  async function load(code: string): Promise<StatsResult> {
    const key = statsCacheKey(code);
    const cached = await cache.get(key).catch(() => undefined);
    if (cached && cached.expiresAt > clock()) return cached.value;
    let result: StatsResult = { status: "unavailable" };
    let ttl = STATS_FAILURE_TTL;
    try {
      const response = await fetcher(statsUrl(code), { credentials: "omit", signal: AbortSignal.timeout(6_000) });
      if (response.status === 404) {
        result = { status: "missing" };
        ttl = STATS_TTL;
      } else if (response.ok) {
        const stats = parseCourseStats(await response.json(), code);
        if (stats) { result = { status: "found", stats }; ttl = STATS_TTL; }
      }
    } catch { /* Offline, blocked or not yet deployed: the panel simply omits the stats. */ }
    await cache.set(key, { value: result, expiresAt: clock() + ttl }).catch(() => undefined);
    return result;
  }

  return (code: string): Promise<StatsResult> => {
    if (!validCourseCode(code)) return Promise.resolve({ status: "unavailable" });
    const existing = pending.get(code);
    if (existing) return existing;
    const promise = load(code).finally(() => pending.delete(code));
    pending.set(code, promise);
    return promise;
  };
}
