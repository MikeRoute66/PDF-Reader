const root = document.documentElement;
const focusColor = document.querySelector("#focus-color");
const speed = document.querySelector("#speed");
const controls = ["theme", "font-size", "focus-color", "default-speed", "auto-fullscreen"];
const storageKey = "pdf-reader-preferences";
let saved = {};
try {
  saved = JSON.parse(localStorage.getItem(storageKey)) ?? {};
} catch {
  // Settings remain usable when local storage is unavailable.
}

for (const id of controls) {
  const control = document.getElementById(id);
  if (typeof saved[id] === "boolean" && control.type === "checkbox") {
    control.checked = saved[id];
  } else if (typeof saved[id] === "string" && control.type !== "checkbox") {
    const fallback = control.value;
    control.value = saved[id];
    if (!control.value || !control.checkValidity()) control.value = fallback;
  }
  control.addEventListener("input", () => {
    if (!control.checkValidity() || !control.value) return;
    if (id === "default-speed") {
      speed.value = control.value;
      speed.dispatchEvent(new Event("input"));
    }
    saved[id] = control.type === "checkbox" ? control.checked : control.value;
    applyAppearance();
    try {
      localStorage.setItem(storageKey, JSON.stringify(saved));
    } catch {
      // Keep using the current settings for this session.
    }
  });
}

function applyAppearance() {
  root.dataset.theme = document.querySelector("#theme").value.toLowerCase();
  root.style.setProperty("--text-scale", Number(document.querySelector("#font-size").value) / 100);
  if (saved["focus-color"]) root.style.setProperty("--focus-color", focusColor.value);
  else focusColor.value = getComputedStyle(root).getPropertyValue("--focus-color").trim();
}

speed.value = document.querySelector("#default-speed").value;
applyAppearance();

matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyAppearance);
