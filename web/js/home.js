// Home page: institution search with OpenAlex autocomplete. Picking a
// suggestion (or pressing Search, which takes the best match) opens the
// publications page for that institution.
import { client, normalizeInstitutionId } from "./openalex.js";
import { initShell } from "./shell.js";
import { institutionPicker } from "./picker.js";

initShell();
const form = document.getElementById("search-form");
const input = document.getElementById("university-name");
const hidden = document.getElementById("institution-id");
const errorEl = document.getElementById("search-error");

const open = (id) => { location.href = `institution.html?id=${encodeURIComponent(id)}`; };

institutionPicker(input, document.getElementById("autocomplete-suggestions"), (item) => {
  input.value = item.name;
  hidden.value = item.id;
  open(item.id);
}, { onType: () => { hidden.value = ""; } });

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  errorEl.hidden = true;
  const picked = normalizeInstitutionId(hidden.value) || normalizeInstitutionId(input.value);
  if (picked) return open(picked);
  const name = input.value.trim();
  if (!name) return;
  try {
    const match = await client().findInstitution(name);
    if (!match) throw new Error(`No institution in OpenAlex matches “${name}”.`);
    open(match.id);
  } catch (err) {
    errorEl.textContent = err.hint || err.message;
    errorEl.hidden = false;
  }
});
