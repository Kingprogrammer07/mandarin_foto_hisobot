/* Reys hisoboti — Telegram Mini App
 * Vanilla JS, no build step. Mobile-first. Light/dark via Telegram theme
 * (and prefers-color-scheme when run outside Telegram).
 */
(function () {
  "use strict";

  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  // The SDK defines window.Telegram.WebApp even in a plain browser, where
  // initData is empty and MainButton is an invisible no-op. Only treat it as a
  // real Telegram client when initData is present.
  const inTelegram = !!(tg && tg.initData);

  // iOS gets its own (still lightweight) motion curve; Android keeps the current feel.
  const isIOS =
    (tg && tg.platform === "ios") ||
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (isIOS) document.documentElement.classList.add("ios");

  const MAX_PHOTOS = 10;
  const DEFAULT_TYPES = [
    "AKB", "TRITON", "IZI", "NAVO", "XABIB", "JET", "JON", "TOP", "UZTEZ", "MANDARIN",
    "ONEWAY", "X637", "X517", "REDWING",
  ];
  const OBSHIY_SECTIONS = ["top", "topchiqgan", "bizda", "chiqgan"];

  // Obshiy ves sub-sections that share one photo+code+weight form. `codeRequired`
  // toggles whether karobka kodi is mandatory (Bizda qoladigan lets it be blank).
  // Obshiy-ves shared-form sections + the two backend-wired work-area tabs.
  // `codeRequired` only applies to the shared form; reys/adjust have their own forms.
  const SECTIONS = {
    top: { title: "Top", codeRequired: true },
    topchiqgan: { title: "Topdan chiqgan", codeRequired: false },
    bizda: { title: "Bizda qoladigan", codeRequired: false },
    chiqgan: { title: "Bizdan chiqgan", codeRequired: false },
    reys: { title: "Reys hisoboti" },
    adjust: { title: "Adashgan yuklar" },
  };
  const ENTRIES_PAGE = 15;

  function formatApiError(detail, fallback = "Xatolik") {
    if (!detail) return fallback;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      const msgs = detail
        .map((d) => (d && (d.msg || d.detail || d.message)) || (typeof d === "string" ? d : ""))
        .filter(Boolean);
      return msgs.length ? msgs.join(", ") : fallback;
    }
    if (typeof detail === "object") {
      return detail.msg || detail.detail || detail.message || fallback;
    }
    return String(detail);
  }

  // ---- App state ----
  const state = {
    activeTab: "report",
    reportId: null,
    reportName: "",
    photos: [], // reys photos { id, file, url }
    adjPhotos: [], // adashgan photos
    topPhotos: [], // shared Obshiy-ves form photos (one section open at a time)
    topWeightRaw: "",
    topCoef: { mode: "none", value: 0 },
    topCodeFree: false, // pencil unlocked → karobka kodi accepts any character
    topFast: false, // fast-mode capture loop
    reysFast: false, // kargolarga tarqatish fast-mode capture loop
    formSection: "top", // which SECTIONS entry the form is currently editing
    entries: { top: [], topchiqgan: [], bizda: [], chiqgan: [], reys: [], adjust: [] },
    entriesLoading: { top: false, topchiqgan: false, bizda: false, chiqgan: false, reys: false, adjust: false },
    type: "akb",
    customTypes: [], // server-persisted user-added types
    inventory: {}, // tovar_turi -> weight (from server)
    boxCounts: {}, // tovar_turi -> count of boxes (from server)
    stockSearch: "",
    coef: { mode: "none", value: 0, boxWeight: 0 }, // mode: none | box | fixed | custom
    weightRaw: "",
    adjFrom: "",
    adjTo: "",
    adjWeightRaw: "",
    lastFilterChannel: "",
  };

  let remember = false;
  try { remember = localStorage.getItem("reys-remember") === "1"; } catch (_) {}
  try { state.topFast = localStorage.getItem("reys-top-fast") === "1"; } catch (_) {}
  try { state.reysFast = localStorage.getItem("reys-fast") === "1"; } catch (_) {}
  let homeReports = [];
  let homeReportsMax = 200;
  let homeSearchQuery = "";
  let homeArchiveOpen = false;
  let homeRenderKey = "";
  let reportsLoaded = false;
  let routeRestoring = false;
  let suppressTabRoute = false;
  let activityReturnRoute = "";

  function parseRoute() {
    let raw = (location.hash || "").replace(/^#\/?/, "");
    try { raw = decodeURIComponent(raw); } catch (_) {}
    const parts = raw.split("/").filter(Boolean);
    if (!parts.length || parts[0] === "reports") return { kind: "reports" };
    if (parts[0] !== "report" || !parts[1]) return { kind: "reports" };
    const reportId = Number(parts[1]);
    const page = parts[2] || "menu";
    return {
      kind: "report",
      reportId,
      page,
      section: parts[3] || "",
    };
  }

  function setRoute(path, replace) {
    if (routeRestoring) return;
    const next = `#${path.replace(/^#?\/?/, "/")}`;
    if (location.hash === next) return;
    try {
      if (replace) history.replaceState(null, "", next);
      else history.pushState(null, "", next);
    } catch (_) {
      location.hash = next;
    }
  }

  function findCachedReport(reportId) {
    return homeReports.find((r) => Number(r.id) === Number(reportId));
  }

  // iOS numeric keyboards can emit a comma as the decimal separator — normalize
  // to a dot and drop stray chars / extra dots so parseFloat works.
  function cleanDecimal(v) {
    v = String(v == null ? "" : v).replace(/,/g, ".").replace(/[^\d.]/g, "");
    const i = v.indexOf(".");
    if (i !== -1) v = v.slice(0, i + 1) + v.slice(i + 1).replace(/\./g, "");
    return v;
  }

  function sameNum(a, b) {
    return Math.abs((Number(a) || 0) - (Number(b) || 0)) <= 0.0001;
  }

  function sameText(a, b) {
    return String(a || "").trim() === String(b || "").trim();
  }

  // Union of default types, inventory types, and locally-added custom types.
  function allTypes() {
    const set = new Set(DEFAULT_TYPES);
    state.customTypes.forEach((t) => set.add(t));
    Object.entries(state.inventory).forEach(([t, w]) => {
      if (Number(w) !== 0) set.add(t);
    });
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  async function loadTypes() {
    try {
      const res = await fetch("/api/types", { headers: authHeaders() });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) return;
      state.customTypes = Array.isArray(json.custom) ? json.custom : [];
      if (sheetOpen) renderSheet(els.sheetInput.value || "");
    } catch (_) {}
  }

  const authHeaders = () => (inTelegram ? { "X-Telegram-Init-Data": tg.initData } : {});

  function closestNode(node, selector) {
    const el = node && node.nodeType === 1 ? node : node && node.parentElement;
    return el && el.closest ? el.closest(selector) : null;
  }

  let photoSeq = 0;
  let sheetOpen = false;
  let pendingClose = null; // { done, timer } for an in-flight close animation

  // ---- Element refs ----
  const $ = (sel) => document.querySelector(sel);
  const els = {
    tabs: document.querySelectorAll(".tab"),
    panels: { report: $("#panel-report"), lost: $("#panel-lost"), stock: $("#panel-stock") },
    photoGrid: $("#photoGrid"),
    photoCounter: $("#photoCounter"),
    btnGallery: $("#btnGallery"),
    btnCamera: $("#btnCamera"),
    inGallery: $("#inGallery"),
    inCamera: $("#inCamera"),
    camModal: $("#camModal"),
    camVideo: $("#camVideo"),
    camClose: $("#camClose"),
    camFlip: $("#camFlip"),
    camShot: $("#camShot"),
    camCanvas: $("#camCanvas"),
    camZoom: $("#camZoom"),
    lightbox: $("#lightbox"),
    lightboxImg: $("#lightboxImg"),
    lightboxClose: $("#lightboxClose"),
    lightboxDel: $("#lightboxDel"),
    lightboxPrev: $("#lightboxPrev"),
    lightboxNext: $("#lightboxNext"),
    lightboxCount: $("#lightboxCount"),
    lightboxCaption: $("#lightboxCaption"),
    lightboxCapMain: $("#lightboxCapMain"),
    lightboxCapSub: $("#lightboxCapSub"),
    lightboxEdit: $("#lightboxEdit"),
    lightboxEditPanel: $("#lightboxEditPanel"),
    lbEditTitle: $("#lbEditTitle"),
    lbEditNameLabel: $("#lbEditNameLabel"),
    lbEditName: $("#lbEditName"),
    lbEditWeight: $("#lbEditWeight"),
    lbEditCoefRow: $("#lbEditCoefRow"),
    lbEditCoefLabel: $("#lbEditCoefLabel"),
    lbEditCoef: $("#lbEditCoef"),
    lbEditCancel: $("#lbEditCancel"),
    lbEditSave: $("#lbEditSave"),
    reysViewBtn: $("#reysViewBtn"),
    reysViewCount: $("#reysViewCount"),
    adjViewBtn: $("#adjViewBtn"),
    adjViewCount: $("#adjViewCount"),
    typeSelect: $("#typeSelect"),
    typeValue: $("#typeValue"),
    typePencil: $("#typePencil"),
    coefChips: $("#coefChips"),
    coefBoxMenu: $("#coefBoxMenu"),
    coefCustomWrap: $("#coefCustomWrap"),
    coefCustom: $("#coefCustom"),
    weight: $("#weight"),
    weightQuickSave: $("#weightQuickSave"),
    saveBtn: $("#saveBtn"),
    // adashgan yuklar (tab 2)
    adjFromSelect: $("#adjFromSelect"),
    adjFromValue: $("#adjFromValue"),
    adjFromBal: $("#adjFromBal"),
    adjToSelect: $("#adjToSelect"),
    adjToValue: $("#adjToValue"),
    adjToBal: $("#adjToBal"),
    adjWeight: $("#adjWeight"),
    adjSaveBtn: $("#adjSaveBtn"),
    balances: $("#balances"),
    stockSearchInput: $("#stockSearchInput"),
    stockTotalWeight: $("#stockTotalWeight"),
    stockTotalBoxes: $("#stockTotalBoxes"),
    stockActiveTypes: $("#stockActiveTypes"),
    stockListCount: $("#stockListCount"),
    // activity
    activityBtn: $("#activityBtn"),
    activityScreen: $("#activityScreen"),
    activityClose: $("#activityClose"),
    activityList: $("#activityList"),
    actDate: $("#actDate"),
    actPrev: $("#actPrev"),
    actNext: $("#actNext"),
    sheet: $("#sheet"),
    sheetBackdrop: $("#sheetBackdrop"),
    sheetGrip: $("#sheetGrip"),
    sheetClose: $("#sheetClose"),
    sheetTitle: $("#sheetTitle"),
    sheetInput: $("#sheetInput"),
    sheetList: $("#sheetList"),
    themeColor: $("#themeColor"),
    themeBtn: $("#themeBtn"),
    toast: $("#toast"),
    passkeyAddBtn: $("#passkeyAddBtn"),
    passkeyLoginWrap: $("#passkeyLoginWrap"),
    passkeyLoginBtn: $("#passkeyLoginBtn"),
    loginScreen: $("#loginScreen"),
    loginForm: $("#loginForm"),
    loginUser: $("#loginUser"),
    loginPass: $("#loginPass"),
    passToggle: $("#passToggle"),
    loginSubmit: $("#loginSubmit"),
    loginError: $("#loginError"),
    // reports / home
    backHomeBtn: $("#backHomeBtn"),
    reportName: $("#reportName"),
    settingsBtn: $("#settingsBtn"),
    homeScreen: $("#homeScreen"),
    homeRefreshBtn: $("#homeRefreshBtn"),
    homeSettingsBtn: $("#homeSettingsBtn"),
    homeThemeBtn: $("#homeThemeBtn"),
    newReportBtn: $("#newReportBtn"),
    homeFilterBtn: $("#homeFilterBtn"),
    homeSearchWrap: $("#homeSearchWrap"),
    homeSearchInput: $("#homeSearchInput"),
    homeSearchClear: $("#homeSearchClear"),
    homeHint: $("#homeHint"),
    reportList: $("#reportList"),
    // report section menu
    menuScreen: $("#menuScreen"),
    menuTitle: $("#menuTitle"),
    menuRenameBtn: $("#menuRenameBtn"),
    menuBackBtn: $("#menuBackBtn"),
    menuTotalBtn: $("#menuTotalBtn"),
    menuTotalXls: $("#menuTotalXls"),
    menuDistBtn: $("#menuDistBtn"),
    menuDistXls: $("#menuDistXls"),
    // Obshiy ves submenu
    obshiyScreen: $("#obshiyScreen"),
    obshiyBackBtn: $("#obshiyBackBtn"),
    obshiyTopBtn: $("#obshiyTopBtn"),
    obshiyNeededBtn: $("#obshiyNeededBtn"),
    menuCompareBtn: $("#menuCompareBtn"),
    compareScreen: $("#compareScreen"),
    compareBackBtn: $("#compareBackBtn"),
    compareTitle: $("#compareTitle"),
    compareTabs: $("#compareTabs"),
    compareUpload: $("#compareUpload"),
    compareInput: $("#compareInput"),
    compareNote: $("#compareNote"),
    compareRetry: $("#compareRetry"),
    compareFiles: $("#compareFiles"),
    compareEmpty: $("#compareEmpty"),
    compareResult: $("#compareResult"),
    compareExcelTotal: $("#compareExcelTotal"),
    compareOursTotal: $("#compareOursTotal"),
    compareDiffTotal: $("#compareDiffTotal"),
    compareHint: $("#compareHint"),
    compareAll: $("#compareAll"),
    compareDiff: $("#compareDiff"),
    compareRows: $("#compareRows"),
    compareNoDiff: $("#compareNoDiff"),
    neededCount: $("#neededCount"),
    neededBackdrop: $("#neededBackdrop"),
    neededSheet: $("#neededSheet"),
    neededTitle: $("#neededTitle"),
    neededClose: $("#neededClose"),
    neededInput: $("#neededInput"),
    neededAddBtn: $("#neededAddBtn"),
    neededError: $("#neededError"),
    neededState: $("#neededState"),
    neededList: $("#neededList"),
    obshiyTopChiqganBtn: $("#obshiyTopChiqganBtn"),
    obshiyBizdaBtn: $("#obshiyBizdaBtn"),
    obshiyChiqganBtn: $("#obshiyChiqganBtn"),
    // Shared Obshiy-ves form (Top / Bizda qoladigan / Bizdan chiqgan)
    topScreen: $("#topScreen"),
    topTitle: $("#topTitle"),
    topBackBtn: $("#topBackBtn"),
    topViewBtn: $("#topViewBtn"),
    topViewCount: $("#topViewCount"),
    topPhotoGrid: $("#topPhotoGrid"),
    topPhotoCounter: $("#topPhotoCounter"),
    topBtnGallery: $("#topBtnGallery"),
    topBtnCamera: $("#topBtnCamera"),
    topCodeLabel: $("#topCodeLabel"),
    topCode: $("#topCode"),
    topCodePencil: $("#topCodePencil"),
    topCoefChips: $("#topCoefChips"),
    topCoefCustomWrap: $("#topCoefCustomWrap"),
    topCoefCustom: $("#topCoefCustom"),
    topWeight: $("#topWeight"),
    topFast: $("#topFast"),
    topFastBanner: $("#topFastBanner"),
    topSave: $("#topSave"),
    // Saved-entries viewer
    entriesScreen: $("#entriesScreen"),
    entriesBackBtn: $("#entriesBackBtn"),
    entriesTitle: $("#entriesTitle"),
    entriesList: $("#entriesList"),
    entriesActions: $("#entriesActions"),
    entriesSendUnsentBtn: $("#entriesSendUnsentBtn"),
    entriesResendSentBtn: $("#entriesResendSentBtn"),
    entriesSendSelectedBtn: $("#entriesSendSelectedBtn"),
    entriesPager: $("#entriesPager"),
    entriesPrev: $("#entriesPrev"),
    entriesNext: $("#entriesNext"),
    entriesPageLabel: $("#entriesPageLabel"),
    // entries filter & search toolbar
    entriesToolbar: $("#entriesToolbar"),
    entriesSearchInput: $("#entriesSearchInput"),
    entriesSearchClear: $("#entriesSearchClear"),
    entriesExactBtn: $("#entriesExactBtn"),
    entriesFilterToggle: $("#entriesFilterToggle"),
    entriesFilterDot: $("#entriesFilterDot"),
    entriesFilterPanel: $("#entriesFilterPanel"),
    entriesDateChips: $("#entriesDateChips"),
    entriesCustomDateRow: $("#entriesCustomDateRow"),
    entriesDateFrom: $("#entriesDateFrom"),
    entriesDateTo: $("#entriesDateTo"),
    entriesSortSelect: $("#entriesSortSelect"),
    entriesStatusSelect: $("#entriesStatusSelect"),
    entriesTypeField: $("#entriesTypeField"),
    entriesTypeSelect: $("#entriesTypeSelect"),
    entriesFilterReset: $("#entriesFilterReset"),
    entriesFilterApply: $("#entriesFilterApply"),
    entriesSummaryBar: $("#entriesSummaryBar"),
    entriesSummaryCount: $("#entriesSummaryCount"),
    entriesSummaryWeight: $("#entriesSummaryWeight"),
    entriesQuickReset: $("#entriesQuickReset"),
    // entry actions (kebab menu)
    entryActBackdrop: $("#entryActBackdrop"),
    entryActSheet: $("#entryActSheet"),
    entryEditBtn: $("#entryEditBtn"),
    entryDeleteBtn: $("#entryDeleteBtn"),
    nameBackdrop: $("#nameBackdrop"),
    nameSheet: $("#nameSheet"),
    nameSheetTitle: $("#nameSheetTitle"),
    nameClose: $("#nameClose"),
    nameInput: $("#nameInput"),
    nameSave: $("#nameSave"),
    nameError: $("#nameError"),
    reportsFilterBackdrop: $("#reportsFilterBackdrop"),
    reportsFilterSheet: $("#reportsFilterSheet"),
    reportsFilterClose: $("#reportsFilterClose"),
    filterTovarSelect: $("#filterTovarSelect"),
    filterReportsList: $("#filterReportsList"),
    filterSelectAllReports: $("#filterSelectAllReports"),
    filterSpecialOnlyReports: $("#filterSpecialOnlyReports"),
    filterClearReports: $("#filterClearReports"),
    filterReportsSearch: $("#filterReportsSearch"),
    filterChannelInput: $("#filterChannelInput"),
    filterDownloadBtn: $("#filterDownloadBtn"),
    filterSendBtn: $("#filterSendBtn"),
    filterExportError: $("#filterExportError"),
    reportMoreBackdrop: $("#reportMoreBackdrop"),
    reportMoreSheet: $("#reportMoreSheet"),
    reportMoreTitle: $("#reportMoreTitle"),
    reportMoreClose: $("#reportMoreClose"),
    reportMoreTextBtn: $("#reportMoreTextBtn"),
    reportMoreDocxBtn: $("#reportMoreDocxBtn"),
    reportMoreSpecialBtn: $("#reportMoreSpecialBtn"),
    reportMoreSpecialLabel: $("#reportMoreSpecialLabel"),
    reportMoreKgFixBtn: $("#reportMoreKgFixBtn"),
    specialReysBackdrop: $("#specialReysBackdrop"),
    specialReysSheet: $("#specialReysSheet"),
    specialReysTitle: $("#specialReysTitle"),
    specialReysClose: $("#specialReysClose"),
    specialReysNameInput: $("#specialReysNameInput"),
    specialReysSaveBtn: $("#specialReysSaveBtn"),
    specialReysClearBtn: $("#specialReysClearBtn"),
    specialReysError: $("#specialReysError"),
    specialTextBackdrop: $("#specialTextBackdrop"),
    specialTextSheet: $("#specialTextSheet"),
    specialTextTitle: $("#specialTextTitle"),
    specialTextClose: $("#specialTextClose"),
    specialTextCopyAllBtn: $("#specialTextCopyAllBtn"),
    specialTextDownloadDocxBtn: $("#specialTextDownloadDocxBtn"),
    specialTextList: $("#specialTextList"),
    specialTextError: $("#specialTextError"),
    kgFixBackdrop: $("#kgFixBackdrop"),
    kgFixSheet: $("#kgFixSheet"),
    kgFixTitle: $("#kgFixTitle"),
    kgFixClose: $("#kgFixClose"),
    kgFixTovarSelect: $("#kgFixTovarSelect"),
    kgFixWeightInput: $("#kgFixWeightInput"),
    kgFixNoteInput: $("#kgFixNoteInput"),
    kgFixSaveBtn: $("#kgFixSaveBtn"),
    kgFixError: $("#kgFixError"),
    presetBackdrop: $("#presetBackdrop"),
    presetSheet: $("#presetSheet"),
    presetSheetTitle: $("#presetSheetTitle"),
    presetSheetClose: $("#presetSheetClose"),
    presetInputLabel: $("#presetInputLabel"),
    presetValueInput: $("#presetValueInput"),
    presetSuffix: $("#presetSuffix"),
    presetHint: $("#presetHint"),
    presetSaveBtn: $("#presetSaveBtn"),
    presetManageWrap: $("#presetManageWrap"),
    presetTagsList: $("#presetTagsList"),
    presetError: $("#presetError"),
    coefAddBtn: $("#coefAddBtn"),
    coefBoxAddBtn: $("#coefBoxAddBtn"),
    topCoefAddBtn: $("#topCoefAddBtn"),
    setBackdrop: $("#setBackdrop"),
    setSheet: $("#setSheet"),
    setClose: $("#setClose"),
    rememberToggle: $("#rememberToggle"),
    reysFastToggle: $("#reysFastToggle"),
    reysFastBanner: $("#reysFastBanner"),
    zeroCoefBtn: $("#zeroCoefBtn"),
    outboxDiagBtn: $("#outboxDiagBtn"),
    outboxBackdrop: $("#outboxBackdrop"),
    outboxSheet: $("#outboxSheet"),
    outboxClose: $("#outboxClose"),
    outboxRefresh: $("#outboxRefresh"),
    outboxSync: $("#outboxSync"),
    outboxSummary: $("#outboxSummary"),
    outboxList: $("#outboxList"),
    outboxPillWrap: $("#outboxPillWrap"),
    outboxPill: $("#outboxPill"),
    outboxPillText: $("#outboxPillText"),
    // adashgan photos
    adjPhotoGrid: $("#adjPhotoGrid"),
    adjPhotoCounter: $("#adjPhotoCounter"),
    adjBtnGallery: $("#adjBtnGallery"),
    adjBtnCamera: $("#adjBtnCamera"),
    // custom app background & appearance settings
    appBgWrap: $("#appBgWrap"),
    appBgVideo: $("#appBgVideo"),
    appBgImage: $("#appBgImage"),
    appBgOverlay: $("#appBgOverlay"),
    bgSettingsBackdrop: $("#bgSettingsBackdrop"),
    bgSettingsSheet: $("#bgSettingsSheet"),
    bgSettingsClose: $("#bgSettingsClose"),
    bgPreviewCard: $("#bgPreviewCard"),
    bgPreviewVideo: $("#bgPreviewVideo"),
    bgPreviewImage: $("#bgPreviewImage"),
    bgPreviewOverlay: $("#bgPreviewOverlay"),
    bgPreviewBadge: $("#bgPreviewBadge"),
    bgPickVideoBtn: $("#bgPickVideoBtn"),
    bgPickImageBtn: $("#bgPickImageBtn"),
    bgResetBtn: $("#bgResetBtn"),
    bgVideoInput: $("#bgVideoInput"),
    bgImageInput: $("#bgImageInput"),
    bgDimRange: $("#bgDimRange"),
    bgDimVal: $("#bgDimVal"),
    bgBlurRange: $("#bgBlurRange"),
    bgBlurVal: $("#bgBlurVal"),
    bgSettingsError: $("#bgSettingsError"),
  };

  // ---- Theme (admin-controllable: auto / light / dark) ----
  const THEME_KEY = "reys-theme";
  const THEME_MODES = ["auto", "light", "dark"];
  const THEME_ICONS = {
    auto: '<svg viewBox="0 0 24 24" class="ic"><path d="M12 2a10 10 0 1 0 0 20V2Z"/></svg>',
    light:
      '<svg viewBox="0 0 24 24" class="ic"><path d="M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Zm0-6a1 1 0 0 1 1 1v2a1 1 0 1 1-2 0V2a1 1 0 0 1 1-1Zm0 18a1 1 0 0 1 1 1v2a1 1 0 1 1-2 0v-2a1 1 0 0 1 1-1Zm11-7a1 1 0 0 1-1 1h-2a1 1 0 1 1 0-2h2a1 1 0 0 1 1 1ZM5 12a1 1 0 0 1-1 1H2a1 1 0 1 1 0-2h2a1 1 0 0 1 1 1Zm14.07 7.07a1 1 0 0 1-1.41 0l-1.42-1.42a1 1 0 0 1 1.42-1.41l1.41 1.41a1 1 0 0 1 0 1.42ZM7.76 7.76a1 1 0 0 1-1.41 0L4.93 6.34a1 1 0 0 1 1.41-1.41l1.42 1.41a1 1 0 0 1 0 1.42Zm11.31-2.83a1 1 0 0 1 0 1.41l-1.41 1.42a1 1 0 0 1-1.42-1.42l1.42-1.41a1 1 0 0 1 1.41 0ZM7.76 16.24a1 1 0 0 1 0 1.42l-1.42 1.41a1 1 0 0 1-1.41-1.41l1.41-1.42a1 1 0 0 1 1.42 0Z"/></svg>',
    dark: '<svg viewBox="0 0 24 24" class="ic"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>',
  };
  const THEME_LABELS = { auto: "Mavzu: Avto", light: "Mavzu: Yorug'", dark: "Mavzu: Tungi" };

  let themeMode = "auto";
  try { themeMode = localStorage.getItem(THEME_KEY) || "auto"; } catch (_) {}
  if (THEME_MODES.indexOf(themeMode) === -1) themeMode = "auto";

  function effectiveScheme() {
    if (themeMode === "light" || themeMode === "dark") return themeMode;
    if (tg && tg.colorScheme) return tg.colorScheme;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function rgbToHex(rgb) {
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(rgb || "");
    if (!m) return null;
    return "#" + [1, 2, 3].map((i) => Number(m[i]).toString(16).padStart(2, "0")).join("");
  }

  function syncTelegramChrome() {
    let hex = null;
    try {
      hex = rgbToHex(getComputedStyle(document.body).backgroundColor);
      if (els.themeColor && hex) els.themeColor.setAttribute("content", hex);
    } catch (_) {}
    if (!tg) return;
    // Newer clients accept a hex; older accept only keywords; both are wrapped.
    try { if (tg.setBackgroundColor) tg.setBackgroundColor(hex || "secondary_bg_color"); } catch (_) {}
    try { if (tg.setHeaderColor) tg.setHeaderColor(hex || "secondary_bg_color"); } catch (_) {}
  }

  function applyTheme() {
    const root = document.documentElement;
    if (themeMode === "auto") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", themeMode);
    root.style.colorScheme = effectiveScheme();
    document.querySelectorAll(".js-theme").forEach((b) => {
      b.innerHTML = THEME_ICONS[themeMode];
      b.setAttribute("aria-label", THEME_LABELS[themeMode]);
      b.title = THEME_LABELS[themeMode];
    });
    syncTelegramChrome();
  }

  function cycleTheme() {
    themeMode = THEME_MODES[(THEME_MODES.indexOf(themeMode) + 1) % THEME_MODES.length];
    try { localStorage.setItem(THEME_KEY, themeMode); } catch (_) {}
    applyTheme();
    haptic("select");
  }

  // ---- Telegram init ----
  function initTelegram() {
    if (tg) {
      tg.ready();
      tg.expand();
      // Clear any lingering native MainButton (we use a single in-page Save
      // button instead — avoids a stale/duplicate Telegram bottom-bar button).
      if (tg.MainButton) { try { tg.MainButton.hide(); } catch (_) {} }
      // When the user flips their Telegram theme, only follow it in auto mode.
      if (tg.onEvent) tg.onEvent("themeChanged", () => { if (themeMode === "auto") applyTheme(); });
      if (tg.BackButton) tg.BackButton.onClick(onBack);
    }
    applyTheme();
    document.querySelectorAll(".js-theme").forEach((b) => b.addEventListener("click", cycleTheme));
    els.saveBtn.addEventListener("click", onSave);
    if (els.weightQuickSave) els.weightQuickSave.addEventListener("click", onSave);
    // Inside Telegram the user is authenticated immediately — go to the home list.
    if (inTelegram) showHome();
  }

  // Show the Telegram BackButton whenever we're not at the home root.
  function syncBackButton() {
    if (!inTelegram || !tg.BackButton) return;
    const overlay =
      sheetOpen ||
      !els.camModal.hidden || !els.lightbox.hidden || !els.activityScreen.hidden ||
      !els.entriesScreen.hidden || !els.entryActSheet.hidden ||
      !els.nameSheet.hidden || !els.setSheet.hidden || !els.outboxSheet.hidden ||
      (els.reportsFilterSheet && !els.reportsFilterSheet.hidden) ||
      (els.specialTextSheet && !els.specialTextSheet.hidden) ||
      (els.bgSettingsSheet && !els.bgSettingsSheet.hidden);
    if (overlay || (state.reportId && els.homeScreen.hidden)) tg.BackButton.show();
    else tg.BackButton.hide();
  }

  // `body.locked` (overflow:hidden) must stay on while ANY full-screen overlay or
  // sheet is open. It's a plain class (not ref-counted), so closing one layer
  // (lightbox/camera) must recompute it, not blindly drop it — otherwise the page
  // scroll-unlocks behind a still-open .screen and rubber-bands on iOS.
  function anyOverlayOpen() {
    return (
      sheetOpen ||
      !els.homeScreen.hidden || !els.menuScreen.hidden || !els.obshiyScreen.hidden ||
      !els.compareScreen.hidden ||
      !els.topScreen.hidden || !els.entriesScreen.hidden || !els.activityScreen.hidden ||
      !els.camModal.hidden || !els.lightbox.hidden ||
      !els.nameSheet.hidden || !els.setSheet.hidden || !els.outboxSheet.hidden || !els.entryActSheet.hidden ||
      (els.reportsFilterSheet && !els.reportsFilterSheet.hidden) ||
      (els.reportMoreSheet && !els.reportMoreSheet.hidden) ||
      (els.specialReysSheet && !els.specialReysSheet.hidden) ||
      (els.specialTextSheet && !els.specialTextSheet.hidden) ||
      (els.kgFixSheet && !els.kgFixSheet.hidden) ||
      (els.presetSheet && !els.presetSheet.hidden) ||
      !els.neededSheet.hidden ||
      (els.bgSettingsSheet && !els.bgSettingsSheet.hidden)
    );
  }
  function syncLock() { document.body.classList.toggle("locked", anyOverlayOpen()); }

  function haptic(type) {
    if (tg && tg.HapticFeedback) {
      if (type === "select") tg.HapticFeedback.selectionChanged();
      else tg.HapticFeedback.impactOccurred(type || "light");
    }
  }

  // Telegram BackButton: dismiss the topmost overlay, else go home.
  function onBack() {
    const neededOk = document.querySelector(".needed-alert__ok");
    if (neededOk) { neededOk.click(); return; }
    if (!els.lightbox.hidden) { closeLightbox(); return; }
    if (!els.camModal.hidden) { closeCamera(); return; }
    if (!els.entryActSheet.hidden) { closeEntryActions(); return; }
    if (!els.outboxSheet.hidden) { closeOutboxDiag(); return; }
    if (els.presetSheet && !els.presetSheet.hidden) { closePresetSheet(); return; }
    if (!els.neededSheet.hidden) { closeNeededSheet(); return; }
    if (els.specialTextSheet && !els.specialTextSheet.hidden) { closeSpecialTextModal(); return; }
    if (els.specialReysSheet && !els.specialReysSheet.hidden) { closeSpecialReysSheet(); return; }
    if (els.kgFixSheet && !els.kgFixSheet.hidden) { closeKgFixSheet(); return; }
    if (els.reportMoreSheet && !els.reportMoreSheet.hidden) { closeReportMore(); return; }
    if (els.bgSettingsSheet && !els.bgSettingsSheet.hidden) { closeBgSettings(); return; }
    if (!els.nameSheet.hidden) { closeNameSheet(); syncBackButton(); return; }
    if (els.reportsFilterSheet && !els.reportsFilterSheet.hidden) { closeReportsFilter(); return; }
    if (!els.setSheet.hidden) { closeSettings(); syncBackButton(); return; }
    if (sheetOpen) { closeSheet(); return; }
    if (!els.activityScreen.hidden) { closeActivity(); return; }
    if (!els.entriesScreen.hidden) { closeEntries(); return; }   // viewer → form
    if (!els.topScreen.hidden) { formBack(); return; }           // form → Obshiy submenu
    if (!els.obshiyScreen.hidden) { showMenu(); return; }        // Obshiy → report menu
    if (!els.compareScreen.hidden) { showMenu(); return; }       // compare → report menu
    if (!els.menuScreen.hidden) { showHome(); return; }          // menu → reports list
    if (state.reportId && els.homeScreen.hidden) { showMenu(); return; } // work area → menu
  }

  // ---- Tabs ----
  function setTab(name) {
    state.activeTab = name;
    els.tabs.forEach((t) => {
      const on = t.dataset.tab === name;
      t.classList.toggle("is-active", on);
      t.setAttribute("aria-selected", on ? "true" : "false");
    });
    els.panels.report.classList.toggle("is-active", name === "report");
    els.panels.report.hidden = name !== "report";
    els.panels.lost.classList.toggle("is-active", name === "lost");
    els.panels.lost.hidden = name !== "lost";
    if (els.panels.stock) {
      els.panels.stock.classList.toggle("is-active", name === "stock");
      els.panels.stock.hidden = name !== "stock";
    }
    // Save only applies to the report tab.
    els.saveBtn.style.display = name === "report" ? "" : "none";
    if (!suppressTabRoute && workAreaVisible()) {
      const sub = name === "lost" ? "adjust" : name === "stock" ? "stock" : "reys";
      setRoute(`/report/${state.reportId}/kargo/${sub}`, true);
    }
    if (name === "stock") {
      loadInventory();
    }
    haptic("select");
  }

  els.tabs.forEach((t) => t.addEventListener("click", () => setTab(t.dataset.tab)));

  // ---- Photos (two independent sets: reys "photos", adashgan "adjPhotos") ----
  let activePk = "photos"; // which set the gallery/camera currently targets
  let savingTop = false;

  function updateTopSaveAvailability() {
    if (!els.topSave) return;
    const missingPhoto = state.topPhotos.length === 0;
    els.topSave.disabled = savingTop || missingPhoto;
    els.topSave.title = missingPhoto ? "Kamida 1 ta rasm qo'shing" : "";
  }

  function photoEls(pk) {
    if (pk === "adjPhotos")
      return { grid: els.adjPhotoGrid, counter: els.adjPhotoCounter, bg: els.adjBtnGallery, bc: els.adjBtnCamera };
    if (pk === "topPhotos")
      return { grid: els.topPhotoGrid, counter: els.topPhotoCounter, bg: els.topBtnGallery, bc: els.topBtnCamera };
    return { grid: els.photoGrid, counter: els.photoCounter, bg: els.btnGallery, bc: els.btnCamera };
  }

  function renderPhotos(pk) {
    const e = photoEls(pk);
    const arr = state[pk];
    e.grid.innerHTML = "";
    arr.forEach((p) => {
      const cell = document.createElement("div");
      cell.className = "thumb";
      const img = document.createElement("img");
      img.src = p.url;
      img.alt = "";
      img.addEventListener("click", () => openLightbox(p, pk));
      const del = document.createElement("button");
      del.className = "thumb__del";
      del.type = "button";
      del.setAttribute("aria-label", "O'chirish");
      del.textContent = "×";
      del.addEventListener("click", () => removePhoto(p.id, pk));
      cell.append(img, del);
      e.grid.appendChild(cell);
    });
    e.counter.textContent = `${arr.length}/${MAX_PHOTOS}`;
    const full = arr.length >= MAX_PHOTOS;
    e.bg.disabled = full;
    e.bc.disabled = full;
    if (pk === "topPhotos") updateTopSaveAvailability();
  }
  function renderAllPhotos() { renderPhotos("photos"); renderPhotos("adjPhotos"); renderPhotos("topPhotos"); }

  async function convertFileToWebP(file, quality = 0.95) {
    if (!file || !file.type.startsWith("image/")) return file;
    if (file.type === "image/webp") return file;
    try {
      let bmp = null;
      if (typeof createImageBitmap === "function") {
        try { bmp = await createImageBitmap(file); } catch (_) {}
      }
      let width, height, source;
      if (bmp) {
        width = bmp.width;
        height = bmp.height;
        source = bmp;
      } else {
        const img = new Image();
        const url = URL.createObjectURL(file);
        await new Promise((res, rej) => {
          img.onload = () => res();
          img.onerror = rej;
          img.src = url;
        });
        URL.revokeObjectURL(url);
        width = img.naturalWidth || img.width;
        height = img.naturalHeight || img.height;
        source = img;
      }
      if (!width || !height) return file;
      const maxDim = 2560;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(source, 0, 0, width, height);
      if (bmp && bmp.close) bmp.close();

      const blob = await new Promise((res) => canvas.toBlob(res, "image/webp", quality));
      if (blob && blob.size > 0 && blob.size < file.size) {
        const baseName = (file.name || "photo").replace(/\.[^.]+$/, "");
        return new File([blob], `${baseName}.webp`, { type: "image/webp" });
      }
    } catch (_) {
      // Browser canvas couldn't decode format (e.g. raw HEIC on older Safari),
      // keep original file so server Pillow/pillow_heif converts it safely.
    }
    return file;
  }

  async function addFiles(fileList, pk) {
    const rawFiles = Array.from(fileList || []).filter((f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name || ""));
    if (!rawFiles.length) return;
    const arr = state[pk];
    const room = MAX_PHOTOS - arr.length;
    if (room <= 0) { showToast(`Maksimal ${MAX_PHOTOS} ta rasm`, true); return; }
    if (rawFiles.length > room) showToast(`Faqat ${room} ta rasm qo'shildi`, true);
    const toProcess = rawFiles.slice(0, room);

    // Convert to WebP in parallel
    const converted = await Promise.all(toProcess.map((f) => convertFileToWebP(f, 0.95)));
    converted.forEach((file) => {
      arr.push({ id: ++photoSeq, file, url: URL.createObjectURL(file) });
    });
    renderPhotos(pk);
    haptic("light");
    if (pk === "photos" && state.reysFast) {
      setTimeout(() => { try { els.weight.focus(); } catch (_) {} }, 60);
    }
    if (pk === "topPhotos" && state.topFast) {
      setTimeout(() => { try { els.topCode.focus(); } catch (_) {} }, 60);
    }
  }

  function removePhoto(id, pk) {
    const arr = state[pk];
    const idx = arr.findIndex((p) => p.id === id);
    if (idx === -1) return;
    URL.revokeObjectURL(arr[idx].url);
    arr.splice(idx, 1);
    renderPhotos(pk);
    haptic("light");
  }

  els.btnGallery.addEventListener("click", () => { activePk = "photos"; els.inGallery.click(); });
  els.btnCamera.addEventListener("click", () => { activePk = "photos"; openCamera(); });
  els.adjBtnGallery.addEventListener("click", () => { activePk = "adjPhotos"; els.inGallery.click(); });
  els.adjBtnCamera.addEventListener("click", () => { activePk = "adjPhotos"; openCamera(); });
  els.inGallery.addEventListener("change", (e) => { addFiles(e.target.files, activePk); e.target.value = ""; });
  els.inCamera.addEventListener("change", (e) => { addFiles(e.target.files, activePk); e.target.value = ""; });

  // ---- Live camera (getUserMedia) ----
  // The stream stays alive between shots (only the modal toggles display), so
  // the camera permission isn't re-requested on every capture.
  let camStream = null;
  let camFacing = "environment";
  let camZoom = 1; // digital zoom (works on every device)
  const hasCamera = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

  async function startStream(facing) {
    // Acquire the new stream BEFORE stopping the old one, so a failed flip
    // (e.g. device has one camera) leaves the current view intact.
    // {exact} forces the requested front/back on Android (ideal is often ignored,
    // so the flip / front camera wouldn't actually switch); fall back if absent.
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { exact: facing } }, audio: false,
      });
    } catch (e) {
      if (e && e.name === "OverconstrainedError") {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: facing }, audio: false,
        });
      } else {
        throw e;
      }
    }
    stopStream();
    camStream = stream;
    camFacing = facing;
    els.camVideo.srcObject = stream;
    try { await els.camVideo.play(); } catch (_) {} // WebViews need an explicit play()
    setZoom(1);
  }
  function stopStream() {
    if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
  }

  function setZoom(z) {
    camZoom = Math.max(1, Math.min(z, 5));
    els.camVideo.style.transform = `scale(${camZoom})`;
    els.camZoom.textContent = `${camZoom.toFixed(1)}x`;
  }

  async function openCamera() {
    if (state[activePk].length >= MAX_PHOTOS) { showToast(`Maksimal ${MAX_PHOTOS} ta rasm`, true); return; }
    if (!hasCamera) { els.inCamera.click(); return; } // fallback to file-input capture
    els.camModal.hidden = false;
    document.body.classList.add("locked");
    syncBackButton();
    try {
      if (!camStream) await startStream(camFacing);
      else { try { await els.camVideo.play(); } catch (_) {} } // resume the kept-alive stream
    } catch (e) {
      closeCamera();
      const n = e && e.name;
      if (n === "NotAllowedError" || n === "NotFoundError" || n === "NotReadableError") els.inCamera.click();
      else showToast("Kamera ochilmadi", true);
    }
  }

  function closeCamera() {
    els.camModal.hidden = true;
    syncLock(); // keep the lock if the top form / a .screen is still open behind
    syncBackButton();
  }

  function capturePhoto() {
    const v = els.camVideo;
    if (!v.videoWidth) return;
    // Crop the centre region to match the on-screen digital zoom.
    const sw = v.videoWidth / camZoom;
    const sh = v.videoHeight / camZoom;
    const sx = (v.videoWidth - sw) / 2;
    const sy = (v.videoHeight - sh) / 2;
    const canvas = els.camCanvas;
    canvas.width = Math.round(sw);
    canvas.height = Math.round(sh);
    canvas.getContext("2d").drawImage(v, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    const pk = activePk;

    function handleCapturedBlob(blob, mime) {
      if (blob && blob.size > 0) {
        const ext = (mime || "").includes("webp") ? "webp" : "jpg";
        const file = new File([blob], `cam_${Date.now()}_${state[pk].length}.${ext}`, { type: mime || "image/jpeg" });
        addFiles([file], pk);
      }
      closeCamera();
    }

    try {
      canvas.toBlob((blob) => {
        if (blob && blob.size > 0) {
          handleCapturedBlob(blob, "image/webp");
        } else {
          // iOS Safari WebKit fallback: encode to JPEG if WebP returns null or 0-size
          try {
            canvas.toBlob((jpgBlob) => handleCapturedBlob(jpgBlob, "image/jpeg"), "image/jpeg", 0.92);
          } catch (_) {
            closeCamera();
          }
        }
      }, "image/webp", 0.95);
    } catch (_) {
      try {
        canvas.toBlob((jpgBlob) => handleCapturedBlob(jpgBlob, "image/jpeg"), "image/jpeg", 0.92);
      } catch (_) {
        closeCamera();
      }
    }
  }

  async function flipCamera() {
    const next = camFacing === "environment" ? "user" : "environment";
    try { await startStream(next); } catch (_) { showToast("Kamera almashtirilmadi", true); }
  }

  // Pinch-to-zoom.
  let pinch = null;
  const touchDist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  els.camModal.addEventListener("touchstart", (e) => {
    if (e.touches.length === 2) pinch = { d: touchDist(e.touches), z: camZoom };
  }, { passive: true });
  els.camModal.addEventListener("touchmove", (e) => {
    if (pinch && e.touches.length === 2) setZoom(pinch.z * (touchDist(e.touches) / pinch.d));
  }, { passive: true });
  els.camModal.addEventListener("touchend", () => { pinch = null; });

  els.camShot.addEventListener("click", capturePhoto);
  els.camClose.addEventListener("click", closeCamera);
  els.camFlip.addEventListener("click", flipCamera);
  els.camZoom.addEventListener("click", () => setZoom(camZoom >= 3 ? 1 : Math.floor(camZoom) + 1));
  window.addEventListener("pagehide", stopStream);

  // ---- Photo lightbox (Telegram-like: prev/next arrows, counter, caption) ----
  // Two sources: 'form' pages through a live form photo set (deletable, has
  // persistent object URLs) and 'entry' pages through a saved entry's Files
  // (view-only + caption; one ephemeral URL at a time).
  let lb = null; // { mode: 'form'|'entry', pk?, section?, entry?, files?, caption?, i }
  let lbTempUrl = null;
  let lbEditing = false;
  let lbSaving = false;

  function entryPhotoCount(e) {
    if (!e) return 0;
    if (e.files && e.files.length) return e.files.length;
    if (e.photo_idxs && e.photo_idxs.length) return e.photo_idxs.length;
    if (e.photo_urls && e.photo_urls.length) return e.photo_urls.length;
    return Number(e.photoCount) || 0;
  }

  function entryPhotoUrl(entryId, idx) {
    let url = `/api/entry/${entryId}/photo/${idx}`;
    if (inTelegram && tg && tg.initData) {
      url += (url.includes("?") ? "&" : "?") + `init_data=${encodeURIComponent(tg.initData)}`;
    }
    return url;
  }

  function lbItems() {
    if (lb.mode === "form") return state[lb.pk];
    if (lb.files && lb.files.length) return lb.files;
    return lb.urls || [];
  }
  function isLightboxEditable() {
    return !!(lb && lb.mode === "entry" && lb.entry && lb.entry.synced && !lb.entry.pending &&
      (lb.section === "reys" || OBSHIY_SECTIONS.includes(lb.section)));
  }

  // Two-line caption: bold summary + dim meta. Reys shows the arithmetic the
  // admin asked for: "AKB 100 - 0.94 = 99.06 kg".
  function entryCaption(e) {
    const n2 = (v) => String(Math.round(Number(v) * 100) / 100);
    let main;
    if (e.from && e.to) {
      main = `${e.from.toUpperCase()} → ${e.to.toUpperCase()} · ${fmtKg(e.weight)}`;
    } else if (e.type) {
      const coef = Number(e.coefficient) || 0;
      main = coef
        ? `${e.type.toUpperCase()} ${n2(e.weight)} - ${n2(coef)} = ${fmtKg(e.weight - coef)}`
        : `${e.type.toUpperCase()} ${fmtKg(e.weight)}`;
    } else {
      const boxWeight = Number(e.boxWeight) || 0;
      const n = (v) => String(Math.round(Number(v) * 100) / 100);
      main = boxWeight
        ? `${e.code || "—"} · ${fmtKg(e.weight)} · karobka ${n(boxWeight)}`
        : `${e.code || "—"} · ${fmtKg(e.weight)}`;
    }
    return { main, sub: `${fmtTs(e.ts / 1000)} · ${entryPhotoCount(e)} rasm` };
  }

  function lbShow() {
    const items = lbItems();
    if (!items.length) { closeLightbox(); return; }
    lb.i = Math.min(Math.max(lb.i, 0), items.length - 1);
    if (lbTempUrl) { URL.revokeObjectURL(lbTempUrl); lbTempUrl = null; }
    if (lb.mode === "form") {
      els.lightboxImg.src = items[lb.i].url;
    } else if (items[lb.i] instanceof File || items[lb.i] instanceof Blob) {
      lbTempUrl = URL.createObjectURL(items[lb.i]);
      els.lightboxImg.src = lbTempUrl;
    } else if (typeof items[lb.i] === "string") {
      els.lightboxImg.src = items[lb.i];
    }
    const many = items.length > 1;
    const canPrev = lb.i > 0 || hasEntryNeighbor(-1);
    const canNext = lb.i < items.length - 1 || hasEntryNeighbor(1);
    const canPage = many || canPrev || canNext;
    els.lightboxCount.hidden = !canPage;
    els.lightboxCount.textContent = `${lb.i + 1}/${items.length}`;
    els.lightboxPrev.hidden = !canPage;
    els.lightboxNext.hidden = !canPage;
    els.lightboxPrev.disabled = !canPrev;
    els.lightboxNext.disabled = !canNext;
    const cap = lb.mode === "entry" ? lb.caption : null;
    els.lightboxCaption.hidden = !cap;
    els.lightboxCapMain.textContent = cap ? cap.main : "";
    els.lightboxCapSub.textContent = cap ? cap.sub : "";
    els.lightboxEdit.hidden = !isLightboxEditable() || lbEditing;
  }

  function openLightbox(photo, pk) {
    const arr = state[pk || "photos"];
    lb = { mode: "form", pk: pk || "photos", i: Math.max(0, arr.findIndex((p) => p.id === photo.id)) };
    els.lightboxDel.hidden = false;
    lbShow();
    els.lightbox.hidden = false;
    document.body.classList.add("locked");
    syncBackButton();
  }

  function viewEntryPhotos(entry, startIndex) {
    closeLightboxEdit(false);
    const files = entry.files || [];
    const urls = (!files.length && entry.id != null && entry.photo_idxs)
      ? entry.photo_idxs.map((idx) => entryPhotoUrl(entry.id, idx))
      : [];
    lb = {
      mode: "entry",
      section: viewerSection,
      entry,
      files,
      urls,
      caption: entryCaption(entry),
      i: startIndex || 0,
    };
    els.lightboxDel.hidden = true; // view-only — edit/delete live in the kebab menu
    lbShow();
    els.lightbox.hidden = false;
    document.body.classList.add("locked");
    syncBackButton();
  }

  function entryOrder(section) {
    return (state.entries[section] || []).slice().reverse().filter((e) => entryPhotoCount(e) > 0);
  }

  function hasEntryNeighbor(d) {
    if (!lb || lb.mode !== "entry") return false;
    const order = entryOrder(lb.section);
    const cur = order.indexOf(lb.entry);
    return cur >= 0 && !!order[cur + (d > 0 ? 1 : -1)];
  }

  function setLightboxEntry(entry, index) {
    closeLightboxEdit(false);
    const files = entry.files || [];
    const urls = (!files.length && entry.id != null && entry.photo_idxs)
      ? entry.photo_idxs.map((idx) => entryPhotoUrl(entry.id, idx))
      : [];
    lb.entry = entry;
    lb.files = files;
    lb.urls = urls;
    lb.caption = entryCaption(entry);
    const count = files.length || urls.length || 1;
    lb.i = Math.min(Math.max(index || 0, 0), Math.max(count - 1, 0));
  }

  function lbNav(d) {
    if (!lb) return;
    const ni = lb.i + d;
    const items = lbItems();
    if (ni >= 0 && ni < items.length) {
      lb.i = ni;
    } else if (lb.mode === "entry") {
      const order = entryOrder(lb.section);
      const cur = order.indexOf(lb.entry);
      const next = order[cur + (d > 0 ? 1 : -1)];
      if (!next) return;
      const count = next.files ? next.files.length : (next.photo_idxs ? next.photo_idxs.length : 1);
      setLightboxEntry(next, d > 0 ? 0 : count - 1);
    } else {
      return;
    }
    lbShow();
    haptic("select");
  }

  function closeLightbox() {
    els.lightbox.hidden = true;
    els.lightbox.classList.remove("is-editing");
    els.lightboxImg.src = "";
    if (lbTempUrl) { URL.revokeObjectURL(lbTempUrl); lbTempUrl = null; }
    closeLightboxEdit(false);
    lb = null;
    els.lightboxEdit.hidden = true;
    els.lightboxDel.hidden = false;
    syncLock(); // keep the lock if a .screen (entries viewer / top form) is still open
    syncBackButton();
  }

  function deleteFromLightbox() {
    if (!lb || lb.mode !== "form") return;
    const cur = state[lb.pk][lb.i];
    if (cur) removePhoto(cur.id, lb.pk);
    if (!state[lb.pk].length) closeLightbox();
    else lbShow(); // index clamps to the shortened list
  }

  function closeLightboxEdit(refresh) {
    lbEditing = false;
    if (els.lightbox) els.lightbox.classList.remove("is-editing");
    if (els.lightboxEditPanel) els.lightboxEditPanel.hidden = true;
    if (els.lightboxEdit) els.lightboxEdit.hidden = !isLightboxEditable();
    if (refresh && lb) lbShow();
  }

  function openLightboxEdit() {
    if (!isLightboxEditable()) return;
    const e = lb.entry;
    lbEditing = true;
    els.lightbox.classList.add("is-editing");
    els.lightboxEdit.hidden = true;
    els.lightboxEditPanel.hidden = false;
    els.lbEditWeight.value = String(e.weight || "");
    els.lbEditCoef.value = String(e.boxWeight || e.coefficient || "");
    if (lb.section === "reys") {
      els.lbEditTitle.textContent = "Kargolarga tarqatish";
      els.lbEditNameLabel.textContent = "Tovar turi";
      els.lbEditName.value = e.type || "";
      els.lbEditCoefLabel.textContent = "Koeffitsient";
      els.lbEditCoefRow.hidden = false;
    } else {
      els.lbEditTitle.textContent = SECTIONS[lb.section].title;
      els.lbEditNameLabel.textContent = "Karobka kodi";
      els.lbEditName.value = e.code || "";
      els.lbEditCoefLabel.textContent = "Karobka og'irligi";
      els.lbEditCoefRow.hidden = lb.section === "top";
      if (lb.section === "top") els.lbEditCoef.value = "0";
    }
    setTimeout(() => els.lbEditWeight.focus(), 50);
  }

  async function saveLightboxEdit() {
    if (!isLightboxEditable() || lbSaving) return;
    const e = lb.entry;
    const name = els.lbEditName.value.trim();
    const weight = parseFloat(cleanDecimal(els.lbEditWeight.value));
    let coefficient = lb.section === "top" ? 0 : parseFloat(cleanDecimal(els.lbEditCoef.value || "0"));
    if (lb.section === "reys" && !name) { showToast("Tovar turini kiriting", true); return; }
    if (lb.section !== "reys" && SECTIONS[lb.section].codeRequired && !name) { showToast("Karobka kodini kiriting", true); return; }
    if (!isFinite(weight) || weight <= 0) { showToast("Og'irlikni to'g'ri kiriting", true); return; }
    if (!isFinite(coefficient) || coefficient < 0) coefficient = 0;
    const isReysEdit = lb.section === "reys";
    const boxWeight = isReysEdit ? 0 : coefficient;
    if (isReysEdit && weight - coefficient < 0) { showToast("Koeffitsient og'irlikdan katta", true); return; }
    const net = isReysEdit ? Math.round((weight - coefficient) * 1e4) / 1e4 : weight;
    const { section } = lb;
    const codeChanged = !isReysEdit && boxKey(e.code) !== boxKey(name);

    lbSaving = true;
    els.lbEditSave.disabled = true;
    try {
      const fd = new FormData();
      fd.append("init_data", inTelegram ? tg.initData : "");
      fd.append("report_id", String(state.reportId));
      fd.append("weight", String(weight));
      fd.append("coefficient", String(isReysEdit ? coefficient : 0));
      fd.append("coefficient_mode", isReysEdit && coefficient ? "custom" : (boxWeight ? "custom" : "none"));
      if (!isReysEdit) fd.append("box_weight", String(boxWeight || 0));
      const path = lb.section === "reys" ? `/api/report/${e.id}` : `/api/obshiy/${e.id}`;
      if (lb.section === "reys") {
        fd.append("type", name);
      } else {
        fd.append("section", lb.section);
        fd.append("code", name);
      }
      const res = await fetch(path, { method: "PUT", body: fd });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(formatApiError(json.detail, "Yangilab bo'lmadi"));
      if (lb.section === "reys") {
        Object.assign(e, { type: name, weight, coefficient, coefMode: coefficient ? "custom" : "none", net });
        if (json.inventory) state.inventory = json.inventory;
        loadInventory();
      } else {
        Object.assign(e, { code: name, weight, coefficient: 0, boxWeight, coefMode: boxWeight ? "custom" : "none", net });
      }
      if (json.edited) e.editedAt = Date.now();
      lb.caption = entryCaption(e);
      closeLightboxEdit(true);
      renderEntries();
      showToast(json.edited ? "Yangilandi ✓" : "O'zgarish yo'q");
      if (codeChanged) await warnIfNeeded(section, name);
    } catch (err) {
      showToast(err.message || "Yangilab bo'lmadi", true);
    } finally {
      lbSaving = false;
      els.lbEditSave.disabled = false;
    }
  }

  // Swipe left/right to page (Telegram-style). The .lightbox has
  // touch-action:none so the WebView can't consume the pan before touchend;
  // the last touchmove position is tracked because some WebViews report a
  // stale/зero delta in touchend's changedTouches after a suppressed pan.
  let lbTouch = null; // { x, y, lx, ly }
  els.lightbox.addEventListener("touchstart", (e) => {
    lbTouch = e.touches.length === 1
      ? { x: e.touches[0].clientX, y: e.touches[0].clientY, lx: e.touches[0].clientX, ly: e.touches[0].clientY }
      : null; // multi-touch is not a swipe
  }, { passive: true });
  els.lightbox.addEventListener("touchmove", (e) => {
    if (lbTouch && e.touches.length === 1) {
      lbTouch.lx = e.touches[0].clientX;
      lbTouch.ly = e.touches[0].clientY;
    }
  }, { passive: true });
  els.lightbox.addEventListener("touchend", () => {
    if (!lbTouch) return;
    const dx = lbTouch.lx - lbTouch.x;
    const dy = lbTouch.ly - lbTouch.y;
    lbTouch = null;
    // Mostly-horizontal, decisive swipe → page; ignore taps and vertical pans.
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) lbNav(dx > 0 ? -1 : 1);
  }, { passive: true });
  els.lightbox.addEventListener("touchcancel", () => { lbTouch = null; });

  els.lightbox.addEventListener("click", (e) => { if (e.target === els.lightbox) closeLightbox(); });
  els.lightboxClose.addEventListener("click", closeLightbox);
  els.lightboxDel.addEventListener("click", deleteFromLightbox);
  els.lightboxEdit.addEventListener("click", openLightboxEdit);
  els.lbEditCancel.addEventListener("click", () => closeLightboxEdit(true));
  els.lbEditSave.addEventListener("click", saveLightboxEdit);
  els.lightboxEditPanel.addEventListener("click", (e) => e.stopPropagation());
  els.lightboxPrev.addEventListener("click", () => lbNav(-1));
  els.lightboxNext.addEventListener("click", () => lbNav(1));

  // ---- Reports (home) ----
  function confirmDialog(msg) {
    return new Promise((resolve) => {
      const wrap = document.createElement("div");
      wrap.className = "confirm-modal";
      wrap.innerHTML = `
        <div class="confirm-modal__card" role="dialog" aria-modal="true">
          <div class="confirm-modal__title">Tasdiqlang</div>
          <div class="confirm-modal__msg"></div>
          <div class="confirm-modal__actions">
            <button type="button" class="confirm-modal__cancel">Bekor qilish</button>
            <button type="button" class="confirm-modal__ok">Tasdiqlash</button>
          </div>
        </div>`;
      wrap.querySelector(".confirm-modal__msg").textContent = msg;
      const done = (ok) => {
        wrap.classList.add("is-closing");
        setTimeout(() => wrap.remove(), 140);
        syncLock();
        resolve(!!ok);
      };
      wrap.addEventListener("click", (e) => { if (e.target === wrap) done(false); });
      wrap.querySelector(".confirm-modal__cancel").addEventListener("click", () => done(false));
      wrap.querySelector(".confirm-modal__ok").addEventListener("click", () => done(true));
      document.body.appendChild(wrap);
      document.body.classList.add("locked");
    });
  }

  async function downloadDocx(rep, btn) {
    if (!rep || !rep.id) return;
    if (btn) btn.disabled = true;
    try {
      const res = await fetch(`/api/export/docx?report_id=${rep.id}`, { headers: authHeaders() });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.detail || "Word (DOCX) yuklab bo'lmadi");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filenameFromDisposition(
        res.headers.get("content-disposition"),
        `${rep.name || "Hisobot"} ${rep.special_name || ""}.docx`
      );
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("Word hujjati tayyor");
    } catch (e) {
      showToast(e.message || "Word (DOCX) yuklab bo'lmadi", true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function downloadSummaryExcel(rep, btn) {
    if (!rep || !rep.id) return;
    if (btn) btn.disabled = true;
    try {
      const res = await fetch(`/api/export/summary?report_id=${rep.id}`, { headers: authHeaders() });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.detail || "Excel yuklab bo'lmadi");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filenameFromDisposition(
        res.headers.get("content-disposition"),
        `${rep.name || "Hisobot"} UMUMIY HISOBOT.xlsx`
      );
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("Excel tayyor");

      // Agar reysda maxsus nom mavjud bo'lsa, Word (.docx) hisoboti ham avtomatik yuklanadi
      if (rep.special_name) {
        setTimeout(() => downloadDocx(rep), 350);
      }
    } catch (e) {
      showToast(e.message || "Excel yuklab bo'lmadi", true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // month: "YYYY-MM" for one month, "YYYY" for every month of that year.
  async function downloadMonthlyExcel(month, btn) {
    if (btn.disabled) return;
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    haptic("select");
    try {
      const res = await fetch(`/api/export/monthly?month=${encodeURIComponent(month)}`, { headers: authHeaders() });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(formatApiError(json.detail, "Excel yuklab bo'lmadi"));
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = filenameFromDisposition(res.headers.get("content-disposition"), "Oylik hisobot.xlsx");
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("Excel tayyor");
    } catch (e) {
      showToast(e.message || "Excel yuklab bo'lmadi", true);
      haptic("rigid");
    } finally {
      btn.disabled = false;
      btn.removeAttribute("aria-busy");
    }
  }

  function monthlyExcelButton(month, text, label) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "archive-xls";
    btn.setAttribute("aria-label", label);
    btn.title = label;
    btn.innerHTML = '<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M11 4h2v8h3l-4 4-4-4h3V4ZM5 18h14v2H5z"/></svg>';
    const span = document.createElement("span");
    span.textContent = text;
    btn.appendChild(span);
    btn.addEventListener("click", () => downloadMonthlyExcel(month, btn));
    return btn;
  }

  function reportItem(rep) {
    const li = document.createElement("li");
    li.className = "report-item";
    const main = document.createElement("div");
    main.className = "report-item__main";
    const head = document.createElement("div");
    head.className = "report-item__head";
    const name = document.createElement("div");
    name.className = "report-item__name";
    name.textContent = rep.name;
    head.append(name);
    if (rep.special_name) {
      const parts = String(rep.special_name).split(",").map((s) => s.trim()).filter(Boolean);
      parts.forEach((p) => {
        const badge = document.createElement("span");
        badge.className = "report-item__special-badge";
        badge.title = "Hisobot matnlarini ko'rish va nusxalash";
        badge.innerHTML = '<svg viewBox="0 0 24 24" class="ic"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>';
        const txt = document.createElement("span");
        txt.textContent = p;
        badge.append(txt);
        badge.addEventListener("click", (e) => {
          e.stopPropagation();
          openSpecialTextModal(rep);
        });
        head.append(badge);
      });
    }
    const go = document.createElement("span");
    go.className = "report-item__go";
    go.innerHTML = '<svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6-1.4-1.4L12.2 12 7.6 7.4z"/></svg>';
    head.append(go);
    const sub = document.createElement("div");
    sub.className = "report-item__sub";
    sub.textContent = `${fmtTs(rep.created_at)} · ${rep.entries || 0} yozuv`;
    main.append(head, sub);
    const actions = document.createElement("div");
    actions.className = "report-item__actions";
    const edit = document.createElement("button");
    edit.className = "report-item__edit";
    edit.type = "button";
    edit.setAttribute("aria-label", "Nomni o'zgartirish");
    edit.title = "Nomni o'zgartirish";
    edit.innerHTML = '<svg viewBox="0 0 24 24" class="ic"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a.996.996 0 0 0 0-1.41l-2.34-2.34a.996.996 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg><span>Nom</span>';
    edit.addEventListener("click", (e) => { e.stopPropagation(); openRenameSheet(rep); });
    const xls = document.createElement("button");
    xls.className = "report-item__xls";
    xls.type = "button";
    xls.setAttribute("aria-label", "Umumiy hisobot Excel yuklab olish");
    xls.title = "Umumiy hisobot Excel yuklab olish";
    xls.innerHTML = '<svg viewBox="0 0 24 24" class="ic"><path d="M11 4h2v8h3l-4 4-4-4h3V4ZM5 18h14v2H5z"/></svg><span>Excel</span>';
    xls.addEventListener("click", (e) => { e.stopPropagation(); downloadSummaryExcel(rep, xls); });
    const del = document.createElement("button");
    del.className = "report-item__del";
    del.type = "button";
    del.setAttribute("aria-label", "O'chirish");
    del.innerHTML = "<svg viewBox=\"0 0 24 24\" class=\"ic\"><path d=\"M9 3h6l1 2h4v2H4V5h4l1-2ZM6 8h12l-1 12a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L6 8Z\"/></svg><span>O'chirish</span>";
    del.addEventListener("click", (e) => { e.stopPropagation(); deleteReport(rep); });
    const more = document.createElement("button");
    more.className = "report-item__more";
    more.type = "button";
    more.setAttribute("aria-label", "Boshqa amallar");
    more.title = "Boshqa amallar";
    more.innerHTML = '<svg viewBox="0 0 24 24" class="ic"><path d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2Zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2Zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2Z"/></svg>';
    more.addEventListener("click", (e) => { e.stopPropagation(); openReportMore(rep); });
    actions.append(edit, xls, more, del);
    main.append(actions);
    li.append(main);
    li.addEventListener("click", () => openReport(rep));
    return li;
  }

  const UZ_MONTHS = [
    "Yanvar", "Fevral", "Mart", "Aprel", "May", "Iyun",
    "Iyul", "Avgust", "Sentabr", "Oktyabr", "Noyabr", "Dekabr"
  ];

  let openArchiveMonth = ""; // "YYYY-MM" whose reports are shown, "" = folders
  let openArchiveYear = ""; // closed year whose months are shown, "" = top level
  let closedYears = []; // [{ year, auto }] from the server; auto = ended, cannot be reopened
  let archiveYearBusy = false;

  function groupReportsByYearMonth(reports) {
    const map = new Map();
    reports.forEach((rep) => {
      // Tashkent month (UTC+5), the same rule as app/monthly_export.py
      const d = new Date(((rep.created_at || Date.now() / 1000) + 5 * 3600) * 1000);
      const year = d.getUTCFullYear();
      const monthIdx = d.getUTCMonth();
      const key = `${year}-${String(monthIdx + 1).padStart(2, "0")}`;
      if (!map.has(key)) {
        map.set(key, {
          key,
          year,
          monthIdx,
          monthName: UZ_MONTHS[monthIdx] || "",
          label: `${UZ_MONTHS[monthIdx]} ${year}`,
          reports: [],
        });
      }
      map.get(key).reports.push(rep);
    });
    return Array.from(map.values()).sort((a, b) => b.key.localeCompare(a.key));
  }

  const FOLDER_SVG =
    '<svg viewBox="0 0 96 76" class="folder-tile__icon" aria-hidden="true">' +
    '<path class="folder-back" d="M8 4h26c2.4 0 4.6 1.1 6.1 3l4.2 5H88a6 6 0 0 1 6 6v48a6 6 0 0 1-6 6H8a6 6 0 0 1-6-6V10a6 6 0 0 1 6-6Z"/>' +
    '<rect class="folder-paper" x="10" y="17" width="76" height="30" rx="3"/>' +
    '<path class="folder-front" d="M8 25h30c1.7 0 3.3-.7 4.5-1.9l2.6-2.6A6.4 6.4 0 0 1 49.6 18.6H88a6 6 0 0 1 6 6V66a6 6 0 0 1-6 6H8a6 6 0 0 1-6-6V31a6 6 0 0 1 6-6Z"/>' +
    "</svg>";

  function showArchive(year, month, focusSelector) {
    openArchiveYear = year;
    openArchiveMonth = month;
    haptic("select");
    renderReports(homeReports, homeReportsMax, true);
    const target = els.reportList.querySelector(focusSelector);
    if (target) target.focus({ preventScroll: true });
  }

  const closedYear = (year) => closedYears.find((y) => String(y.year) === String(year));

  function folderTile({ key, label, count, excel, onOpen }) {
    const li = document.createElement("li");
    li.className = "folder-tile";
    const open = document.createElement("button");
    open.type = "button";
    open.className = "folder-tile__open";
    open.dataset.folder = key;
    open.innerHTML = FOLDER_SVG;
    const name = document.createElement("span");
    name.className = "folder-tile__name";
    name.textContent = label;
    const sub = document.createElement("span");
    sub.className = "folder-tile__count";
    sub.textContent = `${count} ta reys`;
    open.append(name, sub);
    open.addEventListener("click", onOpen);
    li.append(open, monthlyExcelButton(key, "Excel", excel));
    return li;
  }

  function folderGrid(tiles) {
    const ul = document.createElement("ul");
    ul.className = "folder-grid";
    ul.append(...tiles);
    return ul;
  }

  function folderHead(title, backText, onBackClick, excelBtn) {
    const head = document.createElement("div");
    head.className = "folder-view__head";
    const back = document.createElement("button");
    back.type = "button";
    back.className = "folder-view__back";
    back.setAttribute("aria-label", `Orqaga: ${backText}`);
    back.innerHTML = '<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M15.4 7.4 14 6l-6 6 6 6 1.4-1.4L10.8 12z"/></svg>';
    const span = document.createElement("span");
    span.textContent = backText;
    back.appendChild(span);
    back.addEventListener("click", onBackClick);
    const h = document.createElement("h2");
    h.className = "folder-view__title";
    h.textContent = title;
    head.append(back, h, excelBtn);
    return head;
  }

  function monthFolderTile(group) {
    return folderTile({
      key: group.key,
      label: group.label,
      count: group.reports.length,
      excel: `${group.label}: oylik Excel yuklab olish`,
      onOpen: () => showArchive(openArchiveYear, group.key, ".folder-view__back"),
    });
  }

  function yearFolderTile(year, groups) {
    return folderTile({
      key: String(year),
      label: String(year),
      count: groups.reduce((n, g) => n + g.reports.length, 0),
      excel: `${year}: yillik Excel yuklab olish`,
      onOpen: () => showArchive(String(year), "", ".folder-view__back"),
    });
  }

  function monthFolderView(group) {
    const year = closedYear(group.year) ? String(group.year) : "";
    const view = document.createElement("div");
    const ul = document.createElement("ul");
    ul.className = "report-list report-list--archive-month";
    group.reports.forEach((rep) => ul.appendChild(reportItem(rep)));
    view.append(
      folderHead(
        group.label,
        year || "Papkalar",
        () => showArchive(year, "", `[data-folder="${group.key}"]`),
        monthlyExcelButton(group.key, "Excel", `${group.label}: oylik Excel yuklab olish`)
      ),
      ul
    );
    return view;
  }

  function yearFolderView(closed, groups) {
    const view = document.createElement("div");
    view.append(
      folderHead(
        String(closed.year),
        "Papkalar",
        () => showArchive("", "", `[data-folder="${closed.year}"]`),
        monthlyExcelButton(String(closed.year), "Barcha oylar", `${closed.year}: yillik Excel yuklab olish`)
      ),
      folderGrid(groups.map(monthFolderTile))
    );
    if (!closed.auto) view.append(archiveYearButton(closed.year, false));
    return view;
  }

  function archiveRootView(groups) {
    const view = document.createElement("div");
    const open = groups.filter((g) => !closedYear(g.year));
    const closed = closedYears
      .map((y) => [y, groups.filter((g) => g.year === y.year)])
      .filter(([, list]) => list.length);
    view.append(folderGrid([
      ...open.map(monthFolderTile),
      ...closed.map(([y, list]) => yearFolderTile(y.year, list)),
    ]));
    new Set(open.map((g) => g.year)).forEach((year) => view.append(archiveYearButton(year, true)));
    return view;
  }

  function archiveYearButton(year, close) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn--ghost archive-year-btn";
    btn.textContent = close ? `${year} yilni yopish` : `${year} yilni qayta ochish`;
    btn.addEventListener("click", () => setArchiveYear(year, close, btn));
    return btn;
  }

  async function setArchiveYear(year, close, btn) {
    if (archiveYearBusy) return;
    if (close && !(await confirmDialog(`${year} yil yopilsinmi? Oylar "${year}" papkasiga o'tadi, reyslar o'zgarmaydi.`))) return;
    archiveYearBusy = true;
    btn.disabled = true;
    try {
      const res = await fetch(`/api/archive/years/${year}`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ init_data: inTelegram ? tg.initData : "", closed: close }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(formatApiError(json.detail, "Saqlab bo'lmadi"));
      closedYears = json.closed_years;
      showToast(close ? `${year} yil yopildi` : `${year} yil qayta ochildi`);
      showArchive("", "", close ? `[data-folder="${year}"]` : ".folder-tile__open");
    } catch (e) {
      showToast(e instanceof TypeError ? "Internet yo'q. Qayta urinib ko'ring." : e.message, true);
      haptic("rigid");
      btn.disabled = false;
    } finally {
      archiveYearBusy = false;
    }
  }

  function archiveToggle(count, openYear) {
    const li = document.createElement("li");
    li.className = "report-archive";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "report-archive__btn" + (homeArchiveOpen ? " is-open" : "");
    btn.setAttribute("aria-expanded", homeArchiveOpen ? "true" : "false");
    btn.innerHTML = `<span style="display:flex;align-items:center;gap:8px;"><svg viewBox="0 0 24 24" class="ic" style="width:18px;height:18px;"><path d="M20 2H4c-1.1 0-2 .9-2 2v3.01c0 .72.43 1.34 1 1.69V20c0 1.1 1.1 2 2 2h14c.9 0 2-.9 2-2V8.7c.57-.35 1-.97 1-1.69V4c0-1.1-.9-2-2-2zm-1 18H5V9h14v11zm1-13H4V4h16v3z"/><path d="M9 12h6v2H9z"/></svg> Arxiv</span><strong>${count} ta reys</strong><svg viewBox="0 0 24 24" class="ic"><path d="m7 10 5 5 5-5z"/></svg>`;
    btn.addEventListener("click", () => {
      homeArchiveOpen = !homeArchiveOpen;
      openArchiveYear = "";
      openArchiveMonth = "";
      renderReports(homeReports, homeReportsMax, true);
    });
    li.append(btn);
    if (openYear) li.append(monthlyExcelButton(String(openYear), "Barcha oylar", `${openYear}: barcha oylar Excelini yuklab olish`));
    return li;
  }

  function updateHomeHint() {
    const q = (homeSearchQuery || "").trim().toLowerCase();
    if (q) {
      const count = homeReports.filter((r) => {
        if ((r.name || "").toLowerCase().includes(q)) return true;
        if (r.special_name && String(r.special_name).toLowerCase().includes(q)) return true;
        const ts = (r.created_at || 0) * 1000;
        if (ts) {
          const d = new Date(ts);
          const monthName = (UZ_MONTHS[d.getMonth()] || "").toLowerCase();
          const yearStr = String(d.getFullYear());
          if (monthName.includes(q) || `${monthName} ${yearStr}`.includes(q)) return true;
        }
        return false;
      }).length;
      els.homeHint.textContent = `${count} ta hisobot topildi (${homeReports.length} tadan)`;
    } else {
      els.homeHint.textContent = homeReports.length
        ? `Oxirgi 3 ta ko'rsatiladi · ${homeReports.length}/${homeReportsMax} saqlangan`
        : "Hali hisobot yo'q. Yangi hisobot qo'shing.";
    }
  }

  function renderReports(reports, max, force) {
    const q = (homeSearchQuery || "").trim().toLowerCase();
    const key = JSON.stringify({
      ids: reports.map((r) => [r.id, r.name, r.entries, r.created_at, r.special_name]),
      max,
      open: homeArchiveOpen,
      openMonth: openArchiveMonth,
      openYear: openArchiveYear,
      closedYears,
      q,
    });
    if (!force && key === homeRenderKey) return;
    homeRenderKey = key;
    els.reportList.innerHTML = "";
    const frag = document.createDocumentFragment();

    if (q) {
      const filtered = reports.filter((r) => {
        if ((r.name || "").toLowerCase().includes(q)) return true;
        if (r.special_name && String(r.special_name).toLowerCase().includes(q)) return true;
        const ts = (r.created_at || 0) * 1000;
        if (ts) {
          const d = new Date(ts);
          const monthName = (UZ_MONTHS[d.getMonth()] || "").toLowerCase();
          const yearStr = String(d.getFullYear());
          if (monthName.includes(q) || `${monthName} ${yearStr}`.includes(q)) return true;
        }
        return false;
      });
      if (!filtered.length) {
        const empty = document.createElement("li");
        empty.className = "report-empty";
        empty.textContent = "Bunday nomli hisobot topilmadi";
        frag.appendChild(empty);
      } else {
        filtered.forEach((rep) => frag.appendChild(reportItem(rep)));
      }
      els.reportList.appendChild(frag);
      return;
    }

    reports.slice(0, 3).forEach((rep) => frag.appendChild(reportItem(rep)));
    const archived = reports.slice(3);
    if (archived.length) {
      const groups = groupReportsByYearMonth(archived);
      const openGroup = groups.find((grp) => !closedYear(grp.year));
      frag.appendChild(archiveToggle(archived.length, openGroup && openGroup.year));
      if (homeArchiveOpen) {
        const wrap = document.createElement("li");
        wrap.className = "report-archive__panel is-open";
        const month = groups.find((grp) => grp.key === openArchiveMonth);
        const yearGroups = groups.filter((grp) => String(grp.year) === openArchiveYear);
        const year = closedYear(openArchiveYear);
        if (month) wrap.appendChild(monthFolderView(month));
        else if (year && yearGroups.length) wrap.appendChild(yearFolderView(year, yearGroups));
        else wrap.appendChild(archiveRootView(groups));
        frag.appendChild(wrap);
      }
    }
    els.reportList.appendChild(frag);
  }

  async function loadReports() {
    els.homeHint.textContent = "Yuklanmoqda…";
    try {
      const res = await fetch("/api/reports", { headers: authHeaders() });
      const json = await res.json().catch(() => ({}));
      const reports = (res.ok && json.reports) || [];
      homeReports = reports;
      homeReportsMax = json.max || 200;
      closedYears = json.closed_years || [];
      if (json.last_filter_channel) {
        state.lastFilterChannel = json.last_filter_channel;
      }
      updateHomeHint();
      renderReports(reports, homeReportsMax);
      reportsLoaded = true;
      if (!routeRestoring) applyRouteFromHash();
    } catch (_) {
      els.homeHint.textContent = "Yuklashda xatolik";
    }
  }

  function showHome() {
    startOutboxLoop();
    const route = parseRoute();
    state.reportId = null;
    els.reportName.textContent = "";
    document.body.classList.remove("work-open");
    showScreen(null);          // hide menu / obshiy / top
    els.homeScreen.hidden = false;
    document.body.classList.add("locked");
    if (!routeRestoring && (reportsLoaded || route.kind === "reports")) setRoute("/reports", !reportsLoaded);
    syncBackButton(); // home is the root → no back button
    loadTypes();
    loadReports();
  }

  // Only one report-level screen is visible at a time: 'menu' | 'obshiy' |
  // 'top' | 'compare' (or null to reveal the work area behind them).
  function showScreen(which) {
    if (which !== null) document.body.classList.remove("work-open");
    els.menuScreen.hidden = which !== "menu";
    els.obshiyScreen.hidden = which !== "obshiy";
    els.topScreen.hidden = which !== "top";
    els.compareScreen.hidden = which !== "compare";
    els.entriesScreen.hidden = true; // leaf overlay — drop it on any nav change
  }

  function workAreaVisible() {
    return !!(
      state.reportId &&
      els.homeScreen.hidden &&
      els.menuScreen.hidden &&
      els.obshiyScreen.hidden &&
      els.topScreen.hidden &&
      els.compareScreen.hidden &&
      els.entriesScreen.hidden
    );
  }

  function applyRouteFromHash() {
    const route = parseRoute();
    if (route.kind === "reports") return false;
    if (!reportsLoaded) return false;
    const rep = findCachedReport(route.reportId);
    if (!rep) {
      routeRestoring = true;
      try { showHome(); } finally { routeRestoring = false; }
      setRoute("/reports", true);
      return false;
    }

    routeRestoring = true;
    try {
      openReport(rep);
      if (route.page === "kargo") {
        openWork(route.section === "adjust" ? "lost" : route.section === "stock" ? "stock" : "report");
      } else if (route.page === "obshiy") {
        if (OBSHIY_SECTIONS.includes(route.section)) openForm(route.section);
        else showObshiy();
      } else if (route.page === "entries") {
        const section = route.section || "reys";
        if (OBSHIY_SECTIONS.includes(section)) {
          openForm(section);
          openEntries(section);
        } else {
          openWork(section === "adjust" ? "lost" : "report");
          openEntries(section);
        }
      } else if (route.page === "compare") {
        openCompare(route.section);
      } else if (route.page === "activity") {
        openActivity();
      } else {
        showMenu();
      }
    } finally {
      routeRestoring = false;
      syncBackButton();
    }
    return true;
  }

  // Opening a report lands on its section menu (Obshiy ves / Kargolarga
  // tarqatish), not straight into the reys/adashgan work area.
  function openReport(rep) {
    state.reportId = rep.id;
    state.reportName = rep.name;
    els.reportName.textContent = rep.name;
    resetForm(true);   // each report starts everything from 0
    resetAdjust(true);
    resetTop(true);
    clearEntries();
    setTab("report");
    loadTypes();
    loadInventory();
    restoreNeededBoxes(rep.id);
    loadNeededBoxes();
    OBSHIY_SECTIONS.forEach(loadEntries);
    loadEntries("reys");
    loadEntries("adjust");
    syncOutbox();
    els.homeScreen.hidden = true;
    showMenu();
  }

  // Leaving the work area cancels any pending reys/adjust edit — otherwise the
  // next save (meant as a NEW record) would silently PUT over the old entry.
  function cancelWorkEdits() {
    if (editingReys) { editingReys = null; resetForm(); }
    if (editingAdj) { editingAdj = null; resetAdjust(); }
    els.saveBtn.textContent = "Saqlash";
  }

  // Report section menu (Obshiy ves / Kargolarga tarqatish).
  function showMenu() {
    cancelWorkEdits();
    els.menuTitle.textContent = state.reportName;
    showScreen("menu");
    document.body.classList.add("locked");
    if (state.reportId) setRoute(`/report/${state.reportId}/menu`);
    syncBackButton();
  }

  // Obshiy ves → Top / Bizda qoladigan / Adashgan yuklar.
  function showObshiy() {
    showScreen("obshiy");
    document.body.classList.add("locked");
    if (state.reportId) setRoute(`/report/${state.reportId}/obshiy`);
    syncBackButton();
  }

  // Obshiy ves → one of the shared-form sections (Top / Bizda qoladigan /
  // Bizdan chiqgan). They differ only by title + whether karobka kodi is required.
  function openForm(section) {
    state.formSection = section;
    const cfg = SECTIONS[section];
    els.topTitle.textContent = cfg.title;
    els.topCodeLabel.textContent = cfg.codeRequired ? "Karobka kodi" : "Karobka kodi (ixtiyoriy)";
    els.topCode.placeholder = cfg.codeRequired ? "Masalan: 12345" : "Ixtiyoriy";
    resetTop(true);
    els.topFast.checked = state.topFast;
    syncFastModeBanners();
    updateViewCount();
    showScreen("top");
    document.body.classList.add("locked");
    if (state.reportId) setRoute(`/report/${state.reportId}/obshiy/${section}`);
    syncBackButton();
    if (NEEDED_SECTIONS.includes(section)) loadNeededBoxes();
  }

  function updateViewCount() {
    els.topViewCount.textContent = String(state.entries[state.formSection].length);
    els.reysViewCount.textContent = String(state.entries.reys.length);
    els.adjViewCount.textContent = String(state.entries.adjust.length);
  }

  // "Kargolarga tarqatish" → reveal the reys/adashgan tab work area.
  function openWork(tab) {
    showScreen(null);
    document.body.classList.add("work-open");
    document.body.classList.remove("locked");
    const nextTab = tab || "report";
    suppressTabRoute = true;
    setTab(nextTab);
    suppressTabRoute = false;
    syncFastModeBanners();
    const sub = nextTab === "lost" ? "adjust" : nextTab === "stock" ? "stock" : "reys";
    if (state.reportId) setRoute(`/report/${state.reportId}/kargo/${sub}`);
    syncBackButton();
  }

  function resetTop(full) {
    state.topPhotos.forEach((p) => URL.revokeObjectURL(p.url));
    state.topPhotos = [];
    els.topCode.value = "";
    state.topWeightRaw = "";
    els.topWeight.value = "";
    renderPhotos("topPhotos");
    if (full || (!state.topFast && !remember)) {
      if (state.formSection === "bizda") setTopCoefUI("fixed", 1);
      else setTopCoefUI("none", 0);
    }
    if (full) {
      // Opening a report resets the free-text unlock back to numeric-only;
      // fast mode is a persisted workflow preference, so it's kept.
      state.topCodeFree = false;
      els.topCodePencil.classList.remove("is-on");
      els.topCode.inputMode = "numeric";
    }
  }

  function topCoefValue() {
    if (state.topCoef.mode === "none") return 0;
    if (state.topCoef.mode === "fixed") return Number(state.topCoef.value) || 0;
    return parseFloat(String(els.topCoefCustom.value).replace(",", "."));
  }

  function setTopCoefUI(mode, value) {
    const chips = [...els.topCoefChips.querySelectorAll(".chip[data-mode]")];
    chips.forEach((c) => c.classList.remove("is-active"));
    let chip = null;
    if (mode === "none") chip = chips.find((c) => c.dataset.mode === "none");
    else if (mode === "custom") chip = chips.find((c) => c.dataset.mode === "custom");
    else chip = chips.find((c) => c.dataset.mode === "fixed" && sameNum(c.dataset.value, value));
    if (!chip) {
      mode = "custom";
      chip = chips.find((c) => c.dataset.mode === "custom");
    }
    if (chip) chip.classList.add("is-active");
    state.topCoef = { mode, value: mode === "none" ? 0 : value };
    els.topCoefCustomWrap.hidden = mode !== "custom";
    els.topCoefCustom.value = mode === "custom" ? String(value || "") : "";
  }

  let editingEntry = null; // shared-form entry being edited (null = creating)
  let editingReys = null;  // reys-tab entry being edited (backend PUT on save)
  let editingAdj = null;   // adashgan-tab entry being edited (backend PUT on save)
  async function onFormSave() {
    if (savingTop) return;
    if (!state.reportId) { showToast("Hisobot tanlanmagan", true); return; }
    const cfg = SECTIONS[state.formSection];
    const code = els.topCode.value.trim();
    const weight = parseFloat(cleanDecimal(state.topWeightRaw));
    const boxWeight = topCoefValue();
    const coefficient = 0;
    const net = weight;
    if (!state.topPhotos.length) { showToast("Kamida 1 ta rasm qo'shing", true); haptic("rigid"); updateTopSaveAvailability(); return; }
    if (cfg.codeRequired && !code) { showToast("Karobka kodini kiriting", true); haptic("rigid"); return; }
    if (!isFinite(weight) || weight <= 0) { showToast("Og'irlikni to'g'ri kiriting", true); haptic("rigid"); return; }
    if (state.topCoef.mode === "custom" && (!isFinite(boxWeight) || boxWeight <= 0)) {
      showToast("Karobka og'irligini kiriting", true); haptic("rigid"); return;
    }
    if (!isFinite(boxWeight) || boxWeight < 0) {
      showToast("Karobka og'irligini tekshiring", true); haptic("rigid"); return;
    }

    savingTop = true;
    updateTopSaveAvailability();
    // Entries hold the actual File objects (so photos can be viewed later);
    // object URLs are created on demand at render time. Backend isn't wired yet.
    const files = state.topPhotos.map((p) => p.file);
    if (editingEntry && editingEntry.synced && editingEntry.id != null) {
      if (
        sameText(editingEntry.code, code) &&
        sameNum(editingEntry.weight, weight) &&
        sameText(editingEntry.coefMode || "none", state.topCoef.mode || "none") &&
        sameNum(editingEntry.boxWeight || editingEntry.coefficient || 0, boxWeight)
      ) {
        const edited = editingEntry;
        editingEntry = null;
        els.topSave.textContent = "Saqlash";
        showToast("O'zgarish yo'q");
        resetTop(false);
        updateViewCount();
        savingTop = false;
        updateTopSaveAvailability();
        returnToEditedEntry(state.formSection, edited);
        return;
      }
      try {
        const codeChanged = boxKey(editingEntry.code) !== boxKey(code);
        const fd = new FormData();
        fd.append("init_data", inTelegram ? tg.initData : "");
        fd.append("report_id", String(state.reportId));
        fd.append("section", state.formSection);
        fd.append("code", code);
        fd.append("coefficient", String(coefficient));
        fd.append("coefficient_mode", state.topCoef.mode);
        fd.append("box_weight", String(boxWeight || 0));
        fd.append("weight", String(weight));
        const res = await fetch(`/api/obshiy/${editingEntry.id}`, { method: "PUT", body: fd });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) throw new Error(formatApiError(json.detail, "Xatolik"));
        Object.assign(editingEntry, { code, weight, coefficient, boxWeight, coefMode: state.topCoef.mode, net });
        if (json.edited) editingEntry.editedAt = Date.now();
        const edited = editingEntry;
        editingEntry = null;
        els.topSave.textContent = "Saqlash";
        showToast("Yangilandi ✓");
        resetTop(false);
        updateViewCount();
        if (codeChanged) await warnIfNeeded(state.formSection, code);
        if (!els.topScreen.hidden) returnToEditedEntry(state.formSection, edited);
      } catch (e) {
        showToast(e.message || "Xatolik", true);
      } finally {
        savingTop = false;
        updateTopSaveAvailability();
      }
      return;
    }
    if (!editingEntry) {
      try {
        await enqueueCreate(state.formSection, {
          section: state.formSection,
          code,
          coefficient,
          coefficient_mode: state.topCoef.mode,
          box_weight: boxWeight || 0,
          weight,
        }, files);
        showToast("Saqlandi ✓");
        resetTop(false);
        await warnIfNeeded(state.formSection, code);
        if (state.topFast && !els.topScreen.hidden) { activePk = "topPhotos"; openCamera(); }
      } catch (e) {
        showToast(e.message || "Xatolik", true);
      } finally {
        savingTop = false;
        updateTopSaveAvailability();
      }
      return;
    }
    if (tg && tg.HapticFeedback) tg.HapticFeedback.notificationOccurred("success");
    if (editingEntry) {
      const codeChanged = boxKey(editingEntry.code) !== boxKey(code);
      const changed = !sameText(editingEntry.code, code) ||
        !sameNum(editingEntry.weight, weight) ||
        !sameNum(editingEntry.boxWeight || editingEntry.coefficient || 0, boxWeight);
      editingEntry.code = code;
      editingEntry.weight = weight;
      editingEntry.coefficient = coefficient;
      editingEntry.boxWeight = boxWeight;
      editingEntry.coefMode = state.topCoef.mode;
      editingEntry.net = net;
      editingEntry.files = files;
      if (changed) editingEntry.editedAt = Date.now();
      editingEntry = null;
      els.topSave.textContent = "Saqlash";
      showToast("Yangilandi ✓");
      resetTop(false);
      updateViewCount();
      savingTop = false;
      updateTopSaveAvailability();
      if (codeChanged) await warnIfNeeded(state.formSection, code);
      return; // no fast-mode camera reopen while editing
    }
    state.entries[state.formSection].push({ code, weight, coefficient, boxWeight, coefMode: state.topCoef.mode, net, files, ts: Date.now() });
    updateViewCount();
    showToast("Saqlandi ✓");
    resetTop(false);
    savingTop = false;
    updateTopSaveAvailability();
    // Fast mode: reopen the camera immediately for the next box.
    if (state.topFast) { activePk = "topPhotos"; openCamera(); }
  }

  // Leaving the form: drop any in-progress edit and go back to the submenu.
  function formBack() {
    editingEntry = null;
    els.topSave.textContent = "Saqlash";
    showObshiy();
  }

  // Free all session entries + their in-flight URLs (each report starts empty).
  function clearEntries() {
    clearEntryUrls();
    editingEntry = null;
    editingReys = null;
    editingAdj = null;
    actionEntry = null;
    els.topSave.textContent = "Saqlash";
    els.saveBtn.textContent = "Saqlash";
    state.entries = { top: [], topchiqgan: [], bizda: [], chiqgan: [], reys: [], adjust: [] };
    updateViewCount();
  }

  // ---- Saved-entries viewer (cards, paginated) ----
  let entriesPage = 0;
  let viewerSection = "top"; // which SECTIONS list the viewer is showing
  let entryUrls = []; // object URLs created for the current render; revoked on re-render
  let selectedEntryIds = new Set();
  let entriesFocusId = null;
  let editReturn = null;
  let sendStatusPollTimer = null;
  let sendStatusPollKind = null;
  function clearEntryUrls() { entryUrls.forEach((u) => URL.revokeObjectURL(u)); entryUrls = []; }
  function entriesScroller() { return els.entriesList ? els.entriesList.parentElement : null; }

  function openEntries(section, focusId) {
    const prevSection = viewerSection;
    viewerSection = section || state.formSection;
    if (prevSection !== viewerSection) {
      resetEntriesFilters(true);
    }
    entriesFocusId = focusId == null ? null : String(focusId);
    if (!entriesFocusId) entriesPage = 0;
    selectedEntryIds = new Set();
    els.entriesTitle.textContent = SECTIONS[viewerSection].title + " — yuklanganlar";
    els.entriesScreen.hidden = false;
    document.body.classList.add("locked");
    renderEntries();
    if (isBackendSection(viewerSection)) loadEntries(viewerSection);
    if (state.reportId) setRoute(`/report/${state.reportId}/entries/${viewerSection}`);
    syncBackButton();
  }
  function closeEntries() {
    const section = viewerSection;
    clearEntryUrls();
    selectedEntryIds = new Set();
    stopSendStatusPolling();
    els.entriesScreen.hidden = true;
    els.entriesActions.hidden = true;
    if (state.reportId) {
      if (OBSHIY_SECTIONS.includes(section)) setRoute(`/report/${state.reportId}/obshiy/${section}`, true);
      else setRoute(`/report/${state.reportId}/kargo/${section === "adjust" ? "adjust" : "reys"}`, true);
    }
    syncLock(); // form screen may still be open beneath; work area isn't locked
    syncBackButton();
  }
  function rememberEditReturn(entry) {
    if (!isBulkSection() || !entry || entry.id == null) { editReturn = null; return; }
    editReturn = {
      section: viewerSection,
      entryId: String(entry.id),
      page: entriesPage,
      scrollTop: entriesScroller() ? entriesScroller().scrollTop : 0,
    };
  }
  function returnToEditedEntry(section, entry) {
    const entryId = entry && entry.id != null ? String(entry.id) : (editReturn && editReturn.entryId);
    const targetSection = section || (editReturn && editReturn.section);
    if (!targetSection || !entryId) return;
    if (editReturn && editReturn.section === targetSection) entriesPage = editReturn.page || 0;
    openEntries(targetSection, entryId);
    editReturn = null;
  }

  // ---- Kerakli karobkalar (optional per-report watch list) ----
  const NEEDED_CACHE_KEY = "reys_needed_boxes"; // { reportId: boxes } of recent reports, for offline saves
  const NEEDED_SECTIONS = ["top", "bizda"];
  let neededBoxes = []; // [{ id, code }] of the open report
  let neededKeys = new Set();
  let neededEditId = null; // row being edited
  let neededBusy = false;
  let neededSeq = 0; // bumped by every load and change, so a late GET cannot undo a change

  // Must match db.normalize_box_code
  const boxKey = (code) => String(code == null ? "" : code).trim().replace(/\s+/g, " ").toUpperCase();

  function isNeededBox(section, code) {
    const key = boxKey(code);
    return !!key && NEEDED_SECTIONS.includes(section) && neededKeys.has(key);
  }

  function setNeededBoxes(boxes) {
    neededBoxes = Array.isArray(boxes) ? boxes : [];
    neededKeys = new Set(neededBoxes.map((b) => boxKey(b.code)));
    els.neededCount.textContent = String(neededBoxes.length);
    els.neededCount.hidden = !neededBoxes.length;
    if (!els.neededSheet.hidden) renderNeededList();
    if (!els.entriesScreen.hidden && NEEDED_SECTIONS.includes(viewerSection)) renderEntries();
  }

  function readNeededCache() {
    try {
      const cache = JSON.parse(localStorage.getItem(NEEDED_CACHE_KEY) || "{}");
      return cache && typeof cache === "object" ? cache : {};
    } catch (_) {
      return {};
    }
  }

  function cacheNeededBoxes(reportId, boxes) {
    setNeededBoxes(boxes);
    const cache = readNeededCache();
    cache[reportId] = boxes;
    // ids grow over time: keep the 20 newest reports
    Object.keys(cache).sort((a, b) => b - a).slice(20).forEach((id) => delete cache[id]);
    try { localStorage.setItem(NEEDED_CACHE_KEY, JSON.stringify(cache)); } catch (_) {}
  }

  function restoreNeededBoxes(reportId) {
    setNeededBoxes(readNeededCache()[reportId]);
  }

  async function loadNeededBoxes() {
    const reportId = state.reportId;
    if (!reportId) return;
    const seq = ++neededSeq;
    let failed = false;
    try {
      const res = await fetch(`/api/reports/${reportId}/needed-boxes`, { headers: authHeaders() });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error("load failed");
      if (state.reportId === reportId && seq === neededSeq) cacheNeededBoxes(reportId, json.boxes);
    } catch (_) {
      failed = true; // the cached list stays in use
    }
    if (state.reportId !== reportId || seq !== neededSeq || els.neededSheet.hidden) return;
    els.neededState.textContent = failed ? "Ro'yxatni yangilab bo'lmadi. Oynani qayta oching." : "";
    renderNeededList();
  }

  async function neededRequest(method, path, body) {
    const reportId = state.reportId;
    if (neededBusy || !reportId) return null;
    neededBusy = true;
    neededSeq += 1;
    els.neededState.textContent = "";
    els.neededAddBtn.disabled = true;
    els.neededError.hidden = true;
    try {
      const res = await fetch(`/api/reports/${reportId}/needed-boxes${path}`, {
        method,
        headers: { ...authHeaders(), ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify({ init_data: inTelegram ? tg.initData : "", ...body }) : undefined,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(formatApiError(json.detail, "Saqlab bo'lmadi"));
      neededSeq += 1;
      if (state.reportId === reportId) cacheNeededBoxes(reportId, json.boxes);
      return json;
    } catch (e) {
      els.neededError.textContent = e instanceof TypeError ? "Internet yo'q. Qayta urinib ko'ring." : e.message;
      els.neededError.hidden = false;
      haptic("rigid");
      return null;
    } finally {
      neededBusy = false;
      els.neededAddBtn.disabled = false;
    }
  }

  async function addNeededBoxes() {
    const codes = els.neededInput.value.split(/[\n,;]+/).map((c) => c.trim()).filter(Boolean);
    if (!codes.length) {
      els.neededError.textContent = "Karobka kodini kiriting";
      els.neededError.hidden = false;
      els.neededInput.focus();
      return;
    }
    const json = await neededRequest("POST", "", { codes });
    if (!json) return;
    els.neededInput.value = "";
    els.neededInput.focus();
    showToast(json.added ? `${json.added} ta karobka qo'shildi` : "Bu kodlar ro'yxatda bor");
  }

  async function saveNeededEdit(box, value) {
    if (boxKey(value) !== boxKey(box.code)) {
      if (!(await neededRequest("PATCH", `/${box.id}`, { code: value }))) return;
      showToast("Yangilandi ✓");
    }
    neededEditId = null;
    renderNeededList();
  }

  async function deleteNeededBox(box) {
    if (!(await confirmDialog(`"${box.code}" ro'yxatdan o'chirilsinmi?`))) return;
    if (await neededRequest("DELETE", `/${box.id}`)) showToast("O'chirildi");
  }

  function neededIconButton(label, path, onClick) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "needed-row__btn";
    btn.setAttribute("aria-label", label);
    btn.title = label;
    btn.innerHTML = `<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="${path}"/></svg>`;
    btn.addEventListener("click", onClick);
    return btn;
  }

  function neededRow(box) {
    const li = document.createElement("li");
    li.className = "needed-row";
    if (box.id === neededEditId) {
      const input = document.createElement("input");
      input.type = "text";
      input.className = "input needed-row__input";
      input.value = box.code;
      input.maxLength = 40;
      input.autocomplete = "off";
      input.setAttribute("aria-label", "Karobka kodi");
      const save = () => saveNeededEdit(box, input.value);
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); save(); } });
      li.append(
        input,
        neededIconButton("Saqlash", "M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z", save),
        neededIconButton("Bekor qilish", "M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z", () => {
          neededEditId = null;
          renderNeededList();
        })
      );
      return li;
    }
    const code = document.createElement("span");
    code.className = "needed-row__code";
    code.textContent = box.code;
    const del = neededIconButton(`${box.code}: o'chirish`, "M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12ZM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4Z", () => deleteNeededBox(box));
    del.classList.add("needed-row__btn--del");
    li.append(
      code,
      neededIconButton(`${box.code}: tahrirlash`, "M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25ZM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83Z", () => {
        neededEditId = box.id;
        renderNeededList();
        const input = els.neededList.querySelector(".needed-row__input");
        if (input) input.focus();
      }),
      del
    );
    return li;
  }

  function renderNeededList() {
    // a background refresh must not wipe what is being typed in an edit row
    const editing = els.neededList.querySelector(".needed-row__input");
    const draft = editing && neededEditId != null ? editing.value : null;
    const focused = !!editing && document.activeElement === editing;
    els.neededList.innerHTML = "";
    if (!neededBoxes.length) {
      const empty = document.createElement("li");
      empty.className = "needed-empty";
      empty.textContent = "Ro'yxat bo'sh. Kod qo'shsangiz, shu karobka saqlanganda ogohlantiramiz.";
      els.neededList.appendChild(empty);
      return;
    }
    neededBoxes.forEach((box) => els.neededList.appendChild(neededRow(box)));
    const input = els.neededList.querySelector(".needed-row__input");
    if (input && draft != null) {
      input.value = draft;
      if (focused) input.focus();
    }
  }

  function openNeededSheet() {
    neededEditId = null;
    els.neededInput.value = "";
    els.neededError.hidden = true;
    els.neededState.textContent = "Yangilanmoqda…";
    els.neededTitle.textContent = `Kerakli karobkalar · ${state.reportName || ""}`;
    els.neededBackdrop.hidden = false;
    els.neededSheet.hidden = false;
    renderNeededList();
    syncLock();
    syncBackButton();
    loadNeededBoxes();
  }

  function closeNeededSheet() {
    els.neededSheet.hidden = true;
    els.neededBackdrop.hidden = true;
    syncLock();
    syncBackButton();
  }

  // Stays until dismissed: a toast would be lost under the fast-mode camera.
  function neededBoxAlert(code) {
    return new Promise((resolve) => {
      const wrap = document.createElement("div");
      wrap.className = "confirm-modal needed-alert";
      wrap.innerHTML = `
        <div class="confirm-modal__card" role="alertdialog" aria-modal="true" aria-labelledby="neededAlertTitle" aria-describedby="neededAlertCode">
          <div class="confirm-modal__title" id="neededAlertTitle">Bu karobka sizga kerak edi</div>
          <div class="needed-alert__code" id="neededAlertCode"></div>
          <button type="button" class="confirm-modal__ok needed-alert__ok">Tushunarli</button>
        </div>`;
      wrap.querySelector(".needed-alert__code").textContent = code;
      const ok = wrap.querySelector(".needed-alert__ok");
      ok.addEventListener("click", () => {
        wrap.remove();
        syncLock();
        resolve();
      }, { once: true });
      ok.addEventListener("keydown", (e) => { if (e.key === "Tab") e.preventDefault(); }); // the only control
      document.body.appendChild(wrap);
      document.body.classList.add("locked");
      ok.focus();
      if (tg && tg.HapticFeedback) tg.HapticFeedback.notificationOccurred("warning");
    });
  }

  async function warnIfNeeded(section, code) {
    if (isNeededBox(section, code)) await neededBoxAlert(boxKey(code));
  }

  els.obshiyNeededBtn.addEventListener("click", openNeededSheet);
  els.neededAddBtn.addEventListener("click", addNeededBoxes);
  els.neededClose.addEventListener("click", closeNeededSheet);
  els.neededBackdrop.addEventListener("click", closeNeededSheet);

  // ---- Solishtirish (uploaded manifests vs Top / Bizda weights) ----
  const COMPARE_SECTIONS = ["top", "bizda"];
  const COMPARE_STATUS = {
    ok: "Teng",
    less: "Kam",
    more: "Ko'p",
    missing: "Hisobotda yo'q",
    extra: "Excelda yo'q",
  };
  let compareSection = "top";
  let compareData = null;
  let compareOnlyDiff = false;
  let compareBusy = false;
  let compareSeq = 0; // a late answer for another tab or report is dropped

  const compareKg = (v) => (v == null ? "—" : Number(v).toFixed(2));

  function compareNote(text, isError, retry) {
    els.compareNote.textContent = text;
    els.compareNote.hidden = !text;
    els.compareNote.classList.toggle("is-error", !!isError);
    els.compareRetry.hidden = !retry;
  }

  function openCompare(section) {
    const next = COMPARE_SECTIONS.includes(section) ? section : "top";
    if (state.reportId) setRoute(`/report/${state.reportId}/compare/${next}`);
    showScreen("compare");
    document.body.classList.add("locked");
    els.compareTitle.textContent = `Solishtirish · ${state.reportName || ""}`;
    syncBackButton();
    selectCompareSection(next);
  }

  function selectCompareSection(section) {
    compareSection = section;
    compareData = null;
    els.compareTabs.querySelectorAll("button").forEach((b) => {
      const on = b.dataset.section === section;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    if (state.reportId) setRoute(`/report/${state.reportId}/compare/${section}`, true);
    renderCompare();
    loadCompare();
  }

  async function loadCompare() {
    const reportId = state.reportId;
    const seq = ++compareSeq;
    compareNote("Yuklanmoqda…");
    try {
      const res = await fetch(`/api/reports/${reportId}/compare?section=${compareSection}`, { headers: authHeaders() });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(formatApiError(json.detail, "Yuklab bo'lmadi"));
      if (seq !== compareSeq) return;
      compareData = json;
      compareNote("");
      renderCompare();
    } catch (e) {
      if (seq !== compareSeq) return;
      compareNote(e instanceof TypeError ? "Internet yo'q." : e.message, true, true);
    }
  }

  async function uploadCompareFiles(files) {
    if (compareBusy || !files.length || !state.reportId) return;
    const reportId = state.reportId;
    const section = compareSection;
    const errors = [];
    let skipped = 0;
    compareBusy = true;
    els.compareUpload.classList.add("is-busy");
    els.compareTabs.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    compareSeq += 1;
    for (let i = 0; i < files.length; i += 1) {
      compareNote(`Yuklanmoqda: ${i + 1}/${files.length}`);
      const fd = new FormData();
      fd.append("init_data", inTelegram ? tg.initData : "");
      fd.append("section", section);
      fd.append("file", files[i], files[i].name);
      try {
        const res = await fetch(`/api/reports/${reportId}/compare`, { method: "POST", body: fd });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) throw new Error(formatApiError(json.detail, "Yuklab bo'lmadi"));
        skipped += json.skipped || 0;
        if (state.reportId === reportId && compareSection === section) compareData = json.compare;
      } catch (e) {
        errors.push(`${files[i].name}: ${e instanceof TypeError ? "internet yo'q" : e.message}`);
      }
    }
    compareBusy = false;
    els.compareUpload.classList.remove("is-busy");
    els.compareTabs.querySelectorAll("button").forEach((b) => { b.disabled = false; });
    if (state.reportId !== reportId || els.compareScreen.hidden) return;
    if (!compareData) await loadCompare(); // nothing was stored and the first load was dropped
    if (state.reportId !== reportId || compareSection !== section) return;
    renderCompare();
    if (skipped) errors.push(`${skipped} ta og'irlik kodsiz yoki musbat emas, hisobga olinmadi`);
    compareNote(errors.join("\n"), errors.length > 0, !compareData);
    if (errors.length) haptic("rigid");
    else showToast("Yuklandi ✓");
  }

  async function deleteCompareFile(file) {
    const reportId = state.reportId;
    const section = compareSection;
    if (compareBusy || !(await confirmDialog(`"${file.name}" o'chirilsinmi?`))) return;
    if (compareBusy || state.reportId !== reportId || compareSection !== section) return;
    const seq = ++compareSeq;
    compareBusy = true;
    try {
      const res = await fetch(`/api/reports/${reportId}/compare/${file.id}`, { method: "DELETE", headers: authHeaders() });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(formatApiError(json.detail, "O'chirib bo'lmadi"));
      if (seq !== compareSeq) return;
      compareData = json.compare;
      compareNote("");
      renderCompare();
      showToast("O'chirildi");
    } catch (e) {
      showToast(e instanceof TypeError ? "Internet yo'q. Qayta urinib ko'ring." : e.message, true);
      haptic("rigid");
    } finally {
      compareBusy = false;
    }
  }

  function compareFileRow(file) {
    const li = document.createElement("li");
    li.className = "needed-row";
    const text = document.createElement("div");
    text.className = "needed-row__code";
    text.textContent = file.name;
    const sub = document.createElement("div");
    sub.className = "compare-sub";
    sub.textContent = `${file.boxes} ta karobka · ${compareKg(file.weight)} kg · ${fmtTs(file.created_at)}`;
    text.appendChild(sub);
    const del = document.createElement("button");
    del.type = "button";
    del.className = "needed-row__btn needed-row__btn--del";
    del.setAttribute("aria-label", `${file.name}: o'chirish`);
    del.innerHTML = '<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12ZM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4Z"/></svg>';
    del.addEventListener("click", () => deleteCompareFile(file));
    li.append(text, del);
    return li;
  }

  function compareResultRow(row) {
    const tr = document.createElement("tr");
    const code = document.createElement("th");
    code.scope = "row";
    code.textContent = row.code || "Kodsiz";
    const pill = document.createElement("span");
    pill.className = `compare-pill compare-pill--${row.status}`;
    pill.textContent = COMPARE_STATUS[row.status] || row.status;
    code.appendChild(pill);
    tr.appendChild(code);
    const diff = `${row.diff > 0 ? "+" : ""}${compareKg(row.diff)}`;
    [compareKg(row.excel), compareKg(row.ours), diff].forEach((value) => {
      const td = document.createElement("td");
      td.textContent = value;
      tr.appendChild(td);
    });
    return tr;
  }

  function renderCompare() {
    const data = compareData;
    const rows = (data && data.rows) || [];
    const different = rows.filter((r) => r.status !== "ok");
    els.compareFiles.replaceChildren(...((data && data.files) || []).map(compareFileRow));
    els.compareResult.hidden = !rows.length;
    els.compareEmpty.hidden = !data || rows.length > 0;
    if (!rows.length) return;
    els.compareExcelTotal.textContent = `${compareKg(data.excel_total)} kg`;
    els.compareOursTotal.textContent = `${compareKg(data.ours_total)} kg`;
    const total = data.ours_total - data.excel_total;
    els.compareDiffTotal.textContent = `${total > 0 ? "+" : ""}${compareKg(total)} kg`;
    els.compareHint.textContent = `${data.tolerance} kg gacha farq teng hisoblanadi.`;
    els.compareAll.textContent = `Hammasi (${rows.length})`;
    els.compareDiff.textContent = `Farqlilar (${different.length})`;
    [[els.compareAll, !compareOnlyDiff], [els.compareDiff, compareOnlyDiff]].forEach(([b, on]) => {
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    const shown = compareOnlyDiff ? different : rows;
    els.compareRows.replaceChildren(...shown.map(compareResultRow));
    els.compareNoDiff.hidden = shown.length > 0;
  }

  els.menuCompareBtn.addEventListener("click", () => openCompare("top"));
  els.compareBackBtn.addEventListener("click", showMenu);
  els.compareRetry.addEventListener("click", loadCompare);
  els.compareTabs.addEventListener("click", (e) => {
    const btn = closestNode(e.target, "button[data-section]");
    if (btn && !compareBusy && btn.dataset.section !== compareSection) selectCompareSection(btn.dataset.section);
  });
  els.compareUpload.addEventListener("click", () => els.compareInput.click());
  els.compareInput.addEventListener("change", () => {
    const files = [...els.compareInput.files];
    els.compareInput.value = ""; // the same file can be picked again
    uploadCompareFiles(files);
  });
  els.compareAll.addEventListener("click", () => { compareOnlyDiff = false; renderCompare(); });
  els.compareDiff.addEventListener("click", () => { compareOnlyDiff = true; renderCompare(); });

  // ---- Entries filter & sort state ----
  const entriesFilterState = {
    search: "",
    exact: false, // whole code / tovar turi instead of "contains"
    datePreset: "all", // all | today | yesterday | week | custom
    dateFrom: "",
    dateTo: "",
    sort: "newest", // newest | oldest | weight_desc | weight_asc | code_asc
    status: "all", // all | unsent | sent | has_photos
    type: "all",
  };

  function isEntriesFilterActive() {
    return Boolean(
      (entriesFilterState.search && entriesFilterState.search.trim()) ||
      entriesFilterState.datePreset !== "all" ||
      entriesFilterState.dateFrom ||
      entriesFilterState.dateTo ||
      entriesFilterState.sort !== "newest" ||
      entriesFilterState.status !== "all" ||
      entriesFilterState.type !== "all"
    );
  }

  function matchesDate(ts) {
    if (!ts) return entriesFilterState.datePreset === "all";
    const d = new Date(ts);
    const now = new Date();

    if (entriesFilterState.datePreset === "today") {
      return (
        d.getFullYear() === now.getFullYear() &&
        d.getMonth() === now.getMonth() &&
        d.getDate() === now.getDate()
      );
    }
    if (entriesFilterState.datePreset === "yesterday") {
      const y = new Date();
      y.setDate(y.getDate() - 1);
      return (
        d.getFullYear() === y.getFullYear() &&
        d.getMonth() === y.getMonth() &&
        d.getDate() === y.getDate()
      );
    }
    if (entriesFilterState.datePreset === "week") {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - 7);
      cutoff.setHours(0, 0, 0, 0);
      return ts >= cutoff.getTime();
    }
    if (entriesFilterState.datePreset === "custom") {
      if (entriesFilterState.dateFrom) {
        const from = new Date(entriesFilterState.dateFrom + "T00:00:00");
        if (ts < from.getTime()) return false;
      }
      if (entriesFilterState.dateTo) {
        const to = new Date(entriesFilterState.dateTo + "T23:59:59.999");
        if (ts > to.getTime()) return false;
      }
      return true;
    }
    return true; // "all"
  }

  function matchesSearch(e, q) {
    if (!q) return true;
    if (entriesFilterState.exact) {
      return [e.code, e.type, e.from, e.to].some((v) => v != null && String(v).trim().toLowerCase() === q);
    }
    if (e.code && String(e.code).toLowerCase().includes(q)) return true;
    if (e.type && String(e.type).toLowerCase().includes(q)) return true;
    if (e.from && String(e.from).toLowerCase().includes(q)) return true;
    if (e.to && String(e.to).toLowerCase().includes(q)) return true;
    if (e.weight != null && String(e.weight).includes(q)) return true;
    return false;
  }

  function matchesStatus(e, status) {
    if (status === "all") return true;
    if (status === "unsent") return canSendUnsent(e);
    if (status === "sent") return canResendSent(e);
    if (status === "has_photos") return entryPhotoCount(e) > 0;
    return true;
  }

  function matchesType(e, type) {
    if (type === "all") return true;
    if (e.type && e.type === type) return true;
    if (e.from && e.from === type) return true;
    if (e.to && e.to === type) return true;
    return false;
  }

  function sortEntries(a, b, sort) {
    if (sort === "oldest") {
      return Number(a.ts || 0) - Number(b.ts || 0);
    }
    if (sort === "weight_desc") {
      return Number(b.weight || 0) - Number(a.weight || 0);
    }
    if (sort === "weight_asc") {
      return Number(a.weight || 0) - Number(b.weight || 0);
    }
    if (sort === "code_asc") {
      const valA = String(a.code || a.type || a.from || "");
      const valB = String(b.code || b.type || b.from || "");
      return valA.localeCompare(valB, undefined, { numeric: true, sensitivity: "base" });
    }
    // Default newest
    return Number(b.ts || 0) - Number(a.ts || 0);
  }

  function getFilteredEntries() {
    const rawList = state.entries[viewerSection] || [];
    const q = (entriesFilterState.search || "").trim().toLowerCase();

    const filtered = rawList.filter((e) => {
      if (!matchesSearch(e, q)) return false;
      if (!matchesDate(e.ts)) return false;
      if (!matchesStatus(e, entriesFilterState.status)) return false;
      if (!matchesType(e, entriesFilterState.type)) return false;
      return true;
    });

    filtered.sort((a, b) => sortEntries(a, b, entriesFilterState.sort));
    return filtered;
  }

  function updateTypeOptions(rawList) {
    if (!els.entriesTypeField || !els.entriesTypeSelect) return;
    const typesSet = new Set();
    rawList.forEach((e) => {
      if (e.type) typesSet.add(e.type);
      if (e.from) typesSet.add(e.from);
      if (e.to) typesSet.add(e.to);
    });

    if (typesSet.size === 0) {
      els.entriesTypeField.hidden = true;
      return;
    }
    els.entriesTypeField.hidden = false;

    const currentVal = entriesFilterState.type;
    const sortedTypes = Array.from(typesSet).sort();

    els.entriesTypeSelect.innerHTML = "";
    const allOpt = document.createElement("option");
    allOpt.value = "all";
    allOpt.textContent = "Barcha tovarlar";
    els.entriesTypeSelect.appendChild(allOpt);

    sortedTypes.forEach((t) => {
      const opt = document.createElement("option");
      opt.value = t;
      opt.textContent = t;
      els.entriesTypeSelect.appendChild(opt);
    });

    if (typesSet.has(currentVal)) {
      els.entriesTypeSelect.value = currentVal;
    } else {
      entriesFilterState.type = "all";
      els.entriesTypeSelect.value = "all";
    }
  }

  function setEntriesExact(on) {
    entriesFilterState.exact = on;
    els.entriesExactBtn.classList.toggle("is-active", on);
    els.entriesExactBtn.setAttribute("aria-pressed", on ? "true" : "false");
  }

  function resetEntriesFilters(skipRender) {
    entriesFilterState.search = "";
    setEntriesExact(false);
    entriesFilterState.datePreset = "all";
    entriesFilterState.dateFrom = "";
    entriesFilterState.dateTo = "";
    entriesFilterState.sort = "newest";
    entriesFilterState.status = "all";
    entriesFilterState.type = "all";

    if (els.entriesSearchInput) els.entriesSearchInput.value = "";
    if (els.entriesSearchClear) els.entriesSearchClear.hidden = true;
    if (els.entriesDateFrom) els.entriesDateFrom.value = "";
    if (els.entriesDateTo) els.entriesDateTo.value = "";
    if (els.entriesCustomDateRow) els.entriesCustomDateRow.hidden = true;
    if (els.entriesSortSelect) els.entriesSortSelect.value = "newest";
    if (els.entriesStatusSelect) els.entriesStatusSelect.value = "all";
    if (els.entriesTypeSelect) els.entriesTypeSelect.value = "all";

    if (els.entriesDateChips) {
      els.entriesDateChips.querySelectorAll(".filter-chip").forEach((btn) => {
        btn.classList.toggle("is-active", btn.dataset.date === "all");
      });
    }

    entriesPage = 0;
    if (!skipRender) renderEntries();
  }

  function renderEntries() {
    const rawList = state.entries[viewerSection] || [];
    updateTypeOptions(rawList);

    const filtered = getFilteredEntries();
    const liveIds = new Set(filtered.filter((e) => e.synced && e.id != null).map((e) => String(e.id)));
    selectedEntryIds = new Set([...selectedEntryIds].filter((id) => liveIds.has(id)));

    if (entriesFocusId) {
      const focusIdx = filtered.findIndex((e) => String(e.id || e.localId) === entriesFocusId);
      if (focusIdx !== -1) entriesPage = Math.floor(focusIdx / ENTRIES_PAGE);
    }
    const totalCount = filtered.length;
    const pages = Math.max(1, Math.ceil(totalCount / ENTRIES_PAGE));
    entriesPage = Math.min(Math.max(entriesPage, 0), pages - 1);
    clearEntryUrls();
    els.entriesList.innerHTML = "";
    renderBulkSendState(filtered);

    // Update Summary Bar & badges
    const active = isEntriesFilterActive();
    if (els.entriesFilterDot) els.entriesFilterDot.hidden = !active;
    if (els.entriesQuickReset) els.entriesQuickReset.hidden = !active;
    if (els.entriesSearchClear) els.entriesSearchClear.hidden = !(entriesFilterState.search || "").trim();

    if (els.entriesSummaryCount) {
      els.entriesSummaryCount.textContent = `${totalCount} ta yozuv${active ? ` (jami ${rawList.length} tadan)` : ""}`;
    }
    if (els.entriesSummaryWeight) {
      const totalWeight = filtered.reduce((s, e) => s + (Number(e.weight) || 0), 0);
      const weightFmt = (Math.round(totalWeight * 100) / 100).toLocaleString("en-US");
      els.entriesSummaryWeight.textContent = `Jami: ${weightFmt} kg`;
    }

    if (!totalCount) {
      if (state.entriesLoading && state.entriesLoading[viewerSection]) {
        const loadingBox = document.createElement("div");
        loadingBox.className = "entries__loading";
        loadingBox.innerHTML = '<div class="spinner"></div><p>Yozuvlar yuklanmoqda...</p>';
        els.entriesList.appendChild(loadingBox);
        els.entriesPager.hidden = true;
        return;
      }
      const p = document.createElement("p");
      p.className = "entries__empty";
      p.textContent = active
        ? "Tanlangan filtr bo'yicha hech qanday yozuv topilmadi."
        : "Hali yozuv yo'q";
      els.entriesList.appendChild(p);
      els.entriesPager.hidden = true;
      return;
    }

    const start = entriesPage * ENTRIES_PAGE;
    filtered.slice(start, start + ENTRIES_PAGE).forEach((e) => els.entriesList.appendChild(entryCard(e)));
    els.entriesPager.hidden = pages <= 1;
    els.entriesPageLabel.textContent = `${entriesPage + 1}/${pages}`;
    els.entriesPrev.disabled = entriesPage <= 0;
    els.entriesNext.disabled = entriesPage >= pages - 1;

    if (entriesFocusId) {
      const safeId = window.CSS && CSS.escape ? CSS.escape(entriesFocusId) : entriesFocusId.replace(/"/g, '\\"');
      const target = els.entriesList.querySelector(`[data-entry-id="${safeId}"]`);
      if (target) {
        target.classList.add("is-focus");
        setTimeout(() => { try { target.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (_) {} }, 80);
        setTimeout(() => target.classList.remove("is-focus"), 1600);
        entriesFocusId = null;
      }
    }
    if (isBulkSection() && hasChannelPending(viewerSection)) startSendStatusPolling(viewerSection);
  }

  let sendingBulk = false;
  function isBackendSection(section) { return section === "reys" || section === "adjust" || OBSHIY_SECTIONS.includes(section); }
  function isBulkSection() { return isBackendSection(viewerSection); }
  function canSendUnsent(e) {
    return e.synced && e.id != null && !e.pending && e.sendStatus !== "pending" && e.sendStatus !== "sent";
  }
  function canResendSent(e) { return e.synced && e.id != null && e.sendStatus === "sent"; }
  function renderBulkSendState(list) {
    const show = isBulkSection();
    els.entriesActions.hidden = !show;
    if (!show) return;
    const unsent = list.filter(canSendUnsent).length;
    const sent = list.filter(canResendSent).length;
    const selected = list.filter((e) => e.synced && e.id != null && selectedEntryIds.has(String(e.id))).length;
    els.entriesSendUnsentBtn.disabled = sendingBulk || unsent === 0;
    els.entriesResendSentBtn.disabled = sendingBulk || sent === 0;
    els.entriesSendSelectedBtn.disabled = sendingBulk || selected === 0;
    els.entriesSendUnsentBtn.textContent = sendingBulk
      ? "Yuborishga tayyorlanmoqda..."
      : unsent
        ? `Yuborish (${unsent})`
        : "Yo'q";
    els.entriesResendSentBtn.textContent = sent
      ? `Qayta (${sent})`
      : "Qayta yo'q";
    els.entriesSendSelectedBtn.textContent = selected
      ? `Tanlangan (${selected})`
      : "Tanlangan yo'q";
  }

  async function sendEntriesBulk(mode) {
    if (sendingBulk || !isBulkSection()) return;
    const list = state.entries[viewerSection];
    const targets = list.filter(mode === "sent" ? canResendSent : canSendUnsent);
    if (!targets.length) return;
    sendingBulk = true;
    renderBulkSendState(list);
    try {
      const res = await fetch("/api/send-bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          init_data: inTelegram ? tg.initData : "",
          report_id: state.reportId,
          kind: viewerSection,
          mode,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.detail || "Yuborib bo'lmadi");
      targets.forEach((e) => { e.sendStatus = "pending"; });
      showToast(`${json.queued || targets.length} ta yozuv kanalga yuborishga qo'shildi`);
      renderEntries();
      startSendStatusPolling(viewerSection);
    } catch (e) {
      showToast(e.message || "Yuborib bo'lmadi", true);
    } finally {
      sendingBulk = false;
      renderBulkSendState(state.entries[viewerSection]);
    }
  }

  async function sendEntriesSelected() {
    if (sendingBulk || !isBulkSection()) return;
    const list = state.entries[viewerSection];
    const targets = list.filter((e) => e.synced && e.id != null && selectedEntryIds.has(String(e.id)));
    if (!targets.length) return;
    sendingBulk = true;
    renderBulkSendState(list);
    try {
      const res = await fetch("/api/send-bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          init_data: inTelegram ? tg.initData : "",
          report_id: state.reportId,
          kind: viewerSection,
          mode: "sent",
          entry_ids: targets.map((e) => e.id),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.detail || "Yuborib bo'lmadi");
      targets.forEach((e) => { e.sendStatus = "pending"; });
      selectedEntryIds = new Set();
      showToast(`${json.queued || targets.length} ta tanlangan yozuv yuborishga qo'shildi`);
      renderEntries();
      startSendStatusPolling(viewerSection);
    } catch (e) {
      showToast(e.message || "Yuborib bo'lmadi", true);
    } finally {
      sendingBulk = false;
      renderBulkSendState(state.entries[viewerSection]);
    }
  }

  function hasChannelPending(kind) {
    return (state.entries[kind] || []).some((e) => e.synced && e.id != null && e.sendStatus === "pending");
  }

  function stopSendStatusPolling() {
    if (sendStatusPollTimer) clearInterval(sendStatusPollTimer);
    sendStatusPollTimer = null;
    sendStatusPollKind = null;
  }

  async function refreshEntryStatuses(kind) {
    if (!state.reportId || !isBackendSection(kind)) return;
    try {
      const res = await fetch(`/api/entries/status?report_id=${state.reportId}&kind=${kind}`, { headers: authHeaders() });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.entries) return;
      const byId = new Map((json.entries || []).map((r) => [String(r.id), r]));
      (state.entries[kind] || []).forEach((e) => {
        if (!e.synced || e.id == null) return;
        const row = byId.get(String(e.id));
        if (!row) return;
        e.sendStatus = row.send_status || null;
        e.sendError = row.send_error || null;
        e.sendErrorAt = row.send_error_at || null;
        e.sendLastAttemptAt = row.send_last_attempt_at || null;
        e.sendAttempts = row.send_attempts || null;
        e.sendNextAt = row.send_next_at || null;
      });
      if (!els.entriesScreen.hidden && viewerSection === kind) renderEntries();
      if (!hasChannelPending(kind) && sendStatusPollKind === kind) stopSendStatusPolling();
    } catch (_) {}
  }

  function startSendStatusPolling(kind) {
    if (!isBackendSection(kind)) return;
    if (sendStatusPollTimer && sendStatusPollKind === kind) return;
    stopSendStatusPolling();
    sendStatusPollKind = kind;
    refreshEntryStatuses(kind);
    sendStatusPollTimer = setInterval(() => {
      if (els.entriesScreen.hidden || viewerSection !== kind) { stopSendStatusPolling(); return; }
      refreshEntryStatuses(kind);
    }, 2500);
  }

  function entryCard(e) {
    const files = e.files || [];
    const card = document.createElement("div");
    const selected = e.synced && e.id != null && selectedEntryIds.has(String(e.id));
    card.className = "entry-card" + (e.sendStatus === "sent" ? " is-sent" : "") + (selected ? " is-selected" : "");
    const entryKey = e.id != null ? e.id : e.localId;
    if (entryKey != null) card.dataset.entryId = String(entryKey);

    const head = document.createElement("div");
    head.className = "entry-card__head";
    if (isBulkSection() && e.synced && e.id != null) {
      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "entry-card__pick" + (selected ? " is-on" : "");
      pick.setAttribute("aria-label", selected ? "Tanlovdan olish" : "Tanlash");
      pick.innerHTML = '<svg viewBox="0 0 24 24" class="ic"><path d="M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Zm-8.1 13.3-4.2-4.2 1.4-1.4 2.8 2.8 5.6-5.6 1.4 1.4-7 7Z"/></svg>';
      pick.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const id = String(e.id);
        if (selectedEntryIds.has(id)) selectedEntryIds.delete(id);
        else selectedEntryIds.add(id);
        renderEntries();
      });
      head.appendChild(pick);
    }
    const code = document.createElement("div");
    code.className = "entry-card__code";
    // Label by entry shape: transfer "from → to", reys tovar turi, or karobka kodi.
    code.textContent = e.from && e.to ? `${e.from} → ${e.to}` : (e.type || e.code || "—");
    const titleWrap = document.createElement("div");
    titleWrap.className = "entry-card__title";
    const coefTxt = e.type && e.boxWeight ? `karobka ${e.boxWeight}` : (e.type && e.coefficient ? `koef ${e.coefficient}` : "");
    const photoCount = entryPhotoCount(e);
    const metaTop = document.createElement("div");
    metaTop.className = "entry-card__meta";
    metaTop.textContent = [coefTxt, fmtTs(e.ts / 1000), `${photoCount} rasm`].filter(Boolean).join(" · ");
    titleWrap.append(code, metaTop);
    const val = document.createElement("div");
    val.className = "entry-card__val";
    val.innerHTML = `${(Math.round(Number(e.weight) * 100) / 100).toLocaleString("en-US")}<span> kg</span>`;
    const menu = document.createElement("button");
    menu.className = "entry-card__menu";
    menu.type = "button";
    menu.setAttribute("aria-label", "Amallar");
    menu.innerHTML = '<svg viewBox="0 0 24 24" class="ic"><path d="M12 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm0 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z"/></svg>';
    menu.addEventListener("click", (ev) => { ev.stopPropagation(); openEntryActions(e); });
    head.append(titleWrap, val, menu);
    card.appendChild(head);

    const foot = document.createElement("div");
    foot.className = "entry-card__foot";
    const thumbs = document.createElement("div");
    thumbs.className = "entry-card__thumbs";
    if (files.length > 0) {
      files.slice(0, 5).forEach((f, idx) => {
        const url = URL.createObjectURL(f);
        entryUrls.push(url);
        const img = document.createElement("img");
        img.className = "entry-thumb";
        img.src = url;
        img.alt = "";
        img.addEventListener("click", () => viewEntryPhotos(e, idx));
        thumbs.appendChild(img);
      });
      if (files.length > 5) {
        const more = document.createElement("span");
        more.className = "entry-more";
        more.textContent = `+${files.length - 5}`;
        more.addEventListener("click", () => viewEntryPhotos(e, 5));
        thumbs.appendChild(more);
      }
    } else if (e.synced && e.id != null && e.photo_idxs && e.photo_idxs.length > 0) {
      const displayIdxs = e.photo_idxs.slice(0, 5);
      displayIdxs.forEach((photoIdx, slotIdx) => {
        const img = document.createElement("img");
        img.className = "entry-thumb is-loading";
        img.loading = "lazy";
        img.alt = "";
        img.src = entryPhotoUrl(e.id, photoIdx);
        img.onload = () => img.classList.remove("is-loading");
        img.onerror = () => {
          img.classList.remove("is-loading");
          img.classList.add("is-error");
        };
        img.addEventListener("click", () => viewEntryPhotos(e, slotIdx));
        thumbs.appendChild(img);
      });
      if (e.photo_idxs.length > 5) {
        const more = document.createElement("span");
        more.className = "entry-more";
        more.textContent = `+${e.photo_idxs.length - 5}`;
        more.addEventListener("click", () => viewEntryPhotos(e, 5));
        thumbs.appendChild(more);
      }
    }
    const badges = document.createElement("div");
    badges.className = "entry-card__badges";
    const statusBadge = document.createElement("span");
    statusBadge.className = "entry-status";
    const statusTxt = e.error
      ? `xato: ${e.error}`
      : e.sendError
        ? "yuborilmadi"
      : e.pending || e.syncing
        ? "yuklanmoqda"
        : e.sendStatus === "pending"
          ? "kanal kutilmoqda"
          : e.sendStatus === "sent"
            ? "yuborilgan"
            : isBulkSection() && e.synced
              ? "yuborilmagan"
              : "";
    foot.append(thumbs);
    if (isNeededBox(viewerSection, e.code)) {
      const neededBadge = document.createElement("span");
      neededBadge.className = "entry-status entry-status--needed";
      neededBadge.textContent = "Kerakli";
      badges.appendChild(neededBadge);
    }
    if (e.editedAt) {
      const editedBadge = document.createElement("span");
      editedBadge.className = "entry-status entry-status--edited";
      editedBadge.textContent = "tahrirlangan";
      badges.appendChild(editedBadge);
    }
    if (statusTxt) {
      statusBadge.textContent = statusTxt;
      statusBadge.classList.toggle("entry-status--sent", e.sendStatus === "sent");
      statusBadge.classList.toggle("entry-status--pending", e.pending || e.syncing || e.sendStatus === "pending");
      statusBadge.classList.toggle("entry-status--err", !!e.error || !!e.sendError);
      if (e.sendError) {
        const errAt = e.sendErrorAt ? ` (${fmtTs(e.sendErrorAt)})` : "";
        const errorText = `${e.sendError}${errAt}`;
        statusBadge.title = errorText;
        statusBadge.setAttribute("aria-label", errorText);
        statusBadge.addEventListener("click", (ev) => {
          ev.stopPropagation();
          showToast(errorText, true);
        });
      }
      badges.appendChild(statusBadge);
    }
    card.appendChild(foot);
    if (badges.childNodes.length) card.appendChild(badges);
    return card;
  }

  // ---- Entry actions (kebab → edit / delete) ----
  let actionEntry = null;
  function openEntryActions(entry) {
    actionEntry = entry;
    els.entryActBackdrop.hidden = false;
    els.entryActSheet.hidden = false;
    syncBackButton();
  }
  function closeEntryActions() {
    els.entryActSheet.hidden = true;
    els.entryActBackdrop.hidden = true;
    syncBackButton();
  }
  async function ensureEntryFiles(entry) {
    if (!entry) return [];
    if (entry.files && entry.files.length) return entry.files;
    if (entry.id != null && entry.photo_idxs && entry.photo_idxs.length) {
      showToast("Rasmlar yuklanmoqda...");
      const files = await fetchEntryFiles(entry.id, entry.photo_idxs);
      entry.files = files;
      return files;
    }
    entry.files = [];
    return [];
  }

  async function startEditEntry(entry) {
    if (viewerSection === "reys") { await startEditReys(entry); return; }
    if (viewerSection === "adjust") { await startEditAdjust(entry); return; }
    editingEntry = entry;
    resetTop(false); // clear the form (revokes any current form-photo URLs)
    // Numeric-only unless the saved code contains non-digits → unlock free text.
    state.topCodeFree = false;
    els.topCodePencil.classList.remove("is-on");
    els.topCode.inputMode = "numeric";
    if (entry.code && /\D/.test(entry.code)) {
      state.topCodeFree = true;
      els.topCodePencil.classList.add("is-on");
      els.topCode.inputMode = "text";
    }
    const files = await ensureEntryFiles(entry);
    (files || []).forEach((f) => state.topPhotos.push({ id: ++photoSeq, file: f, url: URL.createObjectURL(f) }));
    renderPhotos("topPhotos");
    els.topCode.value = entry.code || "";
    const boxWeight = entry.boxWeight || entry.coefficient || 0;
    setTopCoefUI(entry.coefMode || (boxWeight ? "fixed" : "none"), boxWeight);
    els.topWeight.value = String(entry.weight);
    state.topWeightRaw = String(entry.weight);
    els.topSave.textContent = "Yangilash";
    closeEntries(); // reveal the form (still under the entries screen)
  }

  // ---- Presets for Coefficients and Box Weights ----
  const DEFAULT_COEF_PRESETS = [0.94, 1.22, 1.4, 1.05];
  const DEFAULT_BOX_PRESETS = [1, 1.22, 1.4, 1.05];
  const PRESET_KEY_COEF = "reys_coef_presets";
  const PRESET_KEY_BOX = "reys_box_presets";

  function getPresets(type) {
    const isBox = type === "box";
    const defaults = isBox ? DEFAULT_BOX_PRESETS : DEFAULT_COEF_PRESETS;
    const key = isBox ? PRESET_KEY_BOX : PRESET_KEY_COEF;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          const valid = arr.map((x) => Number(x)).filter((x) => isFinite(x) && x > 0);
          const result = [...defaults];
          valid.forEach((v) => {
            if (!result.some((d) => sameNum(d, v))) result.push(v);
          });
          return result;
        }
      }
    } catch (_) {}
    return [...defaults];
  }

  function saveCustomPresets(type, list) {
    const isBox = type === "box";
    const key = isBox ? PRESET_KEY_BOX : PRESET_KEY_COEF;
    try {
      localStorage.setItem(key, JSON.stringify(list));
    } catch (_) {}
  }

  function addPreset(type, num) {
    const list = getPresets(type);
    if (!list.some((x) => sameNum(x, num))) {
      list.push(num);
      saveCustomPresets(type, list);
    }
    return list;
  }

  function deletePreset(type, num) {
    const defaults = type === "box" ? DEFAULT_BOX_PRESETS : DEFAULT_COEF_PRESETS;
    if (defaults.some((d) => sameNum(d, num))) return false;
    let list = getPresets(type);
    list = list.filter((x) => !sameNum(x, num));
    saveCustomPresets(type, list);
    return true;
  }

  function renderCoefChips() {
    if (!els.coefChips) return;
    const presets = getPresets("coef");
    const activeMode = state.coef.mode || "none";
    const activeVal = Number(state.coef.value) || 0;
    const isBox = activeMode === "box" && Number(state.coef.boxWeight) > 0;
    const noneLabel = isBox ? `Ayirilmasin (${Number(state.coef.boxWeight)})` : "Ayirilmasin";
    const isNoneActive = activeMode === "none" || activeMode === "box";

    let html = `<button type="button" class="chip ${isNoneActive ? "is-active" : ""}" data-mode="none" data-value="0">${noneLabel}</button>`;

    presets.forEach((val) => {
      const active = activeMode === "fixed" && sameNum(activeVal, val);
      html += `<button type="button" class="chip ${active ? "is-active" : ""}" data-mode="fixed" data-value="${val}">${val}</button>`;
    });

    html += `<button type="button" class="chip chip--add" id="coefAddBtn" aria-label="Koeffitsient qo'shish"><svg viewBox="0 0 24 24" class="ic"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg></button>`;

    const isCustomActive = activeMode === "custom";
    html += `<button type="button" class="chip ${isCustomActive ? "is-active" : ""}" data-mode="custom">O'zim kiritaman</button>`;

    els.coefChips.innerHTML = html;
  }

  function renderCoefBoxMenu() {
    const menu = ensureCoefBoxMenu();
    if (!menu) return;
    const presets = getPresets("box");
    const activeBox = state.coef.mode === "box" ? Number(state.coef.boxWeight) || 0 : 0;
    const isNone = state.coef.mode === "none";

    let html = `<button type="button" class="coef-menu__item ${isNone ? "is-active" : ""}" data-box-value="0">Ayirilmasin</button>`;
    presets.forEach((val) => {
      const active = state.coef.mode === "box" && sameNum(activeBox, val);
      html += `<button type="button" class="coef-menu__item ${active ? "is-active" : ""}" data-box-value="${val}">Ayirilmasin (${val})</button>`;
    });
    html += `<button type="button" class="coef-menu__item coef-menu__add" id="coefBoxAddBtn"><svg viewBox="0 0 24 24" class="ic"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg> Yangi karobka og'irligi</button>`;

    menu.innerHTML = html;
  }

  function renderTopCoefChips() {
    if (!els.topCoefChips) return;
    const presets = getPresets("box");
    const activeMode = state.topCoef.mode || "none";
    const activeVal = Number(state.topCoef.value) || 0;

    let html = `<button type="button" class="chip ${activeMode === "none" ? "is-active" : ""}" data-mode="none" data-value="0">Ayirilmasin</button>`;

    presets.forEach((val) => {
      const active = activeMode === "fixed" && sameNum(activeVal, val);
      html += `<button type="button" class="chip ${active ? "is-active" : ""}" data-mode="fixed" data-value="${val}">${val}</button>`;
    });

    html += `<button type="button" class="chip chip--add" id="topCoefAddBtn" aria-label="Karobka og'irligi qo'shish"><svg viewBox="0 0 24 24" class="ic"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg></button>`;

    html += `<button type="button" class="chip ${activeMode === "custom" ? "is-active" : ""}" data-mode="custom">O'zim kiritaman</button>`;

    els.topCoefChips.innerHTML = html;
  }

  let activePresetType = "coef"; // "coef" or "box"
  let activePresetContext = "";  // "coef", "box_menu", "top"

  function openPresetSheet(type, context) {
    activePresetType = type || "coef";
    activePresetContext = context || (type === "coef" ? "coef" : "top");
    const isBox = activePresetType === "box";

    if (els.presetSheetTitle) {
      els.presetSheetTitle.textContent = isBox ? "Karobka og'irligi qo'shish" : "Koeffitsient qo'shish";
    }
    if (els.presetInputLabel) {
      els.presetInputLabel.textContent = isBox ? "Karobka og'irligi (kg):" : "Koeffitsient qiymati:";
    }
    if (els.presetValueInput) {
      els.presetValueInput.value = "";
      els.presetValueInput.placeholder = isBox ? "Masalan: 1.15" : "Masalan: 1.05";
    }
    if (els.presetSuffix) {
      els.presetSuffix.textContent = isBox ? "kg" : "";
      els.presetSuffix.hidden = !isBox;
    }
    if (els.presetHint) {
      els.presetHint.textContent = isBox
        ? "Ushbu og'irlik saqlanadi va 'Obshiy ves' hamda 'Ayirilmasin' ro'yxatida chiqadi"
        : "Ushbu koeffitsient saqlanadi va 'Kargolarga tarqatish' ro'yxatida chiqadi";
    }
    if (els.presetError) els.presetError.hidden = true;

    renderPresetTags();

    if (els.presetBackdrop) els.presetBackdrop.hidden = false;
    if (els.presetSheet) els.presetSheet.hidden = false;
    syncLock();
    syncBackButton();

    setTimeout(() => {
      if (els.presetValueInput) els.presetValueInput.focus();
    }, 120);
  }

  function closePresetSheet() {
    if (els.presetSheet) els.presetSheet.hidden = true;
    if (els.presetBackdrop) els.presetBackdrop.hidden = true;
    syncLock();
    syncBackButton();
  }

  function renderPresetTags() {
    if (!els.presetTagsList) return;
    const presets = getPresets(activePresetType);
    const defaults = activePresetType === "box" ? DEFAULT_BOX_PRESETS : DEFAULT_COEF_PRESETS;

    let html = "";
    presets.forEach((val) => {
      const isDefault = defaults.some((d) => sameNum(d, val));
      if (isDefault) {
        html += `<span class="preset-tag preset-tag--default"><span>${val}</span></span>`;
      } else {
        html += `<span class="preset-tag preset-tag--custom"><span>${val}</span><button type="button" class="preset-tag__del" data-del-val="${val}" aria-label="O'chirish"><svg viewBox="0 0 24 24" class="ic"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg></button></span>`;
      }
    });
    els.presetTagsList.innerHTML = html;
  }

  function submitPreset() {
    if (!els.presetValueInput) return;
    const raw = els.presetValueInput.value.trim().replace(",", ".");
    const val = parseFloat(raw);
    if (!isFinite(val) || val <= 0) {
      if (els.presetError) {
        els.presetError.textContent = "Iltimos, noldan katta to'g'ri raqam kiriting (masalan: 1.15)";
        els.presetError.hidden = false;
      }
      haptic("rigid");
      return;
    }

    addPreset(activePresetType, val);
    showToast(`${val} saqlandi va tanlandi ✅`);
    haptic("select");

    // Re-render and select
    if (activePresetType === "box") {
      renderTopCoefChips();
      renderCoefBoxMenu();
      if (activePresetContext === "box_menu") {
        selectCoefBoxValue(val);
      } else {
        setTopCoefUI("fixed", val);
      }
    } else {
      renderCoefChips();
      setCoefUI("fixed", val);
    }

    closePresetSheet();
  }

  function handlePresetTagClick(ev) {
    const delBtn = closestNode(ev.target, ".preset-tag__del");
    if (!delBtn || !els.presetTagsList.contains(delBtn)) return;
    ev.preventDefault();
    ev.stopPropagation();
    const val = parseFloat(delBtn.dataset.delVal);
    if (!isFinite(val)) return;

    if (deletePreset(activePresetType, val)) {
      showToast(`${val} o'chirildi`);
      haptic("select");
      renderPresetTags();
      if (activePresetType === "box") {
        renderTopCoefChips();
        renderCoefBoxMenu();
        if (state.topCoef.mode === "fixed" && sameNum(state.topCoef.value, val)) {
          setTopCoefUI("none", 0);
        }
        if (state.coef.mode === "box" && sameNum(state.coef.boxWeight, val)) {
          selectCoefBoxValue(0);
        }
      } else {
        renderCoefChips();
        if (state.coef.mode === "fixed" && sameNum(state.coef.value, val)) {
          setCoefUI("none", 0);
        }
      }
    }
  }

  // Restore a coefficient into the chips row. A fixed value with no matching
  // chip falls back to custom.
  function ensureCoefBoxMenu() {
    if (els.coefBoxMenu) return els.coefBoxMenu;
    const menu = document.createElement("div");
    menu.className = "coef-menu";
    menu.id = "coefBoxMenu";
    menu.hidden = true;
    els.coefChips.insertAdjacentElement("afterend", menu);
    els.coefBoxMenu = menu;
    renderCoefBoxMenu();
    return menu;
  }

  function setCoefBoxMenu(open) {
    const menu = ensureCoefBoxMenu();
    if (!menu) return;
    if (open) {
      menu.hidden = false;
      menu.removeAttribute("hidden");
      menu.classList.add("is-open");
      menu.style.display = "block";
    } else {
      menu.classList.remove("is-open");
      menu.style.display = "none";
      menu.hidden = true;
    }
    renderCoefBoxMenu();
  }

  function updateCoefNoneLabel() {
    const chip = els.coefChips.querySelector('.chip[data-mode="none"]');
    if (!chip) return;
    chip.textContent = state.coef.mode === "box" && Number(state.coef.boxWeight) > 0
      ? `Ayirilmasin (${Number(state.coef.boxWeight)})`
      : "Ayirilmasin";
  }

  function selectCoefBoxValue(rawValue) {
    const boxWeight = Number(rawValue) || 0;
    state.coef = boxWeight > 0
      ? { mode: "box", value: 0, boxWeight }
      : { mode: "none", value: 0, boxWeight: 0 };
    els.coefChips.querySelectorAll(".chip[data-mode]").forEach((c) => {
      c.classList.toggle("is-active", c.dataset.mode === "none");
    });
    updateCoefNoneLabel();
    els.coefCustomWrap.hidden = true;
    setCoefBoxMenu(false);
    haptic("select");
  }

  function setCoefUI(mode, value) {
    const chips = [...els.coefChips.querySelectorAll(".chip[data-mode]")];
    let boxWeight = 0;
    if (mode === "box") boxWeight = Number(value) || 0;
    let target = null;
    if (mode === "none") target = chips.find((c) => c.dataset.mode === "none");
    else if (mode === "box") target = chips.find((c) => c.dataset.mode === "none");
    else if (mode === "fixed") target = chips.find((c) => c.dataset.mode === "fixed" && sameNum(c.dataset.value, value));
    if (!target) { mode = "custom"; boxWeight = 0; target = chips.find((c) => c.dataset.mode === "custom"); }
    chips.forEach((c) => c.classList.toggle("is-active", c === target));
    state.coef = { mode, value: mode === "fixed" || mode === "custom" ? value : 0, boxWeight };
    updateCoefNoneLabel();
    setCoefBoxMenu(false);
    els.coefCustomWrap.hidden = mode !== "custom";
    els.coefCustom.value = mode === "custom" ? String(value) : "";
  }

  // Edit a saved reys entry: load it into tab 1; save PUTs to the backend
  // (inventory delta is compensated server-side).
  async function startEditReys(entry) {
    if (saving) { showToast("Avval joriy saqlash tugashini kuting", true); return; }
    if (entry.pending || !entry.synced || entry.id == null) { showToast("Avval yuklanish tugasin", true); return; }
    rememberEditReturn(entry);
    editingReys = entry;
    resetForm(true);
    state.type = entry.type;
    els.typeValue.textContent = entry.type;
    setCoefUI(entry.boxWeight ? "box" : (entry.coefMode || "none"), entry.boxWeight || entry.coefficient || 0);
    els.weight.value = String(entry.weight);
    state.weightRaw = String(entry.weight);
    const files = await ensureEntryFiles(entry);
    (files || []).forEach((f) => state.photos.push({ id: ++photoSeq, file: f, url: URL.createObjectURL(f) }));
    renderPhotos("photos");
    els.saveBtn.textContent = "Yangilash";
    closeEntries();
    setTab("report");
  }

  // Edit a saved transfer: load it into tab 2; save PUTs to the backend
  // (old transfer reversed, new one applied).
  async function startEditAdjust(entry) {
    if (adjusting) { showToast("Avval joriy saqlash tugashini kuting", true); return; }
    if (entry.pending || !entry.synced || entry.id == null) { showToast("Avval yuklanish tugasin", true); return; }
    rememberEditReturn(entry);
    editingAdj = entry;
    resetAdjust(true);
    state.adjFrom = entry.from;
    state.adjTo = entry.to;
    els.adjWeight.value = String(entry.weight);
    state.adjWeightRaw = String(entry.weight);
    const files = await ensureEntryFiles(entry);
    (files || []).forEach((f) => state.adjPhotos.push({ id: ++photoSeq, file: f, url: URL.createObjectURL(f) }));
    renderPhotos("adjPhotos");
    renderAdjust();
    closeEntries();
    setTab("lost");
  }

  async function deleteEntry(entry) {
    // Snapshot: the user can switch viewers while the DELETE is in flight —
    // the local removal must target the list the entry actually lives in.
    const sec = viewerSection;
    if (entry.localId && (!entry.synced || entry.id == null)) {
      // Still-pending (not uploaded) reys/adjust → just drop it from the outbox.
      await idbDelete(entry.localId);
    } else if (isBackendSection(sec)) {
      // Uploaded rows live on the backend — delete there first (the inventory
      // effect is undone server-side; 409 if later transfers depend on it).
      try {
        const res = await fetch(`/api/entry/${entry.id}?report_id=${state.reportId}`,
          { method: "DELETE", headers: authHeaders() });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) throw new Error(json.detail || "O'chirib bo'lmadi");
        state.inventory = json.balances || state.inventory;
        if (json.box_counts) state.boxCounts = json.box_counts;
        else loadInventory();
        renderBalances();
        renderAdjust();
      } catch (e) {
        showToast(e.message || "O'chirib bo'lmadi", true);
        return;
      }
    }
    const list = state.entries[sec];
    const i = list.indexOf(entry);
    if (i === -1) return;
    list.splice(i, 1);
    if (editingEntry === entry) { editingEntry = null; els.topSave.textContent = "Saqlash"; }
    if (editingReys === entry) { editingReys = null; els.saveBtn.textContent = "Saqlash"; }
    if (editingAdj === entry) { editingAdj = null; renderAdjust(); }
    updateViewCount();
    if (viewerSection === sec) renderEntries(); // viewer may now show another section
    haptic("light");
  }

  // ================= Durable offline outbox (IndexedDB) =================
  // Every reys/adashgan CREATE is written to IndexedDB *before* the upload, so a
  // dropped connection or an app close never loses photos/data. A retry loop
  // (on interval, on reconnect, on next launch) flushes anything still pending;
  // once the server accepts it, it persists to disk. The channel send is queued
  // later from the Yuklanganlar bulk button.
  const IDB_NAME = "reys-outbox", IDB_STORE = "outbox";
  let _idb = null;
  let _idbLastError = "";
  function idbOpen() {
    return new Promise((resolve) => {
      if (_idb) return resolve(_idb);
      if (!("indexedDB" in window)) {
        _idbLastError = "indexedDB unavailable";
        return resolve(null);
      }
      let req;
      try { req = indexedDB.open(IDB_NAME, 1); } catch (e) {
        _idbLastError = e && e.message ? e.message : "indexedDB open failed";
        return resolve(null);
      }
      req.onupgradeneeded = () => { try { req.result.createObjectStore(IDB_STORE, { keyPath: "localId" }); } catch (_) {} };
      req.onsuccess = () => { _idb = req.result; resolve(_idb); };
      req.onerror = () => {
        _idbLastError = (req.error && req.error.message) || "indexedDB open error";
        resolve(null);
      };
      req.onblocked = () => {
        _idbLastError = "indexedDB blocked";
        resolve(null);
      };
    });
  }
  function idbReq(mode, fn) {
    return idbOpen().then((d) => new Promise((resolve) => {
      if (!d) return resolve(null);
      let out = null;
      try {
        const tx = d.transaction(IDB_STORE, mode);
        const r = fn(tx.objectStore(IDB_STORE));
        if (r) r.onsuccess = () => { out = r.result; };
        tx.oncomplete = () => resolve(out);
        tx.onerror = () => {
          _idbLastError = (tx.error && tx.error.message) || "indexedDB transaction error";
          resolve(null);
        };
        tx.onabort = () => {
          _idbLastError = (tx.error && tx.error.message) || "indexedDB transaction aborted";
          resolve(null);
        };
      } catch (e) {
        _idbLastError = e && e.message ? e.message : "indexedDB request failed";
        resolve(null);
      }
    }));
  }
  const idbPut = (item) => idbReq("readwrite", (s) => s.put(item)).then((res) => {
    updateOutboxPill();
    return res;
  });
  const idbDelete = (localId) => idbReq("readwrite", (s) => s.delete(localId)).then((res) => {
    updateOutboxPill();
    return res;
  });
  const idbAll = () => idbReq("readonly", (s) => s.getAll()).then((v) => v || []);

  let _uidSeq = 0;
  const uid = () => `${Date.now().toString(36)}-${(_uidSeq++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  // Build a display entry from raw fields (optimistic save + outbox replay).
  function outboxEntry(item) {
    const f = item.fields;
    const files = (item.blobs || []).map((b, i) => {
      if (b instanceof File) return b;
      const rawBlob = b instanceof Blob ? b : (b && b.blob instanceof Blob ? b.blob : null);
      const name = (b && b.name) || `photo_${i}.jpg`;
      const type = (b && b.type) || (rawBlob && rawBlob.type) || "image/jpeg";
      if (rawBlob && rawBlob.size > 0) {
        try { return new File([rawBlob], name, { type }); } catch (_) { return rawBlob; }
      }
      return null;
    }).filter(Boolean);
    const base = { localId: item.localId, files, ts: item.ts, synced: false, pending: true };
    if (item.kind === "adjust") return { ...base, from: f.from_type, to: f.to_type, weight: Number(f.weight) };
    if (OBSHIY_SECTIONS.includes(item.kind)) {
      const boxWeight = Number(f.box_weight) || Number(f.coefficient) || 0;
      const w = Number(f.weight) || 0;
      return { ...base, code: f.code || "", coefMode: f.coefficient_mode || (boxWeight ? "fixed" : "none"),
        coefficient: 0, boxWeight, weight: w, net: w };
    }
    const coef = Number(f.coefficient) || 0, w = Number(f.weight) || 0;
    return {
      ...base,
      type: f.type,
      coefMode: f.coefficient_mode,
      coefficient: coef,
      boxWeight: Number(f.box_weight) || 0,
      weight: w,
      net: Math.round((w - coef) * 1e4) / 1e4,
    };
  }

  function findByLocalId(localId) {
    for (const k of ["top", "topchiqgan", "bizda", "chiqgan", "reys", "adjust"]) {
      const e = state.entries[k].find((x) => x.localId === localId);
      if (e) return e;
    }
    return null;
  }

  async function uploadCreateRaw(item) {
    const fd = new FormData();
    fd.append("init_data", inTelegram ? tg.initData : "");
    fd.append("report_id", String(item.reportId));
    Object.entries(item.fields).forEach(([k, v]) => fd.append(k, String(v)));
    (item.blobs || []).forEach((b, i) => {
      let blob = null;
      let name = `photo_${i}.jpg`;
      if (b instanceof Blob) {
        blob = b;
        name = b.name || name;
      } else if (b && b.blob instanceof Blob) {
        blob = b.blob;
        name = b.name || name;
      }
      if (blob && blob.size > 0) {
        fd.append("photos", blob, name);
      }
    });
    const path = item.kind === "adjust" ? "/api/adjust" : (OBSHIY_SECTIONS.includes(item.kind) ? "/api/obshiy" : "/api/report");
    const res = await fetch(path, { method: "POST", body: fd });
    const json = await res.json().catch(() => ({}));
    return { res, json };
  }

  function markEntrySynced(entry, item, json) {
    entry.id = json.entry_id;
    entry.pending = false;
    entry.synced = true;
    entry.sendStatus = null;
    if (item.reportId === state.reportId) {
      state.inventory = json.inventory || json.balances || state.inventory;
      if (json.box_counts) state.boxCounts = json.box_counts;
      else loadInventory();
      renderBalances();
      renderAdjust();
    }
  }

  function refreshViewer(kind) {
    updateViewCount();
    if (!els.entriesScreen.hidden && viewerSection === kind) renderEntries();
  }

  // Persist + optimistically show a new entry, then try to upload it now.
  async function enqueueCreate(kind, fields, files) {
    // Convert files to pure Blobs with name/type metadata to prevent WebKit DataCloneError
    const safeBlobs = (files || []).map((f, i) => {
      if (!f) return null;
      const name = f.name || `photo_${i}.jpg`;
      const type = f.type || "image/jpeg";
      const blob = f instanceof Blob ? f.slice(0, f.size, type) : null;
      return blob ? { name, type, blob } : null;
    }).filter(Boolean);

    const item = { localId: uid(), kind, reportId: state.reportId, fields, blobs: safeBlobs, ts: Date.now() };
    const entry = outboxEntry(item);
    const isOnline = typeof navigator.onLine !== "boolean" || navigator.onLine;

    // Fast-path: if online, attempt immediate direct upload
    if (isOnline) {
      try {
        const { res, json } = await uploadCreateRaw(item);
        if (res.ok && json.ok) {
          markEntrySynced(entry, item, json);
          state.entries[kind].push(entry);
          updateViewCount();
          refreshViewer(kind);
          return entry;
        }
        // If server responded with permanent rejection (4xx except 429), surface clear error
        if (res.status >= 400 && res.status < 500 && res.status !== 429) {
          throw new Error(formatApiError(json.detail, "Saqlashda xato"));
        }
      } catch (err) {
        const errMsg = err && err.message ? err.message : "";
        if (errMsg && !errMsg.includes("Failed to fetch") && !errMsg.includes("Load failed") && !errMsg.includes("NetworkError")) {
          throw err;
        }
      }
    }

    // Offline or network dropped: persist to IndexedDB outbox queue
    const storedKey = await idbPut(item);
    if (storedKey == null) {
      // If IndexedDB completely failed (e.g. disabled private mode on iOS)
      try {
        const { res, json } = await uploadCreateRaw(item);
        if (!res.ok || !json.ok) throw new Error(formatApiError(json.detail, "Serverga saqlab bo'lmadi"));
        markEntrySynced(entry, item, json);
        state.entries[kind].push(entry);
        updateViewCount();
        refreshViewer(kind);
        return entry;
      } catch (e) {
        const detail = _idbLastError ? ` (${_idbLastError})` : "";
        throw new Error(formatApiError(e && e.message ? e.message : "Serverga saqlab bo'lmadi") + `. Qurilmada vaqtincha saqlab bo'lmadi${detail}`);
      }
    }
    state.entries[kind].push(entry);
    updateViewCount();
    trySync(item, entry); // fire-and-forget; retry loop is the safety net
    return entry;
  }

  let _syncing = false;
  const _syncingLocalIds = new Set();
  let _diagBlobUrls = [];
  function cleanupDiagBlobUrls() {
    _diagBlobUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (_) {} });
    _diagBlobUrls = [];
  }

  async function updateOutboxPill() {
    if (!els.outboxPillWrap) return;
    const items = await idbAll();
    if (!items || !items.length) {
      els.outboxPillWrap.hidden = true;
      return;
    }
    const isOffline = typeof navigator.onLine === "boolean" && !navigator.onLine;
    const isSyncing = _syncing || _syncingLocalIds.size > 0;

    els.outboxPill.className = "outbox-pill " + (
      isOffline ? "outbox-pill--offline" : (isSyncing ? "outbox-pill--syncing" : "outbox-pill--pending")
    );

    let text;
    if (isOffline) {
      text = `⚡ ${items.length} ta kutilmoqda (Oflayn)`;
    } else if (isSyncing) {
      text = `🔄 ${items.length} ta yozuv yuklanmoqda…`;
    } else {
      text = `⏳ ${items.length} ta yozuv navbatda`;
    }
    if (els.outboxPillText) els.outboxPillText.textContent = text;
    els.outboxPillWrap.hidden = false;
  }

  async function trySync(item, entry) {
    if (_syncingLocalIds.has(item.localId)) return;
    if (entry && entry.syncing) return;
    _syncingLocalIds.add(item.localId);
    if (entry) entry.syncing = true;
    updateOutboxPill();
    try {
      const { res, json } = await uploadCreateRaw(item);
      if (!res.ok || !json.ok) {
        // 4xx (not 429) = permanent rejection → stop retrying, surface it.
        if (res.status >= 400 && res.status < 500 && res.status !== 429) {
          await idbDelete(item.localId);
          const errDetail = formatApiError(json.detail, "Saqlashda xato");
          if (entry) { entry.pending = false; entry.error = errDetail; }
          showToast(errDetail, true);
          refreshViewer(item.kind);
        }
        return; // 5xx/429/other → keep pending for retry
      }
      await idbDelete(item.localId); // uploaded → server owns it now
      if (entry) markEntrySynced(entry, item, json);
      refreshViewer(item.kind);
    } catch (_) {
      if (entry) entry.pending = true; // network error → retry loop will pick it up
    } finally {
      if (entry) entry.syncing = false;
      _syncingLocalIds.delete(item.localId);
      updateOutboxPill();
    }
  }

  // Flush every pending outbox item (boot, reconnect, interval, save).
  async function syncOutbox() {
    if (_syncing || (typeof navigator.onLine === "boolean" && !navigator.onLine)) return;
    _syncing = true;
    updateOutboxPill();
    try {
      const items = await idbAll();
      for (const item of items) await trySync(item, findByLocalId(item.localId));
    } finally {
      _syncing = false;
      updateOutboxPill();
    }
  }

  let _outboxLoopStarted = false;
  function startOutboxLoop() {
    if (_outboxLoopStarted) return;
    _outboxLoopStarted = true;
    updateOutboxPill();
    syncOutbox();
    window.addEventListener("online", () => { updateOutboxPill(); syncOutbox(); });
    window.addEventListener("offline", updateOutboxPill);
    window.setInterval(() => { updateOutboxPill(); syncOutbox(); }, 15000);
  }

  function outboxKindTitle(kind) {
    return (SECTIONS[kind] && SECTIONS[kind].title) || kind || "noma'lum";
  }

  function outboxItemPhotos(item) {
    return (item.blobs || []).map((b) => ({
      name: b && b.name ? b.name : "",
      type: b && b.type ? b.type : "",
      size: b && b.size ? b.size : 0,
    }));
  }

  function outboxSummaryText(items) {
    if (!items.length && _idbLastError) return `Qurilma xotirasini ochib bo'lmadi: ${_idbLastError}`;
    if (!items.length) return "Pending yozuv yo'q. Bu qurilmada serverga tushmagan outbox bo'sh.";
    const groups = {};
    items.forEach((it) => {
      const rep = (state.reports || []).find((r) => r.id === it.reportId);
      const repName = rep ? rep.name : (it.reportId ? `Reys #${it.reportId}` : "Reys yo'q");
      const key = `${repName} · ${outboxKindTitle(it.kind)}`;
      groups[key] = (groups[key] || 0) + 1;
    });
    return `${items.length} ta pending yozuv: ` + Object.entries(groups).map(([k, n]) => `${k}: ${n}`).join("; ");
  }

  async function renderOutboxDiag() {
    cleanupDiagBlobUrls();
    els.outboxSummary.textContent = "Yuklanmoqda…";
    els.outboxList.innerHTML = "";
    const items = await idbAll();
    items.sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
    els.outboxSummary.textContent = outboxSummaryText(items);
    els.outboxSync.disabled = !items.length;
    if (!items.length) return;

    const isOffline = typeof navigator.onLine === "boolean" && !navigator.onLine;
    const frag = document.createDocumentFragment();

    items.forEach((item, idx) => {
      const card = document.createElement("div");
      card.className = "outbox-card";

      // Report name lookup
      const rep = (state.reports || []).find((r) => r.id === item.reportId);
      const repName = rep ? rep.name : (item.reportId ? `Reys #${item.reportId}` : "Reys tanlanmagan");

      // Head: Title & Status badge
      const head = document.createElement("div");
      head.className = "outbox-card__head";

      const title = document.createElement("div");
      title.className = "outbox-card__title";
      title.textContent = `${idx + 1}. ${outboxKindTitle(item.kind)} · ${repName}`;

      const badge = document.createElement("span");
      const isSyncingItem = _syncingLocalIds.has(item.localId);
      if (isSyncingItem) {
        badge.className = "outbox-badge outbox-badge--syncing";
        badge.textContent = "Yuklanmoqda…";
      } else if (isOffline) {
        badge.className = "outbox-badge outbox-badge--offline";
        badge.textContent = "Oflayn";
      } else {
        badge.className = "outbox-badge outbox-badge--pending";
        badge.textContent = "Navbatda";
      }
      head.append(title, badge);

      // Details
      const f = item.fields || {};
      const details = document.createElement("div");
      details.className = "outbox-card__details";

      if (f.code) {
        const d = document.createElement("span");
        d.className = "outbox-card__detail-item";
        const strong = document.createElement("strong");
        strong.textContent = f.code;
        d.append("Kod: ", strong);
        details.appendChild(d);
      }
      if (f.type || f.tovar_turi) {
        const d = document.createElement("span");
        d.className = "outbox-card__detail-item";
        const strong = document.createElement("strong");
        strong.textContent = f.type || f.tovar_turi;
        d.append("Tovar: ", strong);
        details.appendChild(d);
      }
      if (f.from_type && f.to_type) {
        const d = document.createElement("span");
        d.className = "outbox-card__detail-item";
        const strong = document.createElement("strong");
        strong.textContent = `${f.from_type} → ${f.to_type}`;
        d.append("O'tkazish: ", strong);
        details.appendChild(d);
      }
      if (f.weight != null && f.weight !== "") {
        const d = document.createElement("span");
        d.className = "outbox-card__detail-item";
        const strong = document.createElement("strong");
        strong.textContent = `${f.weight} kg`;
        d.append("Og'irlik: ", strong);
        details.appendChild(d);
      }
      const coef = f.box_weight || f.coefficient;
      if (coef && Number(coef) !== 0) {
        const d = document.createElement("span");
        d.className = "outbox-card__detail-item";
        const strong = document.createElement("strong");
        strong.textContent = String(coef);
        d.append("Koef: ", strong);
        details.appendChild(d);
      }

      // Photos thumbnails strip
      const blobs = item.blobs || [];
      let thumbsWrap = null;
      if (blobs.length) {
        thumbsWrap = document.createElement("div");
        thumbsWrap.className = "outbox-thumbs";
        blobs.forEach((b) => {
          const w = document.createElement("div");
          w.className = "outbox-thumb-wrap";
          const img = document.createElement("img");
          img.className = "outbox-thumb";
          img.loading = "lazy";
          try {
            const raw = b instanceof Blob ? b : (b && b.blob instanceof Blob ? b.blob : null);
            if (raw) {
              const u = URL.createObjectURL(raw);
              _diagBlobUrls.push(u);
              img.src = u;
            } else {
              img.alt = "rasm";
            }
          } catch (_) {
            img.alt = "rasm";
          }
          w.appendChild(img);
          thumbsWrap.appendChild(w);
        });
      }

      // Foot: time, size, and actions
      const foot = document.createElement("div");
      foot.className = "outbox-card__foot";

      const meta = document.createElement("span");
      const ts = item.ts ? new Date(item.ts) : null;
      const photoBytes = blobs.reduce((s, b) => {
        const raw = b instanceof Blob ? b : (b && b.blob instanceof Blob ? b.blob : null);
        return s + (raw ? raw.size : (Number(b && b.size) || 0));
      }, 0);
      meta.textContent = [
        ts ? ts.toLocaleTimeString("uz-UZ", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "vaqt yo'q",
        `${blobs.length} ta rasm`,
        photoBytes ? `${Math.round(photoBytes / 1024)} KB` : "",
      ].filter(Boolean).join(" · ");

      const actions = document.createElement("div");
      actions.className = "outbox-card__actions";

      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "outbox-mini-btn outbox-mini-btn--sync";
      retryBtn.textContent = "Yuborish";
      retryBtn.disabled = isSyncingItem;
      retryBtn.addEventListener("click", async () => {
        retryBtn.disabled = true;
        await trySync(item, findByLocalId(item.localId));
        await renderOutboxDiag();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "outbox-mini-btn outbox-mini-btn--delete";
      delBtn.textContent = "O'chirish";
      delBtn.addEventListener("click", async () => {
        const ok = await confirmDialog("Haqiqatan ham bu navbatdagi yozuvni o'chirmoqchimisiz?");
        if (!ok) return;
        await idbDelete(item.localId);
        await renderOutboxDiag();
      });

      actions.append(retryBtn, delBtn);
      foot.append(meta, actions);

      card.append(head, details);
      if (thumbsWrap) card.appendChild(thumbsWrap);
      card.appendChild(foot);

      frag.appendChild(card);
    });

    els.outboxList.appendChild(frag);
  }

  function openOutboxDiag() {
    if (!els.setSheet.hidden) closeSettings();
    els.outboxBackdrop.hidden = false;
    els.outboxSheet.hidden = false;
    renderOutboxDiag();
    syncBackButton();
    syncLock();
  }

  function closeOutboxDiag() {
    els.outboxSheet.hidden = true;
    els.outboxBackdrop.hidden = true;
    cleanupDiagBlobUrls();
    syncBackButton();
    syncLock();
  }

  async function syncOutboxFromDiag() {
    const items = await idbAll();
    if (!items.length) { renderOutboxDiag(); return; }
    const ok = await confirmDialog(`${items.length} ta pending yozuv serverga qayta yuborilsinmi?`);
    if (!ok) return;
    els.outboxSync.disabled = true;
    let sent = 0, failed = 0;
    for (const item of items) {
      try {
        const { res, json } = await uploadCreateRaw(item);
        if (!res.ok || !json.ok) {
          failed += 1;
          continue;
        }
        await idbDelete(item.localId);
        sent += 1;
      } catch (_) {
        failed += 1;
      }
    }
    showToast(failed ? `${sent} ta yuborildi, ${failed} ta xato` : `${sent} ta yuborildi`);
    await renderOutboxDiag();
    updateOutboxPill();
    if (state.reportId) {
      OBSHIY_SECTIONS.forEach(loadEntries);
      loadEntries("reys");
      loadEntries("adjust");
      loadInventory();
    }
  }

  // ---- Load saved entries from the server (history survives a reload) ----
  // ---- Load saved entries from the server (history survives a reload) ----
  function serverEntry(kind, r, files = null) {
    const photoIdxs = r.photo_idxs || [];
    const photoUrls = r.photo_urls || [];
    const base = {
      id: r.id,
      files,
      photo_idxs: photoIdxs,
      photo_urls: photoUrls,
      photoCount: files ? files.length : photoIdxs.length,
      ts: (r.ts || 0) * 1000,
      editedAt: r.edited_at ? r.edited_at * 1000 : null,
      sendStatus: r.send_status || null,
      sendError: r.send_error || null,
      sendErrorAt: r.send_error_at || null,
      sendLastAttemptAt: r.send_last_attempt_at || null,
      sendAttempts: r.send_attempts || null,
      sendNextAt: r.send_next_at || null,
      synced: true,
    };
    if (kind === "adjust") return { ...base, from: r.from_type, to: r.to_type, weight: r.weight };
    if (OBSHIY_SECTIONS.includes(kind)) {
      const boxWeight = Number(r.box_weight) || Number(r.coefficient) || 0;
      const w = Number(r.weight) || 0;
      const net = r.net == null ? w : Number(r.net);
      return { ...base, code: r.tovar_turi || "", coefMode: boxWeight ? "fixed" : "none",
        coefficient: 0, boxWeight, weight: w, net };
    }
    const coef = Number(r.coefficient) || 0;
    const boxWeight = Number(r.box_weight) || 0;
    return {
      ...base,
      type: r.tovar_turi,
      coefMode: boxWeight ? "box" : (coef ? "fixed" : "none"),
      coefficient: coef,
      boxWeight,
      weight: r.weight,
      net: r.net,
    };
  }
  async function fetchEntryFiles(entryId, idxs) {
    if (!idxs || !idxs.length) return [];
    const promises = idxs.map(async (i) => {
      try {
        const res = await fetch(`/api/entry/${entryId}/photo/${i}`, { headers: authHeaders() });
        if (res.ok) {
          const blob = await res.blob();
          return new File([blob], `p${i}.jpg`, { type: blob.type || "image/jpeg" });
        }
      } catch (_) {}
      return null;
    });
    const files = await Promise.all(promises);
    return files.filter(Boolean);
  }
  async function loadEntries(kind) {
    const rid = state.reportId;
    if (state.entriesLoading) state.entriesLoading[kind] = true;
    renderEntries();
    let rows = [];
    try {
      const res = await fetch(`/api/entries?report_id=${rid}&kind=${kind}`, { headers: authHeaders() });
      const json = await res.json().catch(() => ({}));
      rows = (res.ok && json.entries) || [];
    } catch (_) {
      if (state.entriesLoading) state.entriesLoading[kind] = false;
      renderEntries();
      return;
    }
    if (state.entriesLoading) state.entriesLoading[kind] = false;
    // Instant mapping: creates all entries in ~0ms without blocking on hundreds of photo downloads!
    const loaded = rows.map((r) => serverEntry(kind, r));
    if (state.reportId !== rid) return; // report changed while loading → discard
    // Server rows are newest-first; store oldest-first (renderEntries reverses),
    // then append any still-pending outbox items for this report.
    const items = await idbAll();
    const pend = items.filter((it) => it.kind === kind && it.reportId === rid).map(outboxEntry);
    state.entries[kind] = loaded.reverse().concat(pend);
    refreshViewer(kind);
    if (!els.entriesScreen.hidden && viewerSection === kind && hasChannelPending(kind)) startSendStatusPolling(kind);
  }

  async function deleteReport(rep) {
    if (!(await confirmDialog(`"${rep.name}" hisoboti o'chirilsinmi?`))) return;
    try {
      const res = await fetch(`/api/reports/${rep.id}`, { method: "DELETE", headers: authHeaders() });
      if (!res.ok) throw new Error();
      loadReports();
    } catch (_) { showToast("O'chirib bo'lmadi", true); }
  }

  // Naming sheet (Create / Rename)
  let nameSheetMode = "create";
  let renamingReport = null;

  function openNameSheet() {
    nameSheetMode = "create";
    renamingReport = null;
    if (els.nameSheetTitle) els.nameSheetTitle.textContent = "Yangi hisobot";
    els.nameSave.textContent = "Yaratish";
    els.nameError.hidden = true;
    els.nameInput.value = "";
    els.nameBackdrop.hidden = false;
    els.nameSheet.hidden = false;
    syncBackButton();
    setTimeout(() => els.nameInput.focus(), 80);
  }

  function openRenameSheet(rep) {
    if (!rep || !rep.id) return;
    nameSheetMode = "rename";
    renamingReport = rep;
    if (els.nameSheetTitle) els.nameSheetTitle.textContent = "Hisobot nomini o'zgartirish";
    els.nameSave.textContent = "Saqlash";
    els.nameError.hidden = true;
    els.nameInput.value = rep.name || "";
    els.nameBackdrop.hidden = false;
    els.nameSheet.hidden = false;
    syncBackButton();
    setTimeout(() => {
      els.nameInput.focus();
      els.nameInput.select();
    }, 80);
  }

  function closeNameSheet() {
    els.nameSheet.hidden = true;
    els.nameBackdrop.hidden = true;
    renamingReport = null;
    nameSheetMode = "create";
    syncBackButton();
  }

  async function submitNameSheet() {
    const name = els.nameInput.value.trim();
    if (!name) {
      els.nameError.textContent = "Nom kiriting";
      els.nameError.hidden = false;
      return;
    }
    if (name.length > 60) {
      els.nameError.textContent = "Nom 60 belgidan oshmasin";
      els.nameError.hidden = false;
      return;
    }
    els.nameSave.disabled = true;
    els.nameError.hidden = true;
    try {
      if (nameSheetMode === "rename" && renamingReport) {
        if (name === renamingReport.name) {
          closeNameSheet();
          return;
        }
        const res = await fetch(`/api/reports/${renamingReport.id}`, {
          method: "PATCH",
          headers: { ...authHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify({ init_data: inTelegram ? tg.initData : "", name }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) throw new Error(formatApiError(json.detail, "Nomni o'zgartirib bo'lmadi"));

        renamingReport.name = name;
        if (state.reportId === renamingReport.id) {
          state.reportName = name;
          els.reportName.textContent = name;
          if (els.menuTitle) els.menuTitle.textContent = name;
        }
        closeNameSheet();
        homeRenderKey = "";
        renderReports(homeReports, homeReportsMax, true);
        showToast("Nom yangilandi ✓");
      } else {
        const res = await fetch("/api/reports", {
          method: "POST",
          headers: { ...authHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify({ init_data: inTelegram ? tg.initData : "", name }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) throw new Error(formatApiError(json.detail, "Xatolik"));
        closeNameSheet();
        openReport(json.report);
      }
    } catch (e) {
      els.nameError.textContent = formatApiError(e.message, "Xatolik");
      els.nameError.hidden = false;
    } finally {
      els.nameSave.disabled = false;
    }
  }

  if (els.homeRefreshBtn) {
    els.homeRefreshBtn.addEventListener("click", () => {
      haptic("medium");
      els.homeRefreshBtn.classList.add("is-spinning");
      window.location.reload();
    });
  }
  els.newReportBtn.addEventListener("click", openNameSheet);
  els.nameSave.addEventListener("click", submitNameSheet);
  els.nameClose.addEventListener("click", closeNameSheet);
  els.nameBackdrop.addEventListener("click", closeNameSheet);
  els.nameInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submitNameSheet(); } });
  if (els.menuRenameBtn) {
    els.menuRenameBtn.addEventListener("click", () => {
      const rep = findCachedReport(state.reportId);
      if (rep) openRenameSheet(rep);
    });
  }
  if (els.homeSearchInput) {
    els.homeSearchInput.addEventListener("input", (e) => {
      homeSearchQuery = e.target.value.trim();
      if (els.homeSearchClear) els.homeSearchClear.hidden = !homeSearchQuery;
      updateHomeHint();
      renderReports(homeReports, homeReportsMax, true);
    });
  }
  if (els.homeSearchClear) {
    els.homeSearchClear.addEventListener("click", () => {
      homeSearchQuery = "";
      els.homeSearchInput.value = "";
      els.homeSearchClear.hidden = true;
      updateHomeHint();
      renderReports(homeReports, homeReportsMax, true);
      els.homeSearchInput.focus();
    });
  }
  els.backHomeBtn.addEventListener("click", showMenu); // work area → section menu

  let activeMoreReport = null;

  function openReportMore(rep) {
    if (!rep || !rep.id) return;
    activeMoreReport = rep;
    if (els.reportMoreTitle) els.reportMoreTitle.textContent = rep.name || "Amallar";
    if (els.reportMoreSpecialLabel) {
      els.reportMoreSpecialLabel.textContent = rep.special_name ? "Maxsus reys nomi (tahrirlash)" : "Maxsus reys qo'shish";
    }
    if (els.reportMoreDocxBtn) {
      els.reportMoreDocxBtn.hidden = !rep.special_name;
    }
    if (els.reportMoreTextBtn) {
      els.reportMoreTextBtn.hidden = !rep.special_name;
    }
    if (els.reportMoreBackdrop) els.reportMoreBackdrop.hidden = false;
    if (els.reportMoreSheet) els.reportMoreSheet.hidden = false;
    syncLock();
    syncBackButton();
    haptic("light");
  }

  function closeReportMore() {
    if (els.reportMoreSheet) els.reportMoreSheet.hidden = true;
    if (els.reportMoreBackdrop) els.reportMoreBackdrop.hidden = true;
    syncLock();
    syncBackButton();
  }

  // --- Maxsus Reys (Badge) ---
  function openSpecialReysSheet() {
    const rep = activeMoreReport;
    closeReportMore();
    if (!rep) return;
    activeMoreReport = rep;
    if (els.specialReysTitle) els.specialReysTitle.textContent = `${rep.name} · Maxsus reys`;
    if (els.specialReysNameInput) {
      els.specialReysNameInput.value = rep.special_name || "";
      if (els.specialReysError) els.specialReysError.hidden = true;
    }
    if (els.specialReysClearBtn) {
      els.specialReysClearBtn.hidden = !rep.special_name;
    }
    if (els.specialReysBackdrop) els.specialReysBackdrop.hidden = false;
    if (els.specialReysSheet) els.specialReysSheet.hidden = false;
    syncLock();
    syncBackButton();
    haptic("light");
    setTimeout(() => {
      if (els.specialReysNameInput) {
        els.specialReysNameInput.focus();
        els.specialReysNameInput.select();
      }
    }, 80);
  }

  function closeSpecialReysSheet() {
    if (els.specialReysSheet) els.specialReysSheet.hidden = true;
    if (els.specialReysBackdrop) els.specialReysBackdrop.hidden = true;
    syncLock();
    syncBackButton();
  }

  async function submitSpecialReys(clear = false) {
    if (!activeMoreReport) return;
    const name = clear ? "" : (els.specialReysNameInput ? els.specialReysNameInput.value : "").trim();
    if (!clear && !name) {
      if (els.specialReysError) {
        els.specialReysError.textContent = "Maxsus reys nomini kiriting";
        els.specialReysError.hidden = false;
      }
      return;
    }
    if (els.specialReysSaveBtn) els.specialReysSaveBtn.disabled = true;
    if (els.specialReysClearBtn) els.specialReysClearBtn.disabled = true;
    const origHtml = els.specialReysSaveBtn ? els.specialReysSaveBtn.innerHTML : "Saqlash";
    if (els.specialReysSaveBtn) els.specialReysSaveBtn.textContent = "Saqlanmoqda…";
    try {
      const res = await fetch(`/api/reports/${activeMoreReport.id}/special-name`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ special_name: name, init_data: inTelegram ? tg.initData : "" }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(formatApiError(json.detail, "Maxsus reys nomini saqlab bo'lmadi"));
      }
      showToast(clear ? "Maxsus reys badgesi olib tashlandi" : "Maxsus reys nomi saqlandi ✓");
      haptic("select");
      closeSpecialReysSheet();
      await loadReports();
    } catch (e) {
      if (els.specialReysError) {
        els.specialReysError.textContent = formatApiError(e.message, "Xatolik");
        els.specialReysError.hidden = false;
      }
      showToast(e.message || "Xatolik", true);
      haptic("rigid");
    } finally {
      if (els.specialReysSaveBtn) {
        els.specialReysSaveBtn.disabled = false;
        els.specialReysSaveBtn.innerHTML = origHtml;
      }
      if (els.specialReysClearBtn) els.specialReysClearBtn.disabled = false;
    }
  }

  // --- Kg to'g'rilash ---
  function openKgFixSheet() {
    const rep = activeMoreReport;
    closeReportMore();
    if (!rep) return;
    activeMoreReport = rep;
    if (els.kgFixTitle) els.kgFixTitle.textContent = `${rep.name} · Kg to'g'rilash`;
    if (els.kgFixTovarSelect) {
      els.kgFixTovarSelect.innerHTML = "";
      allTypes().forEach((t) => {
        const opt = document.createElement("option");
        opt.value = t;
        opt.textContent = t;
        els.kgFixTovarSelect.appendChild(opt);
      });
      if (allTypes().includes("AKB")) els.kgFixTovarSelect.value = "AKB";
    }
    if (els.kgFixWeightInput) els.kgFixWeightInput.value = "";
    if (els.kgFixNoteInput) els.kgFixNoteInput.value = "";
    if (els.kgFixError) els.kgFixError.hidden = true;
    if (els.kgFixBackdrop) els.kgFixBackdrop.hidden = false;
    if (els.kgFixSheet) els.kgFixSheet.hidden = false;
    syncLock();
    syncBackButton();
    haptic("light");
    setTimeout(() => {
      if (els.kgFixWeightInput) els.kgFixWeightInput.focus();
    }, 80);
  }

  function closeKgFixSheet() {
    if (els.kgFixSheet) els.kgFixSheet.hidden = true;
    if (els.kgFixBackdrop) els.kgFixBackdrop.hidden = true;
    syncLock();
    syncBackButton();
  }

  async function submitKgFix() {
    if (!activeMoreReport || !els.kgFixTovarSelect || !els.kgFixWeightInput || !els.kgFixSaveBtn) return;
    const tovarTuri = (els.kgFixTovarSelect.value || "").trim().toLowerCase();
    const rawWeight = (els.kgFixWeightInput.value || "").trim().replace(",", ".");
    const note = (els.kgFixNoteInput ? els.kgFixNoteInput.value : "").trim();

    if (!tovarTuri) {
      if (els.kgFixError) {
        els.kgFixError.textContent = "Tovar turini tanlang";
        els.kgFixError.hidden = false;
      }
      return;
    }

    const weightVal = parseFloat(rawWeight.startsWith("+") ? rawWeight.slice(1).trim() : rawWeight);
    if (!isFinite(weightVal) || weightVal === 0) {
      if (els.kgFixError) {
        els.kgFixError.textContent = "Og'irlikni to'g'ri kiriting (+6 yoki -3)";
        els.kgFixError.hidden = false;
      }
      showToast("Og'irlikni kiriting (+6 yoki -3)", true);
      haptic("rigid");
      return;
    }

    els.kgFixSaveBtn.disabled = true;
    const origHtml = els.kgFixSaveBtn.innerHTML;
    els.kgFixSaveBtn.textContent = "Saqlanmoqda…";

    try {
      const res = await fetch(`/api/reports/${activeMoreReport.id}/adjust-kg`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          init_data: inTelegram ? tg.initData : "",
          tovar_turi: tovarTuri,
          weight: rawWeight,
          note,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(formatApiError(json.detail, "Kg to'g'rilashda xatolik"));
      }

      showToast(`Kg to'g'rilandi (${weightVal > 0 ? "+" : ""}${weightVal} kg) ✓`);
      haptic("select");
      closeKgFixSheet();
      await loadReports();
    } catch (e) {
      if (els.kgFixError) {
        els.kgFixError.textContent = formatApiError(e.message, "Xatolik");
        els.kgFixError.hidden = false;
      }
      showToast(e.message || "Xatolik", true);
      haptic("rigid");
    } finally {
      els.kgFixSaveBtn.disabled = false;
      els.kgFixSaveBtn.innerHTML = origHtml;
    }
  }

  if (els.reportMoreClose) els.reportMoreClose.addEventListener("click", closeReportMore);
  if (els.reportMoreBackdrop) els.reportMoreBackdrop.addEventListener("click", closeReportMore);
  if (els.reportMoreTextBtn) {
    els.reportMoreTextBtn.addEventListener("click", () => {
      if (activeMoreReport) {
        const rep = activeMoreReport;
        closeReportMore();
        openSpecialTextModal(rep);
      }
    });
  }
  if (els.reportMoreDocxBtn) {
    els.reportMoreDocxBtn.addEventListener("click", () => {
      if (activeMoreReport) {
        const rep = activeMoreReport;
        closeReportMore();
        downloadDocx(rep);
      }
    });
  }
  if (els.reportMoreSpecialBtn) els.reportMoreSpecialBtn.addEventListener("click", openSpecialReysSheet);
  if (els.reportMoreKgFixBtn) els.reportMoreKgFixBtn.addEventListener("click", openKgFixSheet);

  // --- Maxsus Hisobot Matnlari (Alohida Nusxalash Modali) ---
  let activeSpecialTextReport = null;
  let cachedSpecialTextLines = [];

  async function copyToClipboard(text) {
    if (!text) return false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      ta.style.top = "-9999px";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch (_) {
      return false;
    }
  }

  async function openSpecialTextModal(rep) {
    if (!rep || !rep.id) return;
    activeSpecialTextReport = rep;
    cachedSpecialTextLines = [];

    if (els.specialTextTitle) {
      els.specialTextTitle.textContent = `${rep.special_name || rep.name || "Reys"} matnlari`;
    }
    if (els.specialTextError) {
      els.specialTextError.hidden = true;
      els.specialTextError.textContent = "";
    }
    if (els.specialTextList) {
      els.specialTextList.innerHTML = `
        <div class="special-text-skeleton"></div>
        <div class="special-text-skeleton"></div>
        <div class="special-text-skeleton"></div>
        <div class="special-text-skeleton"></div>
      `;
    }
    if (els.specialTextBackdrop) els.specialTextBackdrop.hidden = false;
    if (els.specialTextSheet) els.specialTextSheet.hidden = false;
    syncLock();
    syncBackButton();
    haptic("light");

    try {
      const res = await fetch(`/api/reports/${rep.id}/special-text`, { headers: authHeaders() });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.detail || "Matnlarni yuklab bo'lmadi");
      }
      const data = await res.json();
      const lines = data.lines || [];
      cachedSpecialTextLines = lines;
      renderSpecialTextLines(lines);
    } catch (err) {
      if (els.specialTextError) {
        els.specialTextError.textContent = err.message || "Xatolik yuz berdi";
        els.specialTextError.hidden = false;
      }
      if (els.specialTextList) {
        els.specialTextList.innerHTML = `<div class="special-text-empty">${escapeHtml(err.message || "Xatolik")}</div>`;
      }
    }
  }

  function renderSpecialTextLines(lines) {
    if (!els.specialTextList) return;
    els.specialTextList.innerHTML = "";
    if (!lines || !lines.length) {
      els.specialTextList.innerHTML = '<div class="special-text-empty">Hisobotda matnlar mavjud emas</div>';
      return;
    }

    const ICON_COPY = '<svg viewBox="0 0 24 24" class="ic"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>';
    const ICON_CHECK = '<svg viewBox="0 0 24 24" class="ic"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>';

    lines.forEach((line, idx) => {
      const row = document.createElement("div");
      row.className = "special-text-row" + (idx < 4 ? " special-text-row--header" : "");

      const content = document.createElement("div");
      content.className = "special-text-row__content";
      const txt = document.createElement("div");
      txt.className = "special-text-row__text";
      txt.textContent = line;
      content.appendChild(txt);

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "special-text-row__copy";
      copyBtn.setAttribute("aria-label", "Qatorni nusxalash");
      copyBtn.innerHTML = `${ICON_COPY}<span>Nusxa</span>`;

      let copyTimer = null;
      const doCopy = async (e) => {
        if (e) e.stopPropagation();
        const ok = await copyToClipboard(line);
        if (ok) {
          haptic("light");
          copyBtn.classList.add("is-copied");
          copyBtn.innerHTML = `${ICON_CHECK}<span>Nusxalandi</span>`;
          showToast("Nusxalandi ✓");
          clearTimeout(copyTimer);
          copyTimer = setTimeout(() => {
            copyBtn.classList.remove("is-copied");
            copyBtn.innerHTML = `${ICON_COPY}<span>Nusxa</span>`;
          }, 1400);
        } else {
          showToast("Nusxalab bo'lmadi", true);
        }
      };

      copyBtn.addEventListener("click", doCopy);
      row.addEventListener("click", doCopy);

      row.appendChild(content);
      row.appendChild(copyBtn);
      els.specialTextList.appendChild(row);
    });
  }

  function closeSpecialTextModal() {
    if (els.specialTextSheet) els.specialTextSheet.hidden = true;
    if (els.specialTextBackdrop) els.specialTextBackdrop.hidden = true;
    syncLock();
    syncBackButton();
  }

  if (els.specialTextClose) els.specialTextClose.addEventListener("click", closeSpecialTextModal);
  if (els.specialTextBackdrop) els.specialTextBackdrop.addEventListener("click", closeSpecialTextModal);
  if (els.specialTextCopyAllBtn) {
    els.specialTextCopyAllBtn.addEventListener("click", async () => {
      if (!cachedSpecialTextLines || !cachedSpecialTextLines.length) return;
      const fullText = cachedSpecialTextLines.join("\n");
      const ok = await copyToClipboard(fullText);
      if (ok) {
        haptic("medium");
        showToast("Barcha matnlar nusxalandi ✓");
        const orig = els.specialTextCopyAllBtn.innerHTML;
        els.specialTextCopyAllBtn.classList.add("is-copied");
        els.specialTextCopyAllBtn.innerHTML = '<svg viewBox="0 0 24 24" class="ic"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg><span>Nusxalandi ✓</span>';
        setTimeout(() => {
          els.specialTextCopyAllBtn.classList.remove("is-copied");
          els.specialTextCopyAllBtn.innerHTML = orig;
        }, 1400);
      } else {
        showToast("Nusxalab bo'lmadi", true);
      }
    });
  }
  if (els.specialTextDownloadDocxBtn) {
    els.specialTextDownloadDocxBtn.addEventListener("click", () => {
      if (activeSpecialTextReport) {
        downloadDocx(activeSpecialTextReport, els.specialTextDownloadDocxBtn);
      }
    });
  }

  if (els.specialReysClose) els.specialReysClose.addEventListener("click", closeSpecialReysSheet);
  if (els.specialReysBackdrop) els.specialReysBackdrop.addEventListener("click", closeSpecialReysSheet);
  if (els.specialReysSaveBtn) els.specialReysSaveBtn.addEventListener("click", () => submitSpecialReys(false));
  if (els.specialReysClearBtn) els.specialReysClearBtn.addEventListener("click", () => submitSpecialReys(true));
  if (els.specialReysNameInput) {
    els.specialReysNameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); submitSpecialReys(false); }
    });
  }

  if (els.kgFixClose) els.kgFixClose.addEventListener("click", closeKgFixSheet);
  if (els.kgFixBackdrop) els.kgFixBackdrop.addEventListener("click", closeKgFixSheet);
  if (els.kgFixSaveBtn) els.kgFixSaveBtn.addEventListener("click", submitKgFix);
  if (els.kgFixWeightInput) {
    els.kgFixWeightInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); submitKgFix(); }
    });
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function openReportsFilter() {
    if (!els.reportsFilterSheet) return;
    if (els.filterExportError) els.filterExportError.hidden = true;

    // 1. Populate product types (including BIZDA for Obshiy ves "Bizda qoladigan")
    const types = allTypes();
    if (!types.some((t) => t.toUpperCase() === "BIZDA")) {
      types.push("BIZDA");
      types.sort((a, b) => a.localeCompare(b));
    }
    if (els.filterTovarSelect) {
      els.filterTovarSelect.innerHTML = "";
      types.forEach((t) => {
        const opt = document.createElement("option");
        opt.value = t;
        opt.textContent = t;
        els.filterTovarSelect.appendChild(opt);
      });
      if (types.includes("akb")) els.filterTovarSelect.value = "akb";
    }

    // 2. Populate reports checkbox list
    if (els.filterReportsSearch) {
      els.filterReportsSearch.value = "";
    }
    if (els.filterReportsList) {
      els.filterReportsList.innerHTML = "";
      if (!homeReports.length) {
        els.filterReportsList.innerHTML = '<div class="filter-reports-empty">Hisobotlar mavjud emas</div>';
      } else {
        homeReports.forEach((rep) => {
          const label = document.createElement("label");
          label.className = "filter-report-checkbox";
          label.dataset.name = (rep.name || "").toLowerCase();
          label.dataset.special = (rep.special_name || "").toLowerCase();
          const timeText = rep.created_at ? fmtTs(rep.created_at) : "";
          label.dataset.time = timeText.toLowerCase();
          const specialBadges = rep.special_name
            ? String(rep.special_name)
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
                .map((p) => `<span class="filter-report-checkbox__special">${escapeHtml(p)}</span>`)
                .join("")
            : "";
          const timeBadge = timeText
            ? `<span class="filter-report-checkbox__time">${escapeHtml(timeText)}</span>`
            : "";
          label.innerHTML = `
            <input type="checkbox" value="${rep.id}" checked />
            <div class="filter-report-checkbox__info">
              <span class="filter-report-checkbox__name">${escapeHtml(rep.name || "Reys")}</span>
              ${specialBadges}
              ${timeBadge}
            </div>
            <span class="filter-report-checkbox__badge">${rep.entries || 0} ta</span>
          `;
          els.filterReportsList.appendChild(label);
        });
      }
    }

    // 3. Populate channel input from memory
    if (els.filterChannelInput) {
      let savedChannel = "";
      try {
        savedChannel = localStorage.getItem("last_filter_channel") || "";
      } catch (_) {}
      els.filterChannelInput.value = savedChannel || state.lastFilterChannel || "";
    }

    // 4. Open sheet
    if (els.reportsFilterBackdrop) els.reportsFilterBackdrop.hidden = false;
    els.reportsFilterSheet.hidden = false;
    syncLock();
    syncBackButton();
    haptic("light");
  }

  function closeReportsFilter() {
    if (!els.reportsFilterSheet || els.reportsFilterSheet.hidden) return;
    els.reportsFilterSheet.hidden = true;
    if (els.reportsFilterBackdrop) els.reportsFilterBackdrop.hidden = true;
    syncLock();
    syncBackButton();
  }

  async function downloadFilteredExcel() {
    if (!els.filterReportsList || !els.filterTovarSelect || !els.filterDownloadBtn) return;
    const checkedInputs = els.filterReportsList.querySelectorAll("input[type='checkbox']:checked");
    const reportIds = Array.from(checkedInputs).map((inp) => Number(inp.value)).filter(Boolean);
    if (!reportIds.length) {
      if (els.filterExportError) {
        els.filterExportError.textContent = "Kamida bitta reys tanlanishi kerak";
        els.filterExportError.hidden = false;
      }
      showToast("Kamida bitta reys tanlang", true);
      haptic("rigid");
      return;
    }

    const tovarTuri = (els.filterTovarSelect.value || "").trim();
    if (!tovarTuri) {
      if (els.filterExportError) {
        els.filterExportError.textContent = "Tovar turi tanlanmagan";
        els.filterExportError.hidden = false;
      }
      showToast("Tovar turini tanlang", true);
      haptic("rigid");
      return;
    }

    if (els.filterExportError) els.filterExportError.hidden = true;
    els.filterDownloadBtn.disabled = true;
    const origBtnHtml = els.filterDownloadBtn.innerHTML;
    els.filterDownloadBtn.textContent = "Yuklanmoqda…";

    try {
      const res = await fetch("/api/export/filtered", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...authHeaders(),
        },
        body: JSON.stringify({
          init_data: inTelegram ? tg.initData : "",
          report_ids: reportIds,
          tovar_turi: tovarTuri,
        }),
      });

      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(formatApiError(json.detail, "Excel yuklab olishda xatolik"));
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const cd = res.headers.get("content-disposition");
      const fallbackName = `${tovarTuri.toUpperCase()} hisoboti.xlsx`;
      const downloadName = filenameFromDisposition(cd, fallbackName);

      const a = document.createElement("a");
      a.href = url;
      a.download = downloadName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      showToast("Excel yuklab olindi ✓");
      haptic("select");
      closeReportsFilter();
    } catch (e) {
      if (els.filterExportError) {
        els.filterExportError.textContent = formatApiError(e.message, "Xatolik");
        els.filterExportError.hidden = false;
      }
      showToast(e.message || "Excel yuklab bo'lmadi", true);
      haptic("rigid");
    } finally {
      els.filterDownloadBtn.disabled = false;
      els.filterDownloadBtn.innerHTML = origBtnHtml;
    }
  }

  async function sendFilteredTelegram() {
    if (!els.filterReportsList || !els.filterTovarSelect || !els.filterChannelInput || !els.filterSendBtn) return;
    const checkedInputs = els.filterReportsList.querySelectorAll("input[type='checkbox']:checked");
    const reportIds = Array.from(checkedInputs).map((inp) => Number(inp.value)).filter(Boolean);
    if (!reportIds.length) {
      if (els.filterExportError) {
        els.filterExportError.textContent = "Kamida bitta reys tanlanishi kerak";
        els.filterExportError.hidden = false;
      }
      showToast("Kamida bitta reys tanlang", true);
      haptic("rigid");
      return;
    }

    const tovarTuri = (els.filterTovarSelect.value || "").trim();
    if (!tovarTuri) {
      if (els.filterExportError) {
        els.filterExportError.textContent = "Tovar turi tanlanmagan";
        els.filterExportError.hidden = false;
      }
      showToast("Tovar turini tanlang", true);
      haptic("rigid");
      return;
    }

    const channel = (els.filterChannelInput.value || "").trim();
    if (!channel) {
      if (els.filterExportError) {
        els.filterExportError.textContent = "Telegram kanal ID yoki @username kiriting";
        els.filterExportError.hidden = false;
      }
      showToast("Kanalni kiriting", true);
      els.filterChannelInput.focus();
      haptic("rigid");
      return;
    }

    // Save channel in localStorage & state immediately
    try {
      localStorage.setItem("last_filter_channel", channel);
    } catch (_) {}
    state.lastFilterChannel = channel;

    if (els.filterExportError) els.filterExportError.hidden = true;
    els.filterSendBtn.disabled = true;
    const origBtnHtml = els.filterSendBtn.innerHTML;
    els.filterSendBtn.textContent = "Yuborilmoqda…";

    try {
      const res = await fetch("/api/send-filtered", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...authHeaders(),
        },
        body: JSON.stringify({
          init_data: inTelegram ? tg.initData : "",
          report_ids: reportIds,
          tovar_turi: tovarTuri,
          channel_id: channel,
        }),
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(formatApiError(json.detail, "Telegramga yuborishda xatolik"));
      }

      showToast(`Telegramga ${json.count || 0} ta yozuv yuborilmoqda ✓`);
      haptic("select");
      closeReportsFilter();
    } catch (e) {
      if (els.filterExportError) {
        els.filterExportError.textContent = formatApiError(e.message, "Xatolik");
        els.filterExportError.hidden = false;
      }
      showToast(e.message || "Telegramga yuborib bo'lmadi", true);
      haptic("rigid");
    } finally {
      els.filterSendBtn.disabled = false;
      els.filterSendBtn.innerHTML = origBtnHtml;
    }
  }

  if (els.homeFilterBtn) els.homeFilterBtn.addEventListener("click", openReportsFilter);
  if (els.reportsFilterClose) els.reportsFilterClose.addEventListener("click", closeReportsFilter);
  if (els.reportsFilterBackdrop) els.reportsFilterBackdrop.addEventListener("click", closeReportsFilter);
  if (els.filterSelectAllReports) {
    els.filterSelectAllReports.addEventListener("click", () => {
      els.filterReportsList.querySelectorAll("input[type='checkbox']").forEach((cb) => { cb.checked = true; });
    });
  }
  if (els.filterSpecialOnlyReports) {
    els.filterSpecialOnlyReports.addEventListener("click", () => {
      if (!els.filterReportsList) return;
      els.filterReportsList.querySelectorAll(".filter-report-checkbox").forEach((item) => {
        const hasSpec = !!(item.dataset.special || "").trim();
        const cb = item.querySelector("input[type='checkbox']");
        if (cb) cb.checked = hasSpec;
      });
    });
  }
  if (els.filterClearReports) {
    els.filterClearReports.addEventListener("click", () => {
      els.filterReportsList.querySelectorAll("input[type='checkbox']").forEach((cb) => { cb.checked = false; });
    });
  }
  if (els.filterReportsSearch) {
    els.filterReportsSearch.addEventListener("input", (e) => {
      if (!els.filterReportsList) return;
      const q = (e.target.value || "").trim().toLowerCase();
      els.filterReportsList.querySelectorAll(".filter-report-checkbox").forEach((item) => {
        const name = item.dataset.name || "";
        const spec = item.dataset.special || "";
        const time = item.dataset.time || "";
        const match = !q || name.includes(q) || spec.includes(q) || time.includes(q);
        item.style.display = match ? "" : "none";
      });
    });
  }
  if (els.filterDownloadBtn) els.filterDownloadBtn.addEventListener("click", downloadFilteredExcel);
  if (els.filterSendBtn) els.filterSendBtn.addEventListener("click", sendFilteredTelegram);

  function filenameFromDisposition(header, fallback) {
    const m = /filename\*=UTF-8''([^;]+)/i.exec(header || "");
    if (m) {
      try { return decodeURIComponent(m[1]); } catch (_) {}
    }
    return fallback || `${state.reportName || "Hisobot"} KARGOLARGA TARQATISH.xlsx`;
  }

  async function downloadKargoExcel() {
    if (!state.reportId) return;
    els.menuDistXls.disabled = true;
    try {
      const res = await fetch(`/api/export/kargo?report_id=${state.reportId}`, { headers: authHeaders() });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.detail || "Excel yuklab bo'lmadi");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filenameFromDisposition(
        res.headers.get("content-disposition"),
        `${state.reportName || "Hisobot"} KARGOLARGA TARQATISH.xlsx`
      );
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("Excel tayyor");
    } catch (e) {
      showToast(e.message || "Excel yuklab bo'lmadi", true);
    } finally {
      els.menuDistXls.disabled = false;
    }
  }

  async function downloadObshiyExcel() {
    if (!state.reportId) return;
    els.menuTotalXls.disabled = true;
    try {
      const res = await fetch(`/api/export/obshiy?report_id=${state.reportId}`, { headers: authHeaders() });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.detail || "Excel yuklab bo'lmadi");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filenameFromDisposition(
        res.headers.get("content-disposition"),
        `${state.reportName || "Hisobot"} OBSHIY VES.xlsx`
      );
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("Excel tayyor");
    } catch (e) {
      showToast(e.message || "Excel yuklab bo'lmadi", true);
    } finally {
      els.menuTotalXls.disabled = false;
    }
  }

  // ---- Report section menu ----
  els.menuBackBtn.addEventListener("click", showHome);
  els.menuDistBtn.addEventListener("click", () => openWork("report"));
  els.menuDistXls.addEventListener("click", downloadKargoExcel);
  els.menuTotalBtn.addEventListener("click", showObshiy);
  els.menuTotalXls.addEventListener("click", downloadObshiyExcel);

  // ---- Obshiy ves submenu ----
  els.obshiyBackBtn.addEventListener("click", showMenu);
  els.obshiyTopBtn.addEventListener("click", () => openForm("top"));
  els.obshiyTopChiqganBtn.addEventListener("click", () => openForm("topchiqgan"));
  els.obshiyBizdaBtn.addEventListener("click", () => openForm("bizda"));
  els.obshiyChiqganBtn.addEventListener("click", () => openForm("chiqgan"));

  // ---- Shared Obshiy-ves form ----
  els.topBackBtn.addEventListener("click", formBack);
  els.topViewBtn.addEventListener("click", () => openEntries(state.formSection));
  els.reysViewBtn.addEventListener("click", () => openEntries("reys", editingReys && editingReys.id));
  els.adjViewBtn.addEventListener("click", () => openEntries("adjust", editingAdj && editingAdj.id));
  els.topBtnGallery.addEventListener("click", () => { activePk = "topPhotos"; els.inGallery.click(); });
  els.topBtnCamera.addEventListener("click", () => { activePk = "topPhotos"; openCamera(); });
  // Keep the focused input above the on-screen keyboard (it was covering the
  // weight field). Runs after the keyboard's open animation.
  [els.topCode, els.topWeight].forEach((inp) => {
    inp.addEventListener("focus", () => {
      setTimeout(() => { try { inp.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (_) {} }, 250);
    });
  });
  // ---- Saved-entries viewer ----
  els.entriesBackBtn.addEventListener("click", closeEntries);
  els.entriesPrev.addEventListener("click", () => {
    entriesPage -= 1;
    renderEntries();
    const s = entriesScroller();
    if (s) s.scrollTop = 0;
  });
  els.entriesNext.addEventListener("click", () => {
    entriesPage += 1;
    renderEntries();
    const s = entriesScroller();
    if (s) s.scrollTop = 0;
  });
  els.entriesSendUnsentBtn.addEventListener("click", () => sendEntriesBulk("unsent"));
  els.entriesResendSentBtn.addEventListener("click", () => sendEntriesBulk("sent"));
  els.entriesSendSelectedBtn.addEventListener("click", sendEntriesSelected);

  // ---- Entries filter & search toolbar listeners ----
  if (els.entriesSearchInput) {
    els.entriesSearchInput.addEventListener("input", (e) => {
      entriesFilterState.search = e.target.value;
      if (els.entriesSearchClear) els.entriesSearchClear.hidden = !e.target.value.trim();
      entriesPage = 0;
      renderEntries();
    });
  }
  els.entriesExactBtn.addEventListener("click", () => {
    setEntriesExact(!entriesFilterState.exact);
    haptic("select");
    entriesPage = 0;
    renderEntries();
  });
  if (els.entriesSearchClear) {
    els.entriesSearchClear.addEventListener("click", () => {
      entriesFilterState.search = "";
      els.entriesSearchInput.value = "";
      els.entriesSearchClear.hidden = true;
      entriesPage = 0;
      renderEntries();
      els.entriesSearchInput.focus();
    });
  }
  if (els.entriesFilterToggle) {
    els.entriesFilterToggle.addEventListener("click", () => {
      const willOpen = els.entriesFilterPanel.hidden;
      els.entriesFilterPanel.hidden = !willOpen;
      els.entriesFilterToggle.classList.toggle("is-active", willOpen);
    });
  }
  if (els.entriesFilterApply) {
    els.entriesFilterApply.addEventListener("click", () => {
      els.entriesFilterPanel.hidden = true;
      els.entriesFilterToggle.classList.remove("is-active");
    });
  }
  if (els.entriesDateChips) {
    els.entriesDateChips.addEventListener("click", (e) => {
      const btn = e.target.closest(".filter-chip");
      if (!btn) return;
      const dateType = btn.dataset.date;
      entriesFilterState.datePreset = dateType;
      els.entriesDateChips.querySelectorAll(".filter-chip").forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");

      if (dateType === "custom") {
        if (els.entriesCustomDateRow) els.entriesCustomDateRow.hidden = false;
      } else {
        if (els.entriesCustomDateRow) els.entriesCustomDateRow.hidden = true;
        entriesPage = 0;
        renderEntries();
      }
    });
  }
  if (els.entriesDateFrom) {
    els.entriesDateFrom.addEventListener("change", (e) => {
      entriesFilterState.dateFrom = e.target.value;
      entriesPage = 0;
      renderEntries();
    });
  }
  if (els.entriesDateTo) {
    els.entriesDateTo.addEventListener("change", (e) => {
      entriesFilterState.dateTo = e.target.value;
      entriesPage = 0;
      renderEntries();
    });
  }
  if (els.entriesSortSelect) {
    els.entriesSortSelect.addEventListener("change", (e) => {
      entriesFilterState.sort = e.target.value;
      entriesPage = 0;
      renderEntries();
    });
  }
  if (els.entriesStatusSelect) {
    els.entriesStatusSelect.addEventListener("change", (e) => {
      entriesFilterState.status = e.target.value;
      entriesPage = 0;
      renderEntries();
    });
  }
  if (els.entriesTypeSelect) {
    els.entriesTypeSelect.addEventListener("change", (e) => {
      entriesFilterState.type = e.target.value;
      entriesPage = 0;
      renderEntries();
    });
  }
  if (els.entriesFilterReset) els.entriesFilterReset.addEventListener("click", () => resetEntriesFilters(false));
  if (els.entriesQuickReset) els.entriesQuickReset.addEventListener("click", () => resetEntriesFilters(false));
  els.entryActBackdrop.addEventListener("click", closeEntryActions);
  els.entryEditBtn.addEventListener("click", () => { const e = actionEntry; closeEntryActions(); if (e) startEditEntry(e); });
  els.entryDeleteBtn.addEventListener("click", async () => {
    const e = actionEntry;
    closeEntryActions();
    if (e && (await confirmDialog("Ushbu yozuv o'chirilsinmi?"))) deleteEntry(e);
  });
  els.topCode.addEventListener("input", (e) => {
    if (!state.topCodeFree) e.target.value = e.target.value.replace(/\D/g, "");
  });
  els.topCodePencil.addEventListener("click", () => {
    state.topCodeFree = !state.topCodeFree;
    els.topCodePencil.classList.toggle("is-on", state.topCodeFree);
    els.topCode.inputMode = state.topCodeFree ? "text" : "numeric";
    els.topCode.setAttribute("aria-label", state.topCodeFree ? "Karobka kodi (erkin)" : "Karobka kodi (raqam)");
    if (!state.topCodeFree) els.topCode.value = els.topCode.value.replace(/\D/g, "");
    els.topCode.focus();
    haptic("select");
  });
  els.topWeight.addEventListener("input", (e) => {
    const v = cleanDecimal(e.target.value);
    if (v !== e.target.value) e.target.value = v;
    state.topWeightRaw = v;
  });
  function syncFastModeBanners() {
    if (els.topFastBanner) els.topFastBanner.hidden = !state.topFast;
    if (els.reysFastBanner) els.reysFastBanner.hidden = !state.reysFast;
  }

  els.topFast.addEventListener("change", () => {
    state.topFast = els.topFast.checked;
    try { localStorage.setItem("reys-top-fast", state.topFast ? "1" : "0"); } catch (_) {}
    syncFastModeBanners();
    haptic("light");
  });
  if (els.topFastBanner) {
    els.topFastBanner.addEventListener("click", () => {
      state.topFast = !state.topFast;
      els.topFast.checked = state.topFast;
      try { localStorage.setItem("reys-top-fast", state.topFast ? "1" : "0"); } catch (_) {}
      syncFastModeBanners();
      showToast(state.topFast ? "⚡ Tezkor rejim yoqildi" : "Tezkor rejim o'chirildi");
      haptic("medium");
    });
  }
  els.topSave.addEventListener("click", onFormSave);

  // ---- Settings (remember toggle) ----
  function openSettings() {
    els.rememberToggle.checked = remember;
    if (els.reysFastToggle) els.reysFastToggle.checked = state.reysFast;
    els.setBackdrop.hidden = false;
    els.setSheet.hidden = false;
    syncBackButton();
  }
  function closeSettings() { els.setSheet.hidden = true; els.setBackdrop.hidden = true; syncBackButton(); }
  els.settingsBtn.addEventListener("click", openSettings);
  els.setClose.addEventListener("click", closeSettings);
  els.setBackdrop.addEventListener("click", closeSettings);
  els.rememberToggle.addEventListener("change", () => {
    remember = els.rememberToggle.checked;
    try { localStorage.setItem("reys-remember", remember ? "1" : "0"); } catch (_) {}
  });
  if (els.reysFastToggle) {
    els.reysFastToggle.addEventListener("change", () => {
      state.reysFast = els.reysFastToggle.checked;
      try { localStorage.setItem("reys-fast", state.reysFast ? "1" : "0"); } catch (_) {}
      syncFastModeBanners();
      haptic("light");
    });
  }
  if (els.reysFastBanner) {
    els.reysFastBanner.addEventListener("click", () => {
      state.reysFast = !state.reysFast;
      if (els.reysFastToggle) els.reysFastToggle.checked = state.reysFast;
      try { localStorage.setItem("reys-fast", state.reysFast ? "1" : "0"); } catch (_) {}
      syncFastModeBanners();
      showToast(state.reysFast ? "⚡ Tezkor rejim yoqildi" : "Tezkor rejim o'chirildi");
      haptic("medium");
    });
  }

  // =========================================================================
  // CUSTOM APP BACKGROUND STORE (INDEXEDDB + VIDEO LOOP + GLASSMORPHISM)
  // =========================================================================
  const BG_IDB_NAME = "reys-bg-store", BG_IDB_STORE = "background";
  let _bgIdb = null;
  let _currentBgBlobUrl = null;
  let _previewBlobUrl = null;

  function bgIdbOpen() {
    return new Promise((resolve) => {
      if (_bgIdb) return resolve(_bgIdb);
      if (!("indexedDB" in window)) return resolve(null);
      let req;
      try {
        req = indexedDB.open(BG_IDB_NAME, 1);
      } catch (_) {
        return resolve(null);
      }
      req.onupgradeneeded = () => {
        try { req.result.createObjectStore(BG_IDB_STORE, { keyPath: "id" }); } catch (_) {}
      };
      req.onsuccess = () => { _bgIdb = req.result; resolve(_bgIdb); };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
  }

  function getBgRecord() {
    return bgIdbOpen().then((db) => new Promise((resolve) => {
      if (!db) return resolve(null);
      try {
        const tx = db.transaction(BG_IDB_STORE, "readonly");
        const store = tx.objectStore(BG_IDB_STORE);
        const req = store.get("active_bg");
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    }));
  }

  function saveBgRecord(record) {
    return bgIdbOpen().then((db) => new Promise((resolve, reject) => {
      if (!db) return reject(new Error("IndexedDB mavjud emas"));
      try {
        const tx = db.transaction(BG_IDB_STORE, "readwrite");
        const store = tx.objectStore(BG_IDB_STORE);
        record.id = "active_bg";
        store.put(record);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error || new Error("Saqlashda xatolik"));
      } catch (e) {
        reject(e);
      }
    }));
  }

  function deleteBgRecord() {
    return bgIdbOpen().then((db) => new Promise((resolve) => {
      if (!db) return resolve(false);
      try {
        const tx = db.transaction(BG_IDB_STORE, "readwrite");
        const store = tx.objectStore(BG_IDB_STORE);
        store.delete("active_bg");
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    }));
  }

  function applyBgStyles(dim, blur) {
    const dimVal = Math.max(0.1, Math.min(0.85, (dim != null ? dim : 45) / 100));
    const blurVal = Math.max(0, Math.min(20, blur != null ? blur : 0));
    document.documentElement.style.setProperty("--bg-dim", dimVal.toFixed(2));
    document.documentElement.style.setProperty("--bg-blur", `${blurVal}px`);
    if (els.bgDimVal) els.bgDimVal.textContent = `${Math.round(dimVal * 100)}%`;
    if (els.bgBlurVal) els.bgBlurVal.textContent = `${blurVal}px`;
    if (els.bgDimRange) els.bgDimRange.value = Math.round(dimVal * 100);
    if (els.bgBlurRange) els.bgBlurRange.value = blurVal;
  }

  function applyCustomBg(record) {
    if (!record || !record.blob) {
      if (_currentBgBlobUrl) {
        try { URL.revokeObjectURL(_currentBgBlobUrl); } catch (_) {}
        _currentBgBlobUrl = null;
      }
      if (els.appBgVideo) {
        els.appBgVideo.pause();
        els.appBgVideo.src = "";
        els.appBgVideo.hidden = true;
      }
      if (els.appBgImage) {
        els.appBgImage.style.backgroundImage = "";
        els.appBgImage.hidden = true;
      }
      document.body.classList.remove("has-custom-bg");
      updateBgPreview(null);
      return;
    }

    if (_currentBgBlobUrl) {
      try { URL.revokeObjectURL(_currentBgBlobUrl); } catch (_) {}
      _currentBgBlobUrl = null;
    }
    _currentBgBlobUrl = URL.createObjectURL(record.blob);

    if (record.type === "video") {
      if (els.appBgImage) {
        els.appBgImage.hidden = true;
        els.appBgImage.style.backgroundImage = "";
      }
      if (els.appBgVideo) {
        els.appBgVideo.src = _currentBgBlobUrl;
        els.appBgVideo.hidden = false;
        els.appBgVideo.muted = true;
        els.appBgVideo.defaultMuted = true;
        els.appBgVideo.loop = true;
        els.appBgVideo.playsInline = true;
        els.appBgVideo.setAttribute("playsinline", "");
        els.appBgVideo.setAttribute("webkit-playsinline", "");
        const playPromise = els.appBgVideo.play();
        if (playPromise !== undefined) {
          playPromise.catch(() => {
            const playOnTap = () => {
              if (els.appBgVideo) els.appBgVideo.play().catch(() => {});
              window.removeEventListener("click", playOnTap, true);
              window.removeEventListener("touchstart", playOnTap, true);
            };
            window.addEventListener("click", playOnTap, { capture: true, once: true });
            window.addEventListener("touchstart", playOnTap, { capture: true, once: true });
          });
        }
        els.appBgVideo.onended = () => {
          try {
            els.appBgVideo.currentTime = 0;
            els.appBgVideo.play().catch(() => {});
          } catch (_) {}
        };
      }
    } else {
      if (els.appBgVideo) {
        els.appBgVideo.pause();
        els.appBgVideo.src = "";
        els.appBgVideo.hidden = true;
      }
      if (els.appBgImage) {
        els.appBgImage.style.backgroundImage = `url("${_currentBgBlobUrl}")`;
        els.appBgImage.hidden = false;
      }
    }
    document.body.classList.add("has-custom-bg");
    updateBgPreview(record);
  }

  function updateBgPreview(record) {
    if (!els.bgPreviewCard) return;
    if (_previewBlobUrl) {
      try { URL.revokeObjectURL(_previewBlobUrl); } catch (_) {}
      _previewBlobUrl = null;
    }
    if (!record || !record.blob) {
      if (els.bgPreviewVideo) {
        els.bgPreviewVideo.pause();
        els.bgPreviewVideo.src = "";
        els.bgPreviewVideo.hidden = true;
      }
      if (els.bgPreviewImage) {
        els.bgPreviewImage.style.backgroundImage = "";
        els.bgPreviewImage.hidden = true;
      }
      if (els.bgPreviewBadge) els.bgPreviewBadge.textContent = "Standart mavzu";
      return;
    }
    _previewBlobUrl = URL.createObjectURL(record.blob);
    if (record.type === "video") {
      if (els.bgPreviewImage) {
        els.bgPreviewImage.hidden = true;
        els.bgPreviewImage.style.backgroundImage = "";
      }
      if (els.bgPreviewVideo) {
        els.bgPreviewVideo.src = _previewBlobUrl;
        els.bgPreviewVideo.hidden = false;
        els.bgPreviewVideo.muted = true;
        els.bgPreviewVideo.loop = true;
        els.bgPreviewVideo.playsInline = true;
        els.bgPreviewVideo.setAttribute("playsinline", "");
        els.bgPreviewVideo.setAttribute("webkit-playsinline", "");
        els.bgPreviewVideo.play().catch(() => {});
      }
      const durStr = record.duration ? `⏱ ${Math.round(record.duration)} s` : "60 s";
      if (els.bgPreviewBadge) els.bgPreviewBadge.textContent = `🎬 Video fon (${durStr}, loop)`;
    } else {
      if (els.bgPreviewVideo) {
        els.bgPreviewVideo.pause();
        els.bgPreviewVideo.src = "";
        els.bgPreviewVideo.hidden = true;
      }
      if (els.bgPreviewImage) {
        els.bgPreviewImage.style.backgroundImage = `url("${_previewBlobUrl}")`;
        els.bgPreviewImage.hidden = false;
      }
      if (els.bgPreviewBadge) els.bgPreviewBadge.textContent = "🖼️ Rasm fon";
    }
  }

  function openBgSettings() {
    if (els.bgSettingsBackdrop) els.bgSettingsBackdrop.hidden = false;
    if (els.bgSettingsSheet) els.bgSettingsSheet.hidden = false;
    getBgRecord().then((record) => {
      updateBgPreview(record);
    });
    syncBackButton();
    syncLock();
    haptic("light");
  }

  function closeBgSettings() {
    if (els.bgSettingsSheet) els.bgSettingsSheet.hidden = true;
    if (els.bgSettingsBackdrop) els.bgSettingsBackdrop.hidden = true;
    if (_previewBlobUrl) {
      try { URL.revokeObjectURL(_previewBlobUrl); } catch (_) {}
      _previewBlobUrl = null;
    }
    syncBackButton();
    syncLock();
  }

  function initCustomBackground() {
    let savedDim = null, savedBlur = null;
    try {
      savedDim = parseInt(localStorage.getItem("app-bg-dim"), 10);
      savedBlur = parseInt(localStorage.getItem("app-bg-blur"), 10);
    } catch (_) {}
    applyBgStyles(isNaN(savedDim) ? 45 : savedDim, isNaN(savedBlur) ? 0 : savedBlur);

    getBgRecord().then((record) => {
      if (record) applyCustomBg(record);
    }).catch(() => {});

    if (els.homeSettingsBtn) els.homeSettingsBtn.addEventListener("click", openBgSettings);
    if (els.bgSettingsClose) els.bgSettingsClose.addEventListener("click", closeBgSettings);
    if (els.bgSettingsBackdrop) els.bgSettingsBackdrop.addEventListener("click", closeBgSettings);

    // Video selection
    if (els.bgPickVideoBtn && els.bgVideoInput) {
      els.bgPickVideoBtn.addEventListener("click", () => els.bgVideoInput.click());
      els.bgVideoInput.addEventListener("change", (e) => {
        const file = e.target.files && e.target.files[0];
        e.target.value = "";
        if (!file) return;

        if (file.size > 60 * 1024 * 1024) {
          showToast("⚠️ Video hajmi 60 MB dan oshmasligi kerak!");
          return;
        }

        const tempVideo = document.createElement("video");
        tempVideo.preload = "metadata";
        tempVideo.muted = true;
        tempVideo.playsInline = true;
        const blobUrl = URL.createObjectURL(file);
        tempVideo.src = blobUrl;

        tempVideo.onloadedmetadata = async () => {
          const duration = tempVideo.duration;
          URL.revokeObjectURL(blobUrl);

          if (duration > 61) {
            showToast(`⚠️ Video davomiyligi 1 daqiqadan (60 s) oshmasligi kerak! (Joriy: ${Math.round(duration)} s)`);
            return;
          }

          try {
            const rec = {
              id: "active_bg",
              type: "video",
              blob: file,
              mime: file.type || "video/mp4",
              duration: duration,
              updatedAt: Date.now()
            };
            await saveBgRecord(rec);
            applyCustomBg(rec);
            showToast("🎬 Video fon muvaffaqiyatli o'rnatildi!");
            haptic("medium");
          } catch (err) {
            showToast("Xatolik: " + (err && err.message ? err.message : "Videoni saqlab bo'lmadi"));
          }
        };

        tempVideo.onerror = () => {
          URL.revokeObjectURL(blobUrl);
          showToast("⚠️ Videoni ochib bo'lmadi. Boshqa formatdagi video tanlang.");
        };
      });
    }

    // Image selection
    if (els.bgPickImageBtn && els.bgImageInput) {
      els.bgPickImageBtn.addEventListener("click", () => els.bgImageInput.click());
      els.bgImageInput.addEventListener("change", async (e) => {
        const file = e.target.files && e.target.files[0];
        e.target.value = "";
        if (!file) return;

        if (file.size > 25 * 1024 * 1024) {
          showToast("⚠️ Rasm hajmi 25 MB dan oshmasligi kerak!");
          return;
        }

        try {
          const rec = {
            id: "active_bg",
            type: "image",
            blob: file,
            mime: file.type || "image/jpeg",
            updatedAt: Date.now()
          };
          await saveBgRecord(rec);
          applyCustomBg(rec);
          showToast("🖼️ Rasm fon muvaffaqiyatli o'rnatildi!");
          haptic("medium");
        } catch (err) {
          showToast("Xatolik: " + (err && err.message ? err.message : "Rasmni saqlab bo'lmadi"));
        }
      });
    }

    // Reset to default
    if (els.bgResetBtn) {
      els.bgResetBtn.addEventListener("click", async () => {
        await deleteBgRecord();
        applyCustomBg(null);
        showToast("Fon standart holatga qaytarildi");
        haptic("light");
      });
    }

    // Dimming slider
    if (els.bgDimRange) {
      els.bgDimRange.addEventListener("input", (e) => {
        const val = parseInt(e.target.value, 10) || 45;
        applyBgStyles(val, parseInt(els.bgBlurRange ? els.bgBlurRange.value : 0, 10));
        try { localStorage.setItem("app-bg-dim", String(val)); } catch (_) {}
      });
    }

    // Blur slider
    if (els.bgBlurRange) {
      els.bgBlurRange.addEventListener("input", (e) => {
        const val = parseInt(e.target.value, 10) || 0;
        applyBgStyles(parseInt(els.bgDimRange ? els.bgDimRange.value : 45, 10), val);
        try { localStorage.setItem("app-bg-blur", String(val)); } catch (_) {}
      });
    }
  }

  function zeroLocalTopCoefficients() {
    (state.entries.top || []).forEach((e) => {
      if (!e || e.pending || !e.synced) return;
      e.coefficient = 0;
      e.coefMode = "none";
      if (e.weight != null) e.net = Number(e.weight) || 0;
      e.editedAt = Date.now();
    });
    refreshViewer(viewerSection);
  }

  async function zeroTopCoefficients() {
    if (!state.reportId) { showToast("Avval hisobotni tanlang", true); return; }
    const ok = await confirmDialog("Obshiy ves ichidagi Top yuklanganlari sof og'irlikka o'tkazilsinmi?");
    if (!ok) return;
    els.zeroCoefBtn.disabled = true;
    try {
      const res = await fetch(`/api/reports/${state.reportId}/zero-top-coefficients`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ init_data: inTelegram ? tg.initData : "" }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.detail || "Top yozuvlarini sof og'irlikka o'tkazib bo'lmadi");
      zeroLocalTopCoefficients();
      showToast(`${json.changed || 0} ta Top yozuvi sof og'irlikka o'tdi`);
    } catch (e) {
      showToast(e.message || "Top yozuvlarini sof og'irlikka o'tkazib bo'lmadi", true);
    } finally {
      els.zeroCoefBtn.disabled = false;
    }
  }
  els.zeroCoefBtn.addEventListener("click", zeroTopCoefficients);
  els.outboxDiagBtn.addEventListener("click", openOutboxDiag);
  els.outboxClose.addEventListener("click", closeOutboxDiag);
  els.outboxBackdrop.addEventListener("click", closeOutboxDiag);
  els.outboxRefresh.addEventListener("click", renderOutboxDiag);
  els.outboxSync.addEventListener("click", syncOutboxFromDiag);
  if (els.outboxPill) els.outboxPill.addEventListener("click", openOutboxDiag);

  // ---- Adashgan reset ----
  function resetAdjust(full) {
    state.adjPhotos.forEach((p) => URL.revokeObjectURL(p.url));
    state.adjPhotos = [];
    if (full || !remember) { state.adjFrom = ""; state.adjTo = ""; }
    state.adjWeightRaw = "";
    els.adjWeight.value = "";
    renderPhotos("adjPhotos");
    renderAdjust();
  }

  // ---- Searchable select (bottom sheet), reused by several targets ----
  let sheetTarget = null; // { title, fallback, value(getter), onSelect(t), allowDelete }

  function openSheet(target, focusSearch) {
    if (sheetOpen) return;
    sheetTarget = target;
    els.sheetTitle.textContent = target.title || "Tanlang";
    // Finalize any in-flight close (cancels its fallback timer + listener) so a
    // rapid open->close->open can't get re-hidden by a stale close.
    if (pendingClose) pendingClose.done();
    sheetOpen = true;
    els.sheet.style.transition = "";
    els.sheet.style.transform = "";
    els.sheetBackdrop.classList.remove("is-closing");
    els.sheetBackdrop.hidden = false;
    els.sheet.hidden = false; // toggling display re-triggers the slide-up animation
    els.sheetInput.value = "";
    renderSheet("");
    syncBackButton();
    if (focusSearch) setTimeout(() => els.sheetInput.focus(), 80);
  }

  function closeSheet() {
    if (!sheetOpen) return;
    sheetOpen = false;
    els.sheetInput.blur();

    els.sheetBackdrop.classList.add("is-closing");
    els.sheet.style.transition = "transform 0.22s cubic-bezier(0.2,0.8,0.2,1)";
    els.sheet.style.transform = "translateY(100%)";

    let finished = false;
    const onEnd = (e) => { if (e.propertyName === "transform") done(); };
    const done = () => {
      if (finished) return;
      finished = true;
      if (pendingClose) { clearTimeout(pendingClose.timer); pendingClose = null; }
      els.sheet.removeEventListener("transitionend", onEnd);
      els.sheet.hidden = true;
      els.sheetBackdrop.hidden = true;
      els.sheetBackdrop.classList.remove("is-closing");
      els.sheet.style.transition = "";
      els.sheet.style.transform = "";
    };
    els.sheet.addEventListener("transitionend", onEnd);
    pendingClose = { done, timer: setTimeout(done, 280) }; // fallback if transitionend doesn't fire

    syncBackButton();
  }

  // Default types stay fixed; custom types can be removed from the selector
  // without deleting historical report rows.
  function isDeletable(t) {
    return state.customTypes.includes(t);
  }

  function renderSheet(query) {
    const q = query.trim().toLowerCase();
    const cur = sheetTarget ? sheetTarget.value : "";
    const matches = allTypes().filter((t) => t.toLowerCase().includes(q));
    els.sheetList.innerHTML = "";

    matches.forEach((t) => {
      const selected = t === cur;
      const li = document.createElement("li");
      li.className = "sheet__item" + (selected ? " is-selected" : "");

      const label = document.createElement("span");
      label.className = "sheet__item__label";
      label.textContent = t;
      li.appendChild(label);

      const right = document.createElement("span");
      right.className = "sheet__item__right";
      if (selected) {
        const check = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        check.setAttribute("viewBox", "0 0 24 24");
        check.setAttribute("class", "check");
        check.innerHTML = '<path d="m9.6 16.6-4.2-4.2 1.4-1.4 2.8 2.8 6-6 1.4 1.4z"/>';
        right.appendChild(check);
      }
      if (isDeletable(t)) {
        const del = document.createElement("button");
        del.type = "button";
        del.className = "sheet__del";
        del.setAttribute("aria-label", "O'chirish");
        del.innerHTML =
          '<svg viewBox="0 0 24 24" class="ic"><path d="M18.3 5.7 12 12 5.7 5.7 4.3 7.1 10.6 13.4 4.3 19.7l1.4 1.4L12 14.8l6.3 6.3 1.4-1.4-6.3-6.3 6.3-6.3z"/></svg>';
        del.addEventListener("click", (e) => { e.stopPropagation(); deleteType(t); });
        right.appendChild(del);
      }
      li.appendChild(right);

      li.addEventListener("click", () => selectValue(t));
      els.sheetList.appendChild(li);
    });

    // Offer "add custom" when query is non-empty and not an exact existing option.
    const exact = allTypes().some((t) => t.toLowerCase() === q);
    if (q && !exact) {
      const li = document.createElement("li");
      li.className = "sheet__item sheet__item--add";
      li.textContent = `«${query.trim()}» qo'shish`;
      li.addEventListener("click", () => addType(query.trim()));
      els.sheetList.appendChild(li);
    }
  }

  function selectValue(t) {
    if (sheetTarget) sheetTarget.onSelect(t);
    closeSheet();
    haptic("select");
  }

  async function addType(value) {
    value = (value || "").trim().toUpperCase();
    if (!value) return;
    // Prefer the canonical casing of an existing option; only add if new.
    const existing = allTypes().find((t) => t.toLowerCase() === value.toLowerCase());
    if (existing) { selectValue(existing); return; }
    try {
      const res = await fetch("/api/types", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ init_data: inTelegram ? tg.initData : "", name: value }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.detail || "Tovar turini qo'shib bo'lmadi");
      state.customTypes = Array.isArray(json.custom) ? json.custom : state.customTypes;
      selectValue(json.name || value.toLowerCase());
    } catch (e) {
      showToast(e.message || "Tovar turini qo'shib bo'lmadi", true);
    }
  }

  async function deleteType(t) {
    const idx = state.customTypes.indexOf(t);
    if (idx === -1) return;
    if (!(await confirmDialog(`"${t}" tovar turi ro'yxatdan o'chirilsinmi?`))) return;
    try {
      const res = await fetch(`/api/types/${encodeURIComponent(t)}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.detail || "O'chirib bo'lmadi");
      state.customTypes = Array.isArray(json.custom) ? json.custom : state.customTypes.filter((x) => x !== t);
      // If any selector currently points at the deleted type, reset it.
      if (state.type === t) reysTypeTarget.onSelect(reysTypeTarget.fallback);
      if (state.adjFrom === t) adjFromTarget.onSelect("");
      if (state.adjTo === t) adjToTarget.onSelect("");
      renderSheet(els.sheetInput.value); // keep the sheet open
      haptic("light");
    } catch (e) {
      showToast(e.message || "O'chirib bo'lmadi", true);
    }
  }

  // Selector targets
  const reysTypeTarget = {
    title: "Tovar turi", fallback: "AKB",
    get value() { return state.type; },
    onSelect(t) { state.type = t || "AKB"; els.typeValue.textContent = state.type; },
  };
  const adjFromTarget = {
    title: "Qaysi turdan ayirish", fallback: "",
    get value() { return state.adjFrom; },
    onSelect(t) { state.adjFrom = t; renderAdjust(); },
  };
  const adjToTarget = {
    title: "Qaysi turga qo'shish", fallback: "",
    get value() { return state.adjTo; },
    onSelect(t) { state.adjTo = t; renderAdjust(); },
  };

  els.typeSelect.addEventListener("click", () => openSheet(reysTypeTarget, false));
  els.typePencil.addEventListener("click", () => openSheet(reysTypeTarget, true));
  els.adjFromSelect.addEventListener("click", () => openSheet(adjFromTarget, false));
  els.adjToSelect.addEventListener("click", () => openSheet(adjToTarget, false));
  els.sheetBackdrop.addEventListener("click", closeSheet);
  els.sheetClose.addEventListener("click", closeSheet);
  els.sheetInput.addEventListener("input", (e) => renderSheet(e.target.value));
  els.sheetInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const v = els.sheetInput.value.trim();
      if (v) addType(v);
    }
  });
  // Escape closes the topmost overlay; Left/Right page the lightbox or the
  // entries list (hardware keyboards / desktop / browser).
  document.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const t = document.activeElement && document.activeElement.tagName;
      if (t === "INPUT" || t === "TEXTAREA") return; // don't hijack the text caret
      const d = e.key === "ArrowLeft" ? -1 : 1;
      if (!els.lightbox.hidden) { lbNav(d); return; }
      if (!els.entriesScreen.hidden && !els.entriesPager.hidden) {
        const btn = d < 0 ? els.entriesPrev : els.entriesNext;
        if (!btn.disabled) btn.click();
      }
      return;
    }
    if (e.key !== "Escape") return;
    if (document.querySelector(".needed-alert__ok") || !els.neededSheet.hidden) onBack();
    else if (!els.lightbox.hidden) closeLightbox();
    else if (!els.camModal.hidden) closeCamera();
    else if (!els.entryActSheet.hidden) closeEntryActions();
    else if (!els.nameSheet.hidden) closeNameSheet();
    else if (els.reportsFilterSheet && !els.reportsFilterSheet.hidden) closeReportsFilter();
    else if (!els.setSheet.hidden) closeSettings();
    else if (sheetOpen) closeSheet();
    else if (!els.activityScreen.hidden) closeActivity();
    else if (!els.entriesScreen.hidden) closeEntries();
    else if (!els.topScreen.hidden) formBack();
    else if (!els.obshiyScreen.hidden || !els.compareScreen.hidden) showMenu();
    else if (!els.menuScreen.hidden) showHome();
  });

  // Swipe-down on the grip to dismiss.
  let drag = null;
  els.sheetGrip.addEventListener("touchstart", (e) => {
    drag = { startY: e.touches[0].clientY, dy: 0 };
    els.sheet.style.transition = "none";
  }, { passive: true });
  els.sheetGrip.addEventListener("touchmove", (e) => {
    if (!drag) return;
    drag.dy = Math.max(0, e.touches[0].clientY - drag.startY);
    els.sheet.style.transform = `translateY(${drag.dy}px)`;
  }, { passive: true });
  function snapSheetBack() {
    drag = null;
    els.sheet.style.transition = "transform 0.2s cubic-bezier(0.2,0.8,0.2,1)";
    els.sheet.style.transform = "";
  }
  els.sheetGrip.addEventListener("touchend", () => {
    if (!drag) return;
    const dy = drag.dy;
    if (dy > 70) {
      drag = null;
      els.sheet.style.transition = "";
      closeSheet();
    } else {
      snapSheetBack();
    }
  });
  // OS/browser may cancel the gesture (system swipe takeover) — reset cleanly.
  els.sheetGrip.addEventListener("touchcancel", () => {
    if (drag) snapSheetBack();
  });

  // ---- Coefficient ----
  els.coefChips.addEventListener("click", (ev) => {
    // 1. Add button
    const addBtn = closestNode(ev.target, "#coefAddBtn, .chip--add");
    if (addBtn && els.coefChips.contains(addBtn)) {
      ev.preventDefault();
      ev.stopPropagation();
      openPresetSheet("coef", "coef");
      return;
    }
    // 2. Chip with data-mode
    const chip = closestNode(ev.target, ".chip[data-mode]");
    if (!chip || !els.coefChips.contains(chip)) return;
    ev.stopPropagation();
    const mode = chip.dataset.mode;
    if (mode === "none") {
      ev.preventDefault();
      els.coefCustomWrap.hidden = true;
      const menu = ensureCoefBoxMenu();
      setCoefBoxMenu(menu ? menu.hidden : true);
      haptic("select");
      return;
    }
    els.coefChips.querySelectorAll(".chip[data-mode]").forEach((c) => c.classList.remove("is-active"));
    chip.classList.add("is-active");
    state.coef.mode = mode;
    setCoefBoxMenu(false);
    if (mode === "custom") {
      els.coefCustomWrap.hidden = false;
      state.coef.boxWeight = 0;
      updateCoefNoneLabel();
      setTimeout(() => els.coefCustom.focus(), 60);
    } else {
      els.coefCustomWrap.hidden = true;
      const value = parseFloat(chip.dataset.value);
      state.coef.value = mode === "fixed" ? value : 0;
      state.coef.boxWeight = mode === "box" ? value : 0;
      updateCoefNoneLabel();
    }
    haptic("select");
  });

  ensureCoefBoxMenu();
  if (els.coefBoxMenu) {
    let coefBoxPointerHandledAt = 0;
    const onCoefBoxPick = (ev, fromPointer) => {
      // 1. Add new box weight
      const addBtn = closestNode(ev.target, "#coefBoxAddBtn, .coef-menu__add");
      if (addBtn && els.coefBoxMenu.contains(addBtn)) {
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
        setCoefBoxMenu(false);
        openPresetSheet("box", "box_menu");
        return;
      }
      // 2. Value pick
      const btn = closestNode(ev.target, "[data-box-value]");
      if (!btn || !els.coefBoxMenu.contains(btn)) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      if (fromPointer) coefBoxPointerHandledAt = Date.now();
      else if (Date.now() - coefBoxPointerHandledAt < 400) return;
      selectCoefBoxValue(btn.dataset.boxValue);
    };
    els.coefBoxMenu.addEventListener("pointerup", (ev) => onCoefBoxPick(ev, true), true);
    els.coefBoxMenu.addEventListener("touchend", (ev) => onCoefBoxPick(ev, true), true);
    els.coefBoxMenu.addEventListener("click", (ev) => onCoefBoxPick(ev, false), true);
    document.addEventListener("click", (ev) => {
      if (els.coefBoxMenu.hidden) return;
      if (closestNode(ev.target, "#coefBoxMenu") || closestNode(ev.target, "#coefChips")) return;
      setCoefBoxMenu(false);
    });
  }
  els.coefCustom.addEventListener("input", (e) => {
    state.coef.mode = "custom";
    state.coef.value = parseFloat(e.target.value.replace(",", "."));
    state.coef.boxWeight = 0;
    updateCoefNoneLabel();
  });

  els.topCoefChips.addEventListener("click", (ev) => {
    // 1. Add button
    const addBtn = closestNode(ev.target, "#topCoefAddBtn, .chip--add");
    if (addBtn && els.topCoefChips.contains(addBtn)) {
      ev.preventDefault();
      ev.stopPropagation();
      openPresetSheet("box", "top");
      return;
    }
    // 2. Chip with data-mode
    const chip = closestNode(ev.target, ".chip[data-mode]");
    if (!chip || !els.topCoefChips.contains(chip)) return;
    els.topCoefChips.querySelectorAll(".chip[data-mode]").forEach((c) => c.classList.remove("is-active"));
    chip.classList.add("is-active");
    const mode = chip.dataset.mode;
    state.topCoef.mode = mode;
    if (mode === "custom") {
      els.topCoefCustomWrap.hidden = false;
      setTimeout(() => els.topCoefCustom.focus(), 60);
    } else {
      els.topCoefCustomWrap.hidden = true;
      state.topCoef.value = mode === "none" ? 0 : parseFloat(chip.dataset.value);
    }
    haptic("select");
  });
  els.topCoefCustom.addEventListener("input", (e) => {
    state.topCoef.value = parseFloat(e.target.value.replace(",", "."));
  });

  // ---- Preset Sheet Events ----
  if (els.presetSheetClose) els.presetSheetClose.addEventListener("click", closePresetSheet);
  if (els.presetBackdrop) els.presetBackdrop.addEventListener("click", closePresetSheet);
  if (els.presetSaveBtn) els.presetSaveBtn.addEventListener("click", submitPreset);
  if (els.presetValueInput) {
    els.presetValueInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submitPreset();
      }
    });
  }
  if (els.presetTagsList) {
    els.presetTagsList.addEventListener("click", handlePresetTagClick);
  }

  // ---- Weight ----
  els.weight.addEventListener("input", (e) => { state.weightRaw = e.target.value; });

  // ---- Inventory / balances ----
  const balanceOf = (t) => Number(state.inventory[t] || 0);
  const fmtKg = (n) => `${(Math.round(n * 100) / 100).toLocaleString("en-US")} kg`;

  async function loadInventory() {
    if (!state.reportId) return;
    try {
      const res = await fetch(`/api/inventory?report_id=${state.reportId}`, { headers: authHeaders() });
      if (!res.ok) return;
      const json = await res.json();
      state.inventory = json.inventory || {};
      state.boxCounts = json.box_counts || {};
      renderBalances();
      renderAdjust();
    } catch (_) {}
  }

  function renderBalances() {
    if (!els.balances) return;
    const q = (state.stockSearch || "").trim().toLowerCase();
    const entries = Object.entries(state.inventory).sort((a, b) => a[0].localeCompare(b[0]));

    let totalWeight = 0;
    let totalBoxes = 0;
    let activeTypes = 0;

    entries.forEach(([t, w]) => {
      const numW = Number(w) || 0;
      const count = Number(state.boxCounts?.[t] || 0);
      totalWeight += numW;
      totalBoxes += count;
      if (numW > 0 || count > 0) activeTypes++;
    });

    if (els.stockTotalWeight) {
      els.stockTotalWeight.innerHTML = `${(Math.round(totalWeight * 100) / 100).toLocaleString("en-US")}<span> kg</span>`;
    }
    if (els.stockTotalBoxes) {
      els.stockTotalBoxes.innerHTML = `${totalBoxes.toLocaleString("en-US")}<span> ta</span>`;
    }
    if (els.stockActiveTypes) {
      els.stockActiveTypes.innerHTML = `${activeTypes}<span> tur</span>`;
    }

    const filtered = entries.filter(([t]) => !q || t.toLowerCase().includes(q));

    if (els.stockListCount) {
      els.stockListCount.textContent = q ? `${filtered.length} ta topildi` : `${entries.length} ta tovar`;
    }

    els.balances.innerHTML = "";
    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "balances-empty";
      empty.textContent = q ? "Bunday tovar turi topilmadi" : "Ma'lumot yo'q";
      els.balances.appendChild(empty);
      return;
    }

    filtered.forEach(([t, w]) => {
      const numW = Math.round(Number(w) * 100) / 100;
      const count = Number(state.boxCounts?.[t] || 0);
      const isZero = numW === 0 && count === 0;

      const cell = document.createElement("div");
      cell.className = "bal-cell" + (isZero ? " bal-cell--zero" : " bal-cell--active");

      const name = document.createElement("div");
      name.className = "bal-cell__name";
      name.textContent = t;

      const val = document.createElement("div");
      val.className = "bal-cell__val";
      val.innerHTML = `${numW.toLocaleString("en-US")}<span> kg</span>`;

      const boxBadge = document.createElement("div");
      boxBadge.className = "bal-cell__boxes" + (count > 0 ? " bal-cell__boxes--has" : "");
      boxBadge.innerHTML = `<span class="bal-cell__boxes-num">${count}</span> ta karobka`;

      cell.append(name, val, boxBadge);

      if (count > 0) {
        cell.style.cursor = "pointer";
        cell.title = `${t} yozuvlarini ko'rish`;
        cell.addEventListener("click", () => {
          entriesFilterState.type = t;
          openEntries("reys");
          haptic("light");
        });
      }

      els.balances.appendChild(cell);
    });
  }

  if (els.stockSearchInput) {
    els.stockSearchInput.addEventListener("input", (e) => {
      state.stockSearch = e.target.value;
      renderBalances();
    });
  }

  // ---- Adashgan yuklar (transfer) ----
  function setSelectLabel(el, val, placeholder) {
    el.textContent = val || placeholder;
    el.classList.toggle("select__value--muted", !val);
  }
  function renderAdjust() {
    setSelectLabel(els.adjFromValue, state.adjFrom, "Tanlang");
    setSelectLabel(els.adjToValue, state.adjTo, "Tanlang");
    els.adjFromBal.innerHTML = state.adjFrom ? `Mavjud: <strong>${fmtKg(balanceOf(state.adjFrom))}</strong>` : "";
    els.adjToBal.innerHTML = state.adjTo ? `Mavjud: <strong>${fmtKg(balanceOf(state.adjTo))}</strong>` : "";
    const base = state.adjFrom && state.adjTo ? `${state.adjFrom} → ${state.adjTo}` : "Saqlash";
    els.adjSaveBtn.textContent = editingAdj && state.adjFrom && state.adjTo ? `Yangilash: ${base}` : base;
  }

  els.adjWeight.addEventListener("input", (e) => { state.adjWeightRaw = e.target.value; });

  let adjusting = false;
  async function onAdjustSave() {
    if (adjusting) return;
    if (!state.reportId) { showToast("Hisobot tanlanmagan", true); return; }
    const weight = parseFloat(String(state.adjWeightRaw).replace(",", "."));
    if (!state.adjFrom || !state.adjTo) { showToast("Ikkala tovar turini tanlang", true); haptic("rigid"); return; }
    if (state.adjFrom === state.adjTo) { showToast("Tovar turlari bir xil bo'lmasin", true); haptic("rigid"); return; }
    if (!isFinite(weight) || weight <= 0) { showToast("Og'irlikni to'g'ri kiriting", true); haptic("rigid"); return; }

    adjusting = true;
    els.adjSaveBtn.disabled = true;
    const restoreText = els.adjSaveBtn.textContent;
    els.adjSaveBtn.textContent = "Saqlanmoqda…";
    const editing = editingAdj; // snapshot: cleared before finally runs
    const from = state.adjFrom, to = state.adjTo;
    const files = state.adjPhotos.map((p) => p.file);
    try {
      if (!editing) {
        await enqueueCreate("adjust", { from_type: from, to_type: to, weight }, files);
        if (tg && tg.HapticFeedback) tg.HapticFeedback.notificationOccurred("success");
        showToast("Saqlandi ✓");
        resetAdjust();
        return;
      }

      if (sameText(editing.from, from) && sameText(editing.to, to) && sameNum(editing.weight, weight)) {
        const stillCurrent = editingAdj === editing;
        if (stillCurrent) editingAdj = null;
        showToast("O'zgarish yo'q");
        updateViewCount();
        if (stillCurrent) resetAdjust();
        renderBalances();
        returnToEditedEntry("adjust", editing);
        return;
      }

      const fd = new FormData();
      fd.append("init_data", inTelegram ? tg.initData : "");
      fd.append("report_id", String(state.reportId));
      fd.append("from_type", from);
      fd.append("to_type", to);
      fd.append("weight", String(weight));
      const res = await fetch(`/api/adjust/${editing.id}`, { method: "PUT", body: fd });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(formatApiError(json.detail, "Xatolik"));
      state.inventory = json.balances || state.inventory;
      if (tg && tg.HapticFeedback) tg.HapticFeedback.notificationOccurred("success");
      Object.assign(editing, { from, to, weight });
      if (json.edited) editing.editedAt = Date.now();
      const stillCurrent = editingAdj === editing;
      if (stillCurrent) editingAdj = null; // may have been cancelled/replaced mid-flight
      showToast("Yangilandi ✓");
      updateViewCount();
      if (stillCurrent) resetAdjust(); // clears photos + weight (keeps from/to if "remember" on)
      renderBalances();
      returnToEditedEntry("adjust", editing);
    } catch (e) {
      if (tg && tg.HapticFeedback) tg.HapticFeedback.notificationOccurred("error");
      showToast(e.message || "Xatolik", true);
    } finally {
      adjusting = false;
      els.adjSaveBtn.disabled = false;
      els.adjSaveBtn.textContent = editingAdj ? restoreText : (state.adjFrom && state.adjTo ? `${state.adjFrom} → ${state.adjTo}` : "Saqlash");
    }
  }
  els.adjSaveBtn.addEventListener("click", onAdjustSave);

  // ---- Faolligim (activity log) ----
  function fmtTs(ts) {
    const d = new Date(ts * 1000);
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  const ICON_REYS = '<svg viewBox="0 0 24 24"><path d="M4 5a2 2 0 0 1 2-2h9l5 5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5Zm10 1v3h3l-3-3Z"/></svg>';
  const ICON_ADJ = '<svg viewBox="0 0 24 24"><path d="M7 7h9l-2.5-2.5L15 3l5 5-5 5-1.5-1.5L16 9H7V7Zm10 10H8l2.5 2.5L9 21l-5-5 5-5 1.5 1.5L8 15h9v2Z"/></svg>';

  function renderActivity(items) {
    els.activityList.innerHTML = "";
    if (!items.length) {
      const p = document.createElement("p");
      p.className = "act__empty";
      p.textContent = "Bu kunda faollik yo'q";
      els.activityList.appendChild(p);
      return;
    }
    items.forEach((a) => {
      const row = document.createElement("div");
      row.className = "act";
      const isReys = a.action === "reys";
      const isKgFix = a.action === "kg_fix";
      const icon = document.createElement("div");
      icon.className = "act__icon " + (isReys ? "act__icon--reys" : "act__icon--adjust");
      icon.innerHTML = isReys ? ICON_REYS : ICON_ADJ;
      const main = document.createElement("div");
      main.className = "act__main";
      const title = document.createElement("div");
      title.className = "act__title";
      const sub = document.createElement("div");
      sub.className = "act__sub";
      if (isKgFix) {
        const sign = (a.weight || 0) > 0 ? "+" : "";
        title.textContent = `Kg to'g'rilash: ${a.tovar_turi} (${sign}${fmtKg(a.weight)})`;
        sub.textContent = `${a.actor ? "Admin: " + a.actor : ""}${a.from_type ? " · " + a.from_type : ""}`;
      } else if (isReys) {
        title.textContent = `Reys: ${a.tovar_turi} +${fmtKg(a.net)}`;
        const coefTxt = a.coefficient ? `, koef ${a.coefficient}` : "";
        sub.textContent = `og'irlik ${fmtKg(a.weight)}${coefTxt} · ${a.photos || 0} rasm`;
      } else {
        title.textContent = `Ko'chirish: ${a.from_type} → ${a.to_type}`;
        sub.textContent = a.photos ? `${fmtKg(a.weight)} · ${a.photos} rasm` : fmtKg(a.weight);
      }
      main.append(title, sub);
      const time = document.createElement("div");
      time.className = "act__time";
      time.textContent = fmtTs(a.ts);
      row.append(icon, main, time);
      els.activityList.appendChild(row);
    });
  }

  // Local day helpers (bounds in the admin's own timezone).
  function todayStr() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  function dayBounds(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const start = Math.floor(new Date(y, m - 1, d, 0, 0, 0, 0).getTime() / 1000);
    const end = Math.floor(new Date(y, m - 1, d + 1, 0, 0, 0, 0).getTime() / 1000);
    return { start, end };
  }
  function shiftDay(dateStr, delta) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const nd = new Date(y, m - 1, d + delta);
    const p = (n) => String(n).padStart(2, "0");
    return `${nd.getFullYear()}-${p(nd.getMonth() + 1)}-${p(nd.getDate())}`;
  }

  async function loadActivityFor(dateStr) {
    const today = todayStr();
    if (dateStr > today) dateStr = today; // never navigate to the future
    els.actDate.value = dateStr;
    els.actDate.max = today;
    els.actNext.disabled = dateStr >= today;
    els.activityList.innerHTML = '<p class="act__empty">Yuklanmoqda…</p>';
    const { start, end } = dayBounds(dateStr);
    try {
      const res = await fetch(
        `/api/activity?report_id=${state.reportId}&start=${start}&end=${end}`,
        { headers: authHeaders() });
      const json = await res.json().catch(() => ({}));
      renderActivity((res.ok && json.activity) || []);
    } catch (_) {
      renderActivity([]);
    }
  }

  function openActivity() {
    if (!state.reportId) return;
    const current = location.hash || "";
    activityReturnRoute = parseRoute().page === "activity" ? `#/report/${state.reportId}/menu` : current;
    els.activityScreen.hidden = false;
    document.body.classList.add("locked");
    setRoute(`/report/${state.reportId}/activity`);
    syncBackButton();
    loadActivityFor(todayStr()); // default: today only
  }

  els.actDate.addEventListener("change", () => loadActivityFor(els.actDate.value || todayStr()));
  els.actPrev.addEventListener("click", () => loadActivityFor(shiftDay(els.actDate.value || todayStr(), -1)));
  els.actNext.addEventListener("click", () => loadActivityFor(shiftDay(els.actDate.value || todayStr(), 1)));
  function closeActivity() {
    els.activityScreen.hidden = true;
    if (state.reportId) {
      const fallback = `#/report/${state.reportId}/menu`;
      const target = activityReturnRoute || fallback;
      activityReturnRoute = "";
      if (target.startsWith("#")) history.replaceState(null, "", target);
      else setRoute(`/report/${state.reportId}/menu`, true);
    }
    syncLock();
    syncBackButton();
  }
  els.activityBtn.addEventListener("click", openActivity);
  els.activityClose.addEventListener("click", closeActivity);

  // ---- Save ----
  function collect() {
    const weight = parseFloat(state.weightRaw.replace(",", "."));
    let coefValue = 0;
    if (state.coef.mode === "none") coefValue = 0;
    else if (state.coef.mode === "box") coefValue = 0;
    else if (state.coef.mode === "fixed") coefValue = state.coef.value;
    else coefValue = parseFloat(String(els.coefCustom.value).replace(",", "."));

    return {
      type: state.type,
      coefficient_mode: state.coef.mode,
      coefficient: coefValue,
      box_weight: state.coef.mode === "box" ? Number(state.coef.boxWeight) || 0 : 0,
      weight,
      photos: state.photos.map((p) => p.file),
    };
  }

  function validate(data) {
    if (!data.photos.length) return "Kamida 1 ta rasm qo'shing";
    if (!isFinite(data.weight) || data.weight <= 0) return "Og'irlikni to'g'ri kiriting";
    if (state.coef.mode === "box" && (!isFinite(data.box_weight) || data.box_weight <= 0))
      return "Karobka og'irligini tanlang";
    if (state.coef.mode === "custom" && (!isFinite(data.coefficient) || data.coefficient <= 0))
      return "Koeffitsientni kiriting";
    return null;
  }

  let saving = false;
  async function onSave() {
    if (saving) return;
    if (!state.reportId) { showToast("Hisobot tanlanmagan", true); return; }
    const data = collect();
    const err = validate(data);
    if (err) {
      showToast(err, true);
      haptic("rigid");
      return;
    }

    saving = true;
    setBusy(true);

    const editing = editingReys; // snapshot: cleared before finally runs

    if (!editing) {
      try {
        await enqueueCreate("reys", {
          type: data.type,
          coefficient: data.coefficient,
          coefficient_mode: data.coefficient_mode,
          box_weight: data.box_weight,
          weight: data.weight,
        }, data.photos);
        if (tg && tg.HapticFeedback) tg.HapticFeedback.notificationOccurred("success");
        showToast("Saqlandi ✓");
        resetForm();
        if (state.reysFast) { activePk = "photos"; openCamera(); }
      } catch (e) {
        if (tg && tg.HapticFeedback) tg.HapticFeedback.notificationOccurred("error");
        showToast(e.message || "Xatolik", true);
      } finally {
        saving = false;
        setBusy(false);
      }
      return;
    }

    if (
      sameText(editing.type, data.type) &&
      sameText(editing.coefMode || "none", data.coefficient_mode || "none") &&
      sameNum(editing.coefficient, data.coefficient) &&
      sameNum(editing.boxWeight || 0, data.box_weight || 0) &&
      sameNum(editing.weight, data.weight)
    ) {
      const stillCurrent = editingReys === editing;
      if (stillCurrent) editingReys = null;
      showToast("O'zgarish yo'q");
      updateViewCount();
      if (stillCurrent) resetForm();
      loadInventory();
      returnToEditedEntry("reys", editing);
      saving = false;
      setBusy(false);
      return;
    }

    const fd = new FormData();
    fd.append("init_data", tg ? tg.initData : "");
    fd.append("report_id", String(state.reportId));
    fd.append("type", data.type);
    fd.append("coefficient", String(data.coefficient));
    fd.append("coefficient_mode", data.coefficient_mode);
    fd.append("box_weight", String(data.box_weight || 0));
    fd.append("weight", String(data.weight));

    try {
      const res = await fetch(`/api/report/${editing.id}`, { method: "PUT", body: fd });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(formatApiError(json.detail, "Server xatosi"));

      if (tg && tg.HapticFeedback) tg.HapticFeedback.notificationOccurred("success");
      Object.assign(editing, {
        type: data.type, coefMode: data.coefficient_mode,
        coefficient: data.coefficient, boxWeight: data.box_weight || 0, weight: data.weight,
      });
      if (json.edited) editing.editedAt = Date.now();
      // Only clear if the edit session still belongs to this request (it may
      // have been cancelled/replaced while the PUT was in flight).
      const stillCurrent = editingReys === editing;
      if (stillCurrent) editingReys = null;
      showToast(json.balance != null ? `Yangilandi ✓  ${data.type}: ${fmtKg(json.balance)}` : "Yangilandi ✓");
      updateViewCount();
      if (stillCurrent) resetForm();
      loadInventory();
      returnToEditedEntry("reys", editing);
    } catch (e) {
      if (tg && tg.HapticFeedback) tg.HapticFeedback.notificationOccurred("error");
      showToast(e.message || "Xatolik", true);
    } finally {
      saving = false;
      setBusy(false);
    }
  }

  function setBusy(busy) {
    els.saveBtn.disabled = busy;
    if (els.weightQuickSave) els.weightQuickSave.disabled = busy;
    els.saveBtn.textContent = busy ? "Saqlanmoqda…" : (editingReys ? "Yangilash" : "Saqlash");
  }

  function resetForm(full) {
    state.photos.forEach((p) => URL.revokeObjectURL(p.url));
    state.photos = [];
    state.weightRaw = "";
    els.weight.value = "";
    // Keep the type + coefficient when fast mode or remember is on (unless a full reset,
    // e.g. opening a report — each report starts from 0).
    if (full || (!remember && !state.reysFast)) {
      state.type = "AKB";
      state.coef = { mode: "none", value: 0, boxWeight: 0 };
      els.typeValue.textContent = "AKB";
      els.coefCustom.value = "";
      els.coefCustomWrap.hidden = true;
      setCoefBoxMenu(false);
      els.coefChips.querySelectorAll(".chip[data-mode]").forEach((c) => c.classList.toggle("is-active", c.dataset.mode === "none"));
      updateCoefNoneLabel();
    }
    renderPhotos("photos");
  }

  // ---- Toast ----
  let toastTimer = null;
  function showToast(msg, isErr) {
    els.toast.textContent = formatApiError(msg, isErr ? "Xatolik" : "Muvaffaqiyatli");
    els.toast.className = "toast" + (isErr ? " toast--err" : "");
    els.toast.hidden = false;
    // restart entrance animation on rapid successive calls
    els.toast.style.animation = "none";
    void els.toast.offsetWidth;
    els.toast.style.animation = "";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (els.toast.hidden = true), 2400);
  }

  // ---- Browser login gate (username / password) ----
  // Inside Telegram the user is already authenticated via initData, so the
  // login screen is never shown there. In a plain browser we require a valid
  // session cookie; otherwise we show the username/password form.
  const hasWebAuthn = !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create);

  async function gateAccess() {
    if (inTelegram) return;
    try {
      const me = await (await fetch("/api/auth/me")).json();
      if (me && me.authenticated) { onAuthed(); return; }
    } catch (_) {}
    showLogin();
  }

  // Browser user is authenticated → reveal the "add passkey" action + go home.
  function onAuthed() {
    if (!inTelegram && hasWebAuthn) els.passkeyAddBtn.hidden = false;
    showHome();
  }

  function showLoginError(msg) {
    els.loginError.textContent = msg;
    els.loginError.hidden = false;
  }

  function showLogin() {
    document.body.classList.add("locked");
    els.loginScreen.hidden = false;
    if (hasWebAuthn) els.passkeyLoginWrap.hidden = false;
    setTimeout(() => els.loginUser.focus(), 80);
  }

  // ---- WebAuthn helpers ----
  const _b64uToBuf = (s) => {
    s = s.replace(/-/g, "+").replace(/_/g, "/");
    s += "=".repeat((4 - (s.length % 4)) % 4);
    const bin = atob(s);
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    return buf.buffer;
  };
  const _bufToB64u = (buf) => {
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };

  async function registerPasskey() {
    if (!hasWebAuthn) { showToast("Bu qurilma passkey'ni qo'llab-quvvatlamaydi", true); return; }
    try {
      const begin = await (await fetch("/api/webauthn/register/begin", { method: "POST" })).json();
      if (begin.detail) throw new Error(begin.detail);
      const o = begin.options;
      o.challenge = _b64uToBuf(o.challenge);
      o.user.id = _b64uToBuf(o.user.id);
      if (o.excludeCredentials) o.excludeCredentials = o.excludeCredentials.map((c) => ({ ...c, id: _b64uToBuf(c.id) }));
      const cred = await navigator.credentials.create({ publicKey: o });
      const payload = {
        id: cred.id,
        rawId: _bufToB64u(cred.rawId),
        type: cred.type,
        response: {
          clientDataJSON: _bufToB64u(cred.response.clientDataJSON),
          attestationObject: _bufToB64u(cred.response.attestationObject),
          transports: cred.response.getTransports ? cred.response.getTransports() : [],
        },
        clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
      };
      const res = await fetch("/api/webauthn/register/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challenge_id: begin.challenge_id, credential: payload }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.detail || "xato");
      showToast("Passkey o'rnatildi ✓");
    } catch (e) {
      if (e.name === "NotAllowedError" || e.name === "AbortError") return; // user cancelled
      showToast("Passkey o'rnatib bo'lmadi", true);
    }
  }

  async function loginWithPasskey() {
    if (!hasWebAuthn) return;
    els.loginError.hidden = true;
    try {
      const begin = await (await fetch("/api/webauthn/auth/begin", { method: "POST" })).json();
      if (begin.detail) throw new Error(begin.detail);
      const o = begin.options;
      o.challenge = _b64uToBuf(o.challenge);
      if (o.allowCredentials) o.allowCredentials = o.allowCredentials.map((c) => ({ ...c, id: _b64uToBuf(c.id) }));
      const asr = await navigator.credentials.get({ publicKey: o });
      const payload = {
        id: asr.id,
        rawId: _bufToB64u(asr.rawId),
        type: asr.type,
        response: {
          clientDataJSON: _bufToB64u(asr.response.clientDataJSON),
          authenticatorData: _bufToB64u(asr.response.authenticatorData),
          signature: _bufToB64u(asr.response.signature),
          userHandle: asr.response.userHandle ? _bufToB64u(asr.response.userHandle) : null,
        },
        clientExtensionResults: asr.getClientExtensionResults ? asr.getClientExtensionResults() : {},
      };
      const res = await fetch("/api/webauthn/auth/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challenge_id: begin.challenge_id, credential: payload }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.detail || "Passkey xato");
      els.loginScreen.hidden = true;
      document.body.classList.remove("locked");
      onAuthed();
    } catch (e) {
      if (e.name === "NotAllowedError" || e.name === "AbortError") return; // cancelled
      showLoginError("Passkey bilan kirib bo'lmadi");
    }
  }

  let loggingIn = false;
  async function onLoginSubmit(e) {
    e.preventDefault();
    if (loggingIn) return;
    const username = els.loginUser.value.trim();
    const password = els.loginPass.value;
    if (!username) { showLoginError("Foydalanuvchi nomini kiriting"); return; }
    if (!/^\d{4}$/.test(password)) { showLoginError("4 xonali PIN kiriting"); return; }
    loggingIn = true;
    els.loginError.hidden = true;
    els.loginSubmit.disabled = true;
    els.loginSubmit.textContent = "Kirilmoqda…";
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.detail || "Kirish rad etildi");
      els.loginScreen.hidden = true;
      document.body.classList.remove("locked");
      els.loginPass.value = "";
      onAuthed();
    } catch (err) {
      showLoginError(err.message || "Xatolik");
      els.loginPass.select();
    } finally {
      loggingIn = false;
      els.loginSubmit.disabled = false;
      els.loginSubmit.textContent = "Kirish";
    }
  }

  function togglePassword() {
    const show = els.loginPass.type === "password";
    els.loginPass.type = show ? "text" : "password";
    els.passToggle.setAttribute("aria-label", show ? "Parolni yashirish" : "Parolni ko'rsatish");
    els.passToggle.classList.toggle("is-on", show);
  }

  if (els.loginForm) els.loginForm.addEventListener("submit", onLoginSubmit);
  if (els.passToggle) els.passToggle.addEventListener("click", togglePassword);
  // PIN: digits only, max 4.
  if (els.loginPass) els.loginPass.addEventListener("input", (e) => {
    const v = e.target.value.replace(/\D/g, "").slice(0, 4);
    if (v !== e.target.value) e.target.value = v;
  });
  if (els.passkeyLoginBtn) els.passkeyLoginBtn.addEventListener("click", loginWithPasskey);
  if (els.passkeyAddBtn) els.passkeyAddBtn.addEventListener("click", registerPasskey);
  window.addEventListener("hashchange", () => {
    const neededOk = document.querySelector(".needed-alert__ok");
    if (neededOk) neededOk.click();
    if (routeRestoring) return;
    if (parseRoute().kind === "reports") {
      showHome();
      return;
    }
    if (!reportsLoaded) {
      loadReports();
      return;
    }
    applyRouteFromHash();
  });

  // ---- Boot ----
  initTelegram();
  initCustomBackground();
  syncFastModeBanners();
  renderAllPhotos();
  renderAdjust();
  renderBalances();
  renderCoefChips();
  renderCoefBoxMenu();
  renderTopCoefChips();
  gateAccess();
})();
