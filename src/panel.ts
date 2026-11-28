import css from "./widget.css";
import { copy, type Language } from "./language";
import { CAMPUSES, ratingTone, professorUrl, searchUrl, type Campus, type Professor, type RatingResult } from "./model";
import { chosenProfessor, type LookupState } from "./lookups";
import type { ClubMetrics, ClubProfessor, CourseStats } from "./stats";

export type Lookup = (name: string, campus: Campus, course?: string) => Promise<RatingResult>;
/** Which values the injected table column shows. */
export type Layout = { club: boolean; rmp: boolean };

/** A badge's view of the shared lookup entry for its instructor. */
export type RatingSource = {
  state(): LookupState;
  load(urgent: boolean): void;
  subscribe(listener: () => void): () => void;
  choose(id: string | undefined): void;
};

export type BadgeOptions = {
  name: string;
  campus: Campus;
  course: string;
  language: Language;
  demo: boolean;
  /** Live (or local sample) RMP lookups are on. */
  rmp: boolean;
  /** This instructor's 课友 stats for the course, if the club has any. */
  club: ClubProfessor | null;
  /** Set when the course's 课友 stats loaded, so a missing instructor can say so. */
  clubUrl: string | null;
  /** Column layout when the badge sits in the injected table column. */
  layout: Layout | null;
  ratings: RatingSource;
};

let nextId = 0;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function style(root: ShadowRoot) { root.append(el("style", "", css)); }
function link(label: string, href: string, className = "profile") {
  const a = el("a", className, label);
  a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer";
  return a;
}
const one = (value: number | null) => value === null ? "—" : value.toFixed(1);
const gpa = (value: number | null) => value === null ? "—" : value.toFixed(2);

function ratingLabels(language: Language) {
  return language === "en" ? ["Rating", "Difficulty", "Course"] : ["评分", "难度", "本课"];
}
function clubLabel(language: Language) { return copy(language, "课友 GPA", "Club GPA"); }

function columns(layout: Layout, language: Language) {
  return [...(layout.club ? ["64px"] : []), ...(layout.rmp ? (language === "en" ? ["42px", "56px", "42px"] : ["40px", "40px", "40px"]) : [])].join(" ");
}

export function mountRatingHeadings(language: Language, layout: Layout): HTMLElement {
  const host = el("span");
  host.lang = language;
  const root = host.attachShadow({ mode: "open" });
  style(root);
  const headings = el("span", "table-ratings rating-headings");
  headings.style.gridTemplateColumns = columns(layout, language);
  if (layout.club) headings.append(el("span", "", clubLabel(language)));
  if (layout.rmp) headings.append(...ratingLabels(language).map(label => el("span", "", label)));
  root.append(headings);
  return host;
}

/** Club metrics as popover tiles: review count, GPA, workload and grading difficulty. */
function clubTiles(m: ClubMetrics, language: Language): HTMLElement {
  const t = (zh: string, en: string) => copy(language, zh, en);
  const stats = el("div", "stats club-tiles");
  for (const [label, value, tone] of [
    [t("课评", "Reviews"), m.reviewCount === null ? "—" : String(m.reviewCount), ""],
    [t("平均 GPA", "Avg. GPA"), gpa(m.averageGPA), ""],
    [t("工作量", "Workload"), one(m.workload), ratingTone(m.workload, true)],
    [t("给分难度", "Grading"), one(m.grading), ratingTone(m.grading, true)],
  ] as const) {
    const tile = el("div", `metric ${tone}`);
    tile.append(el("span", "", label), el("strong", "", value));
    stats.append(tile);
  }
  return stats;
}

export function mountBadge(options: BadgeOptions): HTMLElement {
  const { name, campus, course, language, demo, rmp, club, clubUrl, layout, ratings } = options;
  const t = (zh: string, en: string) => copy(language, zh, en);
  const [ratingLabel, difficultyLabel, courseRatingLabel] = ratingLabels(language);
  const host = el("span");
  host.dataset.uPlanBadge = "";
  host.lang = language;
  const root = host.attachShadow({ mode: "open" });
  style(root);
  const button = el("button", "badge");
  button.type = "button";
  button.setAttribute("aria-expanded", "false");
  const popup = el("div", "popup");
  popup.id = `u-plan-professor-${++nextId}`;
  popup.tabIndex = -1;
  popup.setAttribute("role", "dialog");
  popup.setAttribute("aria-label", t(`${name} 的课友统计与教授评分`, `${name}: club stats and ratings`));
  button.setAttribute("aria-controls", popup.id);
  // The popover top layer prevents course-table overflow from clipping cards.
  if (typeof popup.showPopover === "function") popup.setAttribute("popover", "manual");
  root.append(button, popup);
  let open = false;
  let above = false;
  const hide = () => {
    open = false;
    if (popup.hasAttribute("popover") && popup.matches(":popover-open")) popup.hidePopover();
    popup.classList.remove("open"); button.setAttribute("aria-expanded", "false");
    document.removeEventListener("keydown", escape);
    document.removeEventListener("pointerdown", outside);
    window.removeEventListener("scroll", position, true);
    window.removeEventListener("resize", fitPopup);
  };
  const dismiss = () => { hide(); button.focus({ preventScroll: true }); };
  const escape = (event: KeyboardEvent) => { if (event.key === "Escape") dismiss(); };
  const outside = (event: PointerEvent) => { if (!event.composedPath().includes(host)) hide(); };

  function position() {
    const rect = button.getBoundingClientRect();
    popup.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - popup.offsetWidth - 12))}px`;
    popup.style.top = `${above ? rect.top - popup.offsetHeight - 9 : rect.bottom + 9}px`;
  }

  function fitPopup() {
    const rect = button.getBoundingClientRect();
    if (rect.bottom > 0 && rect.top < window.innerHeight) {
      popup.style.maxHeight = "";
      const spaceBelow = window.innerHeight - rect.bottom;
      above = spaceBelow < popup.offsetHeight + 21 && rect.top > spaceBelow;
      const availableHeight = (above ? rect.top : spaceBelow) - 21;
      popup.style.maxHeight = `${Math.max(0, availableHeight)}px`;
    }
    position();
  }

  /** The professor whose RMP scores are shown: a unique match or the remembered choice. */
  function shownProfessor(state: LookupState): Professor | undefined {
    if (state.result?.status === "matched") return state.result.candidates[0];
    return chosenProfessor(state.result, state.chosen);
  }

  function courseLabel(p: Professor) {
    const result = p.courseRating;
    if (!result || result.status === "unavailable") return t("本课程评分暂不可用", "Course rating unavailable");
    if (!result.count) return result.partial ? t("已读取评价中暂无本课程记录", "No course reviews in the data loaded") : t("暂无本课程评价", "No course reviews");
    return t(`${result.partial ? "部分数据 · " : ""}${result.count} 条本课程评价`, `${result.partial ? "Partial data · " : ""}${result.count} course ${result.count === 1 ? "review" : "reviews"}`);
  }

  function value(label: string, text: string, tone: string) {
    const cell = el("span", "inline-metric");
    cell.append(el("span", "metric-label", label), el("strong", `rating-value ${tone}`, text));
    return cell;
  }

  function clubCell() {
    if (!club) return value(clubLabel(language), "—", "missing");
    const cell = value(clubLabel(language), gpa(club.averageGPA), "club");
    if (club.reviewCount !== null) cell.querySelector(".rating-value")?.append(el("small", "", `(${club.reviewCount})`));
    return cell;
  }

  function statusText(state: LookupState): string {
    if (state.phase === "loading") return t("读取中…", "Loading…");
    if (state.phase === "failed") return state.result?.limited ? "RMP ↻" : "RMP ↗";
    if (state.result?.status === "ambiguous") return t("确认教授", "Choose professor");
    if (state.result?.status === "not-found") return t("暂无匹配", "No match");
    return "RMP ↗";
  }

  function renderTrigger(state: LookupState) {
    const p = rmp ? shownProfessor(state) : undefined;
    const courseResult = p?.courseRating;
    const courseScore = courseResult?.status === "available" ? courseResult.rating : null;
    const overallScore = p?.ratingCount ? p.rating : null;
    const overallDifficulty = p?.ratingCount ? p.difficulty : null;
    const parts: HTMLElement[] = [];
    const described: string[] = [name];
    if (layout ? layout.club : club) {
      parts.push(clubCell());
      described.push(club
        ? t(`课友 ${club.reviewCount ?? "—"} 条课评 · 平均 GPA ${gpa(club.averageGPA)}`, `${club.reviewCount ?? "—"} club reviews · average GPA ${gpa(club.averageGPA)}`)
        : t("暂无课友统计", "No club stats"));
      if (!layout && club) parts.push(value(t("课评", "Reviews"), club.reviewCount === null ? "—" : String(club.reviewCount), "club"));
    }
    if (rmp && p) {
      parts.push(
        value(ratingLabel, one(overallScore), ratingTone(overallScore)),
        value(difficultyLabel, one(overallDifficulty), ratingTone(overallDifficulty, true)),
        value(courseRatingLabel, one(courseScore), ratingTone(courseScore)),
      );
      if (courseResult?.partial && courseScore !== null) parts.at(-1)?.querySelector(".rating-value")?.append(el("sup", "", "*"));
      described.push(`${t("总体评分", "Overall rating")} ${one(overallScore)} · ${difficultyLabel} ${one(overallDifficulty)} · ${course} ${ratingLabel} ${one(courseScore)} · ${courseLabel(p)}`);
    } else if (rmp) {
      parts.push(el("span", "rmp-status", statusText(state)));
      described.push(state.phase === "idle" ? t("点击读取 RMP 评分", "Select to load RMP ratings") : statusText(state));
    }
    button.className = layout ? "badge rating-strip table-ratings" : "badge rating-strip";
    button.style.gridTemplateColumns = layout ? columns(layout, language) : "";
    button.replaceChildren(...parts);
    button.setAttribute("aria-label", `${described.join(" · ")} · ${t("查看详情", "View details")}`);
  }

  function clubSection(): HTMLElement | null {
    if (!clubUrl && !club) return null;
    const section = el("section", "section");
    section.append(el("p", "eyebrow", t(`华大课友 · ${course}`, `UW Classmates · ${course}`)));
    if (club) {
      section.append(clubTiles(club, language));
      if (club.latestTerm) section.append(el("p", "sub", t(`最近评价：${club.latestTerm}`, `Latest review: ${club.latestTerm}`)));
    } else {
      section.append(el("p", "help", t("课友暂无这位教授在本课的统计。", "No club reviews for this instructor in this course yet.")));
    }
    if (clubUrl) section.append(link(t("在华大课友查看本课课评 ↗", "Read course reviews on UW Classmates ↗"), clubUrl, "text-link"));
    return section;
  }

  function professorSummary(section: HTMLElement, p: Professor, source: "demo" | "rmp", chosen: boolean) {
    const courseResult = p.courseRating;
    const courseScore = courseResult?.status === "available" ? courseResult.rating : null;
    const courseDifficulty = courseResult?.status === "available" ? courseResult.difficulty : null;
    const overallScore = p.ratingCount ? p.rating : null;
    const overallDifficulty = p.ratingCount ? p.difficulty : null;
    const overall = t("总体评分", "Overall rating");
    const courseFirst = courseScore !== null;
    section.append(el("p", "sub", `${p.firstName} ${p.lastName} · ${CAMPUSES[campus].label}${p.department ? ` · ${p.department}` : ""}`));
    const summary = el("div", "score-summary");
    function scoreRow(label: string, score: number | null, difficulty = false) {
      const row = el("div", "summary");
      const caption = el("div", "count");
      caption.append(el("strong", "", label));
      row.append(el("div", `score ${ratingTone(score, difficulty)}`, one(score)), caption);
      summary.append(row);
      return caption;
    }
    if (courseFirst) {
      scoreRow(t(`${course} 评分`, `${course} rating`), courseScore).append(el("span", "", courseLabel(p)));
      scoreRow(t(`${course} 难度`, `${course} difficulty`), courseDifficulty, true);
    } else {
      const caption = scoreRow(overall, overallScore);
      caption.append(el("span", "", t(`${p.ratingCount} 条评价`, `${p.ratingCount} ${p.ratingCount === 1 ? "review" : "reviews"}`)));
      caption.append(el("div", "", courseLabel(p)));
    }
    section.append(summary);
    const stats = el("div", "stats");
    const details = [
      { label: t("总体难度", "Overall difficulty"), text: one(overallDifficulty), tone: ratingTone(overallDifficulty, true) },
      { label: t("愿意再选", "Would take again"), text: p.wouldTakeAgain === null ? "—" : `${Math.round(p.wouldTakeAgain)}%`, tone: "" },
    ];
    if (courseFirst) details.unshift({ label: overall, text: one(overallScore), tone: ratingTone(overallScore) });
    for (const { label, text, tone } of details) {
      const detail = el("div", `metric ${tone}`);
      detail.append(el("span", "", label), el("strong", "", text));
      stats.append(detail);
    }
    section.append(stats);
    if (chosen) {
      const again = el("button", "text-button", t("不是这位？重新选择", "Not this professor? Choose again"));
      again.type = "button";
      again.addEventListener("click", () => ratings.choose(undefined));
      section.append(again);
    }
    section.append(link(source === "demo" ? t("在 RMP 搜索此姓名 ↗", "Search this name on RMP ↗") : t("查看 RMP 完整评价 ↗", "View all reviews on RMP ↗"), source === "demo" ? searchUrl(name, campus) : professorUrl(p)));
  }

  function rmpSection(state: LookupState): HTMLElement {
    const section = el("section", "section");
    const result = state.result;
    section.append(el("p", "eyebrow", demo && result?.source !== "rmp" ? t("示例 RMP 数据", "Sample RMP data") : "Rate My Professors"));
    const help = (zh: string, en: string) => section.append(el("p", "help", t(zh, en)));
    const searchLink = () => section.append(link(t("在 RMP 搜索 ↗", "Search on RMP ↗"), searchUrl(name, campus)));
    if (!rmp || result?.status === "disabled") {
      help("实时 RMP 评分未开启。可在插件设置中开启，或直接在 RMP 搜索。", "Live RMP ratings are off. Turn them on in extension settings or search RMP directly.");
      if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
        const settings = el("button", "options", t("打开插件设置", "Open extension settings")); settings.type = "button";
        settings.addEventListener("click", () => { void chrome.runtime.sendMessage({ type: "open-options" }); });
        section.append(settings);
      }
      searchLink();
      return section;
    }
    const shown = shownProfessor(state);
    if (shown && result) {
      professorSummary(section, shown, result.source, result.status === "ambiguous");
    } else if (state.phase === "idle" || state.phase === "loading") {
      help("正在读取教授评分…", "Loading professor ratings…");
    } else if (state.phase === "failed") {
      if (result?.limited) help("RMP 查询次数暂时用完了。约一分钟后重新打开即可重试。", "Too many RMP lookups right now. Reopen this in about a minute to try again.");
      else help("暂时无法读取评分，重新打开可重试，也可以查看 RMP 原站。", "Ratings are temporarily unavailable. Reopen to try again, or open RMP.");
      searchLink();
    } else if (result?.status === "ambiguous") {
      help("找到多个可能的同名教授，请核对院系后选择。插件会记住你的选择。", "Several professors match this name. Check the department before choosing. Your choice is remembered.");
      for (const p of result.candidates) {
        const choice = el("button", "choice", `${p.firstName} ${p.lastName}`);
        choice.type = "button"; choice.append(el("small", "", `${p.department} · ${CAMPUSES[campus].label}`));
        choice.addEventListener("click", () => ratings.choose(p.id));
        section.append(choice);
      }
      searchLink();
    } else {
      help("未在所选校区找到可靠匹配。", "No reliable match at the selected campus.");
      searchLink();
    }
    if (result?.source === "demo") section.append(el("p", "source demo", t("当前为本地示例数据，未请求 RMP。", "The local preview uses sample data.")));
    return section;
  }

  function renderPopup(state: LookupState) {
    const close = el("button", "dismiss", "×"); close.type = "button";
    close.setAttribute("aria-label", t("关闭", "Close")); close.addEventListener("click", dismiss);
    const parts: HTMLElement[] = [close, el("p", "eyebrow", demo ? t("本地交互预览", "Local preview") : t("授课教授", "Instructor")), el("h3", "", name)];
    const clubPart = clubSection();
    if (clubPart) parts.push(clubPart);
    parts.push(rmpSection(state));
    popup.replaceChildren(...parts);
  }

  function update() {
    const state = ratings.state();
    renderTrigger(state);
    renderPopup(state);
    if (open) {
      fitPopup();
      if (!root.activeElement) popup.focus({ preventScroll: true });
    }
  }

  function show() {
    open = true;
    above = false;
    popup.classList.add("open");
    if (popup.hasAttribute("popover") && !popup.matches(":popover-open")) popup.showPopover();
    button.setAttribute("aria-expanded", "true");
    document.addEventListener("keydown", escape);
    document.addEventListener("pointerdown", outside);
    // Follow the button through both page scrolling and nested course-table scrolling.
    window.addEventListener("scroll", position, { capture: true, passive: true });
    window.addEventListener("resize", fitPopup);
    // Opening loads this instructor, or retries a lookup that failed.
    const phase = ratings.state().phase;
    if (rmp && (phase === "idle" || phase === "failed")) ratings.load(true);
    fitPopup();
    popup.focus({ preventScroll: true });
  }
  button.addEventListener("click", () => { if (open) dismiss(); else show(); });
  const unsubscribe = ratings.subscribe(update);
  host.addEventListener("u-plan-dispose", () => { hide(); unsubscribe(); });
  const initial = ratings.state();
  renderTrigger(initial);
  renderPopup(initial);
  return host;
}

export type ProfessorItem = { name: string; badge: HTMLElement | null; searchHref: string };

export type CoursePanel = {
  host: HTMLElement;
  /** Updates the header stats and the uwclassmate.com fallback link. */
  setStats(stats: CourseStats | null): void;
  setNote(rmp: boolean, liveDemo: boolean): void;
  /** Rebuilds the professor tab only when `signature` changes. */
  setProfessors(signature: string, items: () => ProfessorItem[]): void;
  dispose(): void;
};

export function mountCoursePanel(code: string, language: Language, demo: boolean, frameUrl: string, fallbackUrl: string): CoursePanel {
  const t = (zh: string, en: string) => copy(language, zh, en);
  const host = el("section"); host.id = "u-plan-combined"; host.lang = language;
  const root = host.attachShadow({ mode: "open" }); style(root);
  const panel = el("section", "combined");
  const bar = el("div", "bar");
  const brand = el("div", "brand", t("华大课友 · U Plan", "UW Classmates · U Plan"));
  brand.append(el("small", "", `${code} · ${t("课友课评与授课教授", "Course reviews and instructors")}${demo ? t(" · 本地示例预览", " · Local preview") : ""}`));
  const courseStats = el("div", "club-stats");
  courseStats.hidden = true;
  brand.append(courseStats);
  const tabs = el("div", "tabs"); tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", t("课程与教授信息", "Course and professor information"));
  const reviews = el("div", "body"); reviews.id = "u-plan-reviews"; reviews.setAttribute("role", "tabpanel");
  const frame = el("iframe", "course-frame"); frame.title = t(`${code} 华大课友课程评价`, `UW Classmates reviews for ${code}`);
  // No top navigation: the embedded page can't redirect MyPlan. Popups escape the sandbox
  // so the sign-in tab opened by course-frame.ts works normally.
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox");
  frame.loading = "lazy"; frame.referrerPolicy = "no-referrer";
  frame.src = frameUrl;
  const fallback = el("p", "frame-fallback", t("课评没有加载出来？", "Reviews not loading? "));
  const fallbackLink = link(t("在 uwclassmate.com 打开 ↗", "Open on uwclassmate.com ↗"), fallbackUrl, "text-link");
  fallback.append(fallbackLink);
  reviews.append(frame, fallback);
  const professors = el("div", "prof-list"); professors.id = "u-plan-professors"; professors.setAttribute("role", "tabpanel"); professors.hidden = true;
  const tabButtons: HTMLButtonElement[] = [];
  for (const [index, label] of [t("课友课程评价", "Course reviews"), t("授课教授", "Instructors")].entries()) {
    const tab = el("button", "", label); tab.type = "button"; tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(index === 0)); tab.tabIndex = index === 0 ? 0 : -1;
    const id = index === 0 ? reviews.id : professors.id;
    tab.id = `${id}-tab`; tab.setAttribute("aria-controls", id);
    (index === 0 ? reviews : professors).setAttribute("aria-labelledby", tab.id);
    tab.addEventListener("click", () => {
      for (const [i, button] of tabButtons.entries()) { button.setAttribute("aria-selected", String(i === index)); button.tabIndex = i === index ? 0 : -1; }
      reviews.hidden = index !== 0; professors.hidden = index === 0;
    });
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const target = event.key === "Home" ? 0 : event.key === "End" ? 1 : index === 0 ? 1 : 0;
      tabButtons[target].click(); tabButtons[target].focus();
    });
    tabButtons.push(tab); tabs.append(tab);
  }
  bar.append(brand, tabs);
  const note = el("p", "note");
  panel.append(bar, reviews, professors, note);
  root.append(panel);

  let statsKey: string | undefined;
  let noteKey: string | undefined;
  let professorKey: string | undefined;
  const disposeBadges = () => professors.querySelectorAll("[data-u-plan-badge]").forEach(badge => badge.dispatchEvent(new Event("u-plan-dispose")));

  return {
    host,
    setStats(stats) {
      const key = JSON.stringify(stats);
      if (key === statsKey) return;
      statsKey = key;
      fallbackLink.href = stats && !demo ? stats.url : fallbackUrl;
      courseStats.replaceChildren();
      courseStats.hidden = !stats;
      if (!stats) return;
      const { reviewCount, averageGPA, workload, grading } = stats.course;
      const chip = (label: string, text: string, tone = "") => {
        const item = el("span", "club-chip");
        item.append(el("span", "", label), el("strong", tone ? `tone ${tone}` : "", text));
        courseStats.append(item);
      };
      chip(t("课友课评", "Club reviews"), reviewCount === null ? "—" : String(reviewCount));
      chip(t("平均 GPA", "Avg. GPA"), gpa(averageGPA));
      chip(t("工作量", "Workload"), `${one(workload)} / 5`, ratingTone(workload, true));
      chip(t("给分难度", "Grading"), `${one(grading)} / 5`, ratingTone(grading, true));
      if (demo) courseStats.append(el("span", "club-chip sample", t("示例", "Sample")));
    },
    setNote(rmp, liveDemo) {
      const key = `${rmp}:${liveDemo}`;
      if (key === noteKey) return;
      noteKey = key;
      note.textContent = liveDemo
        ? t("课程页面、课评与课友统计为示例，教授评分来自 RMP 实时查询。", "The course, reviews and club stats are examples. Professor ratings are from live RMP lookups.")
        : demo
          ? t("本地演示使用示例课评、课友统计与教授评分。", "The local preview uses sample reviews, club stats and professor ratings.")
          : rmp
            ? t("课程评价与课友统计来自华大课友，教授评分来自 RMP。", "Course reviews and club stats come from UW Classmates. Professor ratings come from RMP.")
            : t("课程评价与课友统计来自华大课友。RMP 教授评分默认关闭，可在插件设置中开启。", "Course reviews and club stats come from UW Classmates. RMP professor ratings are off by default; turn them on in extension settings.");
    },
    setProfessors(signature, items) {
      if (signature === professorKey) return;
      professorKey = signature;
      disposeBadges();
      professors.replaceChildren();
      const list = items();
      for (const { name, badge, searchHref } of list) {
        const item = el("div", "prof-item");
        item.append(el("span", "prof-name", name));
        if (badge) item.append(badge);
        else item.append(link(t("在 RMP 搜索 ↗", "Search on RMP ↗"), searchHref, "text-link prof-search"));
        professors.append(item);
      }
      if (!list.length) professors.append(el("p", "help", t("本页面尚未列出任课教授。", "No instructors are listed for this course.")));
    },
    dispose() {
      disposeBadges();
      host.remove();
    },
  };
}
