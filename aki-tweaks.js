/**
 * Aki's ST Tweaks
 *  1. Scene Notes: hidden OOC nudge, opened from the ☰ menu (under Impersonate)
 *  2. Message Delete Options: trash icon in each message toolbar
 *  3. Copy Message: copy icon beside the trash icon (with / without markdown)
 *  4. Character Folders: folder button beside the character search icon
 *  5. Enlarge Avatar: tap a chat avatar to float it, drag / pinch / rotate / close
 *  6. Aki's Lorebook Manager: "Library" button in World Info (folders, covers, multi-select,
 *     built-in entry editor with entry folders, clear enabled / disabled toggle per entry)
 * 12. RedBird Toolbox support: puts the Folders button on RedBird's Characters page and the
 *     Library button in RedBird's lorebook panel and Global Toolbox, so both keep working there
 * 11. Menu Nicknames: a private nickname for characters and personas, shown only in menus/lists
 *     (never in chat or the prompt), edited from the character editor / persona panel
 * 10. Description Macros: tap-to-insert {{user}}, {{char}} and pronoun macro buttons under the
 *     character Description, with an info panel explaining what each one means
 *  9. Custom Fonts: import fonts (.ttf/.otf/.woff/.woff2, dafont-style .zip, Google Fonts name or
 *     link) and choose them for the interface, chat text and message box
 *  8. Versions: several named versions of one persona's description, switched from a
 *     dropdown (create / duplicate / rename / delete) between the persona buttons and the description
 *  7. Message Bookmarks: star icon beside the trash icon, bookmarked messages get a small star,
 *     and a "Bookmarks" list in the magic wand menu (after Deslopper stats) to jump back to them
 * Each feature can be switched on/off in Extensions → Aki's ST Tweaks.
 */
import { extension_settings, getContext } from "../../../extensions.js";
import * as ST from "../../../../script.js";
import * as WI from "../../../world-info.js";

const extensionName = "akis-st-tweaks"; // settings key only, the folder name does not matter

const PROMPT_KEY = "scene_notes_ooc";
const MAX_CHARS = 2000;
const SKIP_TYPES = new Set(["quiet", "impersonate"]);

const defaultNote = { active: false, text: "", mode: "until", count: 3, remaining: 3 };

let selectedId = null;   // selected template in the templates sheet
let editingId = null;    // template being edited (null = new)
let pendingConsume = false;
let lastUse = null;      // text of the last note that was used up (for swipe/regenerate)

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

function initSettings() {
    const root = (extension_settings[extensionName] = extension_settings[extensionName] || {});

    root.deleteOptions = Object.assign({ enabled: true }, root.deleteOptions || {});
    root.copyOptions = Object.assign({ enabled: true }, root.copyOptions || {});
    root.bookmarks = Object.assign({ enabled: true }, root.bookmarks || {});
    root.redbird = Object.assign({ enabled: true }, root.redbird || {});
    root.nicknames = Object.assign({ enabled: true, chars: {}, personas: {} }, root.nicknames || {});
    if (!root.nicknames.chars || typeof root.nicknames.chars !== "object") root.nicknames.chars = {};
    if (!root.nicknames.personas || typeof root.nicknames.personas !== "object") root.nicknames.personas = {};
    root.descMacros = Object.assign({ enabled: true }, root.descMacros || {});
    root.fonts = Object.assign({ enabled: true, list: [] }, root.fonts || {});
    root.fonts.apply = Object.assign({ ui: "", chat: "", input: "" }, root.fonts.apply || {});
    if (!Array.isArray(root.fonts.list)) root.fonts.list = [];
    root.alterEgos = Object.assign({ enabled: true, personas: {} }, root.alterEgos || {});
    if (!root.alterEgos.personas || typeof root.alterEgos.personas !== "object") root.alterEgos.personas = {};
    root.avatarZoom = Object.assign({ enabled: true, cx: null, cy: null, w: null, rot: 0 }, root.avatarZoom || {});
    root.library = Object.assign({ enabled: true, folders: [], assign: {}, entryFolders: {}, entrySort: "order-desc", sort: "name-asc", perPage: 24 }, root.library || {});
    if (!root.library.entryFolders || typeof root.library.entryFolders !== "object") root.library.entryFolders = {};
    if (!Array.isArray(root.library.folders)) root.library.folders = [];
    if (!root.library.assign || typeof root.library.assign !== "object") root.library.assign = {};
    root.folders = Object.assign({ enabled: true, hideInList: false, list: [] }, root.folders || {});
    if (!Array.isArray(root.folders.list)) root.folders.list = [];
    root.sceneNotes = root.sceneNotes || {};
    const sn = root.sceneNotes;

    // One-time import of notes + templates from the old standalone Scene Notes extension
    if (!root.migrated) {
        const oldScene = extension_settings["scene-notes"];
        if (oldScene && typeof oldScene === "object") {
            if (typeof oldScene.enabled === "boolean") sn.enabled = oldScene.enabled;
            if (oldScene.note) sn.note = JSON.parse(JSON.stringify(oldScene.note));
            if (Array.isArray(oldScene.templates)) sn.templates = JSON.parse(JSON.stringify(oldScene.templates));
        }
        root.migrated = true;
    }

    if (typeof sn.enabled !== "boolean") sn.enabled = true;
    sn.note = Object.assign({}, defaultNote, sn.note || {});
    if (!Array.isArray(sn.templates)) sn.templates = [];
}

// Scene Notes settings live under .sceneNotes
const getSettings = () => extension_settings[extensionName].sceneNotes;
const note = () => getSettings().note;
const save = () => ST.saveSettingsDebounced();

function isNoteLive() {
    const s = getSettings();
    return !!(s.enabled && s.note.active && s.note.text.trim().length > 0);
}

function toast(type, msg, title = "Aki's ST Tweaks") {
    try { toastr[type](msg, title); } catch (e) { /* ignore */ }
}

function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/* ------------------------------------------------------------------ */
/* Prompt injection (hidden OOC nudge)                                 */
/* ------------------------------------------------------------------ */

function buildOOC(text) {
    return `[OOC: The user has left a scene note for you. Let it quietly guide your next reply, and never mention or acknowledge this note inside the story. Scene note: ${text.trim()}]`;
}

function setPrompt(value) {
    try {
        const role = ST.extension_prompt_roles?.SYSTEM ?? 0;
        const position = ST.extension_prompt_types?.IN_CHAT ?? 1;
        ST.setExtensionPrompt(PROMPT_KEY, value, position, 0, false, role);
    } catch (error) {
        console.error(`[${extensionName}] setExtensionPrompt failed:`, error);
    }
}

function onGenerationStarted(type, params, dryRun) {
    const t = type || "normal";
    pendingConsume = false;

    if (!getSettings().enabled || SKIP_TYPES.has(t)) {
        setPrompt("");
        return;
    }

    if (isNoteLive()) {
        setPrompt(buildOOC(note().text));
        // Only a brand-new reply uses up a note. Swipes/regenerates/continues don't.
        if (!dryRun && t === "normal") pendingConsume = true;
        return;
    }

    // Note already used up: keep nudging swipes / regenerations of that same reply
    if (lastUse && t !== "normal") {
        setPrompt(buildOOC(lastUse));
        return;
    }

    if (!dryRun && t === "normal") lastUse = null;
    setPrompt("");
}

function consumeNote() {
    if (!pendingConsume) return;
    pendingConsume = false;

    const n = note();
    lastUse = n.text;

    if (n.mode === "once") {
        n.active = false;
    } else if (n.mode === "few") {
        n.remaining = Math.max(0, n.remaining - 1);
        if (n.remaining <= 0) n.active = false;
    }

    save();
    setPrompt("");
    refreshUI();
}

function hookEvents() {
    const { eventSource, event_types } = ST;
    if (!eventSource || !event_types) {
        console.error(`[${extensionName}] eventSource not available, notes will not be injected`);
        toast("error", "Could not hook into generation events.", "Scene Notes");
        return;
    }
    eventSource.on(event_types.GENERATION_STARTED, onGenerationStarted);
    if (event_types.GENERATION_ENDED) eventSource.on(event_types.GENERATION_ENDED, consumeNote);
    eventSource.on(event_types.MESSAGE_RECEIVED, consumeNote);
    if (event_types.GENERATION_STOPPED) {
        eventSource.on(event_types.GENERATION_STOPPED, () => { pendingConsume = false; });
    }
    eventSource.on(event_types.CHAT_CHANGED, () => {
        pendingConsume = false;
        lastUse = null;
        setPrompt("");
    });
}

/* ------------------------------------------------------------------ */
/* UI markup                                                           */
/* ------------------------------------------------------------------ */

function buildUI() {
    const html = `
    <div id="sn_overlay" class="sn-overlay">
        <div class="sn-sheet">
            <div class="sn-handle" id="sn_handle"></div>
            <div class="sn-head">
                <h2>Scene notes</h2>
                <div class="sn-switch-wrap">
                    <span id="sn_state" class="sn-state">Off</span>
                    <label class="sn-switch" title="Turn the note on or off">
                        <input type="checkbox" id="sn_active" />
                        <span class="sn-slider"></span>
                    </label>
                </div>
            </div>
            <p class="sn-sub">Guides the story. Hidden from the chat.</p>

            <div class="sn-ta-wrap">
                <textarea id="sn_text" maxlength="${MAX_CHARS}" placeholder="Have them talk more. Slow the pacing down and keep the focus on the characters…"></textarea>
                <button type="button" id="sn_bulb" class="sn-bulb" title="Templates"><i class="fa-solid fa-lightbulb"></i></button>
            </div>

            <div class="sn-label">Apply to</div>
            <select id="sn_mode">
                <option value="once">Next reply only</option>
                <option value="few">Next few replies</option>
                <option value="until">Until switched off</option>
            </select>

            <div id="sn_count_row" class="sn-count-row sn-hidden">
                <span>Number of replies</span>
                <div class="sn-stepper">
                    <button type="button" id="sn_minus">−</button>
                    <input type="number" id="sn_count" min="1" max="50" inputmode="numeric" />
                    <button type="button" id="sn_plus">+</button>
                </div>
            </div>

            <div class="sn-status" id="sn_status"></div>
            <button type="button" class="sn-btn sn-big" id="sn_close">Close</button>
        </div>
    </div>

    <div id="sn_tpl_overlay" class="sn-overlay sn-overlay-2">
        <div class="sn-sheet">
            <div class="sn-handle" id="sn_tpl_handle"></div>
            <div class="sn-head sn-head-inline">
                <h2>Scene note templates</h2>
                <span class="sn-sep">·</span>
                <span class="sn-sub-inline">Your own notes, saved across chats</span>
            </div>
            <div class="sn-tpl-actions">
                <button type="button" class="sn-pill sn-pill-main" id="sn_new_tpl"><i class="fa-solid fa-plus"></i> New template</button>
                <button type="button" class="sn-pill" id="sn_save_current"><i class="fa-solid fa-floppy-disk"></i> Save current note</button>
            </div>
            <div class="sn-tpl-box">
                <div class="sn-search">
                    <i class="fa-solid fa-magnifying-glass"></i>
                    <input type="text" id="sn_search" placeholder="Search templates…" />
                </div>
                <div class="sn-tpl-list" id="sn_tpl_list"></div>
            </div>
            <p class="sn-hint">Pick one. It replaces the current note.</p>
            <div class="sn-footer-btns">
                <button type="button" class="sn-btn sn-big sn-use" id="sn_use_tpl"><i class="fa-solid fa-check"></i> Use template</button>
                <button type="button" class="sn-btn sn-big" id="sn_tpl_close">Close</button>
            </div>
        </div>
    </div>

    <div id="sn_edit_overlay" class="sn-overlay sn-overlay-3">
        <div class="sn-sheet">
            <div class="sn-handle" id="sn_edit_handle"></div>
            <div class="sn-head"><h2 id="sn_edit_title">New template</h2></div>
            <div class="sn-label">Name</div>
            <input type="text" id="sn_edit_name" class="sn-input" maxlength="60" placeholder="e.g. Slow burn" />
            <div class="sn-label">Note</div>
            <textarea id="sn_edit_text" class="sn-edit-ta" maxlength="${MAX_CHARS}" placeholder="What should the AI keep in mind?"></textarea>
            <div class="sn-status" id="sn_edit_count"></div>
            <div class="sn-footer-btns">
                <button type="button" class="sn-btn sn-big sn-use" id="sn_edit_save"><i class="fa-solid fa-check"></i> Save</button>
                <button type="button" class="sn-btn sn-big" id="sn_edit_cancel">Cancel</button>
            </div>
        </div>
    </div>`;
    $("body").append(html);
}

/* ------------------------------------------------------------------ */
/* UI state                                                            */
/* ------------------------------------------------------------------ */

function statusText() {
    const n = note();
    let label;
    if (n.mode === "once") {
        label = "Next reply only";
    } else if (n.mode === "few") {
        label = n.count === 1 ? "Next reply" : `Next ${n.count} replies`;
        if (isNoteLive()) label += ` · ${n.remaining} left`;
    } else {
        label = "Until switched off";
    }
    return `${label} · ${n.text.length.toLocaleString("en-US")} / ${MAX_CHARS.toLocaleString("en-US")}`;
}

function refreshUI() {
    const s = getSettings();
    const n = s.note;
    const live = isNoteLive();

    if ($("#sn_text").val() !== n.text) $("#sn_text").val(n.text);
    $("#sn_mode").val(n.mode);
    if (String($("#sn_count").val()) !== String(n.count)) $("#sn_count").val(n.count);
    $("#sn_count_row").toggleClass("sn-hidden", n.mode !== "few");
    $("#sn_active").prop("checked", live);
    $("#sn_state").text(live ? "On" : "Off").toggleClass("sn-state-on", live);
    $("#sn_status").text(statusText());

    $("#option_scene_notes").toggleClass("sn-hidden", !s.enabled);
    $("#option_scene_notes .sn-menu-icon").toggleClass("sn-on", live);

    $("#sn_save_current").prop("disabled", !n.text.trim());
}

function openOverlay(sel) { $(sel).addClass("sn-open"); }
function closeOverlay(sel) { $(sel).removeClass("sn-open"); }

function openPanel() {
    refreshUI();
    openOverlay("#sn_overlay");
}

/* ------------------------------------------------------------------ */
/* Templates                                                           */
/* ------------------------------------------------------------------ */

function renderTemplates() {
    const q = String($("#sn_search").val() || "").trim().toLowerCase();
    const all = getSettings().templates;
    const list = $("#sn_tpl_list").empty();
    const shown = all.filter(t => !q || t.name.toLowerCase().includes(q) || t.text.toLowerCase().includes(q));

    if (!shown.length) {
        list.append($("<div class='sn-empty'>").text(
            all.length ? "No templates match your search." : "No templates yet. Tap “New template” to make one."
        ));
    }

    shown.forEach(t => {
        const row = $("<div class='sn-tpl-row'>").attr("data-id", t.id).toggleClass("sn-selected", t.id === selectedId);
        row.append($("<div class='sn-tpl-ico'><i class='fa-solid fa-lightbulb'></i></div>"));
        row.append(
            $("<div class='sn-tpl-body'>").append(
                $("<div class='sn-tpl-name'>").text(t.name),
                $("<div class='sn-tpl-prev'>").text(t.text.replace(/\s+/g, " "))
            )
        );
        row.append(
            $("<div class='sn-tpl-btns'>").append(
                $("<button type='button' class='sn-circle sn-tpl-edit' title='Edit'><i class='fa-solid fa-pen'></i></button>"),
                $("<button type='button' class='sn-circle sn-tpl-del' title='Delete'><i class='fa-solid fa-trash'></i></button>")
            )
        );
        list.append(row);
    });

    const valid = !!selectedId && all.some(t => t.id === selectedId);
    $("#sn_use_tpl").prop("disabled", !valid);
    $("#sn_save_current").prop("disabled", !note().text.trim());
}

function openTemplates() {
    selectedId = null;
    $("#sn_search").val("");
    renderTemplates();
    openOverlay("#sn_tpl_overlay");
}

function updateEditCount() {
    const len = String($("#sn_edit_text").val() || "").length;
    $("#sn_edit_count").text(`${len.toLocaleString("en-US")} / ${MAX_CHARS.toLocaleString("en-US")}`);
}

function openEditor(tpl, prefillText) {
    editingId = tpl ? tpl.id : null;
    $("#sn_edit_title").text(tpl ? "Edit template" : "New template");
    $("#sn_edit_name").val(tpl ? tpl.name : "");
    $("#sn_edit_text").val(tpl ? tpl.text : (prefillText || ""));
    updateEditCount();
    openOverlay("#sn_edit_overlay");
}

function saveEditor() {
    const name = String($("#sn_edit_name").val() || "").trim() || "Untitled";
    const text = String($("#sn_edit_text").val() || "").trim();
    if (!text) {
        toast("warning", "Write a note first.", "Scene Notes");
        return;
    }
    const templates = getSettings().templates;
    if (editingId) {
        const t = templates.find(x => x.id === editingId);
        if (t) { t.name = name; t.text = text; }
    } else {
        const id = uid();
        templates.unshift({ id, name, text });
        selectedId = id;
    }
    save();
    closeOverlay("#sn_edit_overlay");
    renderTemplates();
    toast("success", "Template saved", "Scene Notes");
}

function useSelectedTemplate() {
    const t = getSettings().templates.find(x => x.id === selectedId);
    if (!t) return;
    const n = note();
    n.text = t.text;
    n.active = true;
    n.remaining = n.count;
    save();
    refreshUI();
    closeOverlay("#sn_tpl_overlay");
    toast("success", `Applied “${t.name}”`, "Scene Notes");
}

/* ------------------------------------------------------------------ */
/* Event binding                                                       */
/* ------------------------------------------------------------------ */

function setCount(value) {
    let v = parseInt(value, 10);
    if (Number.isNaN(v)) v = 1;
    v = Math.min(50, Math.max(1, v));
    const n = note();
    n.count = v;
    n.remaining = v;
    save();
    refreshUI();
}

function bindUI() {
    // Main sheet
    $("#sn_overlay").on("click", e => { if (e.target.id === "sn_overlay") closeOverlay("#sn_overlay"); });
    $("#sn_handle, #sn_close").on("click", () => closeOverlay("#sn_overlay"));

    $("#sn_text").on("input", function () {
        const n = note();
        n.text = String($(this).val());
        if (n.text.trim()) {
            if (!n.active) { n.active = true; n.remaining = n.count; }
        } else {
            n.active = false;
        }
        save();
        refreshUI();
    });

    $("#sn_active").on("change", function () {
        const n = note();
        if (this.checked) {
            if (!n.text.trim()) {
                toast("info", "Write a note first.", "Scene Notes");
                this.checked = false;
                return;
            }
            n.active = true;
            n.remaining = n.count;
        } else {
            n.active = false;
        }
        save();
        refreshUI();
    });

    $("#sn_mode").on("change", function () {
        const n = note();
        n.mode = String($(this).val());
        n.remaining = n.count;
        save();
        refreshUI();
    });

    $("#sn_minus").on("click", () => setCount(note().count - 1));
    $("#sn_plus").on("click", () => setCount(note().count + 1));
    $("#sn_count").on("change", function () { setCount($(this).val()); });

    $("#sn_bulb").on("click", openTemplates);

    // Templates sheet
    $("#sn_tpl_overlay").on("click", e => { if (e.target.id === "sn_tpl_overlay") closeOverlay("#sn_tpl_overlay"); });
    $("#sn_tpl_handle, #sn_tpl_close").on("click", () => closeOverlay("#sn_tpl_overlay"));
    $("#sn_search").on("input", renderTemplates);
    $("#sn_new_tpl").on("click", () => openEditor(null, ""));
    $("#sn_save_current").on("click", () => {
        const text = note().text.trim();
        if (!text) return;
        openEditor(null, text);
        setTimeout(() => $("#sn_edit_name").trigger("focus"), 80);
    });
    $("#sn_use_tpl").on("click", useSelectedTemplate);

    $("#sn_tpl_list").on("click", ".sn-tpl-row", function () {
        selectedId = String($(this).attr("data-id"));
        renderTemplates();
    });
    $("#sn_tpl_list").on("click", ".sn-tpl-edit", function (e) {
        e.stopPropagation();
        const id = String($(this).closest(".sn-tpl-row").attr("data-id"));
        const t = getSettings().templates.find(x => x.id === id);
        if (t) openEditor(t);
    });
    $("#sn_tpl_list").on("click", ".sn-tpl-del", function (e) {
        e.stopPropagation();
        const id = String($(this).closest(".sn-tpl-row").attr("data-id"));
        const s = getSettings();
        const t = s.templates.find(x => x.id === id);
        if (!t) return;
        if (!window.confirm(`Delete template “${t.name}”?`)) return;
        s.templates = s.templates.filter(x => x.id !== id);
        if (selectedId === id) selectedId = null;
        save();
        renderTemplates();
    });

    // Editor sheet
    $("#sn_edit_overlay").on("click", e => { if (e.target.id === "sn_edit_overlay") closeOverlay("#sn_edit_overlay"); });
    $("#sn_edit_handle, #sn_edit_cancel").on("click", () => closeOverlay("#sn_edit_overlay"));
    $("#sn_edit_text").on("input", updateEditCount);
    $("#sn_edit_save").on("click", saveEditor);

    // Escape closes the top-most sheet
    $(document).on("keydown", e => {
        if (e.key !== "Escape") return;
        if ($("#sn_edit_overlay").hasClass("sn-open")) closeOverlay("#sn_edit_overlay");
        else if ($("#sn_tpl_overlay").hasClass("sn-open")) closeOverlay("#sn_tpl_overlay");
        else if ($("#sn_overlay").hasClass("sn-open")) closeOverlay("#sn_overlay");
    });
}

/* ------------------------------------------------------------------ */
/* ☰ menu item (placed right under Impersonate)                        */
/* ------------------------------------------------------------------ */

function addMenuItem() {
    if ($("#option_scene_notes").length) return;

    const item = $(
        `<a id="option_scene_notes">
            <i class="fa-lg fa-solid fa-bullhorn sn-menu-icon"></i>
            <span>Scene notes</span>
        </a>`
    );

    const anchor = $("#option_impersonate");
    if (anchor.length) {
        anchor.after(item);
    } else if ($("#options .options-content").length) {
        $("#options .options-content").append(item);
        console.warn(`[${extensionName}] #option_impersonate not found, added at the end of the menu`);
    } else {
        $("#options").append(item);
        console.warn(`[${extensionName}] options menu layout not recognised`);
    }

    item.on("click", () => {
        openPanel();
        // Close the ☰ menu if SillyTavern left it open behind our sheet
        setTimeout(() => {
            if ($("#options").is(":visible")) $("#options_button").trigger("click");
        }, 350);
    });
}

/* ================================================================== */
/* FEATURE 2: Message delete options (trash icon in message toolbar)   */
/* ================================================================== */

const delSettings = () => extension_settings[extensionName].deleteOptions;
const delEnabled = () => delSettings().enabled !== false;

async function delRunSlash(command) {
    const ctx = getContext();
    if (typeof ctx.executeSlashCommandsWithOptions === "function") {
        return await ctx.executeSlashCommandsWithOptions(command);
    }
    if (typeof ctx.executeSlashCommands === "function") {
        return await ctx.executeSlashCommands(command);
    }
    throw new Error("No slash command runner found in this SillyTavern version");
}

async function delOnly(mesId) {
    try {
        await delRunSlash(`/cut ${mesId}`);
        toast("success", "Message deleted", "Delete Options");
    } catch (error) {
        console.error(`[${extensionName}] Delete failed:`, error);
        toast("error", "Delete failed. Check console.", "Delete Options");
    }
}

async function delThisAndAfter(mesId) {
    try {
        const last = getContext().chat.length - 1;
        const command = last > mesId ? `/cut ${mesId}-${last}` : `/cut ${mesId}`;
        await delRunSlash(command);
        toast("success", "Messages deleted", "Delete Options");
    } catch (error) {
        console.error(`[${extensionName}] Delete failed:`, error);
        toast("error", "Delete failed. Check console.", "Delete Options");
    }
}

// Deletes only the swipe (reroll) that is currently showing on a message
async function delSwipeOnly(mesId) {
    const title = "Delete Options";
    try {
        const ctx = getContext();
        const msg = ctx.chat[mesId];
        if (!msg || !Array.isArray(msg.swipes) || msg.swipes.length <= 1) {
            toast("warning", "This message only has one swipe.", title);
            return;
        }

        const total = msg.swipes.length;
        const idx = Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;
        const isLast = mesId === ctx.chat.length - 1;

        // Newer SillyTavern can do this itself for the last message
        if (isLast && typeof ST.deleteSwipe === "function") {
            const result = await ST.deleteSwipe();
            if (result === null) return;   // ST already told you why
            toast("success", `Swipe ${idx + 1} deleted (${total - 1} left)`, title);
            return;
        }

        // Manual route (works on any message)
        msg.swipes.splice(idx, 1);
        if (Array.isArray(msg.swipe_info)) msg.swipe_info.splice(idx, 1);

        const next = Math.min(idx, msg.swipes.length - 1);
        msg.swipe_id = next;
        msg.mes = msg.swipes[next];

        const info = Array.isArray(msg.swipe_info) ? msg.swipe_info[next] : null;
        if (info) {
            if (info.send_date !== undefined) msg.send_date = info.send_date;
            if (info.gen_started !== undefined) msg.gen_started = info.gen_started;
            if (info.gen_finished !== undefined) msg.gen_finished = info.gen_finished;
            if (info.extra !== undefined) msg.extra = JSON.parse(JSON.stringify(info.extra));
        }

        const saveChat = ctx.saveChat || ST.saveChatConditional || ST.saveChat;
        if (typeof saveChat === "function") await saveChat();

        const reload = ctx.reloadCurrentChat || ST.reloadCurrentChat;
        if (typeof reload === "function") {
            await reload();
            toast("success", `Swipe ${idx + 1} deleted (${total - 1} left)`, title);
        } else {
            toast("info", "Swipe deleted and saved. Reload the chat to see it.", title);
        }
    } catch (error) {
        console.error(`[${extensionName}] Delete swipe failed:`, error);
        toast("error", "Delete swipe failed. Check console.", title);
    }
}

function delCloseModal() {
    $("#mdo_overlay").remove();
}

function delShowModal(mesId) {
    delCloseModal();
    const countFromHere = getContext().chat.length - mesId;

    // Only offer "Delete this swipe" when there is more than one swipe to choose from
    const msg = getContext().chat[mesId];
    const swipeCount = Array.isArray(msg?.swipes) ? msg.swipes.length : 0;
    const swipeNow = (Number.isInteger(msg?.swipe_id) ? msg.swipe_id : 0) + 1;
    const swipeButton = swipeCount > 1
        ? `<div id="mdo_btn_swipe" class="menu_button">Delete this swipe (${swipeNow}/${swipeCount})</div>`
        : "";

    const overlay = $(`
        <div id="mdo_overlay">
            <div class="mdo-modal">
                <h3>Delete message #${mesId}</h3>
                <div class="mdo-buttons">
                    <div id="mdo_btn_one" class="menu_button">Delete this message only</div>
                    <div id="mdo_btn_after" class="menu_button">Delete this and all after it (${countFromHere} total)</div>
                    ${swipeButton}
                    <div id="mdo_btn_cancel" class="menu_button">Cancel</div>
                </div>
            </div>
        </div>
    `);

    overlay.on("click", (e) => { if (e.target.id === "mdo_overlay") delCloseModal(); });
    overlay.find("#mdo_btn_cancel").on("click", delCloseModal);
    overlay.find("#mdo_btn_one").on("click", async () => { delCloseModal(); await delOnly(mesId); });
    overlay.find("#mdo_btn_after").on("click", async () => { delCloseModal(); await delThisAndAfter(mesId); });
    overlay.find("#mdo_btn_swipe").on("click", async () => { delCloseModal(); await delSwipeOnly(mesId); });

    $("body").append(overlay);
}

/* ------------------------------------------------------------------ */
/* Shared toolbar: trash icon + copy icon, side by side                */
/* ------------------------------------------------------------------ */

const copySettings = () => extension_settings[extensionName].copyOptions;
const copyEnabled = () => copySettings().enabled !== false;

function toolbarAdd() {
    const wantDel = delEnabled();
    const wantCopy = copyEnabled();
    const wantBm = bmEnabled();
    if (!wantDel && !wantCopy && !wantBm) return;

    $("#chat .mes").each(function () {
        const buttons = $(this).find(".mes_buttons").first();
        if (!buttons.length) return;

        if (wantDel && !buttons.find(".mdo_delete_btn").length) {
            buttons.prepend(
                $(`<div class="mes_button mdo_delete_btn fa-solid fa-trash-can interactable" title="Delete options" tabindex="0"></div>`)
            );
        }

        if (wantCopy && !buttons.find(".aki_copy_btn").length) {
            const copyBtn = $(`<div class="mes_button aki_copy_btn fa-solid fa-copy interactable" title="Copy message" tabindex="0"></div>`);
            const del = buttons.find(".mdo_delete_btn").first();
            if (del.length) del.after(copyBtn);   // right beside the trash icon
            else buttons.prepend(copyBtn);
        }

        if (wantBm) {
            let bm = buttons.find(".aki_bm_btn").first();
            if (!bm.length) {
                bm = $(`<div class="mes_button aki_bm_btn fa-regular fa-star interactable" title="Bookmark message" tabindex="0"></div>`);
                buttons.prepend(bm);
            }
            // keep the star directly to the left of the trash icon
            const del = buttons.find(".mdo_delete_btn").first();
            if (del.length && !bm.next().is(del)) del.before(bm);
            bmApply($(this));
        }
    });
}

function toolbarRefresh() {
    if (!delEnabled()) {
        $(".mdo_delete_btn").remove();
        delCloseModal();
    }
    if (!copyEnabled()) {
        $(".aki_copy_btn").remove();
        copyCloseModal();
    }
    if (!bmEnabled()) {
        $(".aki_bm_btn, .aki_bm_star").remove();
        bmCloseModal();
    }
    toolbarAdd();
    bmMenuPlace();
}

/* ================================================================== */
/* FEATURE 12: RedBird Toolbox support                                 */
/* ================================================================== */
/* The "RedBird Toolbox" extension (SillyTavern-RedBird-Tools) swaps SillyTavern's own character
 * list and lorebook panel for its own screens, so the Folders and Library buttons I normally add
 * to SillyTavern's panels are hidden there. This adds matching buttons to RedBird's screens.
 * Folders and the Library still open my own windows, so everything else works unchanged. */

const rbtSettings = () => extension_settings[extensionName].redbird;
const rbtEnabled = () => rbtSettings().enabled !== false;
const rbtShellOn = () => document.body.classList.contains("rbt-shell");
const RBT_LIB_TITLES = ["世界书库", "Lorebook library"];

function rbtMake(tag, props) {
    const el = document.createElement(tag);
    Object.assign(el, props);
    return el;
}

function rbtSync() {
    const on = rbtEnabled();

    // 1. Characters page: a Folders button next to Import / New
    const actions = document.querySelector(".rbt-home-actions");
    const folderBtn = document.getElementById("aki_rbt_folder_btn");
    if (!on || !fldEnabled()) {
        if (folderBtn) folderBtn.remove();
    } else if (actions && !(folderBtn && folderBtn.parentElement === actions)) {
        if (folderBtn) folderBtn.remove();
        const btn = rbtMake("button", {
            type: "button",
            id: "aki_rbt_folder_btn",
            className: "rbt-home-btn aki-rbt-fld",
            title: "Aki's character folders",
        });
        btn.innerHTML = '<i class="fa-solid fa-folder"></i> Folders';
        actions.prepend(btn);
    }

    // 2. Lorebook panel title bar (RedBird's own editor): a Library button before the close button
    const head = document.querySelector("#WorldInfo > .rbt-sheet-head");
    if (head) {
        let slot = head.querySelector(":scope > .aki-rbt-headslot");
        if (!on || !libEnabled()) {
            if (slot) slot.remove();
        } else if (!slot) {
            slot = rbtMake("span", { className: "aki-rbt-headslot rbt-titlebar-right rbt-scope" });
            slot.innerHTML = '<button type="button" class="rbt-btn rbt-btn-soft rbt-btn-small aki-rbt-lib" title="Aki\'s Lorebook Manager"><i class="fa-solid fa-book-atlas"></i> Library</button>';
            const anchor = head.querySelector(":scope > .rbt-wi-headright") || head.querySelector(":scope > .rbt-titlebar-x");
            if (anchor) anchor.before(slot);
            else head.append(slot);
        }
    }

    // 3. Global Toolbox > Lorebooks: a Library button on the "Lorebook library" card
    document.querySelectorAll(".rbt-card-section-title").forEach((title) => {
        const name = (title.textContent || "").trim();
        if (!RBT_LIB_TITLES.some(t => name.startsWith(t))) return;
        const top = title.parentElement;
        if (!top) return;
        const mine = top.querySelector(".aki-rbt-lib");
        if (!on || !libEnabled()) {
            if (mine) (mine.closest(".aki-rbt-libwrap") || mine).remove();
            return;
        }
        if (mine) return;
        const btn = rbtMake("button", { type: "button", className: "rbt-btn rbt-btn-small aki-rbt-lib", title: "Aki's Lorebook Manager" });
        btn.innerHTML = '<i class="fa-solid fa-book-atlas"></i> Library';
        const actionsBox = top.querySelector(":scope > .rbt-card-section-actions");
        if (actionsBox) {
            actionsBox.prepend(btn);
        } else {
            const wrap = rbtMake("div", { className: "rbt-card-section-actions aki-rbt-libwrap" });
            wrap.append(btn);
            top.append(wrap);
        }
    });

    // 4. keep "hide foldered cards" working on RedBird's character cards too
    if (document.querySelector(".rbt-hcard")) fldQueueMark();
}

function initRedBird() {
    $(document).on("click", "#aki_rbt_folder_btn", function (e) {
        e.preventDefault();
        e.stopPropagation();
        fldOpenList();
    });
    $(document).on("click", ".aki-rbt-lib", function (e) {
        e.preventDefault();
        e.stopPropagation();
        libOpen();
    });

    // RedBird draws its screens later and redraws them often, so re-check when the page changes
    let queued = null;
    const queue = () => {
        clearTimeout(queued);
        queued = setTimeout(rbtSync, 150);
    };
    new MutationObserver(queue).observe(document.body, { childList: true, subtree: true });
    rbtSync();
}

/* ================================================================== */
/* FEATURE 11: Menu nicknames (characters + personas)                  */
/* ================================================================== */
/* A private label for organising. It is stored in this extension's settings (keyed by the
 * character's avatar file / the persona's avatar id) and only drawn next to names in the
 * character list and persona list. It is never added to the chat, the card or the prompt. */

const nkSettings = () => extension_settings[extensionName].nicknames;
const nkEnabled = () => nkSettings().enabled !== false;
const nkMap = (kind) => (kind === "char" ? nkSettings().chars : nkSettings().personas);
const nkGet = (kind, key) => (key && nkMap(kind)[key]) || "";

function nkCharAvatar() {
    const ctx = getContext();
    const id = ctx.characterId;
    return id !== undefined && id !== null && ctx.characters && ctx.characters[id] ? String(ctx.characters[id].avatar || "") : "";
}
const nkKey = (kind) => (kind === "char" ? nkCharAvatar() : egoAvatar());

function nkBuild(kind) {
    return $(`
        <div id="aki_nick_${kind}" class="aki-nick-block" data-kind="${kind}">
            <div class="aki-nick-head">
                <span class="aki-nick-title">Menu nickname</span>
                <i class="fa-solid fa-circle-info aki-nick-info" tabindex="0" title="What is this?"></i>
            </div>
            <div class="aki-nick-hint" style="display:none">A private nickname to help you organise. In the character and persona lists it is shown in place of the name (hover to see the real name). It never appears in chat, on the card or in the prompt.</div>
            <div class="aki-nick-row">
                <input type="text" class="text_pole aki-nick-input" placeholder="No nickname set" maxlength="40" autocomplete="off" />
                <div class="menu_button aki-nick-save" title="Save nickname"><i class="fa-solid fa-check"></i></div>
                <div class="menu_button aki-nick-clear" title="Clear nickname"><i class="fa-solid fa-xmark"></i></div>
            </div>
        </div>
    `);
}

// Makes sure both editor blocks exist in the right place and shows the saved value
function nkRenderEditors() {
    if (!nkEnabled()) {
        $(".aki-nick-block").remove();
        return;
    }

    // character editor: between the tags and Creator's Notes
    let cb = $("#aki_nick_char");
    if (!cb.length) {
        cb = nkBuild("char");
        const notes = $("#spoiler_free_desc").first();
        if (notes.length) notes.before(cb);
        else if ($("#tags_div").length) $("#tags_div").first().after(cb);
        else cb = $();
    }
    if (cb.length) {
        const key = nkCharAvatar();
        cb.toggle(!!key);
        cb.find(".aki-nick-input").val(nkGet("char", key));
    }

    // persona panel: under the persona buttons, above Versions and the description
    let pb = $("#aki_nick_persona");
    if (!pb.length) {
        pb = nkBuild("persona");
        const versions = $("#aki_ego_block").first();
        const controls = $("#persona_controls").first();
        if (versions.length) versions.before(pb);
        else if (controls.length) controls.after(pb);
        else {
            const heading = $("#persona_description").prev("h4");
            if (heading.length) heading.before(pb);
            else pb = $();
        }
    }
    if (pb.length) pb.find(".aki-nick-input").val(nkGet("persona", egoAvatar()));
}

// Shows the nickname in place of the name in a list entry (and puts the real name back when
// there is no nickname). The real name is kept in data-aki-name and in the hover text.
function nkApplyName(el, nick) {
    if (!el.length) return;
    const shown = el.attr("data-aki-shown");   // the nickname we put there last time, if any
    const current = el.text();
    let real = el.attr("data-aki-name");
    // if we are not currently showing our nickname, whatever is there is the real name
    if (real === undefined || shown === undefined || current !== shown) real = current;

    if (nick) {
        if (el.attr("data-aki-title") === undefined) el.attr("data-aki-title", el.attr("title") || "");
        if (current !== nick) el.text(nick);
        if (el.attr("data-aki-name") !== real) el.attr("data-aki-name", real);
        if (el.attr("data-aki-shown") !== nick) el.attr("data-aki-shown", nick);
        const tip = `${nick}\nName: ${real}`;
        if (el.attr("title") !== tip) el.attr("title", tip);
    } else if (shown !== undefined) {
        if (current !== real) el.text(real);
        const title = el.attr("data-aki-title");
        if (title) el.attr("title", title);
        else el.removeAttr("title");
        el.removeAttr("data-aki-name data-aki-shown data-aki-title");
    }
}

// Swaps names for nicknames in the character and persona lists (and back again when off)
function nkAnnotate() {
    const on = nkEnabled();
    const chars = getContext().characters || [];

    $("#rm_print_characters_block .character_select").each(function () {
        const ch = chars[$(this).attr("data-chid")];
        nkApplyName($(this).find(".ch_name").first(), on && ch ? nkGet("char", ch.avatar) : "");
    });
    $("#user_avatar_block .avatar-container").each(function () {
        nkApplyName($(this).find(".ch_name").first(), on ? nkGet("persona", $(this).attr("data-avatar-id")) : "");
    });
}

function nkSave(kind, value) {
    const key = nkKey(kind);
    if (!key) { toast("error", "Nothing is selected", "Nicknames"); return; }
    const text = String(value || "").trim().slice(0, 40);
    if (text) nkMap(kind)[key] = text;
    else delete nkMap(kind)[key];
    save();
    nkAnnotate();
    toast("info", text ? "Nickname saved" : "Nickname cleared", "Nicknames");
}

function initNicknames() {
    $(document).on("click", ".aki-nick-save", function () {
        const block = $(this).closest(".aki-nick-block");
        nkSave(block.attr("data-kind"), block.find(".aki-nick-input").val());
    });
    $(document).on("click", ".aki-nick-clear", function () {
        const block = $(this).closest(".aki-nick-block");
        block.find(".aki-nick-input").val("");
        nkSave(block.attr("data-kind"), "");
    });
    $(document).on("keydown", ".aki-nick-input", function (e) {
        if (e.key === "Enter") {
            e.preventDefault();
            const block = $(this).closest(".aki-nick-block");
            nkSave(block.attr("data-kind"), $(this).val());
        }
    });
    $(document).on("click", ".aki-nick-info", function () {
        $(this).closest(".aki-nick-block").find(".aki-nick-hint").slideToggle(120);
    });

    // lists are rebuilt by SillyTavern all the time, so re-tag them when they change
    let queued = null;
    const queue = () => {
        clearTimeout(queued);
        queued = setTimeout(nkAnnotate, 60);
    };
    ["rm_print_characters_block", "user_avatar_block"].forEach(id => {
        const el = document.getElementById(id);
        if (el) new MutationObserver(queue).observe(el, { childList: true, subtree: true });
    });

    const later = () => setTimeout(() => { nkRenderEditors(); nkAnnotate(); }, 80);
    $(document).on("click", ".character_select, #user_avatar_block .avatar-container, #persona-management-button", later);

    const { eventSource, event_types } = ST;
    if (eventSource && event_types) {
        [event_types.CHAT_CHANGED, event_types.CHARACTER_EDITOR_OPENED, event_types.CHARACTER_PAGE_LOADED, event_types.PERSONA_CHANGED]
            .filter(Boolean)
            .forEach(ev => eventSource.on(ev, later));

        if (event_types.CHARACTER_RENAMED) {
            eventSource.on(event_types.CHARACTER_RENAMED, (oldAvatar, newAvatar) => {
                const map = nkSettings().chars;
                if (oldAvatar && newAvatar && map[oldAvatar] && oldAvatar !== newAvatar) {
                    map[newAvatar] = map[oldAvatar];
                    delete map[oldAvatar];
                    save();
                }
                later();
            });
        }
        if (event_types.CHARACTER_DELETED) {
            eventSource.on(event_types.CHARACTER_DELETED, (payload) => {
                const avatar = payload && payload.character && payload.character.avatar;
                if (avatar && nkSettings().chars[avatar]) {
                    delete nkSettings().chars[avatar];
                    save();
                }
                later();
            });
        }
        if (event_types.PERSONA_DELETED) {
            eventSource.on(event_types.PERSONA_DELETED, (payload) => {
                const id = payload && typeof payload === "object" ? payload.avatarId : payload;
                if (id && nkSettings().personas[id]) {
                    delete nkSettings().personas[id];
                    save();
                }
                later();
            });
        }
    }

    nkRenderEditors();
    nkAnnotate();
}

/* ================================================================== */
/* FEATURE 10: Description macro buttons                               */
/* ================================================================== */
/* A row of buttons under "Description" in the character editor. Tapping one inserts that macro
 * at the cursor. The (i) button opens a short explanation of each macro.
 * To change the list, edit DM_MACROS below. */

const DM_MACROS = [
    { macro: "{{user}}",   means: "your persona's name" },
    { macro: "{{char}}",   means: "this character's name" },
    { macro: "{{subj}}",   means: "she",     alt: "he / they",         example: "{{subj}} smiled." },
    { macro: "{{obj}}",    means: "her",     alt: "him / them",        example: "Hugged {{obj}} tightly." },
    { macro: "{{poss}}",   means: "her",     alt: "his / their",       example: "{{poss}} hand" },
    { macro: "{{poss_p}}", means: "hers",    alt: "his / theirs",      example: "It was {{poss_p}}." },
    { macro: "{{refl}}",   means: "herself", alt: "himself / themself", example: "by {{refl}}" },
];

const dmSettings = () => extension_settings[extensionName].descMacros;
const dmEnabled = () => dmSettings().enabled !== false;

// Puts text into the Description box at the cursor (or replaces the selection) and lets ST save it
function dmInsert(text) {
    const ta = document.getElementById("description_textarea");
    if (!ta) return;
    const start = typeof ta.selectionStart === "number" ? ta.selectionStart : ta.value.length;
    const end = typeof ta.selectionEnd === "number" ? ta.selectionEnd : start;
    ta.setRangeText(text, start, end, "end");
    ta.dispatchEvent(new Event("input", { bubbles: true }));
}

function dmRender() {
    if (!dmEnabled()) {
        $("#aki_dm_bar").remove();
        return;
    }
    if ($("#aki_dm_bar").length) return;

    const bar = $(`<div id="aki_dm_bar"><div class="adm-chips"></div><div class="adm-panel" style="display:none"></div></div>`);
    const chips = bar.find(".adm-chips");
    const panel = bar.find(".adm-panel");

    DM_MACROS.forEach(m => {
        chips.append($("<div class='adm-chip' tabindex='0'>").attr("data-macro", m.macro).attr("title", `Insert ${m.macro}`).text(m.macro));
    });
    chips.append($("<div class='adm-info' tabindex='0' title='What do these mean?'><i class='fa-solid fa-circle-info'></i></div>"));

    panel.append($("<div class='adm-note'>").text("Tap a macro to insert it where your cursor is in the description. Pronoun macros stand for the character's pronouns (shown here as she/her, with he/him and they/them in brackets)."));
    DM_MACROS.forEach(m => {
        const row = $("<div class='adm-row'>");
        row.append($("<code class='adm-code'>").text(m.macro));
        const meaning = $("<span class='adm-means'>").text(` = ${m.means}`);
        if (m.alt) meaning.append($("<span class='adm-alt'>").text(` (${m.alt})`));
        row.append(meaning);
        if (m.example) row.append($("<div class='adm-ex'>").text(`e.g. ${m.example}`));
        panel.append(row);
    });
    panel.append($("<div class='adm-note adm-warn'>").text("{{user}} and {{char}} are built into SillyTavern. The pronoun macros only get replaced if something in your setup fills them in."));

    const anchor = $("#description_div").first();
    if (anchor.length) anchor.after(bar);
    else {
        const textarea = $("#description_textarea").first();
        if (!textarea.length) return;   // character editor not found
        textarea.before(bar);
    }
}

function initDescMacros() {
    // keep the cursor in the box when tapping a button (desktop)
    $(document).on("mousedown", "#aki_dm_bar .adm-chip", (e) => e.preventDefault());
    $(document).on("click", "#aki_dm_bar .adm-chip", function () {
        dmInsert(String($(this).attr("data-macro")));
    });
    $(document).on("click", "#aki_dm_bar .adm-info", function () {
        $("#aki_dm_bar .adm-panel").slideToggle(120);
        $(this).toggleClass("adm-info-on");
    });
    dmRender();
}

/* ================================================================== */
/* FEATURE 9: Custom fonts                                             */
/* ================================================================== */
/* Font files are uploaded to SillyTavern's own user files (so they stay on the server and
 * follow you to every device); only small entries about them live in the extension settings.
 * Google Fonts are added as a stylesheet link. Each font can then be used for the interface,
 * the chat text and/or the message box. */

const fontSettings = () => extension_settings[extensionName].fonts;
const fontsEnabled = () => fontSettings().enabled !== false;
const fontById = (id) => fontSettings().list.find(f => f.id === id);

const FONT_FORMATS = { ttf: "truetype", otf: "opentype", woff: "woff", woff2: "woff2" };
const FONT_MAX_BYTES = 20 * 1024 * 1024;

const fontNewId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const fontExt = (name) => (String(name).split("?")[0].split(".").pop() || "").toLowerCase();
const fontBaseName = (name) => String(name).split(/[\\/]/).pop();

function fontLabelFromFile(name) {
    return fontBaseName(name).replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim() || "Custom font";
}

function fontBytesToBase64(u8) {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) {
        binary += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    }
    return btoa(binary);
}

function fontHeaders() {
    return typeof ST.getRequestHeaders === "function" ? ST.getRequestHeaders() : { "Content-Type": "application/json" };
}

// Reads the font files out of a .zip (like the ones dafont gives you), no library needed
async function fontUnzip(buffer) {
    if (typeof DecompressionStream === "undefined") {
        throw new Error("This browser can't open .zip files. Unzip it and import the font files instead.");
    }
    const u8 = new Uint8Array(buffer);
    const dv = new DataView(buffer);

    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
        if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("That doesn't look like a valid .zip file.");

    const count = dv.getUint16(eocd + 10, true);
    let offset = dv.getUint32(eocd + 16, true);
    const found = [];

    for (let n = 0; n < count; n++) {
        if (dv.getUint32(offset, true) !== 0x02014b50) break;
        const method = dv.getUint16(offset + 10, true);
        const compressedSize = dv.getUint32(offset + 20, true);
        const nameLen = dv.getUint16(offset + 28, true);
        const extraLen = dv.getUint16(offset + 30, true);
        const commentLen = dv.getUint16(offset + 32, true);
        const localOffset = dv.getUint32(offset + 42, true);
        const name = new TextDecoder().decode(u8.subarray(offset + 46, offset + 46 + nameLen));
        offset += 46 + nameLen + extraLen + commentLen;

        const base = fontBaseName(name);
        if (name.endsWith("/") || name.startsWith("__MACOSX/") || base.startsWith("._")) continue;
        if (!FONT_FORMATS[fontExt(base)]) continue;

        const localNameLen = dv.getUint16(localOffset + 26, true);
        const localExtraLen = dv.getUint16(localOffset + 28, true);
        const start = localOffset + 30 + localNameLen + localExtraLen;
        const raw = u8.subarray(start, start + compressedSize);

        let data;
        if (method === 0) {
            data = raw.slice();
        } else if (method === 8) {
            const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
            data = new Uint8Array(await new Response(stream).arrayBuffer());
        } else {
            continue;
        }
        found.push({ name: base, data });
    }
    return found;
}

async function fontValidate(u8) {
    const copy = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
    await new FontFace("AkiFontTest", copy).load();
}

async function fontUpload(fileName, u8) {
    const res = await fetch("/api/files/upload", {
        method: "POST",
        headers: fontHeaders(),
        body: JSON.stringify({ name: fileName, data: fontBytesToBase64(u8) }),
    });
    if (!res.ok) throw new Error(`Upload failed (${res.status})`);
    const json = await res.json();
    if (!json || !json.path) throw new Error("The server didn't return a file path");
    return String(json.path);
}

// items: [{ name, data: Uint8Array }] -> validated, uploaded and added to the list
async function fontsAddItems(items) {
    let added = 0;
    for (const item of items) {
        const ext = fontExt(item.name);
        if (!FONT_FORMATS[ext]) { toast("warning", `Skipped ${item.name}: not a font file`, "Fonts"); continue; }
        if (item.data.length > FONT_MAX_BYTES) { toast("warning", `Skipped ${item.name}: bigger than 20 MB`, "Fonts"); continue; }
        try {
            await fontValidate(item.data);
        } catch (error) {
            toast("warning", `${item.name} isn't a font this browser can use`, "Fonts");
            continue;
        }
        const id = fontNewId();
        const path = await fontUpload(`akifont_${id}.${ext}`, item.data);
        fontSettings().list.push({
            id,
            label: fontLabelFromFile(item.name),
            css: `AkiFont_${id}`,
            source: "file",
            path,
            format: FONT_FORMATS[ext],
        });
        added++;
    }
    if (added) {
        save();
        fontsApply();
        fontsRender();
        toast("success", added === 1 ? "Font imported" : `${added} fonts imported`, "Fonts");
    } else {
        toast("warning", "No usable fonts were found in that import.", "Fonts");
    }
}

async function fontsImportFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    toast("info", "Importing fonts\u2026", "Fonts");
    try {
        const items = [];
        for (const file of files) {
            const ext = fontExt(file.name);
            if (ext === "zip") {
                const inside = await fontUnzip(await file.arrayBuffer());
                if (!inside.length) toast("warning", `No font files found inside ${file.name}`, "Fonts");
                items.push(...inside);
            } else if (FONT_FORMATS[ext]) {
                items.push({ name: file.name, data: new Uint8Array(await file.arrayBuffer()) });
            } else {
                toast("warning", `Skipped ${file.name}: use .ttf, .otf, .woff, .woff2 or a .zip`, "Fonts");
            }
        }
        if (items.length) await fontsAddItems(items);
    } catch (error) {
        console.error(`[${extensionName}] Font import failed:`, error);
        toast("error", error.message || "Font import failed. Check console.", "Fonts");
    }
}

// Accepts a Google Fonts name ("Pacifico"), a Google Fonts CSS link, or a direct link to a font file
async function fontsAddFromText(raw) {
    const text = String(raw || "").trim();
    if (!text) return false;

    try {
        let cssUrl = "";
        let families = [];

        if (/fonts\.googleapis\.com\/css/i.test(text)) {
            cssUrl = text;
            families = new URL(text).searchParams.getAll("family").map(f => f.split(":")[0].replace(/\+/g, " ").trim()).filter(Boolean);
            if (!families.length) throw new Error("That Google Fonts link has no font name in it.");
        } else if (/^[A-Za-z0-9][A-Za-z0-9 ]*$/.test(text)) {
            families = [text.replace(/\s+/g, " ")];
            cssUrl = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(families[0]).replace(/%20/g, "+")}&display=swap`;
        }

        if (cssUrl) {
            const res = await fetch(cssUrl);
            if (!res.ok) throw new Error(`Google Fonts doesn't have "${families[0]}". Check the spelling.`);
            for (const family of families) {
                fontSettings().list.push({ id: fontNewId(), label: family, css: family, source: "css", url: cssUrl });
            }
            save();
            fontsApply();
            fontsRender();
            toast("success", families.length === 1 ? `Added ${families[0]}` : `Added ${families.length} fonts`, "Fonts");
            return true;
        }

        if (/^https?:\/\//i.test(text)) {
            const pathname = new URL(text).pathname;
            if (!FONT_FORMATS[fontExt(pathname)]) {
                throw new Error("That link isn't a Google Fonts link or a direct .ttf/.otf/.woff/.woff2 file.");
            }
            let data;
            try {
                const res = await fetch(text);
                if (!res.ok) throw new Error(String(res.status));
                data = new Uint8Array(await res.arrayBuffer());
            } catch (error) {
                throw new Error("Couldn't download that link (the site may block it). Download the font and import the file instead.");
            }
            toast("info", "Importing font\u2026", "Fonts");
            await fontsAddItems([{ name: fontBaseName(pathname), data }]);
            return true;
        }

        throw new Error("Type a Google Fonts name, a Google Fonts link, or a link to a font file.");
    } catch (error) {
        console.error(`[${extensionName}] Add font failed:`, error);
        toast("error", error.message || "Could not add that font.", "Fonts");
        return false;
    }
}

// Builds the @font-face rules, the font rules and the Google stylesheet links
function fontsApply() {
    $("#aki_fonts_style").remove();

    if (!fontsEnabled()) {
        $("link[data-aki-font]").remove();
        return;
    }

    const st = fontSettings();
    const urls = new Set();
    let css = "";

    st.list.forEach(f => {
        if (f.source === "css") {
            urls.add(f.url);
        } else if (f.path) {
            const url = String(f.path).replace(/^\/+/, "");
            css += `@font-face{font-family:"${f.css}";src:url("${url}") format("${f.format}");font-display:swap;}\n`;
        }
    });

    const fam = (id) => { const f = fontById(id); return f ? `"${f.css}"` : ""; };
    const ui = fam(st.apply.ui);
    const chat = fam(st.apply.chat);
    const input = fam(st.apply.input);
    if (ui) css += `:root{--mainFontFamily:${ui},"Noto Sans",sans-serif !important;}\n`;
    if (chat) css += `#chat .mes_text{font-family:${chat},var(--mainFontFamily);}\n`;
    if (input) css += `#send_textarea{font-family:${input},var(--mainFontFamily);}\n`;

    $("<style>").attr("id", "aki_fonts_style").text(css).appendTo("head");

    const present = new Set();
    $("link[data-aki-font]").each(function () {
        const u = $(this).attr("data-aki-font");
        if (urls.has(u)) present.add(u);
        else $(this).remove();
    });
    urls.forEach(u => {
        if (!present.has(u)) $("<link>").attr({ rel: "stylesheet", href: u, "data-aki-font": u }).appendTo("head");
    });
}

function fontsRender() {
    const list = $("#aki_fonts_list");
    if (!list.length) return;
    const st = fontSettings();
    list.empty();

    if (!st.list.length) {
        list.append($("<div class='aki-fonts-empty'>").text("No fonts yet. Import a file or add a Google Font above."));
    }

    st.list.forEach(f => {
        const row = $("<div class='aki-font-row'>").attr("data-id", f.id);
        const main = $("<div class='aki-font-main'>").append(
            $("<div class='aki-font-name'>").text(f.label).append(
                $("<span class='aki-font-tag'>").text(f.source === "css" ? "Google" : "Imported")
            ),
            $("<div class='aki-font-prev'>")
                .text("The quick brown fox jumps over the lazy dog 0123456789")
                .css("font-family", `"${f.css}", sans-serif`)
        );
        const btns = $("<div class='aki-font-btns'>").append(
            $("<div class='menu_button fa-solid fa-pencil' data-act='rename' title='Rename'></div>"),
            $("<div class='menu_button red_button fa-solid fa-trash-can' data-act='delete' title='Delete'></div>")
        );
        list.append(row.append(main, btns));
    });

    [["ui", "#aki_fonts_sel_ui"], ["chat", "#aki_fonts_sel_chat"], ["input", "#aki_fonts_sel_input"]].forEach(([key, sel]) => {
        const select = $(sel);
        if (!select.length) return;
        select.empty().append($("<option>").val("").text("Default"));
        st.list.forEach(f => select.append($("<option>").val(f.id).text(f.label)));
        select.val(fontById(st.apply[key]) ? st.apply[key] : "");
    });
}

async function fontsRename(id) {
    const f = fontById(id);
    if (!f) return;
    const name = await egoDialog({ title: "Rename font", input: true, value: f.label, okLabel: "Rename" });
    if (!name) return;
    f.label = name;
    save();
    fontsRender();
}

async function fontsDelete(id) {
    const f = fontById(id);
    if (!f) return;
    const st = fontSettings();
    const inUse = Object.values(st.apply).includes(id);
    const ok = await egoDialog({
        title: "Delete font?",
        message: inUse ? `"${f.label}" is in use and will go back to the default font.` : `"${f.label}" will be removed.`,
        okLabel: "Delete",
        danger: true,
    });
    if (!ok) return;

    st.list = st.list.filter(x => x.id !== id);
    Object.keys(st.apply).forEach(k => { if (st.apply[k] === id) st.apply[k] = ""; });
    save();

    if (f.source === "file" && f.path) {
        try {
            await fetch("/api/files/delete", { method: "POST", headers: fontHeaders(), body: JSON.stringify({ path: f.path }) });
        } catch (error) {
            console.warn(`[${extensionName}] Could not delete the font file:`, error);
        }
    }
    fontsApply();
    fontsRender();
}

function initFonts() {
    $(document).on("change", "#aki_fonts_file", async function () {
        const files = Array.from(this.files || []);
        this.value = "";
        await fontsImportFiles(files);
    });

    const addFromInput = async () => {
        const input = $("#aki_fonts_url");
        if (await fontsAddFromText(input.val())) input.val("");
    };
    $(document).on("click", "#aki_fonts_url_add", addFromInput);
    $(document).on("keydown", "#aki_fonts_url", (e) => {
        if (e.key === "Enter") { e.preventDefault(); addFromInput(); }
    });

    $(document).on("click", "#aki_fonts_list [data-act]", function () {
        const id = $(this).closest(".aki-font-row").attr("data-id");
        if ($(this).attr("data-act") === "rename") fontsRename(id);
        else fontsDelete(id);
    });

    [["ui", "#aki_fonts_sel_ui"], ["chat", "#aki_fonts_sel_chat"], ["input", "#aki_fonts_sel_input"]].forEach(([key, sel]) => {
        $(document).on("change", sel, function () {
            fontSettings().apply[key] = String($(this).val() || "");
            save();
            fontsApply();
        });
    });

    fontsApply();
    fontsRender();
}

/* ================================================================== */
/* FEATURE 8: Versions (several versions of one persona)              */
/* ================================================================== */
/* Each persona can hold several named versions of its description. The version that is
 * selected is the one SillyTavern actually uses: switching swaps the text into the normal
 * "Persona Description" box (so tokens, saving and prompts all work as usual). The other
 * versions are kept in this extension's settings, keyed by the persona's avatar file. */

const egoSettings = () => extension_settings[extensionName].alterEgos;
const egoEnabled = () => egoSettings().enabled !== false;
const egoDesc = () => $("#persona_description");

const EGO_HTML = `
    <div id="aki_ego_block">
        <div class="aego-head">
            <i class="fa-solid fa-masks-theater"></i>
            <span class="aego-title">Versions</span>
            <span class="aego-count"></span>
        </div>
        <div class="aego-label">Alternative versions</div>
        <select id="aki_ego_select" class="text_pole"></select>
        <div class="aego-btns">
            <div id="aki_ego_create" class="menu_button" title="Create a new, empty version"><i class="fa-solid fa-plus"></i> Create</div>
            <div id="aki_ego_dup" class="menu_button" title="Copy the current version"><i class="fa-solid fa-clone"></i> Duplicate</div>
            <div id="aki_ego_rename" class="menu_button" title="Rename the current version"><i class="fa-solid fa-pencil"></i> Rename</div>
            <div id="aki_ego_delete" class="menu_button red_button" title="Delete the current version"><i class="fa-solid fa-trash-can"></i> Delete</div>
        </div>
        <small class="aego-hint">The description below belongs to the selected ego.</small>
    </div>
`;

function egoAvatar() {
    const sel = $("#user_avatar_block .avatar-container.selected").first().attr("data-avatar-id");
    return sel || (ST.user_avatar ? String(ST.user_avatar) : "");
}

const egoStore = (avatar) => (avatar ? egoSettings().personas[avatar] || null : null);
const egoActive = (store) => store.list.find(e => e.id === store.active) || store.list[0];

// Creates the stored list for a persona the first time it is needed (the current text becomes "Original")
function egoEnsure(avatar) {
    const all = egoSettings().personas;
    if (!all[avatar]) {
        all[avatar] = {
            active: "main",
            list: [{ id: "main", name: "Original", description: String(egoDesc().val() || "") }],
        };
    }
    return all[avatar];
}

// Puts text into the real Persona Description box and lets SillyTavern save it
function egoSetText(text) {
    egoDesc().val(text).trigger("input");
}

function egoDialog({ title, message = "", input = false, value = "", okLabel = "OK", danger = false }) {
    return new Promise(resolve => {
        $("#aki_ego_overlay").remove();
        const ov = $(`
            <div id="aki_ego_overlay">
                <div class="aego-modal">
                    <h3></h3>
                    <p class="aego-msg"></p>
                    <input type="text" class="text_pole aego-input" maxlength="60" autocomplete="off" />
                    <div class="aego-actions">
                        <div class="menu_button aego-cancel">Cancel</div>
                        <div class="menu_button aego-ok"></div>
                    </div>
                </div>
            </div>
        `);
        ov.find("h3").text(title);
        ov.find(".aego-msg").text(message).toggle(!!message);
        ov.find(".aego-input").toggle(input).val(value);
        ov.find(".aego-ok").text(okLabel).toggleClass("red_button", danger);

        const done = (v) => { ov.remove(); resolve(v); };
        // SillyTavern closes unpinned side panels on any touch outside them, except on its own popups.
        // Without this, tapping our buttons would close the persona panel behind the dialog.
        ov.on("touchstart mousedown", (e) => e.stopPropagation());
        ov.on("click", (e) => { if (e.target.id === "aki_ego_overlay") done(null); });
        ov.find(".aego-cancel").on("click", () => done(null));
        ov.find(".aego-ok").on("click", () => done(input ? String(ov.find(".aego-input").val() || "").trim() : true));
        ov.find(".aego-input").on("keydown", (e) => {
            if (e.key === "Enter") { e.preventDefault(); ov.find(".aego-ok").trigger("click"); }
            else if (e.key === "Escape") done(null);
        });

        $("body").append(ov);
        if (input) setTimeout(() => ov.find(".aego-input").trigger("focus").trigger("select"), 60);
    });
}

function egoRender() {
    if (!egoEnabled()) {
        $("#aki_ego_block").remove();
        return;
    }

    let block = $("#aki_ego_block");
    if (!block.length) {
        block = $(EGO_HTML);
        const nickBlock = $("#aki_nick_persona").first();
        const anchor = nickBlock.length ? nickBlock : $("#persona_controls").first();
        if (anchor.length) {
            anchor.after(block);   // between the persona buttons and the description
        } else {
            const heading = egoDesc().prev("h4");
            if (!heading.length) return;   // persona panel not found
            heading.before(block);
        }
    }

    const store = egoStore(egoAvatar());
    const list = store ? store.list : [{ id: "main", name: "Original" }];
    const active = store ? egoActive(store).id : "main";

    const select = block.find("#aki_ego_select").empty();
    list.forEach(e => select.append($("<option>").val(e.id).text(e.name)));
    select.val(active);

    block.find(".aego-count").text(list.length > 1 ? `${list.length} versions` : "");
    block.find("#aki_ego_delete").toggleClass("aego-disabled", active === "main");
}

function egoSwitch(avatar, id) {
    const store = egoStore(avatar);
    if (!store) return;
    const next = store.list.find(e => e.id === id);
    if (!next || next.id === store.active) return;

    // remember whatever is in the box right now for the version we are leaving
    egoActive(store).description = String(egoDesc().val() || "");
    store.active = next.id;
    egoSetText(next.description || "");
    save();
    egoRender();
}

async function egoCreate() {
    const avatar = egoAvatar();
    if (!avatar) { toast("error", "No persona selected", "Versions"); return; }

    const name = await egoDialog({
        title: "New version",
        message: "Name this version. It starts with an empty description. Use Duplicate to start from a copy instead.",
        input: true,
        okLabel: "Create",
    });
    if (name === null) return;

    const store = egoEnsure(avatar);
    egoActive(store).description = String(egoDesc().val() || "");
    const ego = { id: uid(), name: name || "New ego", description: "" };
    store.list.push(ego);
    store.active = ego.id;
    egoSetText("");
    save();
    egoRender();
}

async function egoDuplicate() {
    const avatar = egoAvatar();
    if (!avatar) { toast("error", "No persona selected", "Versions"); return; }

    const store = egoEnsure(avatar);
    const current = egoActive(store);
    current.description = String(egoDesc().val() || "");

    const name = await egoDialog({
        title: "Duplicate version",
        message: `Copy "${current.name}" into a new version.`,
        input: true,
        value: `${current.name} copy`,
        okLabel: "Duplicate",
    });
    if (name === null) return;

    const ego = { id: uid(), name: name || `${current.name} copy`, description: current.description };
    store.list.push(ego);
    store.active = ego.id;
    egoSetText(ego.description);
    save();
    egoRender();
}

async function egoRename() {
    const avatar = egoAvatar();
    if (!avatar) { toast("error", "No persona selected", "Versions"); return; }

    const store = egoEnsure(avatar);
    const current = egoActive(store);
    const name = await egoDialog({
        title: "Rename version",
        input: true,
        value: current.name,
        okLabel: "Rename",
    });
    if (!name) return;   // cancelled or left empty

    current.name = name;
    save();
    egoRender();
}

async function egoDelete() {
    const store = egoStore(egoAvatar());
    if (!store || store.active === "main") {
        toast("info", "The original can't be deleted, but you can rename it.", "Versions");
        return;
    }
    const current = egoActive(store);
    const ok = await egoDialog({
        title: "Delete version?",
        message: `"${current.name}" will be removed. The original version comes back.`,
        okLabel: "Delete",
        danger: true,
    });
    if (!ok) return;

    store.list = store.list.filter(e => e.id !== current.id);
    const main = store.list.find(e => e.id === "main") || store.list[0];
    store.active = main.id;
    egoSetText(main.description || "");
    save();
    egoRender();
}

function initAlterEgo() {
    // keep the selected version in step with whatever you type in the description box
    $(document).on("input", "#persona_description", function () {
        const store = egoStore(egoAvatar());
        if (!store) return;
        const active = egoActive(store);
        const value = String($(this).val() || "");
        if (active.description !== value) {
            active.description = value;
            save();
        }
    });

    $(document).on("change", "#aki_ego_select", function () {
        egoSwitch(egoAvatar(), String($(this).val()));
    });
    $(document).on("click", "#aki_ego_create", egoCreate);
    $(document).on("click", "#aki_ego_dup", egoDuplicate);
    $(document).on("click", "#aki_ego_rename", egoRename);
    $(document).on("click", "#aki_ego_delete", egoDelete);

    const later = () => setTimeout(egoRender, 80);
    $(document).on("click", "#persona-management-button, #user_avatar_block .avatar-container", later);

    const { eventSource, event_types } = ST;
    if (eventSource && event_types) {
        if (event_types.PERSONA_CHANGED) eventSource.on(event_types.PERSONA_CHANGED, later);
        if (event_types.CHAT_CHANGED) eventSource.on(event_types.CHAT_CHANGED, later);
        if (event_types.PERSONA_DELETED) {
            eventSource.on(event_types.PERSONA_DELETED, (payload) => {
                const id = payload && typeof payload === "object" ? payload.avatarId : payload;
                if (id && egoSettings().personas[id]) {
                    delete egoSettings().personas[id];
                    save();
                }
                later();
            });
        }
    }

    egoRender();
}

/* ================================================================== */
/* FEATURE 7: Message bookmarks (star icon + star on bookmarked msgs)  */
/* ================================================================== */
/* The bookmark is stored on the message itself (message.aki_bookmark) so it is saved
 * with the chat file, follows the message when others are deleted, and survives swipes. */

const bmSettings = () => extension_settings[extensionName].bookmarks;
const bmEnabled = () => bmSettings().enabled !== false;
const bmIsOn = (mesId) => !!(getContext().chat && getContext().chat[mesId] && getContext().chat[mesId].aki_bookmark);

// Brings one message's toolbar icon and little star in line with its bookmark state
function bmApply(mes) {
    const mesId = Number(mes.attr("mesid"));
    if (Number.isNaN(mesId)) return;
    const on = bmIsOn(mesId);

    const btn = mes.find(".aki_bm_btn").first();
    if (btn.length && btn.hasClass("fa-solid") !== on) {
        btn.toggleClass("fa-solid", on)
            .toggleClass("fa-regular", !on)
            .toggleClass("aki_bm_on", on)
            .attr("title", on ? "Remove bookmark" : "Bookmark message");
    }

    const star = mes.find(".aki_bm_star");
    if (on && !star.length) {
        const el = $(`<span class="aki_bm_star fa-solid fa-star" title="Bookmarked"></span>`);
        const name = mes.find(".name_text").first();
        if (name.length) name.after(el);
        else mes.find(".ch_name").first().append(el);
    } else if (!on && star.length) {
        star.remove();
    } else if (on && star.length > 1) {
        star.slice(1).remove();
    }
}

async function bmToggle(mesId) {
    const ctx = getContext();
    const msg = ctx.chat && ctx.chat[mesId];
    if (!msg) return;

    if (msg.aki_bookmark) delete msg.aki_bookmark;
    else msg.aki_bookmark = true;
    bmApply($(`#chat .mes[mesid="${mesId}"]`));

    try {
        const saveChat = ctx.saveChat || ST.saveChatConditional || ST.saveChat;
        if (typeof saveChat === "function") await saveChat();
    } catch (error) {
        console.error(`[${extensionName}] Bookmark save failed:`, error);
        toast("error", "Could not save the bookmark. Check console.", "Bookmarks");
    }
}

/* ---------- "Bookmarks" entry in the magic wand menu + list of bookmarked messages ---------- */

function bmCloseModal() {
    $("#aki_bm_overlay").remove();
}

// Scrolls to a message (loading older messages first if needed) and flashes it
async function bmJump(mesId) {
    bmCloseModal();
    const find = () => $(`#chat .mes[mesid="${mesId}"]`);
    let el = find();

    if (!el.length) {
        // Older messages are not drawn until you scroll up, so let SillyTavern load them
        try {
            await delRunSlash(`/chat-jump ${mesId}`);
        } catch (error) {
            console.warn(`[${extensionName}] /chat-jump failed:`, error);
        }
        await new Promise(r => setTimeout(r, 450));
        el = find();
    }

    if (!el.length) {
        toast("warning", "That message isn't loaded yet. Scroll up in the chat, tap \u201cShow more messages\u201d, then try again.", "Bookmarks");
        return;
    }

    el[0].scrollIntoView({ behavior: "smooth", block: "center" });
    el.addClass("aki_bm_flash");
    setTimeout(() => el.removeClass("aki_bm_flash"), 2200);
}

function bmShowModal() {
    bmCloseModal();
    const chat = getContext().chat || [];
    const marked = [];
    chat.forEach((m, i) => { if (m && m.aki_bookmark) marked.push(i); });

    const overlay = $(`
        <div id="aki_bm_overlay">
            <div class="abm-modal">
                <div class="abm-head">
                    <h3><i class="fa-solid fa-star"></i> Bookmarks${marked.length ? ` (${marked.length})` : ""}</h3>
                    <button type="button" class="lib-mini lib-icon" id="aki_bm_close" title="Close"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div class="abm-list"></div>
            </div>
        </div>
    `);

    const list = overlay.find(".abm-list");
    if (!marked.length) {
        list.append($("<div class='abm-empty'>").text("No bookmarked messages in this chat yet. Tap the \u2606 icon in a message's toolbar to bookmark it."));
    } else {
        marked.forEach(i => {
            const m = chat[i];
            const preview = copyStripMarkdown(String(m.mes || "")).replace(/\s+/g, " ").slice(0, 160);
            const row = $("<div class='abm-row' tabindex='0'>").attr("data-mesid", i).append(
                $("<div class='abm-row-top'>").append(
                    $("<span class='abm-num'>").text(`#${i}`),
                    $("<span class='abm-name'>").text(m.name || "")
                ),
                $("<div class='abm-prev'>").text(preview || "(empty message)")
            );
            list.append(row);
        });
    }

    overlay.on("click", (e) => { if (e.target.id === "aki_bm_overlay") bmCloseModal(); });
    overlay.find("#aki_bm_close").on("click", bmCloseModal);
    overlay.on("click", ".abm-row", function () { bmJump(Number($(this).attr("data-mesid"))); });
    $("body").append(overlay);
}

// Keeps the "Bookmarks" item in the magic wand menu, right after Deslopper stats
function bmMenuPlace() {
    const menu = $("#extensionsMenu");
    if (!menu.length) return;

    if (!bmEnabled()) {
        $("#aki_bm_menu").remove();
        return;
    }

    let item = $("#aki_bm_menu");
    if (!item.length) {
        item = $(`
            <div id="aki_bm_menu" class="extension_container interactable" tabindex="0">
                <div class="list-group-item flex-container flexGap5 interactable" title="Show bookmarked messages in this chat">
                    <div class="fa-solid fa-star extensionsMenuExtensionButton"></div>
                    <span>Bookmarks</span>
                </div>
            </div>
        `);
    }

    const deslopper = menu.children().filter(function () {
        return this.id !== "aki_bm_menu" && /deslop/i.test($(this).text());
    }).first();

    if (deslopper.length) {
        if (!deslopper.next().is(item)) deslopper.after(item);
    } else if (!item.parent().is(menu) || !item.is(menu.children().last())) {
        menu.append(item);
    }
}

function initBookmarkMenu() {
    $(document).on("click", "#aki_bm_menu", function (e) {
        e.stopPropagation();
        bmShowModal();
        // close the wand menu if it is still open behind the list
        setTimeout(() => {
            if ($("#extensionsMenu").is(":visible")) $("#extensionsMenuButton").trigger("click");
        }, 150);
    });

    bmMenuPlace();

    const menu = document.getElementById("extensionsMenu");
    if (menu) {
        // other extensions add their items later, so re-check the position when the menu changes
        new MutationObserver(() => bmMenuPlace()).observe(menu, { childList: true });
    } else {
        console.warn(`[${extensionName}] #extensionsMenu not found, Bookmarks list entry will not appear`);
    }
}

function initBookmarks() {
    $(document).on("click", ".aki_bm_btn", function (e) {
        e.stopPropagation();
        const mesId = Number($(this).closest(".mes").attr("mesid"));
        if (Number.isNaN(mesId)) {
            toast("error", "Could not find message ID", "Bookmarks");
            return;
        }
        bmToggle(mesId);
    });
    toolbarAdd();   // the chat observer from initDeleteOptions keeps new messages in sync
    initBookmarkMenu();
}

/* ================================================================== */
/* FEATURE 3: Copy message (with or without markdown)                  */
/* ================================================================== */

function copyGetRaw(mesId) {
    const ctx = getContext();
    const msg = ctx.chat[mesId];
    if (!msg) return "";
    let text = String(msg.mes ?? "");
    try {
        if (typeof ctx.substituteParams === "function") text = ctx.substituteParams(text);
    } catch (e) { /* keep unsubstituted text */ }
    return text;
}

function copyStripMarkdown(text) {
    return text
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/?(?:i|b|em|strong|u|s|p|span|div|q)(?:\s[^>]*)?>/gi, "")
        .replace(/```[^\n]*\n?([\s\S]*?)```/g, "$1")
        .replace(/`([^`\n]+)`/g, "$1")
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/^\s{0,3}#{1,6}\s+/gm, "")
        .replace(/^\s{0,3}>\s?/gm, "")
        .replace(/\*\*\*(.+?)\*\*\*/gs, "$1")
        .replace(/\*\*(.+?)\*\*/gs, "$1")
        .replace(/\*(.+?)\*/gs, "$1")
        .replace(/(^|\W)__(.+?)__(?=\W|$)/gs, "$1$2")
        .replace(/(^|\W)_(.+?)_(?=\W|$)/gs, "$1$2")
        .replace(/~~(.+?)~~/gs, "$1")
        .trim();
}

async function copyToClipboard(text) {
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch (e) { /* fall through to the fallback */ }

    try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.top = "0";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, text.length);
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        return ok;
    } catch (e) {
        return false;
    }
}

async function copyDo(mesId, withMarkdown) {
    const raw = copyGetRaw(mesId);
    if (!raw.trim()) {
        toast("warning", "This message is empty.", "Copy Message");
        return;
    }
    const text = withMarkdown ? raw : copyStripMarkdown(raw);
    const ok = await copyToClipboard(text);
    if (ok) toast("success", withMarkdown ? "Copied (with markdown)" : "Copied (without markdown)", "Copy Message");
    else toast("error", "Couldn't copy. Your browser blocked clipboard access.", "Copy Message");
}

function copyCloseModal() {
    $("#aki_copy_overlay").remove();
}

function copyShowModal(mesId) {
    copyCloseModal();

    const overlay = $(`
        <div id="aki_copy_overlay">
            <div class="mdo-modal">
                <h3>Copy message #${mesId}</h3>
                <div class="mdo-buttons">
                    <div id="aki_copy_md" class="menu_button">Copy with markdown</div>
                    <div id="aki_copy_plain" class="menu_button">Copy without markdown</div>
                    <div id="aki_copy_cancel" class="menu_button">Cancel</div>
                </div>
            </div>
        </div>
    `);

    overlay.on("click", (e) => { if (e.target.id === "aki_copy_overlay") copyCloseModal(); });
    overlay.find("#aki_copy_cancel").on("click", copyCloseModal);
    overlay.find("#aki_copy_md").on("click", async () => { copyCloseModal(); await copyDo(mesId, true); });
    overlay.find("#aki_copy_plain").on("click", async () => { copyCloseModal(); await copyDo(mesId, false); });

    $("body").append(overlay);
}

function initCopyOptions() {
    $(document).on("click", ".aki_copy_btn", function (e) {
        e.stopPropagation();
        const mesId = Number($(this).closest(".mes").attr("mesid"));
        if (Number.isNaN(mesId)) {
            toast("error", "Could not find message ID", "Copy Message");
            return;
        }
        copyShowModal(mesId);
    });
    toolbarAdd();
}

function initDeleteOptions() {
    // Delegated click so it works for every message, old and new
    $(document).on("click", ".mdo_delete_btn", function (e) {
        e.stopPropagation();
        const mesId = Number($(this).closest(".mes").attr("mesid"));
        if (Number.isNaN(mesId)) {
            toast("error", "Could not find message ID", "Delete Options");
            return;
        }
        delShowModal(mesId);
    });

    toolbarAdd();

    const chat = document.getElementById("chat");
    if (chat) {
        new MutationObserver(() => toolbarAdd()).observe(chat, { childList: true, subtree: true });
    } else {
        console.warn(`[${extensionName}] #chat not found, delete icons will not appear on new messages`);
    }
}

/* ================================================================== */
/* FEATURE 4: Character folders (button beside the search icon)        */
/* ================================================================== */

const fldSettings = () => extension_settings[extensionName].folders;
const fldEnabled = () => fldSettings().enabled !== false;

let fldViewId = null;      // folder currently open in the viewer
let fldEditId = null;      // folder being edited (null = new folder)
let fldSelected = new Set();
let fldMarkQueued = false;

function fldChars() {
    const chars = getContext().characters;
    return Array.isArray(chars) ? chars : [];
}

function fldAvatarUrl(avatar) {
    try {
        if (typeof ST.getThumbnailUrl === "function") return ST.getThumbnailUrl("avatar", avatar);
    } catch (e) { /* use fallback */ }
    return `/thumbnail?type=avatar&file=${encodeURIComponent(avatar)}`;
}

function fldFind(id) {
    return fldSettings().list.find(f => f.id === id);
}

// Cards of a folder that still exist, sorted by name
function fldCards(folder) {
    const byAvatar = new Map(fldChars().map(c => [c.avatar, c]));
    return folder.chars
        .map(a => byAvatar.get(a))
        .filter(Boolean)
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

function fldBuildUI() {
    const html = `
    <div id="fld_overlay" class="sn-overlay">
        <div class="sn-sheet">
            <div class="sn-handle" id="fld_handle"></div>
            <div class="sn-head"><h2>Folders</h2></div>
            <p class="sn-sub">Group your character cards. Tap a folder to open it.</p>
            <div class="sn-tpl-actions">
                <button type="button" class="sn-pill sn-pill-main" id="fld_new"><i class="fa-solid fa-folder-plus"></i> Create folder</button>
            </div>
            <div class="sn-tpl-box"><div class="sn-tpl-list" id="fld_list"></div></div>
            <button type="button" class="sn-btn sn-big" id="fld_close" style="margin-top:18px">Close</button>
        </div>
    </div>

    <div id="fld_view_overlay" class="sn-overlay sn-overlay-2">
        <div class="sn-sheet">
            <div class="sn-handle" id="fld_view_handle"></div>
            <div class="sn-head"><h2 id="fld_view_title">Folder</h2></div>
            <p class="sn-sub" id="fld_view_sub"></p>
            <div class="sn-tpl-box"><div class="sn-tpl-list" id="fld_view_list"></div></div>
            <div class="sn-footer-btns" style="margin-top:18px">
                <button type="button" class="sn-btn sn-big sn-use" id="fld_view_edit"><i class="fa-solid fa-pen"></i> Edit folder</button>
                <button type="button" class="sn-btn sn-big" id="fld_view_close">Back</button>
            </div>
        </div>
    </div>

    <div id="fld_edit_overlay" class="sn-overlay sn-overlay-3">
        <div class="sn-sheet">
            <div class="sn-handle" id="fld_edit_handle"></div>
            <div class="sn-head"><h2 id="fld_edit_title">New folder</h2></div>
            <div class="sn-label">Folder name</div>
            <input type="text" id="fld_edit_name" class="sn-input" maxlength="60" placeholder="e.g. Favorites" />
            <div class="sn-label">Choose cards</div>
            <div class="sn-tpl-actions" style="margin-bottom:12px">
                <button type="button" class="sn-pill" id="fld_sel_shown">Select shown</button>
                <button type="button" class="sn-pill" id="fld_sel_clear">Clear</button>
            </div>
            <div class="sn-tpl-box">
                <div class="sn-search">
                    <i class="fa-solid fa-magnifying-glass"></i>
                    <input type="text" id="fld_edit_search" placeholder="Search cards…" />
                </div>
                <div class="sn-tpl-list" id="fld_edit_list"></div>
            </div>
            <div class="sn-status" id="fld_edit_count"></div>
            <div class="sn-footer-btns">
                <button type="button" class="sn-btn sn-big sn-use" id="fld_edit_save"><i class="fa-solid fa-check"></i> Save</button>
                <button type="button" class="sn-btn sn-big" id="fld_edit_cancel">Cancel</button>
            </div>
        </div>
    </div>`;
    $("body").append(html);

    // Taps inside our sheets must not reach SillyTavern, otherwise it treats them as
    // "clicked outside" and closes the Character Management panel behind the sheet.
    $("#fld_overlay, #fld_view_overlay, #fld_edit_overlay").on(
        "click mousedown mouseup pointerdown pointerup",
        e => e.stopPropagation()
    );
}

/* ---------- Rendering ---------- */

function fldRenderList() {
    const list = $("#fld_list").empty();
    const folders = fldSettings().list.slice().sort((a, b) => a.name.localeCompare(b.name));

    if (!folders.length) {
        list.append($("<div class='sn-empty'>").text("No folders yet. Tap “Create folder” to make one."));
        return;
    }

    folders.forEach(f => {
        const count = fldCards(f).length;
        const row = $("<div class='sn-tpl-row'>").attr("data-id", f.id);
        row.append($("<div class='sn-tpl-ico'><i class='fa-solid fa-folder'></i></div>"));
        row.append(
            $("<div class='sn-tpl-body'>").append(
                $("<div class='sn-tpl-name'>").text(f.name),
                $("<div class='sn-tpl-prev'>").text(`${count} ${count === 1 ? "card" : "cards"}`)
            )
        );
        row.append(
            $("<div class='sn-tpl-btns'>").append(
                $("<button type='button' class='sn-circle fld-edit' title='Edit'><i class='fa-solid fa-pen'></i></button>"),
                $("<button type='button' class='sn-circle fld-del' title='Delete folder'><i class='fa-solid fa-trash'></i></button>")
            )
        );
        list.append(row);
    });
}

function fldRenderView() {
    const f = fldFind(fldViewId);
    if (!f) {
        closeOverlay("#fld_view_overlay");
        return;
    }
    const cards = fldCards(f);
    $("#fld_view_title").text(f.name);
    $("#fld_view_sub").text(`${cards.length} ${cards.length === 1 ? "card" : "cards"} · tap one to open its chat`);

    const list = $("#fld_view_list").empty();
    if (!cards.length) {
        list.append($("<div class='sn-empty'>").text("This folder is empty. Tap “Edit folder” to add cards."));
        return;
    }
    cards.forEach(c => {
        const row = $("<div class='sn-tpl-row fld-card'>").attr("data-av", c.avatar);
        row.append($("<img class='ft-ava' loading='lazy' alt=''>").attr("src", fldAvatarUrl(c.avatar)));
        row.append($("<div class='sn-tpl-body'>").append($("<div class='sn-tpl-name'>").text(c.name)));
        row.append($("<i class='fa-solid fa-chevron-right ft-chev'></i>"));
        list.append(row);
    });
}

function fldShownInPicker() {
    const q = String($("#fld_edit_search").val() || "").trim().toLowerCase();
    return fldChars()
        .slice()
        .sort((a, b) => String(a.name).localeCompare(String(b.name)))
        .filter(c => !q || String(c.name).toLowerCase().includes(q));
}

function fldRenderPicker() {
    const list = $("#fld_edit_list").empty();
    const shown = fldShownInPicker();

    if (!shown.length) {
        list.append($("<div class='sn-empty'>").text("No cards match your search."));
    }
    shown.forEach(c => {
        const on = fldSelected.has(c.avatar);
        const row = $("<div class='sn-tpl-row fld-pick'>").attr("data-av", c.avatar).toggleClass("sn-selected", on);
        row.append($("<img class='ft-ava' loading='lazy' alt=''>").attr("src", fldAvatarUrl(c.avatar)));
        row.append($("<div class='sn-tpl-body'>").append($("<div class='sn-tpl-name'>").text(c.name)));
        row.append($(`<i class="ft-check ${on ? "fa-solid fa-square-check" : "fa-regular fa-square"}"></i>`));
        list.append(row);
    });
    const n = fldSelected.size;
    $("#fld_edit_count").text(`${n} ${n === 1 ? "card" : "cards"} selected`);
}

/* ---------- Actions ---------- */

function fldCloseAll() {
    closeOverlay("#fld_edit_overlay");
    closeOverlay("#fld_view_overlay");
    closeOverlay("#fld_overlay");
}

function fldOpenList() {
    fldRenderList();
    openOverlay("#fld_overlay");
}

function fldOpenFolder(id) {
    fldViewId = id;
    fldRenderView();
    openOverlay("#fld_view_overlay");
}

function fldOpenEditor(id) {
    fldEditId = id || null;
    const f = id ? fldFind(id) : null;
    $("#fld_edit_title").text(f ? "Edit folder" : "New folder");
    $("#fld_edit_name").val(f ? f.name : "");
    $("#fld_edit_search").val("");
    fldSelected = new Set(f ? f.chars : []);
    fldRenderPicker();
    openOverlay("#fld_edit_overlay");
}

function fldSaveEditor() {
    const name = String($("#fld_edit_name").val() || "").trim();
    if (!name) {
        toast("warning", "Give the folder a name.", "Folders");
        return;
    }
    const chars = Array.from(fldSelected);
    const s = fldSettings();

    if (fldEditId) {
        const f = fldFind(fldEditId);
        if (f) { f.name = name; f.chars = chars; }
    } else {
        s.list.push({ id: uid(), name, chars, created: Date.now() });
    }

    save();
    closeOverlay("#fld_edit_overlay");
    fldRenderList();
    if ($("#fld_view_overlay").hasClass("sn-open")) fldRenderView();
    fldMarkList();
    toast("success", fldEditId ? "Folder updated" : "Folder created", "Folders");
}

function fldDelete(id) {
    const f = fldFind(id);
    if (!f) return;
    if (!window.confirm(`Delete the folder “${f.name}”? Your character cards are NOT deleted.`)) return;
    const s = fldSettings();
    s.list = s.list.filter(x => x.id !== id);
    if (fldViewId === id) closeOverlay("#fld_view_overlay");
    save();
    fldRenderList();
    fldMarkList();
}

async function fldOpenCharacter(avatar) {
    const chid = fldChars().findIndex(c => c.avatar === avatar);
    if (chid < 0) {
        toast("error", "Character not found.", "Folders");
        return;
    }
    fldCloseAll();

    try {
        if (typeof ST.selectCharacterById === "function") {
            // RedBird's layout goes straight to the chat, so don't pop SillyTavern's card editor there
            if (rbtShellOn()) await ST.selectCharacterById(String(chid));
            else await ST.selectCharacterById(String(chid), { switchMenu: true });
        } else {
            const el = $(`#rm_print_characters_block .character_select[chid="${chid}"]`).first();
            if (!el.length) {
                toast("error", "Couldn't open this card.", "Folders");
                return;
            }
            el.trigger("click");
        }
    } catch (error) {
        console.error(`[${extensionName}] selectCharacterById failed:`, error);
    }

    if (!rbtShellOn()) fldShowEditor();
}

// Land on the character card editor, with the Character Management panel open
function fldShowEditor() {
    setTimeout(() => {
        const panel = $("#right-nav-panel");
        if (panel.length && !panel.is(":visible")) {
            $("#rightNavDrawerIcon").trigger("click");
        }
        const editor = $("#rm_ch_create_block");
        if (editor.length && !editor.is(":visible")) {
            $("#rm_button_selected_ch").trigger("click");
        }
    }, 250);
}

/* ---------- Optional: hide foldered cards from the main list ---------- */

function fldMarkList() {
    const inFolder = new Set();
    fldSettings().list.forEach(f => f.chars.forEach(a => inFolder.add(a)));
    const chars = fldChars();

    $("#rm_print_characters_block .character_select").each(function () {
        const chid = $(this).attr("chid") ?? $(this).attr("data-chid");
        const avatar = chars[chid]?.avatar;
        $(this).toggleClass("aki-in-folder", !!avatar && inFolder.has(avatar));
    });

    // RedBird's character cards have no avatar attribute, so read it from the thumbnail address
    $(".rbt-hcard").each(function () {
        const src = $(this).find(".rbt-hcard-img").attr("src") || "";
        let file = "";
        try { file = new URL(src, location.href).searchParams.get("file") || ""; } catch (e) { /* not a thumbnail address */ }
        $(this).toggleClass("aki-in-folder", !!file && inFolder.has(file));
    });

    // While searching, show everything so nothing is "lost" inside a folder
    const searching = String($("#character_search_bar").val() || "").trim().length > 0
        || String($(".rbt-home-search input").val() || "").trim().length > 0;
    $("body").toggleClass("aki-hide-foldered", fldEnabled() && !!fldSettings().hideInList && !searching);
}

function fldQueueMark() {
    if (fldMarkQueued) return;
    fldMarkQueued = true;
    requestAnimationFrame(() => {
        fldMarkQueued = false;
        fldMarkList();
    });
}

/* ---------- The folder button (beside the search icon) ---------- */

function fldInsertButton() {
    if ($("#aki_folder_btn").length) return true;

    const btn = $(
        `<div id="aki_folder_btn" class="menu_button fa-solid fa-folder faSmallFontSquareFix interactable" title="Character folders" tabindex="0"></div>`
    );

    let where = null;
    const form = $("#form_character_search_form").first();
    const bar = $("#character_search_bar").first();
    const icon = $("#rm_characters_block .fa-magnifying-glass, #rm_characters_block .fa-search").first();

    if (form.length) {
        form.before(btn);
        where = "search form";
    } else if (bar.length) {
        const f = bar.closest("form");
        (f.length ? f : bar).before(btn);
        where = "search bar";
    } else if (icon.length) {
        const p = icon.parent();
        if (p.is("#rm_characters_block")) icon.before(btn);
        else p.before(btn);
        where = "search icon";
    } else if ($("#character_sort_order").length) {
        $("#character_sort_order").after(btn);
        where = "sort dropdown";
    }

    if (!where) return false;
    console.log(`[${extensionName}] Folder button placed next to: ${where}`);
    btn.toggleClass("sn-hidden", !fldEnabled());
    return true;
}

function fldInsertFallback() {
    if ($("#aki_folder_btn").length) return;
    const btn = $(
        `<div id="aki_folder_btn" class="menu_button fa-solid fa-folder faSmallFontSquareFix interactable" title="Character folders" tabindex="0"></div>`
    );
    const block = $("#rm_characters_block").first();
    if (!block.length) {
        console.warn(`[${extensionName}] Could not find the character panel for the folder button`);
        return;
    }
    block.prepend(btn);
    btn.toggleClass("sn-hidden", !fldEnabled());
    toast("warning", "Couldn't find the search bar, so the folder button is at the top of the character panel.", "Folders");
}

function fldRefresh() {
    $("#aki_folder_btn").toggleClass("sn-hidden", !fldEnabled());
    if (!fldEnabled()) fldCloseAll();
    fldMarkList();
    rbtSync();
}

/* ---------- Events ---------- */

function fldBind() {
    $(document).on("click", "#aki_folder_btn", e => {
        e.stopPropagation();
        fldOpenList();
    });

    // Folder list sheet
    $("#fld_overlay").on("click", e => { if (e.target.id === "fld_overlay") closeOverlay("#fld_overlay"); });
    $("#fld_handle, #fld_close").on("click", () => closeOverlay("#fld_overlay"));
    $("#fld_new").on("click", () => fldOpenEditor(null));
    $("#fld_list").on("click", ".sn-tpl-row", function () {
        fldOpenFolder(String($(this).attr("data-id")));
    });
    $("#fld_list").on("click", ".fld-edit", function (e) {
        e.stopPropagation();
        fldOpenEditor(String($(this).closest(".sn-tpl-row").attr("data-id")));
    });
    $("#fld_list").on("click", ".fld-del", function (e) {
        e.stopPropagation();
        fldDelete(String($(this).closest(".sn-tpl-row").attr("data-id")));
    });

    // Folder viewer sheet
    $("#fld_view_overlay").on("click", e => { if (e.target.id === "fld_view_overlay") closeOverlay("#fld_view_overlay"); });
    $("#fld_view_handle, #fld_view_close").on("click", () => closeOverlay("#fld_view_overlay"));
    $("#fld_view_edit").on("click", () => { if (fldViewId) fldOpenEditor(fldViewId); });
    $("#fld_view_list").on("click", ".fld-card", function () {
        fldOpenCharacter(String($(this).attr("data-av")));
    });

    // Editor / multiselect sheet
    $("#fld_edit_overlay").on("click", e => { if (e.target.id === "fld_edit_overlay") closeOverlay("#fld_edit_overlay"); });
    $("#fld_edit_handle, #fld_edit_cancel").on("click", () => closeOverlay("#fld_edit_overlay"));
    $("#fld_edit_search").on("input", fldRenderPicker);
    $("#fld_edit_save").on("click", fldSaveEditor);
    $("#fld_sel_shown").on("click", () => {
        fldShownInPicker().forEach(c => fldSelected.add(c.avatar));
        fldRenderPicker();
    });
    $("#fld_sel_clear").on("click", () => {
        fldSelected.clear();
        fldRenderPicker();
    });
    $("#fld_edit_list").on("click", ".fld-pick", function () {
        const av = String($(this).attr("data-av"));
        if (fldSelected.has(av)) fldSelected.delete(av);
        else fldSelected.add(av);
        // Update just this row so the list doesn't jump while scrolling
        const on = fldSelected.has(av);
        $(this).toggleClass("sn-selected", on);
        $(this).find(".ft-check").attr("class", `ft-check ${on ? "fa-solid fa-square-check" : "fa-regular fa-square"}`);
        const n = fldSelected.size;
        $("#fld_edit_count").text(`${n} ${n === 1 ? "card" : "cards"} selected`);
    });

    // Escape closes the top-most folder sheet
    $(document).on("keydown", e => {
        if (e.key !== "Escape") return;
        if ($("#fld_edit_overlay").hasClass("sn-open")) closeOverlay("#fld_edit_overlay");
        else if ($("#fld_view_overlay").hasClass("sn-open")) closeOverlay("#fld_view_overlay");
        else if ($("#fld_overlay").hasClass("sn-open")) closeOverlay("#fld_overlay");
    });

    // Keep the optional "hide foldered cards" marks up to date
    $(document).on("input", "#character_search_bar", fldQueueMark);
    const block = document.getElementById("rm_print_characters_block");
    if (block) {
        new MutationObserver(fldQueueMark).observe(block, { childList: true, subtree: true });
    }
}

function initFolders() {
    fldBuildUI();
    fldBind();

    if (!fldInsertButton()) {
        // The character panel may not be ready yet, try again for a few seconds
        let tries = 0;
        const timer = setInterval(() => {
            tries++;
            if (fldInsertButton()) {
                clearInterval(timer);
            } else if (tries >= 8) {
                clearInterval(timer);
                fldInsertFallback();
            }
        }, 800);
    }

    fldRefresh();
}

/* ================================================================== */
/* FEATURE 5: Enlarge avatar (floating, draggable, resizable image)    */
/* ================================================================== */
/* Performance notes:
 *  - While you touch it, only `transform` changes (GPU only, no layout / repaint),
 *    applied once per animation frame.
 *  - The size is "committed" (real width/height) when the gesture ends, so it stays sharp.
 *  - Huge images are shrunk once on open so the phone isn't pushing a 4000px texture around.
 *  - Position is stored in localStorage, so no settings file is written to the server.
 */

const zoomSettings = () => extension_settings[extensionName].avatarZoom;
const zoomEnabled = () => zoomSettings().enabled !== false;

const ZOOM_KEY = `${extensionName}:avatar-zoom`;
const ZOOM_MAX_TEXTURE = 2048;   // longest side of the picture we keep in memory

const zs = {
    el: null,
    img: null,
    cx: 0, cy: 0,        // centre of the image on screen
    w: 300,              // current width in px (height follows the image ratio)
    rot: 0,              // rotation in radians
    ratio: 1,            // height / width of the loaded image
    baseW: 0,            // width the element is really laid out at
    sizedW: 0,
    sizedRatio: 0,
    placed: false,
    pointers: new Map(),
    gesture: null,
    tap: null,
    lastTap: 0,
    raf: 0,
    wheelTimer: 0,
    token: 0,
    blobUrl: null,
};

const zClampNum = (v, min, max) => Math.min(max, Math.max(min, v));

// Thumbnails are small. Ask the server for the full-size picture instead.
function zFullUrl(src) {
    try {
        const u = new URL(src, location.href);
        if (/\/thumbnail$/.test(u.pathname)) {
            const type = u.searchParams.get("type");
            const file = u.searchParams.get("file");
            const base = u.origin + u.pathname.replace(/thumbnail$/, "");
            if (file && type === "avatar") return `${base}characters/${encodeURIComponent(file)}`;
            if (file && type === "persona") return `${base}User%20Avatars/${encodeURIComponent(file)}`;
        }
    } catch (e) { /* use the original src */ }
    return src;
}

/* ---------- Drawing ---------- */

// commit = true: also set the real width/height (crisp). Otherwise transform only (fast).
function zApply(commit) {
    const el = zs.el;
    if (!el) return;

    if (commit || !zs.baseW) zs.baseW = zs.w;
    const baseH = zs.baseW * zs.ratio;

    if (zs.sizedW !== zs.baseW || zs.sizedRatio !== zs.ratio) {
        el.style.width = `${zs.baseW}px`;
        el.style.height = `${baseH}px`;
        zs.sizedW = zs.baseW;
        zs.sizedRatio = zs.ratio;
    }

    const s = zs.w / zs.baseW;
    el.style.transform =
        `translate3d(${zs.cx - zs.baseW / 2}px, ${zs.cy - baseH / 2}px, 0) rotate(${zs.rot}rad) scale(${s})`;
}

function zSchedule() {
    if (zs.raf) return;
    zs.raf = requestAnimationFrame(() => {
        zs.raf = 0;
        zApply(false);
    });
}

function zLimit() {
    const big = Math.max(window.innerWidth, window.innerHeight) * 3;
    zs.w = zClampNum(zs.w, 70, big);
    // keep the centre on screen so the picture can always be grabbed
    zs.cx = zClampNum(zs.cx, 0, window.innerWidth);
    zs.cy = zClampNum(zs.cy, 0, window.innerHeight);
}

function zDefaultPlace() {
    const maxW = Math.min(window.innerWidth * 0.78, 460);
    const maxH = window.innerHeight * 0.6;
    let w = maxW;
    if (w * zs.ratio > maxH) w = maxH / zs.ratio;
    zs.w = Math.max(120, w);
    zs.rot = 0;
    zs.cx = window.innerWidth / 2;
    zs.cy = window.innerHeight * 0.4;
}

/* ---------- Remember position (browser only, no server write) ---------- */

function zSave() {
    try {
        localStorage.setItem(ZOOM_KEY, JSON.stringify({
            cx: Math.round(zs.cx),
            cy: Math.round(zs.cy),
            w: Math.round(zs.w),
            rot: Number(zs.rot.toFixed(4)),
        }));
    } catch (e) { /* storage unavailable, ignore */ }
}

function zLoadSaved() {
    try {
        const v = JSON.parse(localStorage.getItem(ZOOM_KEY) || "null");
        if (v && v.w > 0 && Number.isFinite(v.cx) && Number.isFinite(v.cy)) return v;
    } catch (e) { /* ignore */ }
    return null;
}

function zCommit() {
    zLimit();
    zApply(true);
    zSave();
}

function zReset() {
    zDefaultPlace();
    zCommit();
}

function zClose() {
    zs.token++;                       // cancels any image that is still loading
    if (zs.raf) cancelAnimationFrame(zs.raf);
    zs.raf = 0;
    if (zs.el) zs.el.remove();
    if (zs.blobUrl) URL.revokeObjectURL(zs.blobUrl);
    zs.blobUrl = null;
    zs.el = null;
    zs.img = null;
    zs.placed = false;
    zs.baseW = 0;
    zs.sizedW = 0;
    zs.sizedRatio = 0;
    zs.pointers.clear();
    zs.gesture = null;
    zs.tap = null;
}

/* ---------- Gestures: 1 finger drags, 2 fingers resize + rotate ---------- */

function zBeginGesture() {
    const pts = Array.from(zs.pointers.values());
    if (pts.length >= 2) {
        const [a, b] = pts;
        zs.gesture = {
            type: "pinch",
            dist: Math.hypot(b.x - a.x, b.y - a.y) || 1,
            ang: Math.atan2(b.y - a.y, b.x - a.x),
            mx: (a.x + b.x) / 2,
            my: (a.y + b.y) / 2,
            w: zs.w, rot: zs.rot, cx: zs.cx, cy: zs.cy,
        };
    } else if (pts.length === 1) {
        zs.gesture = { type: "drag", x: pts[0].x, y: pts[0].y, cx: zs.cx, cy: zs.cy };
    } else {
        zs.gesture = null;
    }
}

function zMoveGesture() {
    const g = zs.gesture;
    if (!g) return;
    const pts = Array.from(zs.pointers.values());

    if (g.type === "pinch" && pts.length >= 2) {
        const [a, b] = pts;
        const dist = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        zs.w = g.w * (dist / g.dist);
        zs.rot = g.rot + (ang - g.ang);
        zs.cx = g.cx + ((a.x + b.x) / 2 - g.mx);
        zs.cy = g.cy + ((a.y + b.y) / 2 - g.my);
    } else if (g.type === "drag" && pts.length === 1) {
        zs.cx = g.cx + (pts[0].x - g.x);
        zs.cy = g.cy + (pts[0].y - g.y);
    }
    zLimit();
    zSchedule();   // one paint per frame, however many touch events arrive
}

function zBindGestures(el) {
    el.addEventListener("pointerdown", e => {
        if (e.target.closest(".aki-zoom-x")) return;
        e.preventDefault();
        try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        zs.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        zs.tap = zs.pointers.size === 1 ? { x: e.clientX, y: e.clientY, t: Date.now() } : null;
        zBeginGesture();
    });

    el.addEventListener("pointermove", e => {
        if (!zs.pointers.has(e.pointerId)) return;
        zs.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (zs.tap && Math.hypot(e.clientX - zs.tap.x, e.clientY - zs.tap.y) > 8) zs.tap = null;
        zMoveGesture();
    });

    const end = e => {
        if (!zs.pointers.has(e.pointerId)) return;
        const wasSingle = zs.pointers.size === 1;
        zs.pointers.delete(e.pointerId);

        // Double-tap resets size, rotation and position
        let didReset = false;
        if (wasSingle && e.type === "pointerup" && zs.tap && Date.now() - zs.tap.t < 350) {
            const now = Date.now();
            if (now - zs.lastTap < 350) {
                zs.lastTap = 0;
                zReset();
                didReset = true;
            } else {
                zs.lastTap = now;
            }
        }
        zs.tap = null;

        zBeginGesture();
        if (zs.pointers.size === 0 && !didReset) zCommit();   // crisp size + remember spot
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);

    // Desktop: wheel resizes, Shift + wheel rotates
    el.addEventListener("wheel", e => {
        e.preventDefault();
        if (e.shiftKey) zs.rot += -e.deltaY * 0.002;
        else zs.w *= Math.exp(-e.deltaY * 0.0015);
        zLimit();
        zSchedule();
        clearTimeout(zs.wheelTimer);
        zs.wheelTimer = setTimeout(zCommit, 200);
    }, { passive: false });
}

/* ---------- The floating picture ---------- */

function zEnsureEl() {
    if (zs.el) return;
    const el = document.createElement("div");
    el.id = "aki_zoom";
    el.className = "aki-zoom";

    const img = document.createElement("img");
    img.className = "aki-zoom-img";
    img.draggable = false;
    img.decoding = "async";
    img.alt = "";

    const x = document.createElement("div");
    x.className = "aki-zoom-x";
    x.title = "Close";
    x.innerHTML = '<i class="fa-solid fa-xmark"></i>';
    x.addEventListener("click", e => {
        e.stopPropagation();
        zClose();
    });

    el.append(img, x);
    document.body.appendChild(el);
    zs.el = el;
    zs.img = img;
    zBindGestures(el);
}

// Loads the picture, shrinking it first if it's huge (keeps the GPU texture small)
function zLoadScaled(url) {
    return new Promise((resolve, reject) => {
        const pre = new Image();
        pre.decoding = "async";
        pre.onerror = () => reject(new Error("image failed to load"));
        pre.onload = () => {
            const nw = pre.naturalWidth || 1;
            const nh = pre.naturalHeight || 1;
            const ratio = nh / nw;
            const longest = Math.max(nw, nh);

            if (longest <= ZOOM_MAX_TEXTURE) {
                resolve({ src: url, ratio, blobUrl: null });
                return;
            }
            try {
                const k = ZOOM_MAX_TEXTURE / longest;
                const c = document.createElement("canvas");
                c.width = Math.max(1, Math.round(nw * k));
                c.height = Math.max(1, Math.round(nh * k));
                c.getContext("2d").drawImage(pre, 0, 0, c.width, c.height);
                c.toBlob(blob => {
                    if (!blob) {
                        resolve({ src: url, ratio, blobUrl: null });
                        return;
                    }
                    const blobUrl = URL.createObjectURL(blob);
                    resolve({ src: blobUrl, ratio, blobUrl });
                }, "image/webp", 0.92);
            } catch (e) {
                resolve({ src: url, ratio, blobUrl: null });
            }
        };
        pre.src = url;
    });
}

async function zShow(url, fallback) {
    zEnsureEl();
    const token = ++zs.token;
    zs.el.classList.remove("aki-zoom-on");

    let result = null;
    try {
        result = await zLoadScaled(url);
    } catch (e) {
        if (fallback && fallback !== url) {
            try { result = await zLoadScaled(fallback); } catch (e2) { /* handled below */ }
        }
    }

    if (token !== zs.token || !zs.el) {
        // closed or replaced while loading
        if (result && result.blobUrl) URL.revokeObjectURL(result.blobUrl);
        return;
    }
    if (!result) {
        toast("error", "Couldn't load this image.", "Avatar Zoom");
        zClose();
        return;
    }

    if (zs.blobUrl) URL.revokeObjectURL(zs.blobUrl);
    zs.blobUrl = result.blobUrl;
    zs.ratio = result.ratio || 1;

    zs.img.onload = () => {
        if (token !== zs.token || !zs.el) return;
        if (!zs.placed) {
            const saved = zLoadSaved();
            if (saved) {
                zs.w = saved.w; zs.cx = saved.cx; zs.cy = saved.cy; zs.rot = saved.rot || 0;
            } else {
                zDefaultPlace();
            }
            zs.placed = true;
        }
        zLimit();
        zApply(true);
        zs.el.classList.add("aki-zoom-on");
    };
    zs.img.src = result.src;
}

// Capture phase, so SillyTavern's own avatar click handlers don't also run
function zOnClick(e) {
    if (!zoomEnabled()) return;
    const t = e.target;
    if (!(t instanceof Element)) return;
    const holder = t.closest("#chat .mes .avatar");
    if (!holder) return;
    const img = t.tagName === "IMG" ? t : holder.querySelector("img");
    if (!img || !img.src) return;

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    zShow(zFullUrl(img.src), img.src);
}

function zRefresh() {
    $("body").toggleClass("aki-avatar-zoom", zoomEnabled());
    if (!zoomEnabled()) zClose();
}

function initAvatarZoom() {
    document.addEventListener("click", zOnClick, true);

    window.addEventListener("resize", () => {
        if (!zs.el) return;
        zLimit();
        zApply(true);
    });

    document.addEventListener("keydown", e => {
        if (e.key === "Escape" && zs.el) zClose();
    });

    zRefresh();
}

/* ================================================================== */
/* FEATURE 6: Aki's Lorebook Manager ("Library" button in World Info)  */
/* ================================================================== */
/* Folders / subfolders / covers are stored by this extension.
 * The lorebooks themselves are read and written through SillyTavern's own
 * /api/worldinfo endpoints, so nothing about your lorebook files changes
 * apart from what you ask for (create, rename, duplicate, delete, import, export).
 */

const libSettings = () => extension_settings[extensionName].library;
const libEnabled = () => libSettings().enabled !== false;

const LIB_COVER_KEY = `${extensionName}:lorebook-covers`;
const LIB_SORTS = [
    ["name-asc", "Name A-Z"],
    ["name-desc", "Name Z-A"],
    ["entries-desc", "Most entries"],
    ["entries-asc", "Fewest entries"],
];
const LIB_PER_PAGE = [12, 24, 48, 96];

const lib = {
    names: [],
    counts: new Map(),       // lorebook name -> number of entries (null = couldn't read)
    loading: new Set(),
    active: new Set(),       // globally active lorebooks
    covers: {},              // lorebook name -> small data-URL image
    nav: "all",              // all | none | active | f:<folderId>
    search: "",
    page: 1,
    token: 0,
    sheetName: null,
    moveName: null,
    coverName: null,
    promptResolve: null,
    countsForSort: false,
    buttonNote: false,
    select: false,           // multi-select mode on
    picked: new Set(),       // selected lorebook names
    moveCtx: null,           // what the "move to folder" sheet is moving
    filtered: [],            // lorebooks matching the current view (for "select all")
};

/* ---------- Small helpers ---------- */

function libPretty(name) {
    return String(name).replace(/_{2,}/g, " — ").replace(/_/g, " ").trim() || String(name);
}

function libCompare(a, b) {
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

function libCountText(name) {
    const c = lib.counts.get(name);
    if (c === undefined) return "…";
    if (c === null) return "? entries";
    return `${c} ${c === 1 ? "entry" : "entries"}`;
}

function libCoversLoad() {
    try { lib.covers = JSON.parse(localStorage.getItem(LIB_COVER_KEY) || "{}") || {}; }
    catch (e) { lib.covers = {}; }
}

function libCoversSave() {
    try {
        localStorage.setItem(LIB_COVER_KEY, JSON.stringify(lib.covers));
        return true;
    } catch (e) {
        toast("error", "Couldn't save the cover (browser storage is full).", "Library");
        return false;
    }
}

/* ---------- Folders ---------- */

const libFolders = () => libSettings().folders;
const libFolderById = id => libFolders().find(f => f.id === id);

function libChildren(parentId) {
    return libFolders()
        .filter(f => (f.parent || null) === parentId)
        .sort((a, b) => libCompare(a.name, b.name));
}

function libDescendants(id) {
    const out = new Set([id]);
    const walk = parent => libFolders().forEach(f => {
        if (f.parent === parent && !out.has(f.id)) {
            out.add(f.id);
            walk(f.id);
        }
    });
    walk(id);
    return out;
}

function libFolderPath(id) {
    const parts = [];
    let f = libFolderById(id);
    let guard = 0;
    while (f && guard++ < 25) {
        parts.unshift(f.name);
        f = f.parent ? libFolderById(f.parent) : null;
    }
    return parts.join(" / ");
}

function libFolderOf(name) {
    const id = libSettings().assign[name];
    return id && libFolderById(id) ? id : null;
}

function libFolderLabel(name) {
    const id = libFolderOf(name);
    return id ? libFolderPath(id) : "No Folder";
}

function libFlatFolders() {
    const out = [];
    const walk = (parent, depth) => libChildren(parent).forEach(f => {
        out.push({ folder: f, depth });
        walk(f.id, depth + 1);
    });
    walk(null, 0);
    return out;
}

function libAssign(name, folderId) {
    const a = libSettings().assign;
    if (folderId) a[name] = folderId;
    else delete a[name];
    save();
}

/* ---------- Filtering + sorting ---------- */

function libFiltered(sort) {
    const q = lib.search.trim().toLowerCase();
    let list = lib.names.slice();

    if (lib.nav === "none") {
        list = list.filter(n => !libFolderOf(n));
    } else if (lib.nav === "active") {
        list = list.filter(n => lib.active.has(n));
    } else if (lib.nav.startsWith("f:")) {
        const ids = libDescendants(lib.nav.slice(2));
        list = list.filter(n => ids.has(libFolderOf(n)));
    }

    if (q) {
        list = list.filter(n =>
            n.toLowerCase().includes(q) ||
            libPretty(n).toLowerCase().includes(q) ||
            libFolderLabel(n).toLowerCase().includes(q)
        );
    }

    const count = n => (typeof lib.counts.get(n) === "number" ? lib.counts.get(n) : -1);
    list.sort((a, b) => {
        if (sort === "name-desc") return libCompare(b, a);
        if (sort === "entries-desc") return count(b) - count(a) || libCompare(a, b);
        if (sort === "entries-asc") return count(a) - count(b) || libCompare(a, b);
        return libCompare(a, b);
    });
    return list;
}

function libNavTitle() {
    if (lib.nav === "none") return "No Folder";
    if (lib.nav === "active") return "Active lorebooks";
    if (lib.nav.startsWith("f:")) return libFolderPath(lib.nav.slice(2)) || "Folder";
    return "All lorebooks";
}

/* ---------- Talking to SillyTavern ---------- */

async function libApi(path, body) {
    const headers = typeof ST.getRequestHeaders === "function"
        ? ST.getRequestHeaders()
        : { "Content-Type": "application/json" };
    const res = await fetch(path, { method: "POST", headers, body: JSON.stringify(body || {}) });
    if (!res.ok) throw new Error(`${path} failed (${res.status})`);
    return res;
}

async function libFetchNames() {
    try {
        const res = await libApi("/api/settings/get", {});
        const json = await res.json();
        if (Array.isArray(json.world_names)) return json.world_names.slice();
    } catch (e) {
        console.warn(`[${extensionName}] Couldn't read lorebook list from the server:`, e);
    }
    // Fallback: SillyTavern's own dropdown
    const out = [];
    $("#world_editor_select option").each(function () {
        const v = $(this).val();
        const t = $(this).text().trim();
        if (v !== "" && t && !t.startsWith("---")) out.push(t);
    });
    return out;
}

async function libUpdateStList() {
    try {
        if (typeof WI.updateWorldInfoList === "function") await WI.updateWorldInfoList();
    } catch (e) {
        console.warn(`[${extensionName}] updateWorldInfoList failed:`, e);
    }
}

function libReadActive() {
    const s = new Set();
    $("#world_info option:selected").each(function () {
        const t = $(this).text().trim();
        if (t) s.add(t);
    });
    lib.active = s;
}

function libSetActive(name, on) {
    const sel = $("#world_info");
    const opt = sel.find("option").filter(function () { return $(this).text().trim() === name; });
    if (!opt.length) return false;
    opt.prop("selected", !!on);
    sel.trigger("change");
    libReadActive();
    return true;
}

async function libLoadCount(name) {
    if (lib.counts.has(name) || lib.loading.has(name)) return;
    lib.loading.add(name);
    try {
        const res = await libApi("/api/worldinfo/get", { name });
        const data = await res.json();
        const entries = data && data.entries;
        lib.counts.set(name, entries && typeof entries === "object" ? Object.keys(entries).length : 0);
    } catch (e) {
        lib.counts.set(name, null);
    } finally {
        lib.loading.delete(name);
    }
    $("#lib_grid .lib-card").each(function () {
        if ($(this).attr("data-name") === name) $(this).find(".lib-card-count").text(libCountText(name));
    });
}

async function libLoadCounts(names, limit = 4) {
    const queue = names.filter(n => !lib.counts.has(n));
    let i = 0;
    const worker = async () => {
        while (i < queue.length) await libLoadCount(queue[i++]);
    };
    await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
}

/* ---------- Building the screen ---------- */

function libBuildUI() {
    const sortOpts = LIB_SORTS.map(([v, t]) => `<option value="${v}">${t}</option>`).join("");
    const perOpts = LIB_PER_PAGE.map(n => `<option value="${n}">${n} / page</option>`).join("");

    const html = `
    <div id="lib_overlay" class="lib-overlay">
        <div class="lib-panel" id="lib_panel">
            <div class="lib-browse" id="lib_browse">
            <div class="lib-head">
                <div class="lib-head-text">
                    <h2>Library</h2>
                    <p>Browse, cover and organize lorebooks with folders and subfolders.</p>
                </div>
                <div class="lib-head-btns">
                    <button type="button" class="lib-btn" id="lib_refresh"><i class="fa-solid fa-rotate"></i><span>Refresh</span></button>
                    <button type="button" class="lib-btn" id="lib_close"><i class="fa-solid fa-xmark"></i><span>Close</span></button>
                </div>
            </div>

            <div class="lib-tools">
                <div class="lib-search">
                    <i class="fa-solid fa-magnifying-glass"></i>
                    <input type="text" id="lib_search" placeholder="Search lorebooks or folders" autocomplete="off" />
                </div>
                <div class="lib-selects">
                    <select id="lib_sort">${sortOpts}</select>
                    <select id="lib_per">${perOpts}</select>
                </div>
                <div class="lib-actions">
                    <button type="button" class="lib-btn" id="lib_new_book"><i class="fa-solid fa-book-medical"></i><span>New Lorebook</span></button>
                    <button type="button" class="lib-btn" id="lib_import"><i class="fa-solid fa-file-import"></i><span>Import</span></button>
                    <button type="button" class="lib-btn" id="lib_new_folder"><i class="fa-solid fa-folder-plus"></i><span>New Folder</span></button>
                    <button type="button" class="lib-btn" id="lib_subfolder"><i class="fa-solid fa-sitemap"></i><span>Subfolder</span></button>
                    <button type="button" class="lib-btn" id="lib_select"><i class="fa-regular fa-square-check"></i><span>Select</span></button>
                </div>
            </div>

            <div class="lib-body">
                <aside class="lib-side">
                    <div class="lib-side-head">
                        <h3>Folders</h3>
                        <p>Drag lorebooks here, or tap the folder badge on a card.</p>
                    </div>
                    <div class="lib-nav" id="lib_nav"></div>
                </aside>

                <section class="lib-main">
                    <div class="lib-main-head">
                        <div class="lib-main-title">
                            <span id="lib_title">All lorebooks</span>
                            <span id="lib_folder_btns" class="lib-folder-btns sn-hidden">
                                <button type="button" class="lib-mini" id="lib_folder_rename"><i class="fa-solid fa-pen"></i><span>Rename</span></button>
                                <button type="button" class="lib-mini" id="lib_folder_delete"><i class="fa-solid fa-trash"></i><span>Delete</span></button>
                            </span>
                        </div>
                        <div class="lib-pager">
                            <span id="lib_count" class="lib-count"></span>
                            <button type="button" class="lib-mini lib-icon" id="lib_prev" title="Previous page"><i class="fa-solid fa-chevron-left"></i></button>
                            <span id="lib_page" class="lib-page"></span>
                            <button type="button" class="lib-mini lib-icon" id="lib_next" title="Next page"><i class="fa-solid fa-chevron-right"></i></button>
                        </div>
                    </div>
                    <div class="lib-scroll"><div class="lib-grid" id="lib_grid"></div></div>
                    <div class="lib-selbar sn-hidden" id="lib_selbar">
                        <span class="lib-selcount" id="lib_selcount">0 selected</span>
                        <div class="lib-selbtns">
                            <button type="button" class="lib-mini" data-bulk="all"><i class="fa-solid fa-check-double"></i><span>All</span></button>
                            <button type="button" class="lib-mini" data-bulk="clear"><i class="fa-solid fa-xmark"></i><span>Clear</span></button>
                            <button type="button" class="lib-mini" data-bulk="move"><i class="fa-solid fa-folder-open"></i><span>Move</span></button>
                            <button type="button" class="lib-mini" data-bulk="activate"><i class="fa-solid fa-bolt"></i><span>Activate</span></button>
                            <button type="button" class="lib-mini" data-bulk="deactivate"><i class="fa-solid fa-toggle-off"></i><span>Deactivate</span></button>
                            <button type="button" class="lib-mini" data-bulk="dup"><i class="fa-solid fa-copy"></i><span>Duplicate</span></button>
                            <button type="button" class="lib-mini" data-bulk="export"><i class="fa-solid fa-file-export"></i><span>Export</span></button>
                            <button type="button" class="lib-mini" data-bulk="delete"><i class="fa-solid fa-trash"></i><span>Delete</span></button>
                        </div>
                    </div>
                </section>
            </div>

            </div>
            ${edViewHtml()}

            <input type="file" id="lib_import_file" accept=".json,.png" multiple hidden />
            <input type="file" id="lib_cover_file" accept="image/*" hidden />
        </div>
    </div>

    <div id="lib_sheet_overlay" class="sn-overlay sn-overlay-2">
        <div class="sn-sheet">
            <div class="sn-handle" id="lib_sheet_handle"></div>
            <div class="sn-head"><h2 id="lib_sheet_title">Lorebook</h2></div>
            <p class="sn-sub" id="lib_sheet_sub"></p>
            <div class="sn-tpl-box"><div class="sn-tpl-list" id="lib_sheet_list"></div></div>
            <button type="button" class="sn-btn sn-big" id="lib_sheet_close" style="margin-top:16px">Close</button>
        </div>
    </div>

    <div id="lib_move_overlay" class="sn-overlay sn-overlay-3">
        <div class="sn-sheet">
            <div class="sn-handle" id="lib_move_handle"></div>
            <div class="sn-head"><h2>Move to folder</h2></div>
            <p class="sn-sub" id="lib_move_sub"></p>
            <div class="sn-tpl-box"><div class="sn-tpl-list" id="lib_move_list"></div></div>
            <button type="button" class="sn-btn sn-big" id="lib_move_close" style="margin-top:16px">Cancel</button>
        </div>
    </div>

    <div id="lib_prompt_overlay" class="sn-overlay sn-overlay-3">
        <div class="sn-sheet">
            <div class="sn-handle" id="lib_prompt_handle"></div>
            <div class="sn-head"><h2 id="lib_prompt_title">Name</h2></div>
            <div style="height:12px"></div>
            <input type="text" id="lib_prompt_input" class="sn-input" maxlength="80" autocomplete="off" />
            <div class="sn-footer-btns" style="margin-top:16px">
                <button type="button" class="sn-btn sn-big sn-use" id="lib_prompt_ok">Save</button>
                <button type="button" class="sn-btn sn-big" id="lib_prompt_cancel">Cancel</button>
            </div>
        </div>
    </div>`;
    $("body").append(html);

    // Same trick as the folder sheets: keep taps from reaching SillyTavern's "click outside" handlers
    $("body").append(edModalHtml());

    $("#lib_overlay, #lib_sheet_overlay, #lib_move_overlay, #lib_prompt_overlay, #ed_entry_overlay").on(
        "click mousedown mouseup pointerdown pointerup",
        e => e.stopPropagation()
    );
}

function libRenderNav() {
    const total = lib.names.length;
    const none = lib.names.filter(n => !libFolderOf(n)).length;
    const act = lib.names.filter(n => lib.active.has(n)).length;
    const box = $("#lib_nav").empty();

    const add = (key, icon, label, count, depth = 0) => {
        const item = $("<div class='lib-nav-item'>")
            .attr("data-nav", key)
            .toggleClass("lib-on", lib.nav === key)
            .css("--depth", depth);
        item.append($("<i class='fa-solid'>").addClass(icon));
        item.append($("<span class='lib-nav-label'>").text(label));
        item.append($("<span class='lib-nav-count'>").text(count));
        box.append(item);
    };

    add("all", "fa-layer-group", "All Lorebooks", total);
    add("none", "fa-book", "No Folder", none);
    add("active", "fa-bolt", "Active Lorebooks", act);

    libFlatFolders().forEach(({ folder, depth }) => {
        const ids = libDescendants(folder.id);
        const n = lib.names.filter(x => ids.has(libFolderOf(x))).length;
        add(`f:${folder.id}`, depth ? "fa-folder-tree" : "fa-folder", folder.name, n, depth);
    });
}

function libCardEl(name) {
    const active = lib.active.has(name);
    const card = $("<div class='lib-card' draggable='true'>")
        .attr("data-name", name)
        .toggleClass("lib-card-active", active)
        .toggleClass("lib-picked", lib.picked.has(name));

    const cover = $("<div class='lib-cover'>");
    const url = lib.covers[name];
    if (url) cover.css("background-image", `url("${url}")`).addClass("lib-has-cover");
    else cover.append("<i class='fa-solid fa-book-atlas lib-cover-ico'></i>");

    cover.append(
        $("<span class='lib-badge' title='Move to folder'>").append(
            "<i class='fa-solid fa-folder'></i>",
            $("<span>").text(libFolderLabel(name))
        )
    );
    if (active) cover.append("<span class='lib-active-chip'><i class='fa-solid fa-bolt'></i> Active</span>");
    if (lib.select) {
        cover.append($("<span class='lib-pick'>").append($("<i>").attr("class", lib.picked.has(name) ? "fa-solid fa-square-check" : "fa-regular fa-square")));
    }

    const body = $("<div class='lib-card-body'>");
    body.append(
        $("<div class='lib-card-top'>").append(
            $("<div class='lib-card-title'>").attr("title", name).text(libPretty(name)),
            $("<div class='lib-card-count'>").text(libCountText(name))
        ),
        $("<div class='lib-card-file'>").text(`File: ${name}`),
        $("<div class='lib-card-actions'>").append(
            $("<button type='button' class='lib-mini lib-q-edit' title='Open in World Info editor'><i class='fa-solid fa-pen-to-square'></i><span>Edit</span></button>"),
            $("<button type='button' class='lib-mini lib-q-active' title='Activate / deactivate'></button>")
                .toggleClass("lib-mini-on", active)
                .html(`<i class="fa-solid fa-bolt"></i><span>${active ? "Active" : "Activate"}</span>`),
            $("<button type='button' class='lib-mini lib-icon lib-q-more' title='More'><i class='fa-solid fa-ellipsis'></i></button>")
        )
    );

    card.append(cover, body);
    return card;
}

function libRender() {
    libRenderNav();

    const s = libSettings();
    const perPage = LIB_PER_PAGE.includes(Number(s.perPage)) ? Number(s.perPage) : 24;
    const sort = LIB_SORTS.some(x => x[0] === s.sort) ? s.sort : "name-asc";
    $("#lib_sort").val(sort);
    $("#lib_per").val(String(perPage));

    // Entry-count sorts need every count, so fetch them in the background
    const needsCounts = sort.startsWith("entries") && lib.names.some(n => !lib.counts.has(n));
    if (needsCounts && !lib.countsForSort) {
        lib.countsForSort = true;
        libLoadCounts(lib.names, 4).then(() => {
            lib.countsForSort = false;
            libRender();
        });
    }

    const all = libFiltered(sort);
    lib.filtered = all;
    const pages = Math.max(1, Math.ceil(all.length / perPage));
    lib.page = Math.min(Math.max(1, lib.page), pages);
    const slice = all.slice((lib.page - 1) * perPage, lib.page * perPage);

    const isFolder = lib.nav.startsWith("f:");
    $("#lib_title").text(libNavTitle());
    $("#lib_folder_btns").toggleClass("sn-hidden", !isFolder);
    $("#lib_subfolder").toggleClass("lib-btn-off", !isFolder);
    $("#lib_count").text(needsCounts ? "Counting entries…" : `${slice.length} shown / ${all.length} total`);
    $("#lib_page").text(`Page ${lib.page} of ${pages}`);
    $("#lib_prev").prop("disabled", lib.page <= 1);
    $("#lib_next").prop("disabled", lib.page >= pages);

    const grid = $("#lib_grid").empty();
    if (!lib.names.length) {
        grid.append($("<div class='lib-empty'>").text("No lorebooks yet. Tap “New Lorebook” or “Import” to add one."));
    } else if (!slice.length) {
        grid.append($("<div class='lib-empty'>").text("Nothing here. Try another folder or clear the search."));
    } else {
        slice.forEach(n => grid.append(libCardEl(n)));
        libLoadCounts(slice);
    }
    libUpdateSelBar();
}

async function libReload(keepCounts = true) {
    const token = ++lib.token;
    if (!keepCounts) lib.counts.clear();
    const names = await libFetchNames();
    if (token !== lib.token) return;
    lib.names = names;
    libReadActive();
    libRender();
}

/* ---------- Open / close ---------- */

async function libOpen() {
    if (!libEnabled()) return;
    libCoversLoad();
    libReadActive();
    lib.nav = "all";
    lib.page = 1;
    lib.search = "";
    lib.select = false;
    lib.picked.clear();
    $("#lib_panel").removeClass("lib-editing");
    $("#lib_search").val("");
    $("#lib_overlay").addClass("lib-open");
    $("#lib_grid").empty().append($("<div class='lib-empty'>").text("Loading lorebooks…"));
    libRenderNav();
    await libReload();
}

function libClose() {
    edDiscardUi();
    $("#lib_overlay").removeClass("lib-open");
    closeOverlay("#lib_sheet_overlay");
    closeOverlay("#lib_move_overlay");
    closeOverlay("#lib_prompt_overlay");
}

/* ---------- Name prompt ---------- */

function libPrompt(title, value = "", okLabel = "Save") {
    return new Promise(resolve => {
        if (lib.promptResolve) lib.promptResolve(null);
        lib.promptResolve = resolve;
        $("#lib_prompt_title").text(title);
        $("#lib_prompt_input").val(value);
        $("#lib_prompt_ok").text(okLabel);
        openOverlay("#lib_prompt_overlay");
        setTimeout(() => $("#lib_prompt_input").trigger("focus").trigger("select"), 80);
    });
}

function libPromptDone(value) {
    closeOverlay("#lib_prompt_overlay");
    const r = lib.promptResolve;
    lib.promptResolve = null;
    if (r) r(value);
}

/* ---------- Lorebook actions ---------- */

async function libOpenInEditor(name) {
    const find = () => $("#world_editor_select option").filter(function () { return $(this).text().trim() === name; });
    let opt = find();
    if (!opt.length) {
        await libUpdateStList();
        opt = find();
    }
    if (!opt.length) {
        toast("error", "Couldn't find it in SillyTavern's lorebook list. Try Refresh.", "Library");
        return;
    }
    $("#world_editor_select").val(opt.val()).trigger("change");
    libClose();

    // If we were opened from the ☰ menu, the World Info panel may be closed
    const panel = $("#WorldInfo");
    if (panel.length && !panel.hasClass("openDrawer") && !panel.is(":visible")) $("#WIDrawerIcon").trigger("click");
}

function libToggleActive(name) {
    const on = !lib.active.has(name);
    if (!libSetActive(name, on)) {
        toast("error", "Couldn't change it. SillyTavern's lorebook list doesn't have it yet. Try Refresh.", "Library");
        return;
    }
    toast("info", `${libPretty(name)} ${on ? "activated" : "deactivated"}`, "Library");
    libRender();
}

async function libCreateLorebook() {
    const input = await libPrompt("New lorebook", "", "Create");
    const name = (input || "").trim();
    if (!name) return;
    if (lib.names.includes(name)) {
        toast("warning", "A lorebook with that name already exists.", "Library");
        return;
    }
    try {
        const before = new Set(lib.names);
        await libApi("/api/worldinfo/edit", { name, data: { entries: {} } });
        await libUpdateStList();
        await libReload();
        const created = lib.names.find(n => !before.has(n)) || name;
        lib.counts.set(created, 0);
        if (lib.nav.startsWith("f:")) libAssign(created, lib.nav.slice(2));
        libRender();
        toast("success", `Created ${libPretty(created)}`, "Library");
    } catch (error) {
        console.error(`[${extensionName}] Create lorebook failed:`, error);
        toast("error", "Couldn't create the lorebook.", "Library");
    }
}

async function libImportFiles(files) {
    const before = new Set(lib.names);
    let ok = 0;
    for (const file of files) {
        try {
            const headers = typeof ST.getRequestHeaders === "function" ? ST.getRequestHeaders() : {};
            delete headers["Content-Type"];   // let the browser set the multipart boundary
            const fd = new FormData();
            fd.append("avatar", file);
            const res = await fetch("/api/worldinfo/import", { method: "POST", headers, body: fd, cache: "no-cache" });
            if (!res.ok) throw new Error(`import failed (${res.status})`);
            ok++;
        } catch (error) {
            console.error(`[${extensionName}] Import failed:`, error);
            toast("error", `Couldn't import ${file.name}`, "Library");
        }
    }
    if (!ok) return;
    await libUpdateStList();
    await libReload();
    if (lib.nav.startsWith("f:")) {
        lib.names.filter(n => !before.has(n)).forEach(n => { libSettings().assign[n] = lib.nav.slice(2); });
        save();
        libRender();
    }
    toast("success", `Imported ${ok} lorebook${ok === 1 ? "" : "s"}`, "Library");
}

async function libDuplicateCore(name, taken) {
    let copyName = `${name} copy`;
    let i = 2;
    while (taken.has(copyName)) copyName = `${name} copy ${i++}`;
    const data = await (await libApi("/api/worldinfo/get", { name })).json();
    await libApi("/api/worldinfo/edit", { name: copyName, data });
    taken.add(copyName);
    return copyName;
}

async function libDuplicateMany(names) {
    const taken = new Set(lib.names);
    const made = [];
    for (const name of names) {
        try {
            made.push([name, await libDuplicateCore(name, taken)]);
        } catch (error) {
            console.error(`[${extensionName}] Duplicate failed for ${name}:`, error);
        }
    }
    if (!made.length) {
        toast("error", "Couldn't duplicate.", "Library");
        return;
    }
    await libUpdateStList();
    const s = libSettings();
    made.forEach(([src, copy]) => {
        if (s.assign[src]) s.assign[copy] = s.assign[src];
        if (s.entryFolders[src]) s.entryFolders[copy] = JSON.parse(JSON.stringify(s.entryFolders[src]));
        if (lib.counts.has(src)) lib.counts.set(copy, lib.counts.get(src));
    });
    save();
    await libReload();
    toast("success", `Duplicated ${made.length} lorebook${made.length === 1 ? "" : "s"}`, "Library");
}

async function libDuplicate(name) {
    return libDuplicateMany([name]);
}

async function libRename(name) {
    const input = await libPrompt("Rename lorebook", name, "Rename");
    const newName = (input || "").trim();
    if (!newName || newName === name) return;
    if (lib.names.includes(newName)) {
        toast("warning", "A lorebook with that name already exists.", "Library");
        return;
    }
    try {
        const wasActive = lib.active.has(name);
        const data = await (await libApi("/api/worldinfo/get", { name })).json();
        await libApi("/api/worldinfo/edit", { name: newName, data });
        if (wasActive) libSetActive(name, false);
        await libApi("/api/worldinfo/delete", { name });
        await libUpdateStList();

        const before = new Set(lib.names);
        await libReload();
        const created = lib.names.find(n => !before.has(n)) || newName;

        // carry over folder, entry folders, cover and active state
        const s = libSettings();
        if (s.assign[name]) { s.assign[created] = s.assign[name]; delete s.assign[name]; }
        if (s.entryFolders[name]) { s.entryFolders[created] = s.entryFolders[name]; delete s.entryFolders[name]; }
        save();
        if (lib.covers[name]) {
            lib.covers[created] = lib.covers[name];
            delete lib.covers[name];
            libCoversSave();
        }
        if (lib.counts.has(name)) lib.counts.set(created, lib.counts.get(name));
        lib.counts.delete(name);
        if (wasActive) libSetActive(created, true);
        libRender();
        toast("success", `Renamed to ${libPretty(created)}`, "Library");
    } catch (error) {
        console.error(`[${extensionName}] Rename failed:`, error);
        toast("error", "Couldn't rename the lorebook.", "Library");
        await libReload();
    }
}

async function libExport(name) {
    try {
        const data = await (await libApi("/api/worldinfo/get", { name })).json();
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${name}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (error) {
        console.error(`[${extensionName}] Export failed:`, error);
        toast("error", "Couldn't export the lorebook.", "Library");
    }
}

async function libExportMany(names) {
    if (names.length > 1) {
        toast("info", "Exporting one file per lorebook. If your browser asks, allow multiple downloads.", "Library");
    }
    for (let i = 0; i < names.length; i++) {
        await libExport(names[i]);
        if (i < names.length - 1) await new Promise(r => setTimeout(r, 450));
    }
}

async function libDeleteMany(names) {
    const label = names.length === 1 ? `the lorebook “${libPretty(names[0])}”` : `${names.length} lorebooks`;
    if (!window.confirm(`Delete ${label}? This can't be undone.`)) return;

    const s = libSettings();
    let ok = 0;
    for (const name of names) {
        try {
            if (lib.active.has(name)) libSetActive(name, false);
            await libApi("/api/worldinfo/delete", { name });
            delete s.assign[name];
            delete s.entryFolders[name];
            delete lib.covers[name];
            lib.counts.delete(name);
            lib.picked.delete(name);
            ok++;
        } catch (error) {
            console.error(`[${extensionName}] Delete failed for ${name}:`, error);
        }
    }
    save();
    libCoversSave();
    await libUpdateStList();
    await libReload();
    if (ok) toast("success", `Deleted ${ok} lorebook${ok === 1 ? "" : "s"}`, "Library");
    else toast("error", "Couldn't delete.", "Library");
}

async function libDelete(name) {
    return libDeleteMany([name]);
}

/* ---------- Covers ---------- */

function libPickCover(name) {
    lib.coverName = name;
    const input = document.getElementById("lib_cover_file");
    input.value = "";
    input.click();
}

function libReadCover(file) {
    const name = lib.coverName;
    if (!file || !name) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
        const max = 640;
        const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.naturalWidth * k));
        c.height = Math.max(1, Math.round(img.naturalHeight * k));
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        lib.covers[name] = c.toDataURL("image/webp", 0.82);
        if (libCoversSave()) libRender();
    };
    img.onerror = () => {
        URL.revokeObjectURL(url);
        toast("error", "Couldn't read that image.", "Library");
    };
    img.src = url;
}

/* ---------- Folder actions ---------- */

async function libNewFolder(parentId) {
    const input = await libPrompt(parentId ? "New subfolder" : "New folder", "", "Create");
    const name = (input || "").trim();
    if (!name) return;
    const siblings = libChildren(parentId || null);
    if (siblings.some(f => f.name.toLowerCase() === name.toLowerCase())) {
        toast("warning", "A folder with that name already exists here.", "Library");
        return;
    }
    const folder = { id: uid(), name, parent: parentId || null };
    libFolders().push(folder);
    save();
    lib.nav = `f:${folder.id}`;
    lib.page = 1;
    libRender();
}

async function libRenameFolder() {
    if (!lib.nav.startsWith("f:")) return;
    const f = libFolderById(lib.nav.slice(2));
    if (!f) return;
    const input = await libPrompt("Rename folder", f.name, "Rename");
    const name = (input || "").trim();
    if (!name || name === f.name) return;
    f.name = name;
    save();
    libRender();
}

function libDeleteFolder() {
    if (!lib.nav.startsWith("f:")) return;
    const id = lib.nav.slice(2);
    const f = libFolderById(id);
    if (!f) return;
    if (!window.confirm(`Delete the folder “${f.name}” and its subfolders? The lorebooks inside are kept and move to No Folder.`)) return;
    const ids = libDescendants(id);
    const s = libSettings();
    s.folders = s.folders.filter(x => !ids.has(x.id));
    Object.keys(s.assign).forEach(n => { if (ids.has(s.assign[n])) delete s.assign[n]; });
    save();
    lib.nav = "all";
    lib.page = 1;
    libRender();
}

/* ---------- Sheets ---------- */

function libOpenSheet(name) {
    lib.sheetName = name;
    const active = lib.active.has(name);
    const hasCover = !!lib.covers[name];

    $("#lib_sheet_title").text(libPretty(name));
    $("#lib_sheet_sub").text(`${libCountText(name)} · ${libFolderLabel(name)}`);

    const rows = [
        ["fa-pen-to-square", "Edit entries", "edit"],
        ["fa-up-right-from-square", "Open in SillyTavern's classic editor", "classic"],
        [active ? "fa-toggle-on" : "fa-toggle-off", active ? "Deactivate (global)" : "Activate (global)", "toggle"],
        ["fa-folder-open", "Move to folder…", "move"],
        ["fa-image", hasCover ? "Change cover image" : "Set cover image", "cover"],
    ];
    if (hasCover) rows.push(["fa-eraser", "Remove cover image", "uncover"]);
    rows.push(
        ["fa-pen", "Rename", "rename"],
        ["fa-copy", "Duplicate", "dup"],
        ["fa-file-export", "Export (.json)", "export"],
        ["fa-trash", "Delete", "delete"]
    );

    const list = $("#lib_sheet_list").empty();
    rows.forEach(([icon, label, act]) => {
        list.append(
            $("<div class='sn-tpl-row lib-act'>")
                .attr("data-act", act)
                .toggleClass("lib-danger", act === "delete")
                .append(
                    $("<div class='sn-tpl-ico'>").append($("<i class='fa-solid'>").addClass(icon)),
                    $("<div class='sn-tpl-body'>").append($("<div class='sn-tpl-name'>").text(label))
                )
        );
    });
    openOverlay("#lib_sheet_overlay");
}

// Shared "move to folder" sheet (used for lorebooks here and for entries in the editor)
// current: folder id, null for "No Folder", undefined when the selection is mixed
function libShowMove(sub, flat, current, ctx) {
    lib.moveCtx = ctx;
    $("#lib_move_sub").text(sub);

    const list = $("#lib_move_list").empty();
    const row = (id, label, depth, on) => {
        list.append(
            $("<div class='sn-tpl-row lib-move-row'>")
                .attr("data-id", id)
                .toggleClass("sn-selected", on)
                .css("margin-left", `${depth * 14}px`)
                .append(
                    $("<div class='sn-tpl-ico'>").append($("<i class='fa-solid'>").addClass(id ? "fa-folder" : "fa-book")),
                    $("<div class='sn-tpl-body'>").append($("<div class='sn-tpl-name'>").text(label)),
                    on ? $("<i class='fa-solid fa-check ft-check' style='color:var(--aki-accent)'></i>") : ""
                )
        );
    };
    row("", "No Folder", 0, current === null);
    flat.forEach(({ folder, depth }) => row(folder.id, folder.name, depth, folder.id === current));
    if (!flat.length) {
        list.append($("<div class='sn-empty'>").text("No folders yet. Close this and tap “New Folder”."));
    }
    openOverlay("#lib_move_overlay");
}

function libOpenMove(target) {
    const names = Array.isArray(target) ? target : [target];
    const current = names.length === 1 ? libFolderOf(names[0]) : undefined;
    libShowMove(
        names.length === 1 ? libPretty(names[0]) : `${names.length} lorebooks`,
        libFlatFolders(),
        current,
        { type: "books", names }
    );
}

/* ---------- Events ---------- */

function libBind() {
    // Header + toolbar
    $("#lib_close").on("click", libClose);
    $("#lib_refresh").on("click", async () => {
        libCoversLoad();
        await libUpdateStList();
        await libReload(false);
        toast("info", "Refreshed", "Library");
    });
    $("#lib_search").on("input", function () {
        lib.search = String($(this).val() || "");
        lib.page = 1;
        libRender();
    });
    $("#lib_sort").on("change", function () {
        libSettings().sort = String($(this).val());
        lib.page = 1;
        save();
        libRender();
    });
    $("#lib_per").on("change", function () {
        libSettings().perPage = Number($(this).val());
        lib.page = 1;
        save();
        libRender();
    });
    $("#lib_new_book").on("click", libCreateLorebook);
    $("#lib_import").on("click", () => {
        const input = document.getElementById("lib_import_file");
        input.value = "";
        input.click();
    });
    $("#lib_import_file").on("change", function () {
        const files = Array.from(this.files || []);
        if (files.length) libImportFiles(files);
    });
    $("#lib_cover_file").on("change", function () {
        libReadCover((this.files || [])[0]);
    });
    $("#lib_new_folder").on("click", () => libNewFolder(null));
    $("#lib_subfolder").on("click", () => {
        if (!lib.nav.startsWith("f:")) {
            toast("info", "Open a folder first, then tap Subfolder.", "Library");
            return;
        }
        libNewFolder(lib.nav.slice(2));
    });
    $("#lib_folder_rename").on("click", libRenameFolder);
    $("#lib_folder_delete").on("click", libDeleteFolder);

    // Paging
    $("#lib_prev").on("click", () => { lib.page--; libRender(); });
    $("#lib_next").on("click", () => { lib.page++; libRender(); });

    // Folder list
    $("#lib_nav").on("click", ".lib-nav-item", function () {
        lib.nav = String($(this).attr("data-nav"));
        lib.page = 1;
        libRender();
    });

    // Cards
    const nameOf = el => String($(el).closest(".lib-card").attr("data-name"));
    $("#lib_grid").on("click", ".lib-badge", function (e) {
        e.stopPropagation();
        if (lib.select) return libTogglePick(nameOf(this));
        libOpenMove(nameOf(this));
    });
    $("#lib_grid").on("click", ".lib-q-edit", function (e) {
        e.stopPropagation();
        if (lib.select) return libTogglePick(nameOf(this));
        edOpen(nameOf(this));
    });
    $("#lib_grid").on("click", ".lib-q-active", function (e) {
        e.stopPropagation();
        if (lib.select) return libTogglePick(nameOf(this));
        libToggleActive(nameOf(this));
    });
    $("#lib_grid").on("click", ".lib-q-more", function (e) {
        e.stopPropagation();
        if (lib.select) return libTogglePick(nameOf(this));
        libOpenSheet(nameOf(this));
    });
    $("#lib_grid").on("click", ".lib-card", function () {
        const name = String($(this).attr("data-name"));
        if (lib.select) libTogglePick(name);
        else libOpenSheet(name);
    });

    // Drag a card onto a folder (desktop / tablet)
    $("#lib_grid").on("dragstart", ".lib-card", function (e) {
        const dt = e.originalEvent.dataTransfer;
        dt.setData("text/plain", String($(this).attr("data-name")));
        dt.effectAllowed = "move";
    });
    $("#lib_nav").on("dragover", ".lib-nav-item", function (e) {
        const key = String($(this).attr("data-nav"));
        if (key === "none" || key.startsWith("f:")) {
            e.preventDefault();
            $(this).addClass("lib-drop");
        }
    });
    $("#lib_nav").on("dragleave", ".lib-nav-item", function () {
        $(this).removeClass("lib-drop");
    });
    $("#lib_nav").on("drop", ".lib-nav-item", function (e) {
        e.preventDefault();
        $(this).removeClass("lib-drop");
        const key = String($(this).attr("data-nav"));
        const name = e.originalEvent.dataTransfer.getData("text/plain");
        if (!name || !lib.names.includes(name)) return;
        if (key === "none") libAssign(name, null);
        else if (key.startsWith("f:")) libAssign(name, key.slice(2));
        else return;
        libRender();
    });

    // Action sheet
    $("#lib_sheet_overlay").on("click", e => { if (e.target.id === "lib_sheet_overlay") closeOverlay("#lib_sheet_overlay"); });
    $("#lib_sheet_handle, #lib_sheet_close").on("click", () => closeOverlay("#lib_sheet_overlay"));
    $("#lib_sheet_list").on("click", ".lib-act", async function () {
        const name = lib.sheetName;
        const act = String($(this).attr("data-act"));
        closeOverlay("#lib_sheet_overlay");
        if (!name) return;
        if (act === "edit") await edOpen(name);
        else if (act === "classic") await libOpenInEditor(name);
        else if (act === "toggle") libToggleActive(name);
        else if (act === "move") libOpenMove(name);
        else if (act === "cover") libPickCover(name);
        else if (act === "uncover") { delete lib.covers[name]; libCoversSave(); libRender(); }
        else if (act === "rename") await libRename(name);
        else if (act === "dup") await libDuplicate(name);
        else if (act === "export") await libExport(name);
        else if (act === "delete") await libDelete(name);
    });

    // Move-to-folder sheet
    $("#lib_move_overlay").on("click", e => { if (e.target.id === "lib_move_overlay") closeOverlay("#lib_move_overlay"); });
    $("#lib_move_handle, #lib_move_close").on("click", () => closeOverlay("#lib_move_overlay"));
    $("#lib_move_list").on("click", ".lib-move-row", function () {
        const id = String($(this).attr("data-id") || "") || null;
        const ctx = lib.moveCtx;
        closeOverlay("#lib_move_overlay");
        if (!ctx) return;
        if (ctx.type === "books") {
            const a = libSettings().assign;
            ctx.names.forEach(n => { if (id) a[n] = id; else delete a[n]; });
            save();
            libRender();
        } else if (ctx.type === "entries") {
            edMoveEntries(ctx.uids, id);
        }
    });

    // Name prompt
    $("#lib_prompt_overlay").on("click", e => { if (e.target.id === "lib_prompt_overlay") libPromptDone(null); });
    $("#lib_prompt_handle, #lib_prompt_cancel").on("click", () => libPromptDone(null));
    $("#lib_prompt_ok").on("click", () => libPromptDone(String($("#lib_prompt_input").val() || "")));
    $("#lib_prompt_input").on("keydown", e => {
        if (e.key === "Enter") {
            e.preventDefault();
            libPromptDone(String($("#lib_prompt_input").val() || ""));
        }
    });

    // Escape closes the top-most layer
    $(document).on("keydown", e => {
        if (e.key !== "Escape") return;
        if ($("#lib_prompt_overlay").hasClass("sn-open")) libPromptDone(null);
        else if ($("#lib_move_overlay").hasClass("sn-open")) closeOverlay("#lib_move_overlay");
        else if ($("#lib_sheet_overlay").hasClass("sn-open")) closeOverlay("#lib_sheet_overlay");
        else if ($("#ed_entry_overlay").hasClass("ed-open")) edCloseEntry();
        else if ($("#lib_panel").hasClass("lib-editing")) edBack();
        else if ($("#lib_overlay").hasClass("lib-open")) libClose();
    });

    libBindSelect();
    edBind();

    $(document).on("click", "#aki_library_btn, #option_aki_library", e => {
        e.preventDefault();
        e.stopPropagation();
        libOpen();
    });
}

/* ---------- The "Library" button next to Manager in World Info ---------- */

function libInsertButton() {
    if ($("#aki_library_btn").length) return true;

    const create = $("#world_create_button").first();
    let manager = $();
    if (create.length) {
        manager = create.parent().children().filter(function () {
            return $(this).text().trim().toLowerCase() === "manager";
        }).first();
    }

    const src = manager.length ? manager : create;
    if (!src.length) return false;

    // Copy the look of the neighbouring button, minus its own icon classes
    const classes = (src.attr("class") || "menu_button menu_button_icon")
        .split(/\s+/)
        .filter(c => c && !/^fa(-.+)?$/.test(c))
        .join(" ");

    const btn = $("<div>")
        .attr({ id: "aki_library_btn", class: classes, title: "Aki's Lorebook Manager", tabindex: "0" })
        .html('<i class="fa-solid fa-book-atlas"></i> <span>Library</span>');

    if (manager.length) manager.after(btn);
    else create.before(btn);

    console.log(`[${extensionName}] Library button placed ${manager.length ? "next to Manager" : "before Create"}`);
    btn.toggleClass("sn-hidden", !libEnabled());
    return true;
}

// Last resort: a ☰ menu entry, so the Library is always reachable
function libInsertMenuFallback() {
    if ($("#option_aki_library").length || $("#aki_library_btn").length) return;
    const item = $(
        `<a id="option_aki_library">
            <i class="fa-lg fa-solid fa-book-atlas"></i>
            <span>Library</span>
        </a>`
    );
    const anchor = $("#option_scene_notes").length ? $("#option_scene_notes") : $("#option_impersonate");
    if (anchor.length) anchor.after(item);
    else $("#options .options-content, #options").first().append(item);
    item.toggleClass("sn-hidden", !libEnabled());
    toast("warning", "Couldn't find the World Info toolbar, so Library is in the ☰ menu.", "Library");
}

function libRefreshEnabled() {
    $("#aki_library_btn, #option_aki_library").toggleClass("sn-hidden", !libEnabled());
    if (!libEnabled()) libClose();
    rbtSync();
}

function initLibrary() {
    libBuildUI();
    libBind();

    if (!libInsertButton()) {
        // The World Info panel may still be loading, so try again for a few seconds
        let tries = 0;
        const timer = setInterval(() => {
            tries++;
            if (libInsertButton()) {
                clearInterval(timer);
            } else if (tries >= 10) {
                clearInterval(timer);
                libInsertMenuFallback();
            }
        }, 800);
    }
    libRefreshEnabled();
}

/* ================================================================== */
/* Multi-select for lorebooks                                          */
/* ================================================================== */

function libPickedList() {
    return lib.names.filter(n => lib.picked.has(n));
}

function libUpdateSelBar() {
    lib.picked.forEach(n => { if (!lib.names.includes(n)) lib.picked.delete(n); });
    $("#lib_panel").toggleClass("lib-selecting", lib.select);
    $("#lib_select").toggleClass("lib-btn-on", lib.select).find("span").text(lib.select ? "Done" : "Select");
    $("#lib_selbar").toggleClass("sn-hidden", !lib.select);
    $("#lib_selcount").text(`${lib.picked.size} selected`);
    $("#lib_selbar [data-bulk]").each(function () {
        const needs = !["all", "clear"].includes(String($(this).attr("data-bulk")));
        $(this).prop("disabled", needs && lib.picked.size === 0);
    });
}

function libToggleSelectMode() {
    lib.select = !lib.select;
    if (!lib.select) lib.picked.clear();
    libRender();
}

function libTogglePick(name) {
    if (lib.picked.has(name)) lib.picked.delete(name);
    else lib.picked.add(name);
    const on = lib.picked.has(name);
    $("#lib_grid .lib-card").each(function () {
        if ($(this).attr("data-name") === name) {
            $(this).toggleClass("lib-picked", on);
            $(this).find(".lib-pick i").attr("class", on ? "fa-solid fa-square-check" : "fa-regular fa-square");
        }
    });
    libUpdateSelBar();
}

async function libBulk(act) {
    if (act === "all") {
        (lib.filtered || []).forEach(n => lib.picked.add(n));
        libRender();
        return;
    }
    if (act === "clear") {
        lib.picked.clear();
        libRender();
        return;
    }
    const names = libPickedList();
    if (!names.length) return;

    if (act === "move") return libOpenMove(names);
    if (act === "activate" || act === "deactivate") {
        let ok = 0;
        names.forEach(n => { if (libSetActive(n, act === "activate")) ok++; });
        toast("info", `${ok} lorebook${ok === 1 ? "" : "s"} ${act === "activate" ? "activated" : "deactivated"}`, "Library");
        libRender();
        return;
    }
    if (act === "dup") {
        await libDuplicateMany(names);
        lib.picked.clear();
        libRender();
        return;
    }
    if (act === "export") return libExportMany(names);
    if (act === "delete") {
        await libDeleteMany(names);
        lib.picked.clear();
        libRender();
    }
}

function libBindSelect() {
    $("#lib_select").on("click", libToggleSelectMode);
    $("#lib_selbar").on("click", "[data-bulk]", function () {
        libBulk(String($(this).attr("data-bulk")));
    });
}

/* ================================================================== */
/* Entry editor (replaces SillyTavern's cramped panel)                 */
/* ================================================================== */
/* Entries live in the lorebook file exactly as SillyTavern expects them.
 * The folders / subfolders you create for entries are stored by this extension
 * (so they are not part of the lorebook file and are not included in exports).
 */

const ED_POSITIONS = [[0, "↑Char"], [1, "↓Char"], [2, "↑AN"], [3, "↓AN"], [4, "@Depth"], [5, "↑EM"], [6, "↓EM"]];
const ED_LOGIC = [[0, "AND ANY"], [1, "NOT ALL"], [2, "NOT ANY"], [3, "AND ALL"]];
const ED_SORTS = [
    ["order-desc", "Order: high to low"],
    ["order-asc", "Order: low to high"],
    ["title", "Title A-Z"],
    ["new", "Newest first"],
    ["old", "Oldest first"],
];
const ED_PER_PAGE = 50;

const ed = {
    name: null,
    data: null,
    dirty: false,
    saving: false,
    again: false,
    timer: 0,
    nav: "all",          // all | none | f:<folderId>
    search: "",
    page: 1,
    select: false,
    picked: new Set(),   // entry uids
    filtered: [],
    draft: null,
    isNew: false,
};

/* ---------- Pure helpers ---------- */

const edIntOr = (v, d) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : d;
};

function edSplitKeys(v) {
    return String(v || "").split(",").map(s => s.trim()).filter(Boolean);
}

function edKeys(e) {
    if (Array.isArray(e.key)) return e.key.map(String);
    return edSplitKeys(e.key);
}

function edTitle(e) {
    const c = String(e.comment || "").trim();
    if (c) return c;
    const k = edKeys(e);
    return k.length ? k.slice(0, 2).join(", ") : "(untitled)";
}

function edPosLabel(p) {
    const found = ED_POSITIONS.find(x => x[0] === Number(p));
    if (found) return found[1];
    return Number(p) === 7 ? "Outlet" : `Pos ${p}`;
}

function edTri(v) {
    return v === true ? "true" : v === false ? "false" : "";
}

function edUntri(v) {
    return v === "true" ? true : v === "false" ? false : null;
}

function edDefaultEntry(uid, displayIndex) {
    return {
        uid,
        key: [],
        keysecondary: [],
        comment: "",
        content: "",
        constant: false,
        vectorized: false,
        selective: true,
        selectiveLogic: 0,
        addMemo: true,
        order: 100,
        position: 0,
        disable: false,
        ignoreBudget: false,
        excludeRecursion: false,
        preventRecursion: false,
        matchPersonaDescription: false,
        matchCharacterDescription: false,
        matchCharacterPersonality: false,
        matchCharacterDepthPrompt: false,
        matchScenario: false,
        matchCreatorNotes: false,
        delayUntilRecursion: 0,
        probability: 100,
        useProbability: true,
        depth: 4,
        outletName: "",
        group: "",
        groupOverride: false,
        groupWeight: 100,
        scanDepth: null,
        caseSensitive: null,
        matchWholeWords: null,
        useGroupScoring: null,
        automationId: "",
        role: 0,
        sticky: null,
        cooldown: null,
        delay: null,
        triggers: [],
        displayIndex: displayIndex || 0,
    };
}

// Writes the form values (plain strings) into an entry object
function edApplyForm(draft, f) {
    draft.comment = String(f.comment || "").trim();
    draft.disable = !f.active;
    draft.constant = !!f.constant;
    draft.key = edSplitKeys(f.keys);
    draft.keysecondary = edSplitKeys(f.keys2);
    draft.selectiveLogic = edIntOr(f.logic, 0);
    draft.content = String(f.content || "");
    draft.position = edIntOr(f.position, 0);
    draft.depth = Math.max(0, edIntOr(f.depth, 4));
    draft.order = edIntOr(f.order, 100);
    draft.probability = Math.min(100, Math.max(0, edIntOr(f.probability, 100)));
    draft.useProbability = true;
    const sd = String(f.scanDepth || "").trim();
    draft.scanDepth = sd === "" ? null : Math.max(0, edIntOr(sd, 0));
    draft.caseSensitive = edUntri(f.caseSensitive);
    draft.matchWholeWords = edUntri(f.wholeWords);
    draft.group = String(f.group || "").trim();
    return draft;
}

/* ---------- Entry folder store (kept by this extension, per lorebook) ---------- */

function edStore(create) {
    const all = libSettings().entryFolders;
    if (!all[ed.name] && create) all[ed.name] = { folders: [], assign: {} };
    return all[ed.name] || { folders: [], assign: {} };
}

const edFolders = () => edStore(false).folders;
const edFolderById = id => edFolders().find(f => f.id === id);

function edChildren(parent) {
    return edFolders()
        .filter(f => (f.parent || null) === parent)
        .sort((a, b) => libCompare(a.name, b.name));
}

function edDescendants(id) {
    const out = new Set([id]);
    const walk = parent => edFolders().forEach(f => {
        if (f.parent === parent && !out.has(f.id)) {
            out.add(f.id);
            walk(f.id);
        }
    });
    walk(id);
    return out;
}

function edFolderPath(id) {
    const parts = [];
    let f = edFolderById(id);
    let guard = 0;
    while (f && guard++ < 25) {
        parts.unshift(f.name);
        f = f.parent ? edFolderById(f.parent) : null;
    }
    return parts.join(" / ");
}

function edFlat() {
    const out = [];
    const walk = (parent, depth) => edChildren(parent).forEach(f => {
        out.push({ folder: f, depth });
        walk(f.id, depth + 1);
    });
    walk(null, 0);
    return out;
}

function edFolderOf(uid) {
    const id = edStore(false).assign[uid];
    return id && edFolderById(id) ? id : null;
}

function edAssign(uids, folderId) {
    const s = edStore(true);
    uids.forEach(u => {
        if (folderId) s.assign[u] = folderId;
        else delete s.assign[u];
    });
    save();
}

/* ---------- Entries ---------- */

const edAll = () => Object.values((ed.data && ed.data.entries) || {});

function edNewUid() {
    const ids = edAll().map(e => Number(e.uid)).filter(Number.isFinite);
    return ids.length ? Math.max(...ids) + 1 : 0;
}

function edFiltered() {
    const q = ed.search.trim().toLowerCase();
    let list = edAll();

    if (ed.nav === "none") {
        list = list.filter(e => !edFolderOf(e.uid));
    } else if (ed.nav.startsWith("f:")) {
        const ids = edDescendants(ed.nav.slice(2));
        list = list.filter(e => ids.has(edFolderOf(e.uid)));
    }

    if (q) {
        list = list.filter(e =>
            edTitle(e).toLowerCase().includes(q) ||
            edKeys(e).join(" ").toLowerCase().includes(q) ||
            String(e.content || "").toLowerCase().includes(q) ||
            (edFolderOf(e.uid) ? edFolderPath(edFolderOf(e.uid)).toLowerCase().includes(q) : false)
        );
    }

    const sort = ED_SORTS.some(x => x[0] === libSettings().entrySort) ? libSettings().entrySort : "order-desc";
    const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
    list.sort((a, b) => {
        if (sort === "order-asc") return num(a.order) - num(b.order) || num(a.uid) - num(b.uid);
        if (sort === "title") return libCompare(edTitle(a), edTitle(b));
        if (sort === "new") return num(b.uid) - num(a.uid);
        if (sort === "old") return num(a.uid) - num(b.uid);
        return num(b.order) - num(a.order) || num(a.uid) - num(b.uid);
    });
    return list;
}

/* ---------- Saving (automatic, with a visible status) ---------- */

function edStatus() {
    const label = ed.saving ? "Saving…" : ed.dirty ? "Save" : "Saved";
    $("#ed_save_label").text(label);
    $("#ed_save").toggleClass("lib-btn-on", ed.dirty || ed.saving);
}

async function edWrite(name, data) {
    await libApi("/api/worldinfo/edit", { name, data });
    // Make SillyTavern pick up the change if it already has this lorebook cached
    try { if (WI.worldInfoCache && typeof WI.worldInfoCache.delete === "function") WI.worldInfoCache.delete(name); } catch (e) { /* ignore */ }
    try {
        const ev = ST.event_types && ST.event_types.WORLDINFO_UPDATED;
        if (ev && ST.eventSource) await ST.eventSource.emit(ev, name, data);
    } catch (e) { /* ignore */ }
}

async function edSave() {
    clearTimeout(ed.timer);
    if (!ed.data || !ed.dirty) return true;
    if (ed.saving) {
        ed.again = true;
        return true;
    }
    ed.saving = true;
    ed.dirty = false;
    edStatus();
    try {
        await edWrite(ed.name, ed.data);
        lib.counts.set(ed.name, edAll().length);
    } catch (error) {
        console.error(`[${extensionName}] Saving entries failed:`, error);
        ed.dirty = true;
        ed.saving = false;
        edStatus();
        toast("error", "Couldn't save your changes. They are still on screen, try Save again.", "Library");
        return false;
    }
    ed.saving = false;
    if (ed.again || ed.dirty) {
        ed.again = false;
        return edSave();
    }
    edStatus();
    return true;
}

function edTouch() {
    ed.dirty = true;
    edStatus();
    clearTimeout(ed.timer);
    ed.timer = setTimeout(edSave, 700);
}

/* ---------- Markup ---------- */

function edViewHtml() {
    const sortOpts = ED_SORTS.map(([v, t]) => `<option value="${v}">${t}</option>`).join("");
    return `
    <div class="ed-view" id="ed_view">
        <div class="lib-head">
            <div class="ed-title-wrap">
                <button type="button" class="lib-btn ed-back" id="ed_back"><i class="fa-solid fa-arrow-left"></i><span>Library</span></button>
                <div class="lib-head-text">
                    <h2 id="ed_title">Lorebook</h2>
                    <p id="ed_sub"></p>
                </div>
            </div>
            <div class="lib-head-btns">
                <button type="button" class="lib-btn" id="ed_classic" title="Open in SillyTavern's classic editor"><i class="fa-solid fa-up-right-from-square"></i><span>Classic</span></button>
                <button type="button" class="lib-btn" id="ed_save"><i class="fa-solid fa-floppy-disk"></i><span id="ed_save_label">Saved</span></button>
            </div>
        </div>

        <div class="lib-tools">
            <div class="lib-search">
                <i class="fa-solid fa-magnifying-glass"></i>
                <input type="text" id="ed_search" placeholder="Search entries, keywords or content" autocomplete="off" />
            </div>
            <div class="lib-selects">
                <select id="ed_sort">${sortOpts}</select>
            </div>
            <div class="lib-actions">
                <button type="button" class="lib-btn lib-btn-on" id="ed_add"><i class="fa-solid fa-plus"></i><span>Add Entry</span></button>
                <button type="button" class="lib-btn" id="ed_select"><i class="fa-regular fa-square-check"></i><span>Select</span></button>
                <button type="button" class="lib-btn" id="ed_new_folder"><i class="fa-solid fa-folder-plus"></i><span>New Folder</span></button>
                <button type="button" class="lib-btn" id="ed_subfolder"><i class="fa-solid fa-sitemap"></i><span>Subfolder</span></button>
            </div>
        </div>

        <div class="lib-body">
            <aside class="lib-side">
                <div class="lib-side-head">
                    <h3>Entry folders</h3>
                    <p>Drag entries here, or choose a folder inside each entry.</p>
                </div>
                <div class="lib-nav" id="ed_nav"></div>
            </aside>

            <section class="lib-main">
                <div class="lib-main-head">
                    <div class="lib-main-title">
                        <span id="ed_list_title">All entries</span>
                        <span id="ed_folder_btns" class="lib-folder-btns sn-hidden">
                            <button type="button" class="lib-mini" id="ed_folder_rename"><i class="fa-solid fa-pen"></i><span>Rename</span></button>
                            <button type="button" class="lib-mini" id="ed_folder_delete"><i class="fa-solid fa-trash"></i><span>Delete</span></button>
                        </span>
                    </div>
                    <div class="lib-pager">
                        <span id="ed_count" class="lib-count"></span>
                        <button type="button" class="lib-mini lib-icon" id="ed_prev" title="Previous page"><i class="fa-solid fa-chevron-left"></i></button>
                        <span id="ed_page" class="lib-page"></span>
                        <button type="button" class="lib-mini lib-icon" id="ed_next" title="Next page"><i class="fa-solid fa-chevron-right"></i></button>
                    </div>
                </div>
                <div class="lib-scroll"><div class="ed-list" id="ed_list"></div></div>
                <div class="lib-selbar sn-hidden" id="ed_selbar">
                    <span class="lib-selcount" id="ed_selcount">0 selected</span>
                    <div class="lib-selbtns">
                        <button type="button" class="lib-mini" data-ebulk="all"><i class="fa-solid fa-check-double"></i><span>All</span></button>
                        <button type="button" class="lib-mini" data-ebulk="clear"><i class="fa-solid fa-xmark"></i><span>Clear</span></button>
                        <button type="button" class="lib-mini" data-ebulk="move"><i class="fa-solid fa-folder-open"></i><span>Move</span></button>
                        <button type="button" class="lib-mini" data-ebulk="on"><i class="fa-solid fa-toggle-on"></i><span>Enable</span></button>
                        <button type="button" class="lib-mini" data-ebulk="off"><i class="fa-solid fa-toggle-off"></i><span>Disable</span></button>
                        <button type="button" class="lib-mini" data-ebulk="dup"><i class="fa-solid fa-copy"></i><span>Duplicate</span></button>
                        <button type="button" class="lib-mini" data-ebulk="delete"><i class="fa-solid fa-trash"></i><span>Delete</span></button>
                    </div>
                </div>
            </section>
        </div>
    </div>`;
}

function edModalHtml() {
    const posOpts = ED_POSITIONS.map(([v, t]) => `<option value="${v}">${t}</option>`).join("");
    const logicOpts = ED_LOGIC.map(([v, t]) => `<option value="${v}">${t}</option>`).join("");
    const tri = `<option value="">Default</option><option value="true">Yes</option><option value="false">No</option>`;
    return `
    <div id="ed_entry_overlay" class="lib-modal-overlay">
        <div class="lib-modal">
            <div class="lib-modal-head">
                <h2 id="ed_entry_title">Entry</h2>
                <button type="button" class="lib-mini lib-icon" id="ed_entry_x" title="Close"><i class="fa-solid fa-xmark"></i></button>
            </div>
            <div class="lib-modal-body">
                <label class="ed-label" for="ed_f_comment">Title</label>
                <input type="text" id="ed_f_comment" class="ed-field" placeholder="A name for this entry" autocomplete="off" />

                <label class="ed-label" for="ed_f_folder">Folder</label>
                <select id="ed_f_folder" class="ed-field"></select>

                <div class="ed-toggles">
                    <label class="ed-check"><input type="checkbox" id="ed_f_active" /> <span>Active</span></label>
                    <label class="ed-check"><input type="checkbox" id="ed_f_constant" /> <span>Always on</span></label>
                    <button type="button" id="ed_f_state" class="ed-state" title="Tap to turn this entry on or off"></button>
                </div>

                <label class="ed-label" for="ed_f_keys">Keywords</label>
                <input type="text" id="ed_f_keys" class="ed-field" placeholder="comma, separated, keywords" autocomplete="off" />

                <label class="ed-label" for="ed_f_content">Content</label>
                <textarea id="ed_f_content" class="ed-field ed-area" placeholder="What the AI should know when a keyword shows up"></textarea>
                <div class="ed-hint" id="ed_f_chars"></div>

                <details class="ed-adv">
                    <summary>Advanced</summary>
                    <div class="ed-grid">
                        <div>
                            <label class="ed-label" for="ed_f_keys2">Secondary keywords</label>
                            <input type="text" id="ed_f_keys2" class="ed-field" placeholder="optional filter" autocomplete="off" />
                        </div>
                        <div>
                            <label class="ed-label" for="ed_f_logic">Secondary logic</label>
                            <select id="ed_f_logic" class="ed-field">${logicOpts}</select>
                        </div>
                        <div>
                            <label class="ed-label" for="ed_f_position">Position</label>
                            <select id="ed_f_position" class="ed-field">${posOpts}</select>
                        </div>
                        <div id="ed_f_depth_wrap">
                            <label class="ed-label" for="ed_f_depth">Depth</label>
                            <input type="number" id="ed_f_depth" class="ed-field" inputmode="numeric" />
                        </div>
                        <div>
                            <label class="ed-label" for="ed_f_order">Order</label>
                            <input type="number" id="ed_f_order" class="ed-field" inputmode="numeric" />
                        </div>
                        <div>
                            <label class="ed-label" for="ed_f_prob">Probability %</label>
                            <input type="number" id="ed_f_prob" class="ed-field" inputmode="numeric" min="0" max="100" />
                        </div>
                        <div>
                            <label class="ed-label" for="ed_f_scan">Scan depth</label>
                            <input type="number" id="ed_f_scan" class="ed-field" inputmode="numeric" placeholder="default" />
                        </div>
                        <div>
                            <label class="ed-label" for="ed_f_group">Inclusion group</label>
                            <input type="text" id="ed_f_group" class="ed-field" autocomplete="off" />
                        </div>
                        <div>
                            <label class="ed-label" for="ed_f_case">Case sensitive</label>
                            <select id="ed_f_case" class="ed-field">${tri}</select>
                        </div>
                        <div>
                            <label class="ed-label" for="ed_f_whole">Whole words</label>
                            <select id="ed_f_whole" class="ed-field">${tri}</select>
                        </div>
                    </div>
                </details>
            </div>
            <div class="lib-modal-foot">
                <button type="button" class="lib-btn ed-danger" id="ed_entry_delete"><i class="fa-solid fa-trash"></i><span>Delete</span></button>
                <span class="ed-spacer"></span>
                <button type="button" class="lib-btn" id="ed_entry_cancel">Cancel</button>
                <button type="button" class="lib-btn lib-btn-on" id="ed_entry_save"><i class="fa-solid fa-check"></i><span>Done</span></button>
            </div>
        </div>
    </div>`;
}

/* ---------- Rendering ---------- */

function edRenderNav() {
    const all = edAll();
    const none = all.filter(e => !edFolderOf(e.uid)).length;
    const box = $("#ed_nav").empty();

    const add = (key, icon, label, count, depth = 0) => {
        const item = $("<div class='lib-nav-item'>")
            .attr("data-nav", key)
            .toggleClass("lib-on", ed.nav === key)
            .css("--depth", depth);
        item.append($("<i class='fa-solid'>").addClass(icon));
        item.append($("<span class='lib-nav-label'>").text(label));
        item.append($("<span class='lib-nav-count'>").text(count));
        box.append(item);
    };

    add("all", "fa-layer-group", "All entries", all.length);
    add("none", "fa-file-lines", "No folder", none);
    edFlat().forEach(({ folder, depth }) => {
        const ids = edDescendants(folder.id);
        const n = all.filter(e => ids.has(edFolderOf(e.uid))).length;
        add(`f:${folder.id}`, depth ? "fa-folder-tree" : "fa-folder", folder.name, n, depth);
    });
}

function edRowEl(e) {
    const uid = Number(e.uid);
    const picked = ed.picked.has(uid);
    const row = $("<div class='ed-row' draggable='true'>")
        .attr("data-uid", uid)
        .toggleClass("ed-picked", picked)
        .toggleClass("ed-off", !!e.disable);

    if (ed.select) {
        row.append($("<span class='ed-pick'>").append($("<i>").attr("class", picked ? "fa-solid fa-square-check" : "fa-regular fa-square")));
    }

    const chips = $("<div class='ed-chips'>");
    if (e.disable) chips.append("<span class='ed-chip ed-chip-off'><i class='fa-solid fa-circle-pause'></i> Disabled</span>");
    if (e.constant) chips.append("<span class='ed-chip ed-chip-on'><i class='fa-solid fa-thumbtack'></i> Always</span>");
    chips.append($("<span class='ed-chip'>").text(edPosLabel(e.position)));
    const fid = edFolderOf(uid);
    if (fid) chips.append($("<span class='ed-chip'>").append("<i class='fa-solid fa-folder'></i> ", $("<span>").text(edFolderPath(fid))));
    const keys = edKeys(e);
    keys.slice(0, 3).forEach(k => chips.append($("<span class='ed-chip ed-chip-key'>").text(k)));
    if (keys.length > 3) chips.append($("<span class='ed-chip ed-chip-key'>").text(`+${keys.length - 3}`));

    const body = $("<div class='ed-row-body'>").append(
        $("<div class='ed-row-title'>").text(edTitle(e)),
        chips,
        $("<div class='ed-row-prev'>").text(String(e.content || "").replace(/\s+/g, " ").slice(0, 140))
    );
    row.append(body);

    if (!ed.select) {
        row.append(
            $("<div class='ed-row-ctrl'>").append(
                $("<label class='sn-switch ed-sw' title='Active'>").append(
                    $("<input type='checkbox' class='ed-active'>").prop("checked", !e.disable),
                    "<span class='sn-slider'></span>"
                ),
                $("<button type='button' class='lib-mini lib-icon ed-del' title='Delete'><i class='fa-solid fa-trash'></i></button>")
            )
        );
    }
    return row;
}

function edUpdateSelBar() {
    ed.picked.forEach(u => { if (!ed.data || !ed.data.entries[String(u)]) ed.picked.delete(u); });
    $("#ed_view").toggleClass("ed-selecting", ed.select);
    $("#ed_select").toggleClass("lib-btn-on", ed.select).find("span").text(ed.select ? "Done" : "Select");
    $("#ed_selbar").toggleClass("sn-hidden", !ed.select);
    $("#ed_selcount").text(`${ed.picked.size} selected`);
    $("#ed_selbar [data-ebulk]").each(function () {
        const needs = !["all", "clear"].includes(String($(this).attr("data-ebulk")));
        $(this).prop("disabled", needs && ed.picked.size === 0);
    });
}

function edRender() {
    if (!ed.data) return;
    edRenderNav();

    const all = edFiltered();
    ed.filtered = all;
    const pages = Math.max(1, Math.ceil(all.length / ED_PER_PAGE));
    ed.page = Math.min(Math.max(1, ed.page), pages);
    const slice = all.slice((ed.page - 1) * ED_PER_PAGE, ed.page * ED_PER_PAGE);

    const isFolder = ed.nav.startsWith("f:");
    const title = ed.nav === "none" ? "No folder" : isFolder ? edFolderPath(ed.nav.slice(2)) || "Folder" : "All entries";
    $("#ed_title").text(libPretty(ed.name));
    $("#ed_sub").text(`${edAll().length} ${edAll().length === 1 ? "entry" : "entries"}`);
    $("#ed_list_title").text(title);
    $("#ed_folder_btns").toggleClass("sn-hidden", !isFolder);
    $("#ed_subfolder").toggleClass("lib-btn-off", !isFolder);
    $("#ed_sort").val(ED_SORTS.some(x => x[0] === libSettings().entrySort) ? libSettings().entrySort : "order-desc");
    $("#ed_count").text(`${slice.length} shown / ${all.length} total`);
    $("#ed_page").text(`Page ${ed.page} of ${pages}`);
    $("#ed_prev").prop("disabled", ed.page <= 1);
    $("#ed_next").prop("disabled", ed.page >= pages);

    const list = $("#ed_list").empty();
    if (!edAll().length) {
        list.append($("<div class='lib-empty'>").text("No entries yet. Tap “Add Entry” to write the first one."));
    } else if (!slice.length) {
        list.append($("<div class='lib-empty'>").text("Nothing here. Try another folder or clear the search."));
    } else {
        slice.forEach(e => list.append(edRowEl(e)));
    }
    edUpdateSelBar();
    edStatus();
}

/* ---------- Open / leave ---------- */

async function edOpen(name) {
    ed.name = name;
    ed.data = null;
    ed.dirty = false;
    ed.saving = false;
    ed.nav = "all";
    ed.search = "";
    ed.page = 1;
    ed.select = false;
    ed.picked.clear();
    $("#ed_search").val("");
    $("#ed_title").text(libPretty(name));
    $("#ed_sub").text("Loading…");
    $("#ed_list").empty().append($("<div class='lib-empty'>").text("Loading entries…"));
    $("#lib_panel").addClass("lib-editing");
    edStatus();

    try {
        const data = await (await libApi("/api/worldinfo/get", { name })).json();
        if (!data || typeof data !== "object") throw new Error("unexpected lorebook data");
        if (!data.entries || typeof data.entries !== "object") data.entries = {};
        Object.keys(data.entries).forEach(k => {
            const e = data.entries[k];
            if (e && (e.uid === undefined || e.uid === null)) e.uid = Number(k);
        });
        ed.data = data;
    } catch (error) {
        console.error(`[${extensionName}] Couldn't open lorebook:`, error);
        toast("error", "Couldn't open that lorebook.", "Library");
        edLeave();
        return;
    }
    edRender();
}

function edDiscardUi() {
    $("#ed_entry_overlay").removeClass("ed-open");
    $("#lib_panel").removeClass("lib-editing");
    clearTimeout(ed.timer);
    ed.data = null;
    ed.name = null;
    ed.dirty = false;
}

function edLeave() {
    edDiscardUi();
    libRender();
}

async function edBack() {
    const ok = await edSave();
    if (!ok && !window.confirm("Your last change couldn't be saved. Leave anyway and lose it?")) return;
    edLeave();
}

/* ---------- Entry form ---------- */

function edFillFolderSelect(current) {
    const sel = $("#ed_f_folder").empty();
    sel.append($("<option>").val("").text("No folder"));
    edFlat().forEach(({ folder, depth }) => {
        sel.append($("<option>").val(folder.id).text(`${"— ".repeat(depth)}${folder.name}`));
    });
    sel.val(current || "");
}

function edUpdateChars() {
    const n = String($("#ed_f_content").val() || "").length;
    $("#ed_f_chars").text(`${n.toLocaleString("en-US")} characters`);
}

function edOpenEntry(uid) {
    const isNew = uid === null || uid === undefined;
    const base = isNew ? edDefaultEntry(edNewUid(), edAll().length) : ed.data.entries[String(uid)];
    if (!base) return;

    ed.isNew = isNew;
    ed.draft = JSON.parse(JSON.stringify(base));
    const d = ed.draft;

    $("#ed_entry_title").text(isNew ? "New entry" : "Edit entry");
    $("#ed_entry_delete").toggleClass("sn-hidden", isNew);
    $("#ed_f_comment").val(d.comment || "");
    const folder = isNew ? (ed.nav.startsWith("f:") ? ed.nav.slice(2) : "") : edFolderOf(d.uid);
    edFillFolderSelect(folder);
    $("#ed_f_active").prop("checked", !d.disable);
    edSyncState();
    $("#ed_f_constant").prop("checked", !!d.constant);
    $("#ed_f_keys").val(edKeys(d).join(", "));
    $("#ed_f_content").val(d.content || "");
    $("#ed_f_keys2").val(Array.isArray(d.keysecondary) ? d.keysecondary.join(", ") : "");
    $("#ed_f_logic").val(String(d.selectiveLogic ?? 0));

    // keep unusual positions (like Outlet) selectable instead of losing them
    const pos = $("#ed_f_position");
    pos.find("option[data-extra]").remove();
    if (!ED_POSITIONS.some(x => x[0] === Number(d.position))) {
        pos.append($("<option data-extra='1'>").val(String(d.position)).text(edPosLabel(d.position)));
    }
    pos.val(String(d.position ?? 0));
    $("#ed_f_depth").val(d.depth ?? 4);
    $("#ed_f_depth_wrap").toggleClass("sn-hidden", Number(d.position) !== 4);
    $("#ed_f_order").val(d.order ?? 100);
    $("#ed_f_prob").val(d.probability ?? 100);
    $("#ed_f_scan").val(d.scanDepth === null || d.scanDepth === undefined ? "" : d.scanDepth);
    $("#ed_f_group").val(d.group || "");
    $("#ed_f_case").val(edTri(d.caseSensitive));
    $("#ed_f_whole").val(edTri(d.matchWholeWords));
    edUpdateChars();

    $("#ed_entry_overlay").addClass("ed-open");
    $(".lib-modal-body").scrollTop(0);
}

// Shows (and flips) whether the entry is turned off. Off = SillyTavern never triggers it,
// but it stays in the lorebook until you turn it back on.
function edSyncState() {
    const on = $("#ed_f_active").prop("checked");
    $("#ed_f_state")
        .toggleClass("ed-state-off", !on)
        .html(on
            ? "<i class='fa-solid fa-circle-check'></i> Enabled"
            : "<i class='fa-solid fa-circle-pause'></i> Disabled &mdash; won't trigger");
}

function edCloseEntry() {
    $("#ed_entry_overlay").removeClass("ed-open");
    ed.draft = null;
}

function edSaveEntry() {
    const d = ed.draft;
    if (!d || !ed.data) return;

    edApplyForm(d, {
        comment: $("#ed_f_comment").val(),
        active: $("#ed_f_active").prop("checked"),
        constant: $("#ed_f_constant").prop("checked"),
        keys: $("#ed_f_keys").val(),
        keys2: $("#ed_f_keys2").val(),
        logic: $("#ed_f_logic").val(),
        content: $("#ed_f_content").val(),
        position: $("#ed_f_position").val(),
        depth: $("#ed_f_depth").val(),
        order: $("#ed_f_order").val(),
        probability: $("#ed_f_prob").val(),
        scanDepth: $("#ed_f_scan").val(),
        caseSensitive: $("#ed_f_case").val(),
        wholeWords: $("#ed_f_whole").val(),
        group: $("#ed_f_group").val(),
    });

    if (ed.isNew && !d.comment && !d.key.length && !d.content.trim()) {
        toast("warning", "Add a title, keywords or content first.", "Library");
        return;
    }

    ed.data.entries[String(d.uid)] = d;
    edAssign([d.uid], String($("#ed_f_folder").val() || "") || null);
    const wasNew = ed.isNew;
    edCloseEntry();
    edTouch();
    edRender();
    toast("success", wasNew ? "Entry added" : "Entry updated", "Library");
}

/* ---------- Entry actions ---------- */

function edDeleteEntries(uids) {
    if (!uids.length) return;
    const label = uids.length === 1 ? `“${edTitle(ed.data.entries[String(uids[0])] || {})}”` : `${uids.length} entries`;
    if (!window.confirm(`Delete ${label}? This can't be undone.`)) return;
    const s = edStore(true);
    uids.forEach(u => {
        delete ed.data.entries[String(u)];
        delete s.assign[u];
        ed.picked.delete(u);
    });
    save();
    edTouch();
    edRender();
}

function edDuplicateEntries(uids) {
    let next = edNewUid();
    const made = [];
    uids.forEach(u => {
        const src = ed.data.entries[String(u)];
        if (!src) return;
        const copy = JSON.parse(JSON.stringify(src));
        copy.uid = next++;
        copy.comment = `${String(src.comment || edTitle(src)).trim()} copy`;
        copy.displayIndex = edAll().length + made.length;
        ed.data.entries[String(copy.uid)] = copy;
        const fid = edFolderOf(u);
        if (fid) edAssign([copy.uid], fid);
        made.push(copy.uid);
    });
    if (!made.length) return;
    edTouch();
    edRender();
    toast("success", `Duplicated ${made.length} entr${made.length === 1 ? "y" : "ies"}`, "Library");
}

function edSetDisabled(uids, disabled) {
    uids.forEach(u => {
        const e = ed.data.entries[String(u)];
        if (e) e.disable = disabled;
    });
    edTouch();
    edRender();
    toast("info", `${uids.length} entr${uids.length === 1 ? "y" : "ies"} ${disabled ? "disabled" : "enabled"}`, "Library");
}

function edMoveEntries(uids, folderId) {
    edAssign(uids, folderId);
    edRender();
    toast("success", `Moved ${uids.length} entr${uids.length === 1 ? "y" : "ies"}`, "Library");
}

function edPickedList() {
    return Array.from(ed.picked).filter(u => ed.data && ed.data.entries[String(u)]);
}

function edBulk(act) {
    if (act === "all") {
        ed.filtered.forEach(e => ed.picked.add(Number(e.uid)));
        edRender();
        return;
    }
    if (act === "clear") {
        ed.picked.clear();
        edRender();
        return;
    }
    const uids = edPickedList();
    if (!uids.length) return;
    if (act === "move") {
        const folders = new Set(uids.map(u => edFolderOf(u)));
        const current = folders.size === 1 ? Array.from(folders)[0] : undefined;
        libShowMove(`${uids.length} entr${uids.length === 1 ? "y" : "ies"}`, edFlat(), current, { type: "entries", uids });
    } else if (act === "on") edSetDisabled(uids, false);
    else if (act === "off") edSetDisabled(uids, true);
    else if (act === "dup") edDuplicateEntries(uids);
    else if (act === "delete") edDeleteEntries(uids);
}

/* ---------- Folders inside the lorebook ---------- */

async function edNewFolder(parentId) {
    const input = await libPrompt(parentId ? "New subfolder" : "New folder", "", "Create");
    const name = (input || "").trim();
    if (!name) return;
    if (edChildren(parentId || null).some(f => f.name.toLowerCase() === name.toLowerCase())) {
        toast("warning", "A folder with that name already exists here.", "Library");
        return;
    }
    const folder = { id: uid(), name, parent: parentId || null };
    edStore(true).folders.push(folder);
    save();
    ed.nav = `f:${folder.id}`;
    ed.page = 1;
    edRender();
}

async function edRenameFolder() {
    if (!ed.nav.startsWith("f:")) return;
    const f = edFolderById(ed.nav.slice(2));
    if (!f) return;
    const input = await libPrompt("Rename folder", f.name, "Rename");
    const name = (input || "").trim();
    if (!name || name === f.name) return;
    f.name = name;
    save();
    edRender();
}

function edDeleteFolder() {
    if (!ed.nav.startsWith("f:")) return;
    const id = ed.nav.slice(2);
    const f = edFolderById(id);
    if (!f) return;
    if (!window.confirm(`Delete the folder “${f.name}” and its subfolders? The entries inside are kept and move to No folder.`)) return;
    const ids = edDescendants(id);
    const s = edStore(true);
    s.folders = s.folders.filter(x => !ids.has(x.id));
    Object.keys(s.assign).forEach(u => { if (ids.has(s.assign[u])) delete s.assign[u]; });
    save();
    ed.nav = "all";
    ed.page = 1;
    edRender();
}

/* ---------- Events ---------- */

function edBind() {
    $("#ed_back").on("click", edBack);
    $("#ed_save").on("click", async () => {
        const ok = await edSave();
        if (ok) toast("success", "Saved", "Library");
    });
    $("#ed_classic").on("click", async () => {
        const name = ed.name;
        const ok = await edSave();
        if (!ok) return;
        edLeave();
        libOpenInEditor(name);
    });

    $("#ed_search").on("input", function () {
        ed.search = String($(this).val() || "");
        ed.page = 1;
        edRender();
    });
    $("#ed_sort").on("change", function () {
        libSettings().entrySort = String($(this).val());
        ed.page = 1;
        save();
        edRender();
    });
    $("#ed_add").on("click", () => edOpenEntry(null));
    $("#ed_select").on("click", () => {
        ed.select = !ed.select;
        if (!ed.select) ed.picked.clear();
        edRender();
    });
    $("#ed_new_folder").on("click", () => edNewFolder(null));
    $("#ed_subfolder").on("click", () => {
        if (!ed.nav.startsWith("f:")) {
            toast("info", "Open a folder first, then tap Subfolder.", "Library");
            return;
        }
        edNewFolder(ed.nav.slice(2));
    });
    $("#ed_folder_rename").on("click", edRenameFolder);
    $("#ed_folder_delete").on("click", edDeleteFolder);
    $("#ed_prev").on("click", () => { ed.page--; edRender(); });
    $("#ed_next").on("click", () => { ed.page++; edRender(); });

    $("#ed_nav").on("click", ".lib-nav-item", function () {
        ed.nav = String($(this).attr("data-nav"));
        ed.page = 1;
        edRender();
    });

    // Entry rows
    const uidOf = el => Number($(el).closest(".ed-row").attr("data-uid"));
    $("#ed_list").on("click", ".ed-sw", e => e.stopPropagation());
    $("#ed_list").on("change", ".ed-active", function () {
        const e = ed.data.entries[String(uidOf(this))];
        if (!e) return;
        e.disable = !this.checked;
        $(this).closest(".ed-row").toggleClass("ed-off", e.disable);
        edTouch();
    });
    $("#ed_list").on("click", ".ed-del", function (e) {
        e.stopPropagation();
        edDeleteEntries([uidOf(this)]);
    });
    $("#ed_list").on("click", ".ed-row", function () {
        const u = uidOf(this);
        if (ed.select) {
            if (ed.picked.has(u)) ed.picked.delete(u);
            else ed.picked.add(u);
            const on = ed.picked.has(u);
            $(this).toggleClass("ed-picked", on);
            $(this).find(".ed-pick i").attr("class", on ? "fa-solid fa-square-check" : "fa-regular fa-square");
            edUpdateSelBar();
        } else {
            edOpenEntry(u);
        }
    });

    // Drag entries onto a folder (desktop / tablet)
    $("#ed_list").on("dragstart", ".ed-row", function (e) {
        const dt = e.originalEvent.dataTransfer;
        dt.setData("text/plain", String(uidOf(this)));
        dt.effectAllowed = "move";
    });
    $("#ed_nav").on("dragover", ".lib-nav-item", function (e) {
        const key = String($(this).attr("data-nav"));
        if (key === "none" || key.startsWith("f:")) {
            e.preventDefault();
            $(this).addClass("lib-drop");
        }
    });
    $("#ed_nav").on("dragleave", ".lib-nav-item", function () { $(this).removeClass("lib-drop"); });
    $("#ed_nav").on("drop", ".lib-nav-item", function (e) {
        e.preventDefault();
        $(this).removeClass("lib-drop");
        const key = String($(this).attr("data-nav"));
        const u = Number(e.originalEvent.dataTransfer.getData("text/plain"));
        if (!ed.data || !ed.data.entries[String(u)]) return;
        const uids = ed.picked.has(u) && ed.picked.size > 1 ? edPickedList() : [u];
        if (key === "none") edMoveEntries(uids, null);
        else if (key.startsWith("f:")) edMoveEntries(uids, key.slice(2));
    });

    // Selection bar
    $("#ed_selbar").on("click", "[data-ebulk]", function () {
        edBulk(String($(this).attr("data-ebulk")));
    });

    // Entry form
    $("#ed_entry_x, #ed_entry_cancel").on("click", edCloseEntry);
    $("#ed_entry_save").on("click", edSaveEntry);
    $("#ed_entry_delete").on("click", () => {
        const d = ed.draft;
        if (!d) return;
        edCloseEntry();
        edDeleteEntries([d.uid]);
    });
    $("#ed_f_content").on("input", edUpdateChars);
    $("#ed_f_active").on("change", edSyncState);
    $("#ed_f_state").on("click", function () {
        const box = $("#ed_f_active");
        box.prop("checked", !box.prop("checked"));
        edSyncState();
    });
    $("#ed_f_position").on("change", function () {
        $("#ed_f_depth_wrap").toggleClass("sn-hidden", Number($(this).val()) !== 4);
    });
}

/* ------------------------------------------------------------------ */
/* Init                                                                */
/* ------------------------------------------------------------------ */

jQuery(async () => {
    console.log(`[${extensionName}] Loading...`);

    try {
        initSettings();
    } catch (error) {
        console.error(`[${extensionName}] ❌ Settings failed:`, error);
        return;
    }

    // Settings drawer with one checkbox per feature
    try {
        const settingsHtml = await $.get(new URL("settings.html", import.meta.url).href);
        $("#extensions_settings2").append(settingsHtml);

        $("#aki_delete_enabled").prop("checked", delEnabled()).on("input", function () {
            delSettings().enabled = Boolean($(this).prop("checked"));
            save();
            toolbarRefresh();
            toast("info", `Message delete options ${delSettings().enabled ? "enabled" : "disabled"}`, "Delete Options");
        });

        $("#aki_scene_enabled").prop("checked", getSettings().enabled).on("input", function () {
            getSettings().enabled = Boolean($(this).prop("checked"));
            save();
            if (!getSettings().enabled) {
                setPrompt("");
                closeOverlay("#sn_overlay");
                closeOverlay("#sn_tpl_overlay");
                closeOverlay("#sn_edit_overlay");
            }
            refreshUI();
            toast("info", `Scene notes ${getSettings().enabled ? "enabled" : "disabled"}`, "Scene Notes");
        });

        $("#aki_copy_enabled").prop("checked", copyEnabled()).on("input", function () {
            copySettings().enabled = Boolean($(this).prop("checked"));
            save();
            toolbarRefresh();
            toast("info", `Copy message ${copySettings().enabled ? "enabled" : "disabled"}`, "Copy Message");
        });

        $("#aki_rbt_enabled").prop("checked", rbtEnabled()).on("input", function () {
            rbtSettings().enabled = Boolean($(this).prop("checked"));
            save();
            rbtSync();
            toast("info", `RedBird support ${rbtSettings().enabled ? "enabled" : "disabled"}`, "RedBird");
        });

        $("#aki_nick_enabled").prop("checked", nkEnabled()).on("input", function () {
            nkSettings().enabled = Boolean($(this).prop("checked"));
            save();
            nkRenderEditors();
            nkAnnotate();
            toast("info", `Menu nicknames ${nkSettings().enabled ? "enabled" : "disabled"}`, "Nicknames");
        });

        $("#aki_dm_enabled").prop("checked", dmEnabled()).on("input", function () {
            dmSettings().enabled = Boolean($(this).prop("checked"));
            save();
            dmRender();
            toast("info", `Description macro buttons ${dmSettings().enabled ? "enabled" : "disabled"}`, "Macros");
        });

        $("#aki_fonts_enabled").prop("checked", fontsEnabled()).on("input", function () {
            fontSettings().enabled = Boolean($(this).prop("checked"));
            save();
            fontsApply();
            toast("info", `Custom fonts ${fontSettings().enabled ? "enabled" : "disabled"}`, "Fonts");
        });

        $("#aki_ego_enabled").prop("checked", egoEnabled()).on("input", function () {
            egoSettings().enabled = Boolean($(this).prop("checked"));
            save();
            egoRender();
            toast("info", `Persona versions ${egoSettings().enabled ? "enabled" : "disabled"}`, "Versions");
        });

        $("#aki_bookmark_enabled").prop("checked", bmEnabled()).on("input", function () {
            bmSettings().enabled = Boolean($(this).prop("checked"));
            save();
            toolbarRefresh();
            toast("info", `Message bookmarks ${bmSettings().enabled ? "enabled" : "disabled"}`, "Bookmarks");
        });

        $("#aki_folders_enabled").prop("checked", fldEnabled()).on("input", function () {
            fldSettings().enabled = Boolean($(this).prop("checked"));
            save();
            fldRefresh();
            toast("info", `Character folders ${fldSettings().enabled ? "enabled" : "disabled"}`, "Folders");
        });

        $("#aki_folders_hide").prop("checked", !!fldSettings().hideInList).on("input", function () {
            fldSettings().hideInList = Boolean($(this).prop("checked"));
            save();
            fldMarkList();
        });

        $("#aki_zoom_enabled").prop("checked", zoomEnabled()).on("input", function () {
            zoomSettings().enabled = Boolean($(this).prop("checked"));
            save();
            zRefresh();
            toast("info", `Enlarge avatar ${zoomSettings().enabled ? "enabled" : "disabled"}`, "Avatar Zoom");
        });

        $("#aki_library_enabled").prop("checked", libEnabled()).on("input", function () {
            libSettings().enabled = Boolean($(this).prop("checked"));
            save();
            libRefreshEnabled();
            toast("info", `Lorebook Library ${libSettings().enabled ? "enabled" : "disabled"}`, "Library");
        });
    } catch (error) {
        console.warn(`[${extensionName}] Could not load settings.html:`, error);
    }

    // Each feature starts on its own, so one failing can't break the other
    try {
        initDeleteOptions();
        console.log(`[${extensionName}] ✅ Message delete options ready`);
    } catch (error) {
        console.error(`[${extensionName}] ❌ Message delete options failed:`, error);
    }

    try {
        initCopyOptions();
        console.log(`[${extensionName}] ✅ Copy message ready`);
    } catch (error) {
        console.error(`[${extensionName}] ❌ Copy message failed:`, error);
    }

    try {
        initRedBird();
        console.log(`[${extensionName}] ✅ RedBird support ready`);
    } catch (error) {
        console.error(`[${extensionName}] ❌ RedBird support failed:`, error);
    }

    try {
        initNicknames();
        console.log(`[${extensionName}] ✅ Menu nicknames ready`);
    } catch (error) {
        console.error(`[${extensionName}] ❌ Menu nicknames failed:`, error);
    }

    try {
        initDescMacros();
        console.log(`[${extensionName}] ✅ Description macros ready`);
    } catch (error) {
        console.error(`[${extensionName}] ❌ Description macros failed:`, error);
    }

    try {
        initFonts();
        console.log(`[${extensionName}] ✅ Custom fonts ready`);
    } catch (error) {
        console.error(`[${extensionName}] ❌ Custom fonts failed:`, error);
    }

    try {
        initAlterEgo();
        console.log(`[${extensionName}] ✅ Persona versions ready`);
    } catch (error) {
        console.error(`[${extensionName}] ❌ Persona versions failed:`, error);
    }

    try {
        initBookmarks();
        console.log(`[${extensionName}] ✅ Message bookmarks ready`);
    } catch (error) {
        console.error(`[${extensionName}] ❌ Message bookmarks failed:`, error);
    }

    try {
        initFolders();
        console.log(`[${extensionName}] ✅ Character folders ready`);
    } catch (error) {
        console.error(`[${extensionName}] ❌ Character folders failed:`, error);
    }

    try {
        initAvatarZoom();
        console.log(`[${extensionName}] ✅ Avatar zoom ready`);
    } catch (error) {
        console.error(`[${extensionName}] ❌ Avatar zoom failed:`, error);
    }

    try {
        initLibrary();
        console.log(`[${extensionName}] ✅ Lorebook library ready`);
    } catch (error) {
        console.error(`[${extensionName}] ❌ Lorebook library failed:`, error);
    }

    try {
        buildUI();
        bindUI();
        addMenuItem();
        hookEvents();
        refreshUI();
        console.log(`[${extensionName}] ✅ Scene notes ready`);
    } catch (error) {
        console.error(`[${extensionName}] ❌ Scene notes failed:`, error);
    }
});
