import assert from "node:assert/strict";
import test from "node:test";
import { CAMPUSES, campusFromCourse, courseCode, matchProfessor, normalizeName, parseProfessor, searchUrl, validLookup, type Professor } from "../src/model.ts";
import { createRatingProvider, createRequestBudget, MAX_AMBIGUOUS_CANDIDATES, type CacheEntry, type RatingCache } from "../src/provider.ts";

const alex: Professor = {
  id: "teacher-1", legacyId: 123, firstName: "Alex", lastName: "Chen",
  schoolId: CAMPUSES.seattle.schoolId, department: "Informatics", rating: 4.6,
  difficulty: 3.2, wouldTakeAgain: 90, ratingCount: 42,
};
const row = (p: Professor) => ({
  ...p, school: { id: p.schoolId }, avgRating: p.rating, avgDifficulty: p.difficulty,
  wouldTakeAgainPercent: p.wouldTakeAgain, numRatings: p.ratingCount,
});
const response = (people: Professor[] = [alex]) => Response.json({ data: { newSearch: { teachers: { edges: people.map((p) => ({ node: row(p) })) } } } });
function memory(): RatingCache {
  const entries = new Map<string, CacheEntry>();
  return { async get(key) { return entries.get(key); }, async set(key, entry) { entries.set(key, entry); } };
}

test("normalizes accents, titles, reversed names, and multiword course subjects", () => {
  assert.equal(normalizeName(" Prof. García, María "), "maria garcia");
  assert.equal(courseCode("GEN ST 199 — University Community"), "GENST199");
  assert.equal(courseCode("CSE 142: Computer Programming"), "CSE142");
  assert.equal(courseCode("Find Courses"), null);
});

test("campus boundaries prevent a matching name at a different UW school", () => {
  assert.equal(matchProfessor("Alex Chen", "bothell", [alex], "rmp").status, "not-found");
  const bothell = { ...alex, id: "teacher-2", schoolId: CAMPUSES.bothell.schoolId, rating: 2 };
  assert.equal(matchProfessor("Alex Chen", "seattle", [bothell, alex], "rmp").candidates[0].rating, 4.6);
});

test("duplicate names and abbreviated first names require the user's choice", () => {
  const duplicate = { ...alex, id: "teacher-2", department: "Computer Science" };
  assert.equal(matchProfessor("Alex Chen", "seattle", [alex, duplicate], "rmp").status, "ambiguous");
  assert.equal(matchProfessor("A. Chen", "seattle", [alex], "rmp").status, "ambiguous");
  assert.equal(matchProfessor("Alexa Chen", "seattle", [alex], "rmp").status, "not-found");
});

test("middle initials are compatible but contradictory middle names are not", () => {
  const named = { ...alex, firstName: "Alex James" };
  assert.equal(matchProfessor("Alex J. Chen", "seattle", [named], "rmp").status, "matched");
  assert.equal(matchProfessor("Alex K. Chen", "seattle", [named], "rmp").status, "not-found");
});

test("untrusted messages, malformed records, and missing scores are handled safely", () => {
  assert.equal(validLookup({ name: "Alex Chen", campus: "__proto__" }), false);
  assert.equal(validLookup({ name: "Alex\nChen", campus: "seattle" }), false);
  assert.equal(validLookup({ name: "Alex Chen", campus: "seattle" }), true);
  assert.equal(parseProfessor({ ...row(alex), legacyId: -5 }), null);
  const parsed = parseProfessor({ ...row(alex), avgRating: 15, avgDifficulty: Number.NaN, wouldTakeAgainPercent: -1 });
  assert.equal(parsed?.rating, null);
  assert.equal(parsed?.difficulty, null);
  assert.equal(parsed?.wouldTakeAgain, null);
  assert.match(searchUrl("A & B", "tacoma"), /4744\?q=A%20%26%20B$/);
});

test("parallel lookups deduplicate requests and cached scores expire after 24 hours", async () => {
  let time = 1_000, calls = 0;
  const lookup = createRatingProvider(memory(), async () => { calls++; return response(); }, () => time);
  const both = await Promise.all([lookup("Alex Chen", "seattle"), lookup("Alex Chen", "seattle")]);
  assert.equal(calls, 1);
  assert.equal(both[0].status, "matched");
  await lookup("Chen, Alex", "seattle");
  assert.equal(calls, 1);
  time += 24 * 60 * 60_000 + 1;
  await lookup("Alex Chen", "seattle");
  assert.equal(calls, 2);
});

test("external queries omit cookies and authorization tokens and send only name and campus", async () => {
  const lookup = createRatingProvider(memory(), async (url, init) => {
    assert.equal(url, "https://www.ratemyprofessors.com/graphql");
    assert.equal(init?.credentials, "omit");
    assert.deepEqual(init?.headers, { "Content-Type": "application/json" });
    assert.deepEqual(JSON.parse(String(init?.body)).variables, { text: "Alex Chen", schoolID: CAMPUSES.seattle.schoolId });
    return response([{ ...alex, schoolId: CAMPUSES.bothell.schoolId }]);
  });
  assert.equal((await lookup("Alex Chen", "seattle")).status, "not-found");
});

test("403 failures back off for five minutes without retrying or bypassing access controls", async () => {
  let time = 1_000, calls = 0;
  const lookup = createRatingProvider(memory(), async () => { calls++; return new Response("Forbidden", { status: 403 }); }, () => time);
  assert.equal((await lookup("Alex Chen", "seattle")).status, "unavailable");
  await lookup("Alex Chen", "seattle");
  assert.equal(calls, 1);
  time += 5 * 60_000 + 1;
  await lookup("Alex Chen", "seattle");
  assert.equal(calls, 2);
});

test("network bursts are bounded even when every requested name is different", async () => {
  let calls = 0;
  const lookup = createRatingProvider(memory(), async () => { calls++; return response([]); }, () => 1_000);
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) => lookup(`Professor ${i}`, "seattle")));
  assert.equal(calls, 20);
  assert.equal(results.filter((r) => r.status === "unavailable").length, 10);
});

test("course averages include only exact course codes across pages and deduplicate reviews", async () => {
  let calls = 0;
  const lookup = createRatingProvider(memory(), async (_url, init) => {
    const { variables } = JSON.parse(String(init?.body));
    calls++;
    if (variables.text) return response();
    const rows = variables.after ? [
      { id: "1", class: "CSE142", qualityRating: 5, difficultyRatingRounded: 2 },
      { id: "3", class: "CSE 142", qualityRating: 3, difficultyRatingRounded: 4 },
    ] : [
      { id: "1", class: "CSE142", qualityRating: 5, difficultyRatingRounded: 2 },
      { id: "2", class: "CSE142A", qualityRating: 1, difficultyRatingRounded: 5 },
      { id: "4", class: "MATH142", qualityRating: 1, difficultyRatingRounded: 5 },
      { id: "5", class: "CSE142", qualityRating: null, difficultyRatingRounded: 3 },
    ];
    return Response.json({ data: { node: { ratings: { edges: rows.map(node => ({ node })), pageInfo: { hasNextPage: !variables.after, endCursor: "page2" } } } } });
  });
  const [a, b] = await Promise.all([lookup("Alex Chen", "seattle", "CSE142"), lookup("Alex Chen", "seattle", "CSE142")]);
  assert.deepEqual(a, b);
  assert.equal(calls, 3);
  assert.deepEqual(a.candidates[0].courseRating, { code: "CSE142", status: "available", rating: 4, difficulty: 3, count: 2, partial: false });
  const other = await lookup("Alex Chen", "seattle", "CSE143");
  assert.equal(other.candidates[0].courseRating?.count, 0);
  assert.equal(other.candidates[0].courseRating?.rating, null);
  assert.equal(other.candidates[0].rating, 4.6);
});

test("failed course requests preserve overall scores and retry after the short cache TTL", async () => {
  let time = 1000, calls = 0;
  const lookup = createRatingProvider(memory(), async (_url, init) => {
    calls++;
    const { variables } = JSON.parse(String(init?.body));
    return variables.text ? response() : new Response("Forbidden", { status: 403 });
  }, () => time);
  const result = await lookup("Alex Chen", "seattle", "CSE142");
  assert.equal(result.candidates[0].rating, 4.6);
  assert.equal(result.candidates[0].courseRating?.status, "unavailable");
  await lookup("Alex Chen", "seattle", "CSE142");
  assert.equal(calls, 2);
  time += 5 * 60_000 + 1;
  await lookup("Alex Chen", "seattle", "CSE142");
  assert.equal(calls, 4);
});

test("bounded review pagination explicitly marks incomplete course averages", async () => {
  let page = 0;
  const lookup = createRatingProvider(memory(), async (_url, init) => {
    if (JSON.parse(String(init?.body)).variables.text) return response();
    page++;
    return Response.json({ data: { node: { ratings: { edges: [{ node: { id: String(page), class: "CSE142", qualityRating: 4, difficultyRatingRounded: 2 } }], pageInfo: { hasNextPage: true, endCursor: String(page) } } } } });
  });
  const result = await lookup("Alex Chen", "seattle", "CSE142");
  assert.equal(page, 5);
  assert.equal(result.candidates[0].courseRating?.partial, true);
  assert.equal(result.candidates[0].courseRating?.count, 5);
  assert.equal(validLookup({ name: "Alex Chen", campus: "seattle", course: "CSE142" }), true);
  assert.equal(validLookup({ name: "Alex Chen", campus: "seattle", course: "CSE142 extra" }), false);
});

test("spaced Bothell and Tacoma prefixes set the campus, Seattle's own B prefixes do not", () => {
  assert.equal(courseCode("B BIO 180 Introductory Biology"), "BBIO180");
  assert.equal(campusFromCourse("B BIO 180 Introductory Biology"), "bothell");
  assert.equal(campusFromCourse("b cusp 124"), "bothell");
  assert.equal(courseCode("T INST 101"), "TINST101");
  assert.equal(campusFromCourse("T INST 101"), "tacoma");
  for (const seattle of ["B A 300", "B CMU 301", "B E 200", "B ECON 300", "B H 210", "B STR 301", "BIOL 180", "CSE 142"]) {
    assert.equal(campusFromCourse(seattle), null, seattle);
  }
  // Unspaced prefixes (CSS at Bothell, TCSS at Tacoma) keep the saved campus.
  assert.equal(campusFromCourse("CSS 142"), null);
  assert.equal(campusFromCourse("TCSS 142"), null);
  assert.equal(campusFromCourse("Find Courses"), null);
});

test("the request budget refills after a minute and pauses after a 429", () => {
  let time = 0;
  const budget = createRequestBudget(() => time, 2);
  assert.equal(budget.reserve(), true);
  assert.equal(budget.reserve(), true);
  assert.equal(budget.reserve(), false);
  time += 60_001;
  assert.equal(budget.available(), 2);
  budget.pause(30_000);
  assert.equal(budget.reserve(), false);
  time += 30_000;
  assert.equal(budget.reserve(), true);
});

test("rate-limited lookups are flagged, never cached, and retry once the budget refills", async () => {
  let time = 1_000, calls = 0;
  const lookup = createRatingProvider(memory(), async () => { calls++; return response(); }, () => time);
  await Promise.all(Array.from({ length: 20 }, (_, i) => lookup(`Professor ${i}`, "seattle")));
  const limited = await lookup("Alex Chen", "seattle");
  assert.equal(limited.status, "unavailable");
  assert.equal(limited.limited, true);
  assert.equal(calls, 20);
  time += 60_001;
  const retried = await lookup("Alex Chen", "seattle");
  assert.equal(retried.status, "matched");
  assert.equal(retried.limited, undefined);
  assert.equal(calls, 21);
});

test("a course lookup isn't started without room for its course-review request", async () => {
  let calls = 0;
  const lookup = createRatingProvider(memory(), async () => { calls++; return response([]); }, () => 1_000);
  await Promise.all(Array.from({ length: 19 }, (_, i) => lookup(`Professor ${i}`, "seattle")));
  const result = await lookup("Alex Chen", "seattle", "CSE142");
  assert.equal(result.limited, true);
  assert.equal(calls, 19);
});

test("budget failures during course reviews keep overall scores but are not cached", async () => {
  let time = 1_000, calls = 0;
  const lookup = createRatingProvider(memory(), async (_url, init) => {
    calls++;
    if (JSON.parse(String(init?.body)).variables.text) return response();
    return Response.json({ data: { node: { ratings: { edges: [], pageInfo: { hasNextPage: true, endCursor: `page${calls}` } } } } });
  }, () => time);
  // Search + 5 review pages fit in 20 only three times; the third lookup runs out mid-way.
  await lookup("Alex Chen", "seattle", "CSE142");
  await lookup("Alex Chen", "seattle", "CSE143");
  await lookup("Alex Chen", "seattle", "CSE154");
  const result = await lookup("Alex Chen", "seattle", "CSE163");
  assert.equal(calls, 20);
  assert.equal(result.status, "matched");
  assert.equal(result.limited, true);
  assert.equal(result.candidates[0].rating, 4.6);
  assert.equal(result.candidates[0].courseRating?.status, "unavailable");
  time += 60_001;
  await lookup("Alex Chen", "seattle", "CSE163");
  assert.ok(calls > 20, "the limited result was not served from cache");
});

test("HTTP 429 pauses all lookups for a minute without caching the failure", async () => {
  let time = 1_000, calls = 0, status = 429;
  const lookup = createRatingProvider(memory(), async () => { calls++; return status === 429 ? new Response("", { status }) : response(); }, () => time);
  assert.equal((await lookup("Alex Chen", "seattle")).limited, true);
  assert.equal((await lookup("Sam Rivera", "seattle")).limited, true);
  assert.equal(calls, 1);
  status = 200;
  time += 60_001;
  assert.equal((await lookup("Alex Chen", "seattle")).status, "matched");
  assert.equal(calls, 2);
});

test("ambiguous names fan out to at most five candidates with one review page each", async () => {
  let calls = 0;
  const people = Array.from({ length: 8 }, (_, i) => ({ ...alex, id: `teacher-${i}`, legacyId: 100 + i, department: `Dept ${i}` }));
  const lookup = createRatingProvider(memory(), async (_url, init) => {
    calls++;
    if (JSON.parse(String(init?.body)).variables.text) return response(people);
    return Response.json({ data: { node: { ratings: { edges: [{ node: { id: String(calls), class: "CSE142", qualityRating: 4, difficultyRatingRounded: 3 } }], pageInfo: { hasNextPage: true, endCursor: "next" } } } } });
  });
  const result = await lookup("Alex Chen", "seattle", "CSE142");
  assert.equal(result.status, "ambiguous");
  assert.equal(result.candidates.length, MAX_AMBIGUOUS_CANDIDATES);
  assert.equal(calls, 1 + MAX_AMBIGUOUS_CANDIDATES);
  assert.ok(result.candidates.every(p => p.courseRating?.partial === true && p.courseRating.count === 1));
});
