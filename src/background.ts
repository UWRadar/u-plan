import { createRatingProvider } from "./provider";
import { validLookup, type RatingResult } from "./model";
import { createStatsProvider, validStatsRequest, type StatsResult } from "./stats";
import { createStorageCache, type StorageArea } from "./storage-cache";

const area: StorageArea = {
  get: keys => chrome.storage.local.get(keys),
  set: items => chrome.storage.local.set(items),
  remove: keys => chrome.storage.local.remove(keys),
};
const lookup = createRatingProvider(createStorageCache<RatingResult>(area, "rmp:v1:", 500));
// Club stats need no host permission: the public endpoint allows any origin and gets no cookies.
const courseStats = createStatsProvider(createStorageCache<StatsResult>(area, "stats:v1:", 200));

chrome.action.onClicked.addListener(() => { void chrome.runtime.openOptionsPage(); });

chrome.runtime.onMessage.addListener((message: unknown, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !sender.url) return;
  const url = new URL(sender.url);
  if (url.origin !== "https://myplan.uw.edu" && url.protocol !== "chrome-extension:") return;
  const msg = message as { type?: unknown; name?: unknown; campus?: unknown } | null;
  if (msg?.type === "open-options") { void chrome.runtime.openOptionsPage(); return; }
  if (msg?.type === "course-stats" && validStatsRequest(msg)) {
    courseStats(msg.code).then(reply, () => reply({ status: "unavailable" }));
    return true;
  }
  if (msg?.type !== "lookup" || !validLookup(msg)) return;
  void (async () => {
    const settings = await chrome.storage.local.get("liveRatingsEnabled");
    const permitted = await chrome.permissions.contains({ origins: ["https://www.ratemyprofessors.com/*"] });
    if (!settings.liveRatingsEnabled || !permitted) return reply({ status: "disabled", source: "rmp", candidates: [] });
    reply(await lookup(msg.name, msg.campus, msg.course));
  })().catch(() => reply({ status: "unavailable", source: "rmp", candidates: [] }));
  return true;
});
