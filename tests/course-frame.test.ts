import assert from "node:assert/strict";
import test from "node:test";
import { embeddedIn, MYPLAN_ORIGIN, signInUrl } from "../src/course-frame.ts";

const origin = "https://uwclassmate.com";

test("sign-in links in the embedded course page open in a new tab", () => {
  assert.equal(signInUrl("/sign-in", origin), "https://uwclassmate.com/sign-in");
  assert.equal(signInUrl("https://uwclassmate.com/sign-up/verify", origin), "https://uwclassmate.com/sign-up/verify");
  assert.equal(signInUrl("/api/auth/uw/start?return_to=%2FCourseDetail%2FCSE457", origin),
    "https://uwclassmate.com/api/auth/uw/start?return_to=%2FCourseDetail%2FCSE457");
});

test("other links keep navigating inside the course frame", () => {
  assert.equal(signInUrl("/CourseDetail/CSE457", origin), null);
  assert.equal(signInUrl("/sign-in-help", origin), null);
  assert.equal(signInUrl("https://evil.example/sign-in", origin), null);
  assert.equal(signInUrl("http://[bad", origin), null);
});

test("only a frame whose direct parent is MyPlan opens sign-in in a new tab", () => {
  const production = [MYPLAN_ORIGIN];
  const local = [MYPLAN_ORIGIN, "http://localhost:3011", "http://127.0.0.1:3011"];
  assert.equal(embeddedIn(false, ["https://myplan.uw.edu"], production), true);
  assert.equal(embeddedIn(true, [], production), false);
  assert.equal(embeddedIn(false, ["https://evil.example"], production), false);
  assert.equal(embeddedIn(false, ["https://evil.example", "https://myplan.uw.edu"], production), false);
  assert.equal(embeddedIn(false, ["null"], production), false);
  assert.equal(embeddedIn(false, undefined, production), false);
  // The local demo origin is accepted only by the local build.
  assert.equal(embeddedIn(false, ["http://127.0.0.1:3011"], production), false);
  assert.equal(embeddedIn(false, ["http://127.0.0.1:3011"], local), true);
  assert.equal(embeddedIn(false, ["http://localhost:3011"], local), true);
});
