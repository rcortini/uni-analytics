document.addEventListener("DOMContentLoaded", function () {
  const input = document.getElementById("institution-search");
  const box = document.getElementById("compare-suggestions");
  const list = document.getElementById("selected-institutions");

  function addChip(id, name) {
    if (list.querySelector(`[data-id="${CSS.escape(id)}"]`)) return;
    const li = document.createElement("li");
    li.className = "chip";
    li.dataset.id = id;
    li.append(name);
    for (const [field, value] of [["id", id], ["name", name]]) {
      const hidden = document.createElement("input");
      hidden.type = "hidden";
      hidden.name = field;
      hidden.value = value;
      li.append(hidden);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove";
    remove.setAttribute("aria-label", "Remove");
    remove.textContent = "×";
    li.append(remove);
    list.append(li);
  }

  list.addEventListener("click", function (event) {
    if (event.target.classList.contains("remove")) event.target.closest("li").remove();
  });

  let latest = 0;
  input.addEventListener("input", async function () {
    const query = input.value.trim();
    if (query.length < 3) { box.style.display = "none"; return; }
    const ticket = ++latest;
    const response = await fetch(`https://api.openalex.org/autocomplete/institutions?q=${encodeURIComponent(query)}`);
    const data = await response.json();
    if (ticket !== latest) return;  // a newer keystroke already answered
    box.innerHTML = "";
    if (!data.results.length) { box.style.display = "none"; return; }
    for (const item of data.results) {
      const row = document.createElement("div");
      row.className = "suggestion-item";
      row.textContent = item.hint ? `${item.display_name} (${item.hint})` : item.display_name;
      row.addEventListener("click", function () {
        addChip(item.id.split("/").pop(), item.display_name);
        input.value = "";
        box.style.display = "none";
      });
      box.append(row);
    }
    box.style.display = "block";
  });

  // Enter in the search box should not submit the form
  input.addEventListener("keydown", function (event) {
    if (event.key === "Enter") event.preventDefault();
  });

  document.addEventListener("click", function (event) {
    if (event.target !== input) box.style.display = "none";
  });
});
