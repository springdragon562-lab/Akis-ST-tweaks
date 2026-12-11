/**
 * Aki's ST Tweaks
 *  1. Scene Notes: hidden OOC nudge, opened from the ☰ menu (under Impersonate)
 *  2. Message Delete Options: trash icon in each message toolbar
 *  3. Copy Message: copy icon beside the trash icon (with / without markdown)
 *  4. Character Folders: folder button beside the character search icon
 *  5. Enlarge Avatar: tap a chat avatar to float it, drag / pinch / rotate / close
 * Each feature can be switched on/off in Extensions → Aki's ST Tweaks.
 */
import { extension_settings, getContext } from "../../../extensions.js";
import * as ST from "../../../../script.js";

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
    root.avatarZoom = Object.assign({ enabled: true, cx: null, cy: null, w: null, rot: 0 }, root.avatarZoom || {});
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
    if (!wantDel && !wantCopy) return;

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
    toolbarAdd();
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
            await ST.selectCharacterById(String(chid), { switchMenu: true });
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

    fldShowEditor();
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

    // While searching, show everything so nothing is "lost" inside a folder
    const searching = String($("#character_search_bar").val() || "").trim().length > 0;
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
