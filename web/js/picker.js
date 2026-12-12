// Institution autocomplete shared by the search, benchmark and topics pages.
import { client } from "./openalex.js";

/**
 * Wire ``input`` + ``box`` to OpenAlex institution autocomplete. ``onPick`` gets
 * ``{id, name, hint}``. ``onType`` runs on every keystroke.
 */
export function institutionPicker(input, box, onPick, { onType, onError, minLength = 3 } = {}) {
  let timer, ticket = 0, items = [], active = -1;
  const hide = () => { box.style.display = "none"; active = -1; };
  const highlight = () => [...box.children].forEach((c, i) => c.classList.toggle("is-active", i === active));

  async function suggest() {
    const q = input.value.trim();
    const mine = ++ticket;
    try {
      const data = await client().get("autocomplete/institutions", { q });
      if (mine !== ticket) return; // a newer keystroke already answered
      items = (data.results || []).map((r) => ({ id: r.id.split("/").pop(), name: r.display_name, hint: r.hint }));
      box.replaceChildren(...items.map((item) => {
        const div = document.createElement("div");
        div.className = "suggestion-item";
        div.textContent = item.hint ? `${item.name} (${item.hint})` : item.name;
        div.addEventListener("mousedown", (e) => { e.preventDefault(); hide(); onPick(item); });
        return div;
      }));
      active = -1;
      box.style.display = items.length ? "block" : "none";
    } catch (err) {
      hide();
      onError?.(err);
    }
  }

  input.addEventListener("input", () => {
    onType?.();
    clearTimeout(timer);
    if (input.value.trim().length < minLength) { ticket++; hide(); return; }
    timer = setTimeout(suggest, 200);
  });
  input.addEventListener("keydown", (e) => {
    const open = box.style.display === "block" && items.length;
    if (e.key === "ArrowDown" && open) { e.preventDefault(); active = (active + 1) % items.length; highlight(); }
    else if (e.key === "ArrowUp" && open) { e.preventDefault(); active = (active - 1 + items.length) % items.length; highlight(); }
    else if (e.key === "Enter" && open && active >= 0) { e.preventDefault(); const it = items[active]; hide(); onPick(it); }
    else if (e.key === "Escape") hide();
  });
  input.addEventListener("blur", () => setTimeout(hide, 150));
}
