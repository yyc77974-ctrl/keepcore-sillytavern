// Keepcore Memory — SillyTavern Third-Party Extension
// Connects SillyTavern chats to a local Keepcore Memory SQLite bridge
// (100% local-first, character/chat/branch isolated, swipe/edit/delete safe).

import {
  eventSource,
  event_types,
  getCurrentChatId,
  saveSettingsDebounced,
  setExtensionPrompt,
  extension_prompt_types,
  extension_prompt_roles,
} from "../../../../script.js";
import { extension_settings, getContext } from "../../../extensions.js";

const EXT_NAME = "keepcore-memory";
const PROMPT_KEY = "keepcore_memory_context";

const DEFAULT_SETTINGS = {
  enabled: true,
  baseUrl: "http://127.0.0.1:8765",
  token: "",
  tokenBudget: 1000,
  recallLimit: 8,
  recentTurns: 4,
  includePinned: true,
  includeCallbacks: true,
  useLlmExtract: false,
  llmApiUrl: "",
  llmModel: "",
  llmApiKey: "",
};

function getSettings() {
  if (!extension_settings[EXT_NAME]) {
    extension_settings[EXT_NAME] = { ...DEFAULT_SETTINGS };
  }
  return Object.assign(DEFAULT_SETTINGS, extension_settings[EXT_NAME]);
}

function getScope() {
  const ctx = getContext();
  const charId = ctx.characterId !== undefined && ctx.characters?.[ctx.characterId]
    ? (ctx.characters[ctx.characterId].avatar || String(ctx.characterId))
    : "default_char";
  const chatId = getCurrentChatId() || "default_chat";
  return { character_id: String(charId), chat_id: String(chatId), branch_id: "main" };
}

function headers(s) {
  const h = { "Content-Type": "application/json" };
  if (s.token) h["X-Keepcore-Token"] = s.token;
  return h;
}

async function postJson(path, body) {
  const s = getSettings();
  const res = await fetch(s.baseUrl.replace(/\/$/, "") + path, {
    method: "POST",
    headers: headers(s),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`Keepcore ${path} HTTP ${res.status}: ${err.slice(0, 160)}`);
  }
  return res.json();
}

async function syncTurn(messageId, replace = true) {
  const s = getSettings();
  if (!s.enabled || !s.token) return;
  const ctx = getContext();
  const msg = ctx.chat?.[messageId];
  if (!msg || !msg.mes) return;
  const scope = getScope();
  const payload = {
    ...scope,
    turn_index: Number(messageId),
    speaker: msg.is_user ? "user" : (msg.name || "char"),
    text: String(msg.mes),
    replace,
    tag_emotions: true,
  };
  if (s.useLlmExtract && s.llmApiUrl && s.llmModel) {
    payload.llm = {
      api_url: s.llmApiUrl,
      model: s.llmModel,
      api_key: s.llmApiKey || "",
    };
  }
  try {
    await postJson("/api/st/sync-turn", payload);
  } catch (err) {
    console.warn("[Keepcore] syncTurn failed:", err);
  }
}

async function rollbackFrom(fromTurn) {
  const s = getSettings();
  if (!s.enabled || !s.token) return;
  try {
    await postJson("/api/st/rollback", {
      ...getScope(),
      from_turn: Number(fromTurn),
    });
  } catch (err) {
    console.warn("[Keepcore] rollback failed:", err);
  }
}

async function injectMemoryForGeneration() {
  const s = getSettings();
  if (!s.enabled) {
    setExtensionPrompt(PROMPT_KEY, "", extension_prompt_types.IN_PROMPT, 0);
    return;
  }
  const ctx = getContext();
  const recent = (ctx.chat || []).slice(-2).map((m) => m.mes || "").join("\n");
  if (!recent.trim()) return;
  try {
    const data = await postJson("/api/st/recall", {
      ...getScope(),
      query: recent,
      limit: Number(s.recallLimit) || 8,
      recent_turns: Number(s.recentTurns) || 4,
      token_budget: Number(s.tokenBudget) || 1000,
      include_pinned: Boolean(s.includePinned),
      include_callbacks: Boolean(s.includeCallbacks),
    });
    const text = data?.packed_text || "";
    setExtensionPrompt(
      PROMPT_KEY,
      text ? `[Keepcore Long-Term Memory]\n${text}\n[/Keepcore Long-Term Memory]` : "",
      extension_prompt_types.IN_PROMPT,
      2,
      false,
      extension_prompt_roles.SYSTEM
    );
  } catch (err) {
    console.warn("[Keepcore] recall failed:", err);
  }
}

function renderSettingsPanel() {
  const s = getSettings();
  const html = `
  <div class="kc-settings inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
      <b>Keepcore Memory (Local RP)</b>
      <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
      <div class="kc-row">
        <label><input type="checkbox" id="kc_enabled" ${s.enabled ? "checked" : ""}> Enable Memory</label>
        <label><input type="checkbox" id="kc_pinned" ${s.includePinned ? "checked" : ""}> Inject Canon</label>
        <label><input type="checkbox" id="kc_callbacks" ${s.includeCallbacks ? "checked" : ""}> Callbacks</label>
      </div>
      <div class="kc-row"><label>Bridge URL</label><input type="text" id="kc_url" class="text_pole" value="${s.baseUrl}"></div>
      <div class="kc-row"><label>Write Token</label><input type="password" id="kc_token" class="text_pole" value="${s.token}" placeholder="Paste token printed by dashboard"></div>
      <div class="kc-row"><label>Token Budget</label><input type="number" id="kc_budget" class="text_pole" value="${s.tokenBudget}" min="128" max="8000"></div>
      <div class="kc-row"><label>Recall Limit</label><input type="number" id="kc_limit" class="text_pole" value="${s.recallLimit}" min="1" max="30"></div>
      <div class="kc-row"><label><input type="checkbox" id="kc_use_llm" ${s.useLlmExtract ? "checked" : ""}> LLM Fact Extract</label></div>
      <div class="kc-row"><label>LLM API URL</label><input type="text" id="kc_llm_url" class="text_pole" value="${s.llmApiUrl}" placeholder="http://127.0.0.1:11434/v1"></div>
      <div class="kc-row"><label>LLM Model</label><input type="text" id="kc_llm_model" class="text_pole" value="${s.llmModel}" placeholder="deepseek-chat / qwen2.5:7b"></div>
      <div class="kc-row"><label>LLM API Key</label><input type="password" id="kc_llm_key" class="text_pole" value="${s.llmApiKey}"></div>
      <div class="kc-row">
        <button id="kc_test_btn" class="menu_button">Test Connection</button>
        <a id="kc_open_dash" class="menu_button" href="${s.baseUrl}" target="_blank">Open Panel</a>
      </div>
      <div id="kc_status" class="kc-status">Idle</div>
    </div>
  </div>`;
  $("#extensions_settings").append(html);

  const bind = (sel, key, conv = (v) => v) => {
    $(sel).on("change input", function () {
      const cur = getSettings();
      cur[key] = this.type === "checkbox" ? this.checked : conv(this.value);
      saveSettingsDebounced();
    });
  };
  bind("#kc_enabled", "enabled");
  bind("#kc_pinned", "includePinned");
  bind("#kc_callbacks", "includeCallbacks");
  bind("#kc_url", "baseUrl");
  bind("#kc_token", "token");
  bind("#kc_budget", "tokenBudget", Number);
  bind("#kc_limit", "recallLimit", Number);
  bind("#kc_use_llm", "useLlmExtract");
  bind("#kc_llm_url", "llmApiUrl");
  bind("#kc_llm_model", "llmModel");
  bind("#kc_llm_key", "llmApiKey");

  $("#kc_test_btn").on("click", async () => {
    const el = $("#kc_status");
    try {
      const url = getSettings().baseUrl.replace(/\/$/, "") + "/api/st/health";
      const r = await fetch(url);
      const j = await r.json();
      el.removeClass("err").addClass("ok").text(`Connected v${j.version} (write=${j.allow_write})`);
    } catch (e) {
      el.removeClass("ok").addClass("err").text(`Error: ${e.message}`);
    }
  });
}

jQuery(async () => {
  renderSettingsPanel();
  eventSource.on(event_types.MESSAGE_SENT, (id) => syncTurn(id, true));
  eventSource.on(event_types.MESSAGE_RECEIVED, (id) => syncTurn(id, true));
  eventSource.on(event_types.MESSAGE_EDITED, (id) => syncTurn(id, true));
  eventSource.on(event_types.MESSAGE_SWIPED, (id) => syncTurn(id, true));
  eventSource.on(event_types.MESSAGE_DELETED, (id) => rollbackFrom(id));
  eventSource.on(event_types.GENERATION_STARTED, () => injectMemoryForGeneration());
  eventSource.on(event_types.CHAT_CHANGED, () => {
    setExtensionPrompt(PROMPT_KEY, "", extension_prompt_types.IN_PROMPT, 0);
  });
  console.log("[Keepcore Memory] SillyTavern extension loaded.");
});
