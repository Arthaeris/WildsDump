// languages.js
// "All languages" mode: every language of the text dumps, switchable from a
// language bar under the title, per card (the language button), or with a
// sideways swipe on a card.
//
// Loaded before app.js. Outside the mode nothing here touches the page or
// the data: it only defines functions and reads two saved settings. The
// extra languages are downloaded one at a time, the first time one is
// picked, and then kept in the offline cache like the main dumps.
//
// Extra languages never change the entries themselves. Each one is a
// lookup table (card ID -> name and text) held next to them, built with the
// very same parser as the English and Japanese dumps, so a card's ID points
// to the same line in every language.

const LANGUAGES = [
  { code: "en", label: "English", short: "EN", html: "en", json: "en" },
  { code: "jp", label: "日本語", short: "JP", html: "ja", json: "ja" },
  { code: "fr", label: "Français", short: "FR", html: "fr", json: "fr" },
  { code: "it", label: "Italiano", short: "IT", html: "it", json: "it" },
  { code: "de", label: "Deutsch", short: "DE", html: "de", json: "de" },
  { code: "es", label: "Español", short: "ES", html: "es", json: "es" },
  { code: "es-la", label: "Español (Latinoamérica)", short: "ES-LA", html: "es-419", json: "es-419" },
  { code: "pt-br", label: "Português (Brasil)", short: "PT-BR", html: "pt-BR", json: "pt-BR" },
  { code: "pl", label: "Polski", short: "PL", html: "pl", json: "pl" },
  { code: "ru", label: "Русский", short: "RU", html: "ru", json: "ru" },
  { code: "ko", label: "한국어", short: "KO", html: "ko", json: "ko" },
  { code: "zh-tw", label: "繁體中文", short: "ZH-TW", html: "zh-Hant", json: "zh-Hant" },
  { code: "zh-cn", label: "简体中文", short: "ZH-CN", html: "zh-Hans", json: "zh-Hans" },
  { code: "ar", label: "العربية", short: "AR", html: "ar", json: "ar", rtl: true },
  { code: "th", label: "ไทย", short: "TH", html: "th", json: "th" }
];

const LANGUAGE_BY_CODE = new Map(LANGUAGES.map(language => [language.code, language]));

// The extra (non EN/JP) languages each game has, and where their dumps are.
const EXTRA_LANGUAGE_CODES = ["fr", "it", "de", "es", "es-la", "pt-br", "pl", "ru", "ko", "zh-tw", "zh-cn", "ar"];

const EXTRA_LANGUAGES = {
  wilds: [...EXTRA_LANGUAGE_CODES, "th"],
  rise: EXTRA_LANGUAGE_CODES,
  world: EXTRA_LANGUAGE_CODES
};

const EXTRA_LANGUAGE_FILES = {
  wilds: code => `./lang/${code}_dump_new.txt`,
  rise: code => `./lang/rise_${code}_dump.txt`,
  world: code => `./lang/world_${code}_dump.txt`
};

/* ---------------------------------------------------------
   Settings
   --------------------------------------------------------- */

let ALL_LANGS = false;
let displayLang = "en";

(() => {
  try {
    ALL_LANGS = localStorage.getItem("wd_all_langs") === "1";
    const saved = localStorage.getItem("wd_lang");
    if (LANGUAGE_BY_CODE.has(saved)) displayLang = saved;
  } catch {}

  // A shared link with a language (#...&l=de) turns the mode on.
  try {
    const linked = new URLSearchParams(location.hash.replace(/^#/, "")).get("l");

    if (LANGUAGE_BY_CODE.has(linked)) {
      ALL_LANGS = true;
      displayLang = linked;
      localStorage.setItem("wd_all_langs", "1");
      localStorage.setItem("wd_lang", linked);
    }
  } catch {}
})();

// True while the mode is on and at least one extra language is loaded, so
// searches also look through it. Off: search works exactly as without the
// mode.
let languageSearchActive = false;

function saveLanguageSettings() {
  try {
    localStorage.setItem("wd_all_langs", ALL_LANGS ? "1" : "0");
    localStorage.setItem("wd_lang", displayLang);
  } catch {}
}

/* ---------------------------------------------------------
   Which languages a card / page has
   --------------------------------------------------------- */

function getEntryGame(entry) {
  return entry?.game || ACTIVE_GAME;
}

// The entry's ID inside its own game (combined mode prefixes the game).
function getBaseUid(entry) {
  const uid = String(entry?.uid || "");
  return entry?.game && uid.startsWith(`${entry.game}:`) ? uid.slice(entry.game.length + 1) : uid;
}

function gameHasLanguages(game) {
  return Boolean(EXTRA_LANGUAGES[game]);
}

function entryHasLanguages(entry) {
  return gameHasLanguages(getEntryGame(entry));
}

// English, Japanese (if the game has it) and the game's extra languages,
// in the order of the language bar.
function getGameLanguages(game) {
  const extra = new Set(EXTRA_LANGUAGES[game] || []);
  const hasJp = Boolean(GAME_CONFIG[game]?.jp);

  return LANGUAGES
    .map(language => language.code)
    .filter(code => code === "en" || (code === "jp" && hasJp) || extra.has(code));
}

// Games whose cards are on this page.
function getPageGames() {
  if (IS_COMBINED) {
    return GAME_ORDER.filter(key => typeof combinedLoadState === "undefined" || combinedLoadState[key] !== "error");
  }

  return [ACTIVE_GAME];
}

function getPageLanguages() {
  const codes = new Set();
  for (const game of getPageGames()) getGameLanguages(game).forEach(code => codes.add(code));
  return LANGUAGES.map(language => language.code).filter(code => codes.has(code));
}

/* ---------------------------------------------------------
   Language data: game -> language -> Map(card ID -> [name, text])
   --------------------------------------------------------- */

const languageTables = new Map();   // "wilds|de" -> Map
const languageLoads = new Map();    // "wilds|de" -> Promise
const languageFailed = new Set();   // "wilds|de" that could not be loaded

const tableKey = (game, code) => `${game}|${code}`;

function isExtraLanguage(code) {
  return code !== "en" && code !== "jp" && LANGUAGE_BY_CODE.has(code);
}

function isLanguageLoaded(game, code) {
  return !isExtraLanguage(code) || languageTables.has(tableKey(game, code));
}

function isLanguageLoading(game, code) {
  const key = tableKey(game, code);
  return languageLoads.has(key) && !languageTables.has(key) && !languageFailed.has(key);
}

// Builds the lookup rows from a language's dump - the same parser steps the
// main dumps go through (parser.js), keeping only card ID, name and text.
function buildLanguageRows(raw, code) {
  const sections = parseWildsDump(raw, code).filter(section => !section.isOldVersion);
  const npcMap = typeof NPC_MAP !== "undefined" ? NPC_MAP : {};

  return buildWildsEntries(sections, npcMap).map(entry => [
    entry.uid,
    entry.name || "",
    entry.text || entry.raw || ""
  ]);
}

let languageWorker = null;
let languageRequestId = 0;

function parseLanguageInWorker(raw, code) {
  return new Promise((resolve, reject) => {
    if (typeof Worker === "undefined") {
      reject(new Error("Workers are not available"));
      return;
    }

    if (!languageWorker) languageWorker = new Worker("./parse-worker.js");

    const worker = languageWorker;
    const id = `lang-${++languageRequestId}`;

    const cleanup = () => {
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
    };

    const onMessage = event => {
      if (event.data?.id !== id) return;
      cleanup();
      if (event.data.ok) resolve(event.data.rows);
      else reject(new Error(event.data.error));
    };

    const onError = event => {
      cleanup();
      worker.terminate();
      if (languageWorker === worker) languageWorker = null;
      reject(new Error(event.message || "Worker failed"));
    };

    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    worker.postMessage({ id, languageRaw: raw, languageCode: code });
  });
}

async function parseLanguageRows(raw, code) {
  try {
    return await parseLanguageInWorker(raw, code);
  } catch (error) {
    console.warn("Parsing the language on the page instead of in the background:", error);
    await nextFrame();
    return buildLanguageRows(raw, code);
  }
}

// World keeps unused lines as placeholders ("Invalid Message", "dummy"…);
// like in English and Japanese, they don't count as text.
function isLanguagePlaceholder(game, text) {
  if (game !== "world") return false;
  const value = String(text || "").trim();
  return WORLD_PLACEHOLDERS_EN.has(value) || WORLD_PLACEHOLDERS_JP.has(value);
}

function makeLanguageTable(game, rows) {
  const table = new Map();

  for (const [uid, name, text] of rows) {
    if (isLanguagePlaceholder(game, text)) continue;
    table.set(uid, [name, text]);
  }

  return table;
}

function rememberCachedLanguage(key, cached) {
  try {
    const list = new Set(JSON.parse(localStorage.getItem("wd_lang_cached") || "[]"));
    if (cached) list.add(key);
    else list.delete(key);
    localStorage.setItem("wd_lang_cached", JSON.stringify([...list]));
  } catch {}
}

function getCachedLanguageKeys() {
  try {
    const list = JSON.parse(localStorage.getItem("wd_lang_cached") || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

// Loads one language of one game: from the offline cache when its dump is
// unchanged (or the device is offline), otherwise downloaded and parsed in
// the background, then cached.
function loadLanguage(game, code) {
  const key = tableKey(game, code);

  if (!isExtraLanguage(code) || !(EXTRA_LANGUAGES[game] || []).includes(code)) {
    return Promise.resolve(null);
  }

  if (languageTables.has(key)) return Promise.resolve(languageTables.get(key));
  if (languageLoads.has(key) && !languageFailed.has(key)) return languageLoads.get(key);

  languageFailed.delete(key);

  const promise = (async () => {
    const url = EXTRA_LANGUAGE_FILES[game](code);
    const cacheKey = `lang:${game}:${code}`;

    const cached = await wildsCacheGet(cacheKey);
    const remote = await getRemoteVersion({ en: url });

    let rows = null;

    if (cached && (remote.offline || (remote.key && (await wildsVersionGet(cacheKey)) === remote.key))) {
      rows = cached.rows;
    } else {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Could not load ${url}`);

      const raw = await response.text();
      const check = `${WILDS_CACHE_VERSION}:lang:${raw.length}`;

      if (cached && cached.check === check) {
        rows = cached.rows;
        wildsVersionPut(cacheKey, remote.key);
      } else {
        rows = await parseLanguageRows(raw, code);

        setTimeout(async () => {
          await wildsCachePut(cacheKey, { check, rows });
          await wildsVersionPut(cacheKey, remote.key);
          rememberCachedLanguage(key, true);
        }, 500);
      }
    }

    const table = makeLanguageTable(game, rows || []);
    languageTables.set(key, table);
    rememberCachedLanguage(key, true);
    onLanguageLoaded(game, code);
    return table;
  })();

  languageLoads.set(key, promise);

  promise.catch(error => {
    console.error(error);
    languageFailed.add(key);
    renderLanguageBar();
    refreshLanguageCards();
  });

  renderLanguageBar();
  return promise;
}

// Loads a language for every game on the page that has it.
function loadLanguageForPage(code) {
  if (!isExtraLanguage(code)) return Promise.resolve();

  const games = getPageGames().filter(game => (EXTRA_LANGUAGES[game] || []).includes(code));
  return Promise.allSettled(games.map(game => loadLanguage(game, code)));
}

/* ---------------------------------------------------------
   Texts in a language
   --------------------------------------------------------- */

function getSkillTextInLanguage(skill, jsonLang) {
  const direct = skill.descriptions?.[jsonLang];
  if (direct) return direct;

  return (skill.ranks || [])
    .map(rank => {
      const desc = rank.descriptions?.[jsonLang] || "";
      return desc ? `Lv ${rank.level}\n${desc}` : "";
    })
    .filter(Boolean)
    .join("\n\n");
}

// { name, text } of an entry in an extra language ("" where it has none).
function getLanguageView(entry, code) {
  if (!isExtraLanguage(code)) return null;

  const language = LANGUAGE_BY_CODE.get(code);
  const table = languageTables.get(tableKey(getEntryGame(entry), code));
  const record = table ? table.get(getBaseUid(entry)) : null;

  let name = record ? record[0] : "";
  let text = record ? record[1] : "";

  // The Wilds database (JSON) has skill and monster names and skill
  // descriptions in every language; cards built from it use them, as they
  // do in English and Japanese.
  if (table && entry.fileKey === "skillcommon" && entry.jsonSkill) {
    name = getJsonName(entry.jsonSkill, language.json) || name;
    text = getSkillTextInLanguage(entry.jsonSkill, language.json) || text;
  }

  if (table && entry.fileKey === "enemytext" && entry.jsonMonster) {
    name = getJsonName(entry.jsonMonster, language.json) || name;
  }

  if (!name && !text) return null;
  return { name, text };
}

// Whether a card has its own text in the language (otherwise it shows English).
function entryHasTextInLanguage(entry, code) {
  if (code === "en") return true;
  if (code === "jp") return Boolean(entry.textJp || entry.rawJp || entry.nameJp);
  return Boolean(getLanguageView(entry, code)?.text);
}

// The text an entry shows in a language, with English as the fallback.
function getEntryTextInLanguage(entry, code) {
  if (code === "jp") return entry.textJp || entry.rawJp || entry.text || entry.raw || "";
  const view = getLanguageView(entry, code);
  return (view && view.text) || entry.text || entry.raw || "";
}

// Languages picked for single cards (language menu or swipe). They stay
// when the list is drawn again, until a language is picked in the bar.
let cardLanguageChoices = new WeakMap();

// The language a card opens in.
function getCardInitialLang(entry) {
  if (!ALL_LANGS || !entryHasLanguages(entry)) return "en";
  return cardLanguageChoices.get(entry) || displayLang;
}

/* ---------------------------------------------------------
   Search: extra languages are searched next to the entry's own text
   --------------------------------------------------------- */

const languageSearchText = new WeakMap(); // entry -> { text, name }

function getLanguageSearchText(entry) {
  return languageSearchText.get(entry) || null;
}

function includesInEither(primary, secondary, needle, exact) {
  const q = String(needle || "").toLowerCase();
  if (!q) return true;

  if (exact) return primary.includes(q) || secondary.includes(q);

  return q.split(/\s+/).filter(Boolean).every(part => primary.includes(part) || secondary.includes(part));
}

const LANGUAGE_FILTER_OPERATORS = new Set(["id", "file", "category", "family", "npc", "speaker"]);

// true / false for searches of text or names; null for the other
// operators, which work exactly as without the mode.
function matchTokenInLanguages(entry, token, extra) {
  const op = token.operator;
  if (LANGUAGE_FILTER_OPERATORS.has(op)) return null;

  if (op === "name") {
    return includesInEither(entry.searchNameLower || "", extra.name, token.value, token.exact);
  }

  if (op === "dialogue") {
    return Boolean(entry.isDialogue) && includesInEither(entry.searchTextLower || "", extra.text, token.value, token.exact);
  }

  return includesInEither(entry.searchTextLower || "", extra.text, token.value, token.exact);
}

// Rebuilds the extra search text of a game's entries from every loaded
// language. Done in slices so the page stays responsive.
async function rebuildLanguageSearchText(game) {
  const codes = (EXTRA_LANGUAGES[game] || []).filter(code => languageTables.has(tableKey(game, code)));
  const list = entries.filter(entry => getEntryGame(entry) === game);

  for (let start = 0; start < list.length; start += 4000) {
    const end = Math.min(list.length, start + 4000);

    for (let i = start; i < end; i++) {
      const entry = list[i];
      const texts = [];
      const names = [];

      for (const code of codes) {
        const view = getLanguageView(entry, code);
        if (!view) continue;
        if (view.name) names.push(view.name);
        if (view.text) texts.push(view.name ? `${view.name}\n${view.text}` : view.text);
      }

      if (texts.length || names.length) {
        languageSearchText.set(entry, {
          text: texts.join(SEARCH_FIELD_SEPARATOR).toLowerCase(),
          name: names.join("\n").toLowerCase()
        });
      } else {
        languageSearchText.delete(entry);
      }
    }

    if (end < list.length) await nextFrame();
  }
}

function updateLanguageSearchActive() {
  const active = ALL_LANGS && languageTables.size > 0;

  if (active !== languageSearchActive) {
    languageSearchActive = active;
    lastSearchMatch = null;
    return true;
  }

  return false;
}

// How many results the current search has now, with the active filters.
function countVisibleSearchMatches() {
  const tokens = tokenizeSearchQuery(search.value.trim());
  let total = 0;

  for (const entry of getSearchMatches(tokens)) {
    if (!matchesActiveFilter(entry)) continue;
    if (IS_COMBINED && !matchesGameFilter(entry)) continue;
    total++;
  }

  return total;
}

function isSearchShowing() {
  return !searchView.hidden && Boolean(search.value.trim());
}

/* ---------------------------------------------------------
   Cards
   --------------------------------------------------------- */

const LANG_CHEVRON = '<svg class="lang-pill-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

function getLanguagePillState(entry, code) {
  const game = getEntryGame(entry);
  const language = LANGUAGE_BY_CODE.get(code) || LANGUAGE_BY_CODE.get("en");

  if (isExtraLanguage(code) && isLanguageLoading(game, code)) {
    return { label: language.short, title: `Loading ${language.label}…`, className: "is-loading" };
  }

  if (!entryHasTextInLanguage(entry, code)) {
    const reason = getGameLanguages(game).includes(code)
      ? `No ${language.label} text for this entry`
      : `${GAME_CONFIG[game]?.title || "This game"} has no ${language.label}`;

    // What the card shows instead: English, or Japanese for the few lines
    // that only exist in Japanese.
    const shown = entry.text || entry.raw ? "EN" : "JP";
    const shownName = shown === "EN" ? "English" : "Japanese";
    return { label: shown, title: `${reason} – showing ${shownName}. Tap to pick a language.`, className: "is-fallback" };
  }

  return { label: language.short, title: `${language.label} – tap to pick a language, or swipe the card`, className: "" };
}

function renderLanguagePill(entry, code) {
  const state = getLanguagePillState(entry, code);

  return `<button class="lang-btn lang-pill ${state.className}" type="button" data-lang-pick aria-haspopup="menu" title="${escapeAttribute(state.title)}"><span class="lang-pill-label">${escapeHtml(state.label)}</span>${LANG_CHEVRON}</button>`;
}

// Attributes the card needs for the language's script (fonts, direction).
function getCardLanguageAttributes(code) {
  if (!ALL_LANGS) return "";
  const language = LANGUAGE_BY_CODE.get(code);
  return language ? ` lang="${escapeAttribute(language.html)}"` : "";
}

function syncLanguagePill(card, entry, code) {
  const pill = card.querySelector("[data-lang-pick]");
  const language = LANGUAGE_BY_CODE.get(code);

  if (language) card.setAttribute("lang", language.html);

  if (!pill || !entry) return;

  const state = getLanguagePillState(entry, code);
  pill.className = `lang-btn lang-pill ${state.className}`.trim();
  pill.title = state.title;
  pill.querySelector(".lang-pill-label").textContent = state.label;
}

// Switches one card, loading the language first if needed.
function setCardLanguage(card, code) {
  const entry = getCardEntry(card);
  if (!entry) return;

  if (code === displayLang) cardLanguageChoices.delete(entry);
  else cardLanguageChoices.set(entry, code);

  updateEntryLanguage(card, code);
  refreshMatchCount();

  if (isExtraLanguage(code) && !isLanguageLoaded(getEntryGame(entry), code)) {
    loadLanguage(getEntryGame(entry), code).catch(() => {});
    syncLanguagePill(card, entry, code);
  }
}

// Re-renders a card in place (used when the mode is switched on or off),
// keeping its format and highlight.
function rerenderEntryCard(card) {
  const entry = getCardEntry(card);
  if (!entry) return;

  const template = document.createElement("template");
  template.innerHTML = renderEntry(entry).trim();
  const fresh = template.content.firstElementChild;
  if (!fresh) return;

  fresh.dataset.mode = card.dataset.mode || fresh.dataset.mode;
  for (const className of card.classList) fresh.classList.add(className);

  card.replaceWith(fresh);
}

function getEntryCards() {
  return [...document.querySelectorAll(".entry[data-card-key]")];
}

// After a language finished loading (or failed): cards waiting for it update.
function refreshLanguageCards() {
  if (!ALL_LANGS) return;

  for (const card of getEntryCards()) {
    const entry = getCardEntry(card);
    if (!entry || !entryHasLanguages(entry)) continue;
    updateEntryLanguage(card, card.dataset.lang || "en");
  }

  refreshMatchCount();
}

// The ▲ ▼ match count follows the highlighted words now on screen.
function refreshMatchCount() {
  if (typeof updateMatchNav === "function") updateMatchNav();
}

/* Pages that show texts outside of cards (full dialogue, Across) are drawn
   again in the new language, keeping the scroll position. */
function rerenderLanguageViews() {
  const y = window.scrollY;
  const view = captureCurrentView();

  if (view.type === "dialogue" && dialogueDisplayMode === "full") {
    showViewState(view);
    window.scrollTo({ top: y, behavior: "instant" });
  } else if (view.type === "across" && currentAcrossName) {
    acrossContent.innerHTML = renderAcross(currentAcrossName);
  }
}

/* ---------------------------------------------------------
   Switching
   --------------------------------------------------------- */

function onLanguageLoaded(game, code) {
  renderLanguageBar();

  rebuildLanguageSearchText(game).then(() => {
    if (!ALL_LANGS) return;

    updateLanguageSearchActive();
    lastSearchMatch = null;

    // The search results are drawn again only when the new language finds
    // more; otherwise the list (and where you are in it) stays as it is.
    if (isSearchShowing() && countVisibleSearchMatches() !== currentSearchResults.length) {
      render();
    }

    refreshLanguageCards();
    if (code === displayLang) rerenderLanguageViews();
  });

  refreshLanguageCards();
}

function setDisplayLanguage(code, { announce = false } = {}) {
  if (!LANGUAGE_BY_CODE.has(code)) return;

  displayLang = code;
  cardLanguageChoices = new WeakMap();
  saveLanguageSettings();

  // Started first, so cards show that their language is on its way.
  loadLanguageForPage(code);

  for (const card of getEntryCards()) {
    const entry = getCardEntry(card);
    if (entry && entryHasLanguages(entry)) updateEntryLanguage(card, code);
  }

  renderLanguageBar();
  rerenderLanguageViews();
  refreshMatchCount();
  scheduleUrlSync();

  if (announce) showToast(LANGUAGE_BY_CODE.get(code).label);
}

function setAllLanguagesMode(on) {
  ALL_LANGS = Boolean(on);
  saveLanguageSettings();

  document.documentElement.toggleAttribute("data-all-langs", ALL_LANGS);
  updateLanguageControls();
  closeLanguagePicker();

  updateLanguageSearchActive();
  lastSearchMatch = null;

  if (ALL_LANGS) {
    loadLanguageForPage(displayLang);
    loadCachedLanguages();
  }

  if (isSearchShowing()) render();

  for (const card of getEntryCards()) {
    const entry = getCardEntry(card);
    if (entry && entryHasLanguages(entry)) rerenderEntryCard(card);
  }

  rerenderLanguageViews();
  scheduleUrlSync();
}

// Languages downloaded before are loaded too (from the offline cache), so
// searches cover them again.
function loadCachedLanguages() {
  const games = new Set(getPageGames());

  const keys = getCachedLanguageKeys()
    .map(key => key.split("|"))
    .filter(([game, code]) => games.has(game) && (EXTRA_LANGUAGES[game] || []).includes(code));

  (async () => {
    for (const [game, code] of keys) {
      if (!ALL_LANGS) return;
      await loadLanguage(game, code).catch(() => {});
    }
  })();
}

let downloadAllRunning = false;

async function downloadAllLanguages() {
  if (downloadAllRunning) return;
  downloadAllRunning = true;
  updateLanguageControls();

  const jobs = [];
  for (const game of getPageGames()) {
    for (const code of EXTRA_LANGUAGES[game] || []) jobs.push([game, code]);
  }

  let done = 0;
  let failed = 0;

  for (const [game, code] of jobs) {
    if (!ALL_LANGS) break;

    try {
      await loadLanguage(game, code);
    } catch {
      failed++;
    }

    done++;
    updateDownloadAllLabel(`Downloading… ${done} of ${jobs.length}`);
  }

  downloadAllRunning = false;
  updateLanguageControls();

  if (ALL_LANGS) {
    showToast(failed ? `${failed} language ${failed === 1 ? "file" : "files"} couldn't be loaded` : "All languages are ready");
  }
}

/* ---------------------------------------------------------
   Language bar (under the title) and menu controls
   --------------------------------------------------------- */

const languageBar = document.querySelector("#langBar");

function getLanguageChipState(code) {
  if (!isExtraLanguage(code)) return "ready";

  const games = getPageGames().filter(game => (EXTRA_LANGUAGES[game] || []).includes(code));
  if (games.some(game => isLanguageLoading(game, code))) return "loading";
  if (games.some(game => languageFailed.has(tableKey(game, code)))) return "failed";
  if (games.length && games.every(game => languageTables.has(tableKey(game, code)))) return "ready";
  return "";
}

function renderLanguageBar() {
  if (!languageBar) return;

  if (!ALL_LANGS) {
    languageBar.hidden = true;
    languageBar.innerHTML = "";
    return;
  }

  const codes = getPageLanguages();
  const onlyEnglish = codes.length === 1;

  const chips = codes.map(code => {
    const language = LANGUAGE_BY_CODE.get(code);
    const state = getLanguageChipState(code);
    const active = code === displayLang;

    return `
      <button
        class="lang-chip${active ? " active" : ""}${state ? ` is-${state}` : ""}"
        type="button"
        role="radio"
        aria-checked="${active}"
        data-lang-code="${escapeAttribute(code)}"
        lang="${escapeAttribute(language.html)}"
        title="${escapeAttribute(state === "failed" ? `${language.label} couldn't be loaded – tap to try again` : language.label)}"
      >
        <span class="lang-chip-code">${escapeHtml(language.short)}</span>
        <span class="lang-chip-name">${escapeHtml(language.label)}</span>
        <span class="lang-chip-state" aria-hidden="true"></span>
      </button>
    `;
  }).join("");

  // The chosen language isn't in this game: say what the cards show.
  const missing = onlyEnglish
    ? `<p class="lang-bar-note">${escapeHtml(GAME_CONFIG[ACTIVE_GAME]?.title || "This dump")} is only available in English.</p>`
    : !codes.includes(displayLang)
      ? `<p class="lang-bar-note">${escapeHtml(GAME_CONFIG[ACTIVE_GAME]?.title || "")} has no ${escapeHtml(LANGUAGE_BY_CODE.get(displayLang)?.label || "")} – showing English.</p>`
      : "";

  const scroller = languageBar.querySelector(".lang-bar-scroll");
  const scrollLeft = scroller ? scroller.scrollLeft : null;

  languageBar.innerHTML = `
    <div class="lang-bar-scroll" role="radiogroup" aria-label="Language">${chips}</div>
    ${missing}
  `;
  languageBar.hidden = false;

  const fresh = languageBar.querySelector(".lang-bar-scroll");

  if (scrollLeft !== null) fresh.scrollLeft = scrollLeft;

  // Keep the chosen language in view (scrolling the bar only, not the page).
  requestAnimationFrame(() => {
    const active = fresh.querySelector(".lang-chip.active");
    if (!active) return;

    const left = active.offsetLeft - fresh.offsetLeft;
    const visible = left >= fresh.scrollLeft + 12 && left + active.offsetWidth <= fresh.scrollLeft + fresh.clientWidth - 12;

    if (!visible) {
      fresh.scrollTo({
        left: Math.max(0, left - fresh.clientWidth / 2 + active.offsetWidth / 2),
        behavior: scrollLeft === null ? "auto" : "smooth"
      });
    }
  });
}

function updateDownloadAllLabel(text) {
  const label = document.querySelector("#downloadLanguagesBtn small");
  if (label) label.textContent = text;
}

function updateLanguageControls() {
  const toggle = document.querySelector("#allLangsToggle");
  if (toggle) toggle.setAttribute("aria-checked", String(ALL_LANGS));

  const download = document.querySelector("#downloadLanguagesBtn");

  if (download) {
    const anyExtra = getPageGames().some(gameHasLanguages);
    download.hidden = !ALL_LANGS || !anyExtra;
    download.disabled = downloadAllRunning;
    if (!downloadAllRunning) updateDownloadAllLabel("For offline use and searching every language");
  }

  renderLanguageBar();
}

/* ---------------------------------------------------------
   Per-card language menu
   --------------------------------------------------------- */

let languagePicker = null;
let languagePickerCard = null;

function closeLanguagePicker() {
  if (!languagePicker || languagePicker.hidden) return;

  languagePicker.classList.remove("is-open");
  languagePicker.hidden = true;
  languagePickerCard?.querySelector("[data-lang-pick]")?.setAttribute("aria-expanded", "false");
  languagePickerCard = null;
}

function openLanguagePicker(button) {
  const card = button.closest(".entry");
  const entry = getCardEntry(card);
  if (!card || !entry) return;

  if (languagePickerCard === card && languagePicker && !languagePicker.hidden) {
    closeLanguagePicker();
    return;
  }

  if (!languagePicker) {
    languagePicker = document.createElement("div");
    languagePicker.className = "lang-picker";
    languagePicker.setAttribute("role", "menu");
    languagePicker.hidden = true;
    document.body.appendChild(languagePicker);
  }

  const game = getEntryGame(entry);
  const current = card.dataset.lang || "en";

  languagePicker.innerHTML = getGameLanguages(game).map(code => {
    const language = LANGUAGE_BY_CODE.get(code);
    const loading = isExtraLanguage(code) && isLanguageLoading(game, code);
    const loaded = isLanguageLoaded(game, code);
    const missing = loaded && !entryHasTextInLanguage(entry, code);

    return `
      <button class="lang-option${code === current ? " is-current" : ""}${missing ? " is-missing" : ""}" type="button" role="menuitemradio" aria-checked="${code === current}" data-lang-option="${escapeAttribute(code)}" lang="${escapeAttribute(language.html)}">
        <span class="lang-option-name">${escapeHtml(language.label)}</span>
        <span class="lang-option-meta">${loading ? "Loading…" : missing ? "No text" : !loaded ? "Download" : ""}</span>
        <span class="lang-option-code">${escapeHtml(language.short)}</span>
      </button>
    `;
  }).join("");

  languagePickerCard = card;
  button.setAttribute("aria-expanded", "true");
  languagePicker.hidden = false;

  // Below the button, or above it when there's no room.
  const rect = button.getBoundingClientRect();
  const width = Math.min(260, window.innerWidth - 24);
  const left = Math.min(Math.max(12, rect.right - width), window.innerWidth - width - 12);
  languagePicker.style.width = `${width}px`;
  languagePicker.style.left = `${left}px`;

  const height = languagePicker.offsetHeight;
  const below = rect.bottom + 8;
  const top = below + height > window.innerHeight - 12 ? Math.max(12, rect.top - 8 - height) : below;
  languagePicker.style.top = `${top}px`;

  requestAnimationFrame(() => languagePicker.classList.add("is-open"));

  const currentOption = languagePicker.querySelector(".is-current");
  if (currentOption) {
    languagePicker.scrollTop = Math.max(0, currentOption.offsetTop - languagePicker.clientHeight / 2 + currentOption.offsetHeight / 2);
  }
}

/* ---------------------------------------------------------
   Swipe a card sideways to step through its languages
   --------------------------------------------------------- */

let swipeStart = null;

function isInHorizontalScroller(element, card) {
  for (let node = element; node && node !== card; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 2) {
      const overflow = getComputedStyle(node).overflowX;
      if (overflow === "auto" || overflow === "scroll") return true;
    }
  }
  return false;
}

function onCardTouchStart(event) {
  swipeStart = null;
  if (!ALL_LANGS || event.touches.length !== 1) return;

  const card = event.target.closest(".entry[data-card-key]");
  if (!card) return;

  const entry = getCardEntry(card);
  if (!entry || !entryHasLanguages(entry)) return;

  const touch = event.touches[0];

  // Leave the screen edges to the browser's back / forward gestures.
  if (touch.clientX < 28 || touch.clientX > window.innerWidth - 28) return;
  if (event.target.closest("input, textarea, select, .lang-picker")) return;
  if (isInHorizontalScroller(event.target, card)) return;

  swipeStart = { card, x: touch.clientX, y: touch.clientY, time: Date.now() };
}

function onCardTouchEnd(event) {
  const start = swipeStart;
  swipeStart = null;
  if (!start || !ALL_LANGS) return;

  const touch = event.changedTouches[0];
  const dx = touch.clientX - start.x;
  const dy = touch.clientY - start.y;

  if (Math.abs(dx) < 60 || Math.abs(dy) > 40 || Math.abs(dx) < Math.abs(dy) * 2.2) return;
  if (Date.now() - start.time > 700) return;

  // A text selection drag isn't a swipe.
  const selection = window.getSelection?.();
  if (selection && !selection.isCollapsed && start.card.contains(selection.anchorNode)) return;

  const entry = getCardEntry(start.card);
  if (!entry) return;

  const codes = getGameLanguages(getEntryGame(entry));
  const index = Math.max(0, codes.indexOf(start.card.dataset.lang || "en"));
  const next = codes[(index + (dx < 0 ? 1 : -1) + codes.length) % codes.length];

  start.card.classList.remove("lang-swipe-next", "lang-swipe-prev");
  void start.card.offsetWidth;
  start.card.classList.add(dx < 0 ? "lang-swipe-next" : "lang-swipe-prev");
  start.card.addEventListener("animationend", () => {
    start.card.classList.remove("lang-swipe-next", "lang-swipe-prev");
  }, { once: true });

  closeLanguagePicker();
  setCardLanguage(start.card, next);
  showToast(LANGUAGE_BY_CODE.get(next).label);
}

/* ---------------------------------------------------------
   Events and start
   --------------------------------------------------------- */

document.addEventListener("click", event => {
  const pick = event.target.closest("[data-lang-pick]");
  if (pick) {
    openLanguagePicker(pick);
    return;
  }

  const option = event.target.closest("[data-lang-option]");
  if (option) {
    const card = languagePickerCard;
    closeLanguagePicker();
    if (card && card.isConnected) setCardLanguage(card, option.dataset.langOption);
    return;
  }

  if (languagePicker && !languagePicker.hidden && !event.target.closest(".lang-picker")) {
    closeLanguagePicker();
  }

  const chip = event.target.closest("[data-lang-code]");
  if (chip && ALL_LANGS) {
    const code = chip.dataset.langCode;

    // Retry a language that failed.
    for (const game of getPageGames()) languageFailed.delete(tableKey(game, code));
    for (const game of getPageGames()) {
      if (!languageTables.has(tableKey(game, code))) languageLoads.delete(tableKey(game, code));
    }

    setDisplayLanguage(code);
  }
});

document.addEventListener("keydown", event => {
  if (event.key === "Escape") closeLanguagePicker();
});

window.addEventListener("scroll", () => closeLanguagePicker(), { passive: true });
window.addEventListener("resize", () => closeLanguagePicker());

document.addEventListener("touchstart", onCardTouchStart, { passive: true });
document.addEventListener("touchend", onCardTouchEnd, { passive: true });
document.addEventListener("touchcancel", () => { swipeStart = null; }, { passive: true });

document.querySelector("#allLangsToggle")?.addEventListener("click", () => setAllLanguagesMode(!ALL_LANGS));
document.querySelector("#downloadLanguagesBtn")?.addEventListener("click", () => downloadAllLanguages());

// Back / forward to a link with another language.
window.addEventListener("popstate", () => {
  if (!ALL_LANGS) return;

  try {
    const linked = new URLSearchParams(location.hash.replace(/^#/, "")).get("l");
    if (LANGUAGE_BY_CODE.has(linked) && linked !== displayLang) setDisplayLanguage(linked);
  } catch {}
});

// The menu switch and bar show their state right away; the language data
// waits until the game's own data has loaded (see onBaseDataReady).
function initLanguageControls() {
  document.documentElement.toggleAttribute("data-all-langs", ALL_LANGS);
  updateLanguageControls();
}

// Called by app.js once the game (or every game) has loaded.
function onBaseDataReady() {
  updateLanguageControls();
  if (!ALL_LANGS) return;

  loadLanguageForPage(displayLang);
  loadCachedLanguages();
  refreshLanguageCards();
}
