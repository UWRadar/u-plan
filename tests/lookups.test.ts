import assert from "node:assert/strict";
import test from "node:test";
import {
  AUTO_LOAD_LIMIT, autoLoadKeys, choiceKey, chosenProfessor, createLookupStore, lookupKey, readChoices, retryable, sectionKind, withChoice,
  type LookupRequest,
} from "../src/lookups.ts";
import { CAMPUSES, type Professor, type RatingResult } from "../src/model.ts";

const professor = (id: string): Professor => ({
  id, legacyId: 1, firstName: "Jordan", lastName: "Lee", schoolId: CAMPUSES.seattle.schoolId,
  department: "Informatics", rating: 4, difficulty: 3, wouldTakeAgain: 80, ratingCount: 10,
});
const matched: RatingResult = { status: "matched", source: "rmp", candidates: [professor("a")] };
const unavailable: RatingResult = { status: "unavailable", source: "rmp", candidates: [] };
const request = (name: string): LookupRequest => ({ name, campus: "seattle", course: "INFO441" });
const tick = () => new Promise(resolve => setImmediate(resolve));

test("section rows are classified from type words, UW type codes and section IDs", () => {
  assert.equal(sectionKind(["A Lecture", "Mon · Wed"]), "lecture");
  assert.equal(sectionKind(["A", "LC", "MW 9:30"]), "lecture");
  assert.equal(sectionKind(["AA", "QZ", "TTh 10:30"]), "secondary");
  assert.equal(sectionKind(["AB Quiz section"]), "secondary");
  assert.equal(sectionKind(["B", "Lab"]), "secondary");
  assert.equal(sectionKind(["AC", "Th 11:30"]), "secondary");
  assert.equal(sectionKind(["B", "MWF 10:30"]), "lecture");
  assert.equal(sectionKind(["12345", "Seminar"]), "unknown");
  assert.equal(sectionKind([]), "unknown");
});

test("automatic loads are deduplicated, capped, and prefer lecture instructors", () => {
  const entries = [
    { key: "ta-1", kind: "secondary" as const },
    { key: "lecturer", kind: "secondary" as const },
    { key: "lecturer", kind: "lecture" as const },
    { key: "ta-2", kind: "secondary" as const },
    { key: "co-lecturer", kind: "lecture" as const },
  ];
  // TA sections wait for a click once lecture rows are recognized.
  assert.deepEqual(autoLoadKeys(entries), ["lecturer", "co-lecturer"]);
  assert.deepEqual(autoLoadKeys([{ key: "u", kind: "unknown" }, { key: "l", kind: "lecture" }, { key: "s", kind: "secondary" }]), ["l", "u"]);
  const many = Array.from({ length: 10 }, (_, i) => ({ key: `person-${i}`, kind: "unknown" as const }));
  assert.deepEqual(autoLoadKeys(many), ["person-0", "person-1", "person-2"]);
  assert.equal(AUTO_LOAD_LIMIT, 3);
  assert.deepEqual(autoLoadKeys([{ key: "s", kind: "secondary" }, { key: "u", kind: "unknown" }]), ["u", "s"]);
});

test("lookup keys treat reordered and accented names as the same instructor", () => {
  assert.equal(lookupKey("Lee, Jordan", "seattle", "INFO441"), lookupKey("Jordan Lee", "seattle", "INFO441"));
  assert.notEqual(lookupKey("Jordan Lee", "seattle", "INFO441"), lookupKey("Jordan Lee", "bothell", "INFO441"));
});

test("the store runs one lookup per instructor and shares the result", async () => {
  let runs = 0;
  const store = createLookupStore(async () => { runs++; return matched; });
  const seen: string[] = [];
  const stop = store.subscribe("k", () => seen.push(store.state("k").phase));
  await Promise.all([store.load("k", request("Jordan Lee")), store.load("k", request("Jordan Lee"))]);
  await store.load("k", request("Jordan Lee"));
  assert.equal(runs, 1);
  assert.equal(store.state("k").phase, "done");
  assert.deepEqual(seen, ["loading", "done"]);
  stop();
  store.choose("k", "a");
  assert.equal(seen.length, 2);
  assert.equal(store.state("k").chosen, "a");
});

test("failed, rate-limited and thrown lookups load again when requested", async () => {
  const results: (RatingResult | Error)[] = [unavailable, { ...unavailable, limited: true }, new Error("worker restarted"), matched];
  let runs = 0;
  const store = createLookupStore(async () => {
    const next = results[runs++];
    if (next instanceof Error) throw next;
    return next;
  });
  for (const expected of ["failed", "failed", "failed", "done"]) {
    await store.load("k", request("Jordan Lee"), true);
    assert.equal(store.state("k").phase, expected);
  }
  assert.equal(runs, 4);
  assert.equal(retryable({ ...matched, limited: true }), true);
  assert.equal(retryable({ status: "not-found", source: "rmp", candidates: [] }), false);
});

test("at most two lookups run at once and opened badges jump the queue", async () => {
  const started: string[] = [];
  const finish = new Map<string, () => void>();
  const store = createLookupStore(({ name }) => new Promise(resolve => {
    started.push(name);
    finish.set(name, () => resolve(matched));
  }));
  for (const name of ["auto-1", "auto-2", "auto-3"]) void store.load(name, request(name));
  void store.load("opened", request("opened"), true);
  await tick();
  assert.deepEqual(started, ["auto-1", "auto-2"]);
  finish.get("auto-1")!();
  await tick();
  assert.deepEqual(started, ["auto-1", "auto-2", "opened"]);
  finish.get("auto-2")!();
  await tick();
  assert.deepEqual(started, ["auto-1", "auto-2", "opened", "auto-3"]);
});

test("ambiguous-name choices are scoped, bounded, validated and reapplied", () => {
  assert.equal(choiceKey("Lee, Jordan", "seattle", "INFO441"), "seattle|jordan lee|INFO");
  assert.equal(choiceKey("Jordan Lee", "seattle", "INFO200"), choiceKey("Jordan Lee", "seattle", "INFO441"));
  assert.notEqual(choiceKey("Jordan Lee", "seattle", "CSE142"), choiceKey("Jordan Lee", "seattle", "INFO441"));
  let choices = withChoice({}, "seattle|a b|INFO", "one", 1);
  choices = withChoice(choices, "seattle|c d|INFO", "two", 2);
  choices = withChoice(choices, "seattle|e f|INFO", "three", 3, 2);
  assert.deepEqual(Object.keys(choices).sort(), ["seattle|c d|INFO", "seattle|e f|INFO"]);
  assert.deepEqual(withChoice(choices, "seattle|c d|INFO", undefined, 4), { "seattle|e f|INFO": { id: "three", at: 3 } });
  assert.deepEqual(readChoices({ "seattle|a b|INFO": { id: "x", at: 1 }, "__proto__": { id: "y", at: 1 }, "mars|a|B": { id: "z", at: 1 }, "tacoma|q|T": { id: 5 } }),
    { "seattle|a b|INFO": { id: "x", at: 1 } });
  assert.deepEqual(readChoices("nope"), {});
  const ambiguous: RatingResult = { status: "ambiguous", source: "rmp", candidates: [professor("a"), professor("b")] };
  assert.equal(chosenProfessor(ambiguous, "b")?.id, "b");
  assert.equal(chosenProfessor(ambiguous, "gone"), undefined);
  assert.equal(chosenProfessor(matched, "a"), undefined);
});
