import assert from "node:assert/strict";
import test from "node:test";
import {
  createStatsProvider, matchClubProfessor, parseCourseStats, statsCacheKey, STATS_FAILURE_TTL, STATS_TTL, validStatsRequest,
  type ClubProfessor, type StatsResult,
} from "../src/stats.ts";
import { createStorageCache, type CacheEntry, type StorageArea } from "../src/storage-cache.ts";

const sample = {
  code: "CSE142",
  course: { reviewCount: 12, averageGPA: 3.4, workload: 3.1, grading: 2.8, difficulty: 3.0 },
  professors: [{ name: "Hal Perkins", reviewCount: 5, averageGPA: 3.5, workload: 3.0, grading: 2.6, difficulty: 2.8, latestTerm: "2026 Autumn" }],
  url: "https://uwclassmate.com/courses/CSE142",
};
const club = (name: string): ClubProfessor => ({ name, reviewCount: 1, averageGPA: null, workload: null, grading: null, difficulty: null, latestTerm: null });

function area(): StorageArea & { values: Record<string, unknown> } {
  const values: Record<string, unknown> = {};
  return {
    values,
    async get(key) { return key === null ? { ...values } : key in values ? { [key]: values[key] } : {}; },
    async set(items) { Object.assign(values, items); },
    async remove(keys) { keys.forEach(key => delete values[key]); },
  };
}

test("the documented stats response parses as-is", () => {
  assert.deepEqual(parseCourseStats(sample, "CSE142"), {
    code: "CSE142",
    course: { reviewCount: 12, averageGPA: 3.4, workload: 3.1, grading: 2.8, difficulty: 3.0 },
    professors: [{ name: "Hal Perkins", latestTerm: "2026 Autumn", reviewCount: 5, averageGPA: 3.5, workload: 3.0, grading: 2.6, difficulty: 2.8 }],
    url: "https://uwclassmate.com/courses/CSE142",
  });
});

test("nulls, out-of-range numbers, bad names and foreign links are handled safely", () => {
  const parsed = parseCourseStats({
    code: "CSE142",
    course: { reviewCount: null, averageGPA: 4.5, workload: 0, grading: null, difficulty: "3" },
    professors: [
      { name: "  Hal Perkins ", reviewCount: -1, averageGPA: null, workload: 5, grading: 6, difficulty: null, latestTerm: null },
      { name: "Perkins, Hal" }, { name: "" }, { name: "Bad\nName" }, null, "Kevin Lin",
    ],
    url: "javascript:alert(1)",
  }, "CSE142");
  assert.deepEqual(parsed?.course, { reviewCount: null, averageGPA: null, workload: null, grading: null, difficulty: null });
  assert.equal(parsed?.professors.length, 1);
  assert.deepEqual(parsed?.professors[0], { name: "Hal Perkins", latestTerm: null, reviewCount: null, averageGPA: null, workload: 5, grading: null, difficulty: null });
  assert.equal(parsed?.url, "https://uwclassmate.com/CourseDetail/CSE142");
  assert.equal(parseCourseStats({ ...sample, url: "https://uwclassmate.com.evil.example/x" }, "CSE142")?.url, "https://uwclassmate.com/CourseDetail/CSE142");
  assert.equal(parseCourseStats({ ...sample, code: "CSE143" }, "CSE142"), null);
  assert.equal(parseCourseStats([], "CSE142"), null);
  assert.equal(parseCourseStats("CSE142", "CSE142"), null);
  assert.equal(parseCourseStats({ ...sample, professors: Array.from({ length: 150 }, (_, i) => ({ name: `Person Number${i}` })) }, "CSE142")?.professors.length, 100);
});

test("club professors match MyPlan names with the RMP name matcher", () => {
  const people = [club("Hal Perkins"), club("Kevin Lin"), club("Brett Wortzman")];
  assert.equal(matchClubProfessor("PERKINS, HAL", people)?.name, "Hal Perkins");
  assert.equal(matchClubProfessor("Hal J. Perkins", people)?.name, "Hal Perkins");
  assert.equal(matchClubProfessor("H. Perkins", people)?.name, "Hal Perkins");
  assert.equal(matchClubProfessor("Kevin Lin", [club("K. Lin")])?.name, "K. Lin");
  assert.equal(matchClubProfessor("Hal Smith", people), null);
  assert.equal(matchClubProfessor("Perkins", people), null);
  assert.equal(matchClubProfessor("H. Perkins", [club("Hal Perkins"), club("Harry Perkins")]), null);
  assert.equal(matchClubProfessor("Hal Perkins", [club("Hal Perkins"), club("H. Perkins")])?.name, "Hal Perkins");
});

test("stats are fetched once without cookies and cached for six hours", async () => {
  let time = 1_000;
  const urls: string[] = [];
  const stats = createStatsProvider(createStorageCache<StatsResult>(area(), "stats:v1:", 200, () => time), async (url, init) => {
    urls.push(String(url));
    assert.equal(init?.credentials, "omit");
    assert.equal(init?.headers, undefined);
    return Response.json(sample);
  }, () => time);
  const [a, b] = await Promise.all([stats("CSE142"), stats("CSE142")]);
  assert.equal(a.status, "found");
  assert.deepEqual(a, b);
  time += STATS_TTL - 1;
  await stats("CSE142");
  assert.deepEqual(urls, ["https://uwclassmate.com/api/public/courses/CSE142/stats"]);
  time += 2;
  await stats("CSE142");
  assert.equal(urls.length, 2);
});

test("404 means no such course and is cached; failures retry after a few minutes", async () => {
  let time = 1_000, calls = 0;
  const responses = [new Response("", { status: 404 }), new Response("", { status: 503 })];
  const stats = createStatsProvider(createStorageCache<StatsResult>(area(), "stats:v1:", 200, () => time), async url => {
    calls++;
    if (String(url).includes("MATH")) throw new TypeError("offline");
    if (String(url).includes("INFO")) return Response.json(["not", "stats"]);
    return responses.shift()!;
  }, () => time);
  assert.deepEqual(await stats("CSE999"), { status: "missing" });
  assert.deepEqual(await stats("CSE999"), { status: "missing" });
  assert.equal(calls, 1);
  assert.deepEqual(await stats("CSE998"), { status: "unavailable" });
  assert.deepEqual(await stats("MATH124"), { status: "unavailable" });
  assert.deepEqual(await stats("INFO200"), { status: "unavailable" });
  assert.equal(calls, 4);
  await stats("MATH124");
  assert.equal(calls, 4);
  time += STATS_FAILURE_TTL + 1;
  await stats("MATH124");
  assert.equal(calls, 5);
});

test("invalid course codes never reach the network", async () => {
  let calls = 0;
  const stats = createStatsProvider(createStorageCache<StatsResult>(area(), "stats:v1:", 200), async () => { calls++; return Response.json(sample); });
  for (const code of ["cse142", "CSE 142", "../admin", "CSE142?x=1", ""]) assert.deepEqual(await stats(code), { status: "unavailable" });
  assert.equal(calls, 0);
  assert.equal(validStatsRequest({ code: "BBIO180" }), true);
  assert.equal(validStatsRequest({ code: "B BIO 180" }), false);
  assert.equal(statsCacheKey("CSE142"), "stats:v1:CSE142");
});

test("the storage cache prunes expired and excess entries under its own prefix only", async () => {
  let time = 100;
  const storage = area();
  storage.values["rmp:v1:keep"] = { expiresAt: 1, value: "other cache" };
  storage.values.preferredCampus = "seattle";
  const cache = createStorageCache<string>(storage, "stats:v1:", 2, () => time);
  await cache.set("stats:v1:A", { expiresAt: 150, value: "a" });
  await cache.set("stats:v1:B", { expiresAt: 300, value: "b" });
  await cache.set("stats:v1:B", { expiresAt: 400, value: "b2" });
  assert.deepEqual(Object.keys(storage.values).filter(key => key.startsWith("stats:")).sort(), ["stats:v1:A", "stats:v1:B"]);
  await cache.set("stats:v1:C", { expiresAt: 500, value: "c" });
  assert.deepEqual(Object.keys(storage.values).filter(key => key.startsWith("stats:")).sort(), ["stats:v1:B", "stats:v1:C"]);
  time = 450;
  await cache.set("stats:v1:D", { expiresAt: 900, value: "d" });
  assert.deepEqual(Object.keys(storage.values).filter(key => key.startsWith("stats:")).sort(), ["stats:v1:C", "stats:v1:D"]);
  assert.deepEqual((await cache.get("stats:v1:D")) as CacheEntry<string>, { expiresAt: 900, value: "d" });
  assert.equal(await cache.get("stats:v1:missing"), undefined);
  assert.ok("rmp:v1:keep" in storage.values, "other prefixes are left alone");
  assert.equal(storage.values.preferredCampus, "seattle");
});
