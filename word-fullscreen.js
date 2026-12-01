const display = document.querySelector(".reader");
const expand = document.querySelector("#expand-words");
const root = document.documentElement;
let overlay = false;
let switching = false;
let previousFocus;
let touchStart;
let previousTap;
let lastTouchToggle = -Infinity;

function syncDisplay() {
  const expanded = overlay || document.fullscreenElement === display;
  if (expanded === display.classList.contains("is-expanded")) return;
  if (expanded) previousFocus = document.activeElement;
  display.classList.toggle("is-expanded", expanded);
  root.classList.toggle("word-display-expanded", expanded);
  expand.textContent = expanded ? "Exit fullscreen" : "Expand word display";
  if (expanded) {
    expand.focus({ preventScroll: true });
  } else if (previousFocus instanceof HTMLElement) {
    previousFocus.focus({ preventScroll: true });
  }
}

async function toggleDisplay() {
  if (switching) return;
  switching = true;
  try {
    if (overlay) {
      overlay = false;
    } else if (document.fullscreenElement === display) {
      await document.exitFullscreen().catch(() => {});
    } else if (document.fullscreenEnabled && display.requestFullscreen) {
      try {
        await display.requestFullscreen();
      } catch {
        overlay = true;
      }
    } else {
      overlay = true;
    }
  } finally {
    switching = false;
    syncDisplay();
  }
}

expand.addEventListener("click", toggleDisplay);
document.addEventListener("fullscreenchange", syncDisplay);
document.addEventListener("keydown", event => {
  if (overlay && event.key === "Escape") {
    event.preventDefault();
    toggleDisplay();
  }
});

display.addEventListener("dblclick", event => {
  if (event.target !== expand && performance.now() - lastTouchToggle > 500) {
    toggleDisplay();
  }
});

display.addEventListener("pointerdown", event => {
  if (event.pointerType === "mouse" || !event.isPrimary || event.target === expand) return;
  touchStart = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp };
});
display.addEventListener("pointercancel", () => {
  touchStart = undefined;
  previousTap = undefined;
});
display.addEventListener("pointerup", event => {
  if (touchStart?.id !== event.pointerId) return;
  const tap = { x: event.clientX, y: event.clientY, time: event.timeStamp };
  const distance = (first, second) => Math.hypot(first.x - second.x, first.y - second.y);
  if (tap.time - touchStart.time > 350 || distance(touchStart, tap) > 20) {
    previousTap = undefined;
  } else if (previousTap && tap.time - previousTap.time <= 400 && distance(previousTap, tap) <= 36) {
    previousTap = undefined;
    lastTouchToggle = performance.now();
    toggleDisplay();
  } else {
    previousTap = tap;
  }
  touchStart = undefined;
});
