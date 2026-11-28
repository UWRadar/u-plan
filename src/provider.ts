import { CAMPUSES, cacheKey, matchProfessor, parseProfessor, type Campus, type RatingResult, type CourseRating } from "./model";

export type CacheEntry = { expiresAt: number; value: RatingResult };
export type RatingCache = { get(key: string): Promise<CacheEntry | undefined>; set(key: string, entry: CacheEntry): Promise<void> };
export const RMP_ENDPOINT = "https://www.ratemyprofessors.com/graphql";
const SEARCH = `query UPlanProfessorSearch($text: String!, $schoolID: ID!) {
  newSearch { teachers(query: {text: $text, schoolID: $schoolID}) {
    edges { node { id legacyId firstName lastName department avgRating avgDifficulty numRatings wouldTakeAgainPercent school { id name } } }
  } }
}`;

const COURSE_RATINGS = `query UPlanCourseRatings($id: ID!, $after: String) {
  node(id: $id) { ... on Teacher {
    ratings(first: 100, after: $after) {
      edges { node { id class qualityRating difficultyRatingRounded } }
      pageInfo { hasNextPage endCursor }
    }
  } }
}`;

export const REQUESTS_PER_MINUTE = 20;
/** Ambiguous names show at most this many candidates, each with one page of course reviews. */
export const MAX_AMBIGUOUS_CANDIDATES = 5;
const MATCHED_COURSE_PAGES = 5;
const AMBIGUOUS_COURSE_PAGES = 1;
const RATE_LIMIT_COOLDOWN = 60_000;

/** Sliding one-minute request budget shared by every lookup in the worker. */
export function createRequestBudget(clock = Date.now, limit = REQUESTS_PER_MINUTE, windowMs = 60_000) {
  let recent: number[] = [];
  let blockedUntil = 0;
  function available() {
    recent = recent.filter((time) => clock() - time < windowMs);
    return clock() < blockedUntil ? 0 : limit - recent.length;
  }
  return {
    available,
    reserve() {
      if (available() <= 0) return false;
      recent.push(clock());
      return true;
    },
    /** Called after an HTTP 429 so the worker stops sending requests for a while. */
    pause(ms = RATE_LIMIT_COOLDOWN) { blockedUntil = Math.max(blockedUntil, clock() + ms); },
  };
}

export function createRatingProvider(cache: RatingCache, fetcher: typeof fetch = fetch, clock = Date.now) {
  const pending = new Map<string, Promise<RatingResult>>();
  const budget = createRequestBudget(clock);
  const limitedResult = (): RatingResult => ({ status: "unavailable", source: "rmp", candidates: [], limited: true });

  async function loadCourse(id: string, code: string, maxPages: number): Promise<{ rating: CourseRating; limited: boolean }> {
    const unavailable: CourseRating = { code, status: "unavailable", rating: null, difficulty: null, count: 0, partial: false };
    let after: string | null = null;
    let ratingSum = 0, difficultySum = 0, count = 0, difficultyCount = 0;
    const seen = new Set<string>();
    const cursors = new Set<string>();
    try {
      // Bound large profiles to 500 reviews and explicitly label incomplete averages.
      for (let page = 0; page < maxPages; page++) {
        if (!budget.reserve()) return { rating: unavailable, limited: true };
        const response: Response = await fetcher(RMP_ENDPOINT, {
          method: "POST", headers: { "Content-Type": "application/json" }, credentials: "omit",
          body: JSON.stringify({ query: COURSE_RATINGS, variables: { id, after } }),
          signal: AbortSignal.timeout(6_000),
        });
        if (response.status === 429) { budget.pause(); return { rating: unavailable, limited: true }; }
        if (!response.ok) return { rating: unavailable, limited: false };
        const body = await response.json();
        const ratings = body?.data?.node?.ratings;
        if (body.errors?.length || !Array.isArray(ratings?.edges) || typeof ratings?.pageInfo?.hasNextPage !== "boolean") return { rating: unavailable, limited: false };
        for (const { node } of ratings.edges) {
          if (!node || typeof node.id !== "string" || typeof node.class !== "string" || seen.has(node.id)) continue;
          seen.add(node.id);
          if (node.class.replace(/[\s-]/g, "").toUpperCase() !== code) continue;
          if (typeof node.qualityRating !== "number" || !Number.isFinite(node.qualityRating) || node.qualityRating < 1 || node.qualityRating > 5) continue;
          ratingSum += node.qualityRating;
          count++;
          if (typeof node.difficultyRatingRounded === "number" && Number.isFinite(node.difficultyRatingRounded) && node.difficultyRatingRounded >= 1 && node.difficultyRatingRounded <= 5) {
            difficultySum += node.difficultyRatingRounded;
            difficultyCount++;
          }
        }
        const partial = ratings.pageInfo.hasNextPage;
        if (!partial || page === maxPages - 1) return { rating: {
          code, status: "available", rating: count ? ratingSum / count : null,
          difficulty: difficultyCount ? difficultySum / difficultyCount : null, count, partial,
        }, limited: false };
        after = ratings.pageInfo.endCursor;
        if (typeof after !== "string" || !after || cursors.has(after)) return { rating: unavailable, limited: false };
        cursors.add(after);
      }
    } catch { /* Keep the overall rating usable when course reviews cannot be read. */ }
    return { rating: unavailable, limited: false };
  }

  async function load(name: string, campus: Campus, course?: string): Promise<RatingResult> {
    const key = cacheKey(name, campus, course);
    const cached = await cache.get(key);
    if (cached && cached.expiresAt > clock()) return cached.value;
    // Don't spend the search request when the course page that must follow can't be sent.
    if (budget.available() < (course ? 2 : 1) || !budget.reserve()) return limitedResult();
    let result: RatingResult = { status: "unavailable", source: "rmp", candidates: [] };
    try {
      const response: Response = await fetcher(RMP_ENDPOINT, {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "omit",
        body: JSON.stringify({ query: SEARCH, variables: { text: name, schoolID: CAMPUSES[campus].schoolId } }),
        signal: AbortSignal.timeout(6_000),
      });
      if (response.status === 429) {
        budget.pause();
        return limitedResult();
      }
      if (response.ok) {
        const body = await response.json();
        const edges = body?.data?.newSearch?.teachers?.edges;
        if (!body.errors?.length && Array.isArray(edges)) {
          const candidates = edges.slice(0, 20).map((e: { node?: unknown }) => parseProfessor(e.node)).filter((p): p is NonNullable<typeof p> => p !== null);
          result = matchProfessor(name, campus, candidates, "rmp");
        }
      }
    } catch { /* Offline or changed APIs fall back to the source link. */ }
    if (result.status === "ambiguous") result.candidates = result.candidates.slice(0, MAX_AMBIGUOUS_CANDIDATES);
    if (course) {
      const pages = result.status === "matched" ? MATCHED_COURSE_PAGES : AMBIGUOUS_COURSE_PAGES;
      let limited = false;
      for (const professor of result.candidates) {
        const loaded = await loadCourse(professor.id, course, pages);
        professor.courseRating = loaded.rating;
        limited ||= loaded.limited;
      }
      // Overall scores are still useful, but a budget failure is never cached as "unavailable".
      if (limited) return { ...result, limited: true };
    }
    const courseUnavailable = result.candidates.some(p => p.courseRating?.status === "unavailable");
    const ttl = !courseUnavailable && (result.status === "matched" || result.status === "ambiguous") ? 24 * 60 * 60_000 : 5 * 60_000;
    await cache.set(key, { value: result, expiresAt: clock() + ttl });
    return result;
  }

  return (name: string, campus: Campus, course?: string) => {
    const key = cacheKey(name, campus, course);
    const existing = pending.get(key);
    if (existing) return existing;
    const promise = load(name, campus, course).finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  };
}
