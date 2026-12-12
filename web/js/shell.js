// Page chrome shared by every page: the Settings dialog where visitors paste
// their own OpenAlex API key, and Chart.js defaults.

import { client, getApiKey, setApiKey, OpenAlexClient } from "./openalex.js";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
};

function updateBadge(button) {
  const hasKey = Boolean(getApiKey());
  button.classList.toggle("has-key", hasKey);
  button.querySelector(".key-state").textContent = hasKey ? "API key set" : "No API key";
}

function buildDialog(button) {
  const input = el("input", {
    type: "password", id: "api-key-input", autocomplete: "off", spellcheck: false,
    placeholder: "Paste your OpenAlex API key", value: getApiKey(),
  });
  const show = el("input", { type: "checkbox", id: "api-key-show" });
  show.addEventListener("change", () => { input.type = show.checked ? "text" : "password"; });
  const status = el("p", { className: "status", role: "status" });
  const setStatus = (text, isError = false) => {
    status.textContent = text;
    status.classList.toggle("is-error", isError);
  };

  const save = el("button", { type: "submit", className: "btn btn-primary", textContent: "Save" });
  const remove = el("button", { type: "button", className: "btn", textContent: "Remove key" });
  const test = el("button", { type: "button", className: "btn", textContent: "Test key" });
  const clear = el("button", { type: "button", className: "link-btn", textContent: "Clear cached OpenAlex data" });
  const close = el("button", { type: "button", className: "dialog-close", textContent: "×", title: "Close" });
  close.setAttribute("aria-label", "Close settings");

  const form = el("form", { method: "dialog", className: "settings-form" },
    el("div", { className: "settings-head" }, el("h2", { textContent: "OpenAlex API key" }), close),
    el("p", {},
      "All data comes from ", el("a", { href: "https://openalex.org", target: "_blank", rel: "noopener", textContent: "OpenAlex" }),
      ", straight from your browser. Without a key it works with a small daily budget shared by everyone on your " +
      "network; a free key gives you your own, larger budget. Create one at ",
      el("a", { href: "https://openalex.org/settings/api", target: "_blank", rel: "noopener", textContent: "openalex.org/settings/api" }),
      "."),
    el("label", { className: "settings-field", htmlFor: "api-key-input" }, "API key", input),
    el("label", { className: "settings-show" }, show, " show key"),
    el("p", { className: "note" },
      "The key is saved only in this browser (localStorage) and is sent only to api.openalex.org. " +
      "This site has no server of its own. Remove it here when you use a shared computer."),
    el("div", { className: "settings-actions" }, save, test, remove),
    status,
    el("p", { className: "note" },
      "Answers from OpenAlex are cached in this browser for a day, so repeat views cost nothing. ", clear),
  );
  const dialog = el("dialog", { className: "settings-dialog", id: "settings-dialog" }, form);
  dialog.setAttribute("aria-labelledby", "settings-title");
  form.querySelector("h2").id = "settings-title";

  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  form.addEventListener("submit", (e) => {
    const before = getApiKey();
    setApiKey(input.value);
    updateBadge(button);
    if (before !== getApiKey()) {
      e.preventDefault();
      setStatus(getApiKey() ? "Saved. Reloading with your key…" : "Key removed.");
      setTimeout(() => location.reload(), 500);
    }
  });
  remove.addEventListener("click", () => {
    input.value = "";
    const had = Boolean(getApiKey());
    setApiKey("");
    updateBadge(button);
    setStatus("Key removed from this browser.");
    if (had) setTimeout(() => location.reload(), 600);
  });
  test.addEventListener("click", async () => {
    const key = input.value.trim();
    setStatus("Asking OpenAlex…");
    const probe = new OpenAlexClient({ apiKey: key, ttlMs: 0, maxRetries: 0 });
    try {
      await probe.get("institutions/I40120149", { select: "id" });
      const rl = probe.lastRateLimit;
      const budget = rl && Number.isFinite(rl.remainingUsd)
        ? ` Budget left today: $${rl.remainingUsd.toFixed(2)} of $${rl.limitUsd.toFixed(2)}.` : "";
      setStatus(`${key ? "The key works." : "OpenAlex answers without a key."}${budget}`);
    } catch (err) {
      setStatus(err.hint || err.message, true);
    }
  });
  clear.addEventListener("click", async () => {
    const n = await client().clearCache();
    setStatus(`Cleared ${n} cached answer${n === 1 ? "" : "s"}.`);
  });
  document.body.append(dialog);
  return { dialog, input, setStatus };
}

export function initShell() {
  if (window.Chart) Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  const button = document.getElementById("settings-btn");
  if (!button) return;
  let ui = null;
  updateBadge(button);
  button.addEventListener("click", () => {
    ui = ui || buildDialog(button);
    ui.input.value = getApiKey();
    ui.setStatus("");
    ui.dialog.showModal();
    ui.input.focus();
  });
  // Error messages can link straight to the dialog.
  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-open-settings]")) { e.preventDefault(); button.click(); }
  });
}

/** An error's user-facing text, as a node with a Settings link when a key would help. */
export function errorNode(err, prefix = "Could not load the data: ") {
  const text = err?.hint || err?.message || String(err);
  const span = el("span", {}, prefix + text);
  if (/API key|Settings/.test(text)) {
    const link = el("a", { href: "#", textContent: "Open Settings" });
    link.dataset.openSettings = "";
    span.append(" ", link);
  }
  return span;
}
