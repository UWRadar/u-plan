import { campusFromCourse, courseCode, matchProfessor, normalizeName, searchUrl, type Campus, type RatingResult } from "./model";
import { mountBadge, mountCoursePanel, mountRatingHeadings, type CoursePanel, type Layout, type Lookup, type RatingSource } from "./panel";
import { readLanguage, type Language } from "./language";
import {
  AUTO_LOAD_LIMIT, autoLoadKeys, choiceKey, createLookupStore, lookupKey, readChoices, sectionKind, withChoice,
  type Choices, type LookupRequest,
} from "./lookups";
import { courseUrl, matchClubProfessor, type ClubProfessor, type CourseStats, type StatsResult } from "./stats";

const demo = __LOCAL_BUILD__ && ["localhost", "127.0.0.1"].includes(location.hostname) && location.pathname === "/demo/";
const lookup: Lookup = async (name, campus, course) => {
  if (__LOCAL_BUILD__ && demo) {
    if (document.querySelector<HTMLElement>("main")?.dataset.uPlanSource !== "live") {
      const { DEMO_PROFESSORS } = await import("./demo-data");
      const result = matchProfessor(name, campus, DEMO_PROFESSORS, "demo");
      if (course) result.candidates = result.candidates.map(p => ({ ...p, courseRating: {
        code: course, status: "available", rating: 3.8, difficulty: 2.4, count: 6, partial: false,
      } }));
      return result;
    }
    const response = await fetch(`/api/ratings?${new URLSearchParams({ name, campus, ...(course ? { course } : {}) })}`, { credentials: "omit" });
    return response.ok ? await response.json() as RatingResult : { status: "unavailable", source: "rmp", candidates: [] };
  }
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return { status: "disabled", source: "rmp", candidates: [] };
  return await chrome.runtime.sendMessage({ type: "lookup", name, campus, course }) as RatingResult;
};

async function loadStats(code: string): Promise<StatsResult> {
  if (__LOCAL_BUILD__ && demo) {
    const { demoCourseStats } = await import("./demo-data");
    return demoCourseStats(code);
  }
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return { status: "unavailable" };
  try {
    const result = await chrome.runtime.sendMessage({ type: "course-stats", code }) as StatsResult | undefined;
    return result?.status === "found" || result?.status === "missing" ? result : { status: "unavailable" };
  } catch { return { status: "unavailable" }; }
}

const isCampus = (value: unknown): value is Campus => value === "seattle" || value === "bothell" || value === "tacoma";
let ready = false;
let preferredCampus: Campus = "seattle";
let language: Language = "zh";
let liveRatings = false;
/** A lookup reported "disabled": the RMP host permission was removed outside the options page. */
let rmpRevoked = false;
let choices: Choices = {};
const stats = new Map<string, StatsResult | "pending">();
const autoLoaded = new Map<string, Set<string>>();
let store = createLookupStore(runLookup);

async function runLookup(request: LookupRequest): Promise<RatingResult> {
  const result = await lookup(request.name, request.campus, request.course);
  if (!demo && result?.status === "disabled" && !rmpRevoked) { rmpRevoked = true; schedule(); }
  return result ?? { status: "unavailable", source: "rmp", candidates: [] };
}

function ratingSource(request: LookupRequest): RatingSource {
  const key = lookupKey(request.name, request.campus, request.course);
  const remembered = choiceKey(request.name, request.campus, request.course);
  if (store.state(key).chosen === undefined && choices[remembered]) store.choose(key, choices[remembered].id);
  const current = store;
  return {
    state: () => current.state(key),
    load: urgent => { void current.load(key, request, urgent); },
    subscribe: listener => current.subscribe(key, listener),
    choose: id => {
      current.choose(key, id);
      choices = withChoice(choices, remembered, id, Date.now());
      if (typeof chrome !== "undefined" && chrome.storage?.local) void chrome.storage.local.set({ rmpChoices: choices });
    },
  };
}

function requestStats(code: string): CourseStats | null {
  const known = stats.get(code);
  if (known === "pending") return null;
  if (known) return known.status === "found" ? known.stats : null;
  stats.set(code, "pending");
  void loadStats(code).then(result => { stats.set(code, result); schedule(); });
  return null;
}

// Try the selectors in priority order; a combined selector would return the first h1 in the document.
function courseHeading(): string | null {
  for (const selector of [".cdpCourseDetails h1", "main h1", "h1"]) {
    const text = document.querySelector(selector)?.textContent ?? "";
    if (courseCode(text)) return text;
  }
  return null;
}

let panel: (CoursePanel & { key: string }) | null = null;
type Rows = { signature: string; nodes: Element[]; added: HTMLElement[]; badges: HTMLElement[] };
let rows: Rows = { signature: "", nodes: [], added: [], badges: [] };
const expandedSpans = new Map<HTMLTableCellElement, number>();

function originalSpan(cell: HTMLTableCellElement) {
  const span = expandedSpans.get(cell);
  return span !== undefined && cell.colSpan === span + 1 ? span : cell.colSpan;
}

function clearRows() {
  for (const badge of rows.badges) { badge.dispatchEvent(new Event("u-plan-dispose")); badge.remove(); }
  rows.added.forEach(element => element.remove());
  // Panel badges live in a shadow root, so this only finds row widgets.
  document.querySelectorAll("[data-u-plan-badge], [data-u-plan-rating-cell]").forEach(element => {
    element.dispatchEvent(new Event("u-plan-dispose")); element.remove();
  });
  for (const [cell, span] of expandedSpans) {
    if (cell.colSpan === span + 1) cell.colSpan = span;
  }
  expandedSpans.clear();
  rows = { signature: "", nodes: [], added: [], badges: [] };
}

function teardown() {
  clearRows();
  panel?.dispose();
  panel = null;
}

/** Text of each cell in the instructor's row, except the instructor cell, with text nodes kept apart. */
function rowTexts(node: Element): string[] {
  const cell = node.closest("td");
  const row = cell?.closest("tr");
  if (!row) return [];
  return Array.from(row.cells).filter(other => other !== cell && !other.hasAttribute("data-u-plan-rating-cell")).map(other => {
    const parts: string[] = [];
    const walker = document.createTreeWalker(other, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) parts.push(walker.currentNode.textContent ?? "");
    return parts.join(" ");
  });
}

const INSTRUCTOR_SELECTOR = ".instructor a, .instructors a, .instructor-name, .cdpInstructor a, td.instructor, td.instructors, .cdpCourseDetails td .mb-1";

function inject() {
  if (!ready) return;
  const heading = courseHeading();
  const code = heading ? courseCode(heading) : null;
  if (!heading || !code) { teardown(); return; }
  const details = document.querySelector(".cdpCourseDetails");
  if (!details) return;
  const ratingTables = new Set<HTMLTableElement>();
  const ratingCells = new Map<HTMLTableCellElement, "heading" | "scores" | "span">();
  for (const table of details.querySelectorAll("table")) {
    const header = table.tHead?.rows[0];
    if (!header || table.tHead?.rows.length !== 1) continue;
    const tableRows = Array.from(table.rows, row => Array.from(row.cells).filter(cell => !cell.hasAttribute("data-u-plan-rating-cell")));
    if (tableRows.some(row => row.some(cell => cell.rowSpan !== 1))) continue;
    let instructorColumn = 0;
    const headingCell = tableRows[0].find(cell => {
      if (/^instructors?$/i.test(cell.textContent?.trim() ?? "") && originalSpan(cell) === 1) return true;
      instructorColumn += originalSpan(cell);
      return false;
    });
    if (!headingCell) continue;
    ratingTables.add(table);
    ratingCells.set(headingCell, "heading");
    for (const row of tableRows.slice(1)) {
      let column = 0;
      for (const cell of row) {
        const span = originalSpan(cell);
        if (column + span > instructorColumn) {
          ratingCells.set(cell, span === 1 ? "scores" : "span");
          break;
        }
        column += span;
      }
    }
  }
  // A name per DOM node handles team-taught sections without joining names.
  // The data-* hooks exist only for the local demo page; production reads MyPlan's own markup.
  const selector = __LOCAL_BUILD__ && demo ? `[data-instructor-name], ${INSTRUCTOR_SELECTOR}` : INSTRUCTOR_SELECTOR;
  const candidates = Array.from(document.querySelectorAll<HTMLElement>(selector))
    .filter(node => {
      if (node.closest("#u-plan-combined")) return false;
      const table = node.closest("table");
      const cell = node.closest("td");
      return !table || !ratingTables.has(table) || (cell && ratingCells.get(cell) === "scores");
    });
  const nodes = candidates.filter(node => !candidates.some(other => other !== node && node.contains(other)));
  const instructors = nodes.map(node => ({
    node,
    name: ((__LOCAL_BUILD__ && demo ? node.dataset.instructorName : undefined) ?? node.innerText ?? node.textContent ?? "").trim(),
  })).filter(({ name }) => name.length >= 3 && name.length <= 100 && !/^(?:staff|tba|to be announced)$/i.test(name))
    .map(instructor => ({ ...instructor, kind: sectionKind(rowTexts(instructor.node)) }));

  const demoCampus = __LOCAL_BUILD__ && demo ? document.querySelector<HTMLElement>("[data-u-plan-campus]")?.dataset.uPlanCampus : undefined;
  const campus: Campus = isCampus(demoCampus) ? demoCampus : campusFromCourse(heading) ?? preferredCampus;
  const liveDemo = demo && document.querySelector<HTMLElement>("main")?.dataset.uPlanSource === "live";
  const rmp = demo || (liveRatings && !rmpRevoked);
  const clubStats = requestStats(code);
  const clubMatches = new Map<string, ClubProfessor | null>();
  const clubFor = (name: string) => {
    if (!clubMatches.has(name)) clubMatches.set(name, clubStats ? matchClubProfessor(name, clubStats.professors) : null);
    return clubMatches.get(name)!;
  };
  const layout: Layout = { rmp, club: instructors.some(({ name }) => clubFor(name)) };
  const clubUrl = clubStats?.url ?? null;
  // One lookup per distinct (normalized) name, sent with the first spelling on the page.
  const people = new Map<string, string>();
  for (const { name } of instructors) if (!people.has(normalizeName(name))) people.set(normalizeName(name), name);
  const requestFor = (name: string): LookupRequest => ({ name: people.get(normalizeName(name)) ?? name, campus, course: code });
  const badge = (name: string, inColumn: Layout | null) => mountBadge({
    name, campus, course: code, language, demo, rmp, club: clubFor(name), clubUrl, layout: inColumn,
    ratings: ratingSource(requestFor(name)),
  });

  // The panel and its review iframe stay mounted while the course and language are unchanged.
  const panelKey = JSON.stringify([code, language]);
  if (panel?.key !== panelKey) {
    panel?.dispose();
    const frameUrl = __LOCAL_BUILD__ && demo ? `/demo/course-review.html?course=${encodeURIComponent(code)}` : courseUrl(code);
    panel = { ...mountCoursePanel(code, language, demo, frameUrl, frameUrl), key: panelKey };
  }
  if (panel.host.parentElement !== details) details.append(panel.host);
  panel.setStats(clubStats);
  panel.setNote(rmp, liveDemo);

  // Row widgets are rebuilt when their inputs change or MyPlan removed any of them.
  const signature = JSON.stringify([code, campus, language, liveDemo, layout,
    instructors.map(({ name }) => [name, clubFor(name)?.name ?? null]),
    Array.from(ratingCells, ([cell, kind]) => [kind, originalSpan(cell)])]);
  const currentNodes = [...ratingCells.keys(), ...instructors.map(({ node }) => node)];
  const intact = rows.added.every(element => element.isConnected) && rows.badges.every(element => element.isConnected) &&
    [...expandedSpans].every(([cell, span]) => cell.isConnected && cell.colSpan === span + 1);
  const sameNodes = currentNodes.length === rows.nodes.length && currentNodes.every((node, index) => node === rows.nodes[index]);
  if (signature !== rows.signature || !sameNodes || !intact) {
    clearRows();
    rows = { signature, nodes: currentNodes, added: [], badges: [] };
    // With RMP off and no club stats for anyone, add no column at all.
    if (layout.club || layout.rmp) {
      const scoreCells = new Map<HTMLTableCellElement, HTMLTableCellElement>();
      for (const [cell, kind] of ratingCells) {
        if (kind === "span") {
          expandedSpans.set(cell, cell.colSpan);
          cell.colSpan++;
          continue;
        }
        const added = document.createElement(kind === "heading" ? "th" : "td");
        added.dataset.uPlanRatingCell = "";
        if (kind === "heading") {
          added.scope = "col";
          added.append(mountRatingHeadings(language, layout));
        } else {
          scoreCells.set(cell, added);
        }
        cell.after(added);
        rows.added.push(added);
      }
      for (const { node, name } of instructors) {
        if (!rmp && !clubFor(name)) continue;
        const instructorCell = node.closest("td");
        const scoreCell = instructorCell && scoreCells.get(instructorCell);
        const element = badge(name, scoreCell ? layout : null);
        rows.badges.push(element);
        if (scoreCell) {
          const line = document.createElement("div");
          line.append(element);
          scoreCell.append(line);
        } else if (node.tagName === "TD") node.append(element);
        else node.insertAdjacentElement("afterend", element);
      }
    }
  }

  // One professor-tab entry per distinct name.
  panel.setProfessors(JSON.stringify([campus, rmp, liveDemo, Boolean(clubStats), [...people.values()].map(name => [name, clubFor(name)?.name ?? null])]),
    () => [...people.values()].map(name => ({ name, badge: rmp || clubFor(name) ? badge(name, null) : null, searchHref: searchUrl(name, campus) })));

  // Only a few lookups start without a click; lecture instructors go first.
  if (rmp) {
    const scope = `${code}|${campus}`;
    const started = autoLoaded.get(scope) ?? new Set<string>();
    autoLoaded.set(scope, started);
    const limit = demo ? Infinity : AUTO_LOAD_LIMIT;
    for (const key of autoLoadKeys(instructors.map(({ name, kind }) => ({ key: lookupKey(name, campus, code), kind })), limit)) {
      if (started.has(key) || started.size >= limit) continue;
      started.add(key);
      const request = requestFor(instructors.find(({ name }) => lookupKey(name, campus, code) === key)!.name);
      void store.load(key, request);
    }
  }
}

let scheduled: ReturnType<typeof setTimeout>;
function schedule() { clearTimeout(scheduled); scheduled = setTimeout(inject, 150); }

// The standalone local page and an unpacked extension can both load this file.
// Claim the document once to avoid two observers rebuilding the same widgets.
if (!document.documentElement.hasAttribute("data-u-plan-initialized")) {
  document.documentElement.setAttribute("data-u-plan-initialized", "2");
  document.querySelector("iframe#u-plan")?.remove();
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, characterData: true });
  window.addEventListener("hashchange", schedule);
  window.addEventListener("popstate", schedule);
  if (!demo && typeof chrome !== "undefined" && chrome.storage?.local) {
    const keys = ["preferredCampus", "uiLanguage", "liveRatingsEnabled"];
    const applySettings = (settings: { preferredCampus?: unknown; uiLanguage?: unknown; liveRatingsEnabled?: unknown }) => {
      preferredCampus = isCampus(settings.preferredCampus) ? settings.preferredCampus : "seattle";
      language = readLanguage(settings.uiLanguage);
      const live = settings.liveRatingsEnabled === true;
      if (live !== liveRatings) {
        // Start over so earlier "disabled" results don't stick after RMP is turned on.
        liveRatings = live;
        rmpRevoked = false;
        store = createLookupStore(runLookup);
        autoLoaded.clear();
        rows.signature = "";
      }
      ready = true;
      schedule();
    };
    void chrome.storage.local.get([...keys, "rmpChoices"]).then(settings => {
      choices = readChoices(settings.rmpChoices);
      applySettings(settings);
    }, () => { ready = true; schedule(); });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !keys.some(key => changes[key])) return;
      void chrome.storage.local.get(keys).then(applySettings);
    });
  } else {
    ready = true;
    inject();
  }
}
