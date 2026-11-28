# U Plan · 华大课友

U Plan is the 华大课友 (uwclassmate.com) Chrome extension for UW MyPlan. On a MyPlan course-detail page it adds a panel with the club's course reviews and 课友 stats, shows each instructor's 课友 stats next to their name, and can optionally add Rate My Professors ratings. The professor-rating interaction was inspired by [RateMyProf Assistant for UW MyPlan](https://chromewebstore.google.com/detail/ratemyprof-assistant-for/ofkeokbllkoiceaekhaljfjbjegahaej); this is an independent implementation and that extension is not a dependency.

## What it shows

- **Course panel.** The uwclassmate.com review page in a sandboxed iframe, the course's 课友 stats in the header (review count, average GPA, workload and grading difficulty), and an "open on uwclassmate.com" link in case the iframe doesn't load. The panel and iframe stay mounted while the course and display language stay the same, so scroll position, sign-in state, open popovers and choices survive MyPlan re-rendering the section table.
- **Instructor badges.** A column next to MyPlan's Instructor column with each instructor's 课友 GPA and review count; the popover adds workload, grading difficulty and the latest reviewed term. With RMP off (the default) only instructors with 课友 stats get a badge, and the column is left out entirely when nobody has any.
- **Optional RMP ratings.** When enabled, the column also shows overall rating, difficulty and this course's rating. A few instructors load automatically (lecture sections first, deduplicated by name); quiz/lab instructors load when their badge is opened. Choices between same-name professors are remembered on this device.
- **Campus.** Spaced Bothell and Tacoma prefixes (`B BIO 180`, `T INST 101`) select that campus. Other courses use the campus saved in settings; Seattle's own `B A`, `B CMU`, `B E`, `B ECON`, `B H` and `B STR` stay Seattle.

## Testing from source

Team testing uses **`main`** of [UWRadar/u-plan](https://github.com/UWRadar/u-plan).

```sh
git clone https://github.com/UWRadar/u-plan.git
cd u-plan
bun install --frozen-lockfile
bun run typecheck
bun run test
bun run build
```

To test in Chrome, open `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and select the generated **`dist/`** folder. Disable the installed store version during this test to avoid duplicate widgets. Open a real UW MyPlan course-detail page, check the course-review and instructor tabs, sign in inside the review panel, and try navigation to another course. If MyPlan shows no instructor, the extension should not invent one. Live RMP lookups are off until enabled in extension options and their optional permission is accepted.

For a test without MyPlan sign-in, run `bun run dev` and open **http://127.0.0.1:3011/demo/**; that page uses clearly labeled fictional records. Report the course URL/code, browser version, expected behavior and observed behavior in a GitHub issue. The existing store release and candidate submission steps are documented below.

## Try it locally

Use Node 22.14+ and Bun 1.4.4 (pinned in `package.json`).

```sh
bun install --frozen-lockfile
bun run dev
```

Open **http://127.0.0.1:3011/demo/**. The default preview uses fictional instructors, example ratings, sample 课友 stats and sample course reviews. It makes no AWS, Railway, uwclassmate.com or RMP requests.

- Click a rating to open its details, or focus it and press Enter.
- Select a department when multiple people have the same name.
- Switch between course reviews and the instructor tab.
- Try team-taught courses, a missing match, and different UW campuses.
- To test real public ratings, check **试用真实 RMP 评分**, enter a professor name, and click **查询评分**. Only that name and selected campus go to RMP through the local server. The test course row and course reviews remain clearly marked samples; they do not represent that professor's actual teaching assignment.

The local server binds to `127.0.0.1`, keeps at most 500 memory-cache entries, and provides no database, deployment, or account-management endpoints. No cloud resources are created.

## Try the actual Chrome extension

```sh
bun run build
```

1. Open Chrome's Extensions page, enable Developer mode, then choose **Load unpacked**.
2. Select **`dist-dev/`** for local testing, or **`dist/`** for the MyPlan-only build. Do not load the source repository root.
3. Open the U Plan toolbar icon or its extension options. Seattle is the default campus; choose Bothell or Tacoma when appropriate. Courses with a spaced `B ` or `T ` campus prefix override this setting.
4. Live RMP queries are **off by default**. Enabling them requests access only to `www.ratemyprofessors.com`. The page updates without a refresh when settings change. Turning them off removes that host permission; **清除本机评分与课友统计缓存** removes previously cached results.
5. Open a MyPlan course-detail page. Existing 华大课友 course reviews remain available alongside the professor tab. The local mock page runs the same compiled content script without installing the extension.

Installation and the authenticated live MyPlan DOM still need a manual Chrome smoke test before publishing. The DOM selectors support the original `.cdpCourseDetails` container and common instructor nodes, including the legacy table `.mb-1` selector. Lecture rows are recognized from "Lecture"/`LC` or a one-letter section ID, quiz/lab rows from "Quiz"/"Lab"/`QZ`/`LB` or a two-letter ID. These may need updates when UW changes MyPlan.

## Data, matching, and cost

- The extension reads the course code and displayed instructor names. It does not read NetID credentials, authentication cookies, private plans, or student records.
- 课友 stats come from `GET https://uwclassmate.com/api/public/courses/<CODE>/stats` (no cookies), fetched by the extension's service worker and cached locally for 6 hours. The endpoint allows any origin, so no extra permission is needed. A 404 (no such course) is cached like a result; network or server failures are retried after five minutes and simply leave the stats out.
- The review iframe is sandboxed (`allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox`, no top navigation), so the embedded page cannot navigate MyPlan.
- UW NetID sign-in cannot load inside the course-review iframe, so a small script on embedded `uwclassmate.com` pages opens sign-in links in a new tab. It only acts when the frame's direct parent is `https://myplan.uw.edu` and does nothing on pages opened directly.
- Opt-in RMP searches include a professor name and UW campus. Follow-up review requests use the matched public professor ID and pagination cursor. No API credentials, proxies, tracking, or extra backend services are used.
- Inline cards show overall Rating, overall Difficulty, and a separate rating for the current course. Course ratings average matching RMP course-code records across terms and show their review count. Up to 500 professor reviews are read, with incomplete results labeled as partial data. Missing course reviews and failed requests have separate empty states.
- Rating colors are green at 4–5, yellow at 2.5–<4, and red below 2.5. Difficulty reverses the scale, with green at 1–2.5, yellow above 2.5–<4, and red at 4–5. Missing values are gray.
- Exact names are scoped to the selected campus. Duplicates and abbreviated first names require a user choice, which is remembered per campus, name and course subject. An ambiguous name shows at most five candidates, each with one page of course reviews. Missing or unavailable results link to a school-scoped RMP search.
- Successful matches cache for 24 hours; missing/failing responses for five minutes. Requests deduplicate and are limited to 20 per minute per worker; an HTTP 429 pauses lookups for a minute. A lookup that runs out of budget is shown as "try again" and is not cached, and a failed badge retries when it is reopened. The extension prunes expired cache entries and keeps at most 500 RMP and 200 stats entries.
- RMP's external endpoint is experimental and can change. A failed request falls back to a source link; it does not attempt to bypass access controls.

The extension adds no Railway service, AWS database table, paid API, deployment, or scheduled job. Course reviews and 课友 stats come from the existing 华大课友 website.

## Development checks

```sh
bun run typecheck
bun run test
bun run build
bun audit
```

`src/` contains TypeScript source. `scripts/build.mjs` bundles it locally with esbuild and copies the manifest, options, and icons. The extension has **zero runtime package dependencies** and never downloads executable code. `dist/`, `dist-dev/`, `artifacts/`, and `node_modules/` are generated and ignored by Git.

## Chrome Web Store candidate

Run `bun run package:store` to rebuild and produce `artifacts/u-plan-<version>-store-candidate.zip` plus its SHA-256 checksum. Upload only this production ZIP to the existing store item after completing the real MyPlan checks and publisher/privacy review in [the release guide](docs/CHROME_WEB_STORE_RELEASE.md).

Store status (see the release guide): 2.0.0 is the published version, and 2.0.1 (the sign-in fix) was submitted for review on November 14, 2026. The panel-stability, campus and 课友-stats changes described above are not in any store package yet. As of November 23, 2026, type checking and all 42 tests pass, and Bun audit reports no known vulnerabilities.
