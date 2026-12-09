/**
 * Bookmarks and history for the browser shell.
 *
 * This module stays separate from app.js: it reads the address bar, saves the
 * list in local storage, and opens a page by submitting the normal omnibox
 * form, so the tab engine does the navigation.
 */

(function () {
  const $ = (id) => document.getElementById(id);
  const omnibox = $("omnibox");
  const omniboxForm = $("omnibox-form");
  const star = $("bookmark-btn");
  const panel = $("library");
  const body = $("library-body");
  const closeButton = $("library-close");
  if (!omnibox || !omniboxForm || !star || !panel || !body || !closeButton) return;

  const BOOKMARK_LIMIT = 100;
  const VISIT_LIMIT = 100;
  let bookmarks = [];
  let visits = [];
  let section = "bookmarks";
  let lastRecorded = "";

  function read(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || "[]");
      if (!Array.isArray(value)) return [];
      return value.filter((item) => item && typeof item.url === "string");
    } catch {
      return [];
    }
  }

  function write() {
    try {
      localStorage.setItem("bfpx-bookmarks", JSON.stringify(bookmarks.slice(0, BOOKMARK_LIMIT)));
      localStorage.setItem("bfpx-visits", JSON.stringify(visits.slice(0, VISIT_LIMIT)));
    } catch {
      /* storage can be blocked */
    }
  }

  function hostOf(value) {
    try {
      return new URL(value).hostname.replace(/^www\./, "");
    } catch {
      return value;
    }
  }

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => {
      switch (ch) {
        case "&": return "&amp;";
        case "<": return "&lt;";
        case ">": return "&gt;";
        case '"': return "&quot;";
        default: return "&#39;";
      }
    });
  }

  function currentUrl() {
    const value = omnibox.value.trim();
    return /^https?:\/\//i.test(value) ? value : "";
  }

  function isSaved(url) {
    return Boolean(url) && bookmarks.some((item) => item.url === url);
  }

  function paintStar() {
    const url = currentUrl();
    const saved = isSaved(url);
    star.classList.toggle("is-active", saved);
    star.setAttribute("aria-pressed", String(saved));
    star.disabled = !url;
    star.title = saved ? "Remove bookmark" : "Bookmark this page";
  }

  function record(url) {
    if (!url || url === lastRecorded) return;
    lastRecorded = url;
    visits = [{ url, title: hostOf(url) }]
      .concat(visits.filter((item) => item.url !== url))
      .slice(0, VISIT_LIMIT);
    write();
    if (!panel.hidden) render();
  }

  function toggleBookmark() {
    const url = currentUrl();
    if (!url) return;
    if (isSaved(url)) {
      bookmarks = bookmarks.filter((item) => item.url !== url);
    } else {
      bookmarks = [{ url, title: hostOf(url) }].concat(bookmarks).slice(0, BOOKMARK_LIMIT);
    }
    write();
    paintStar();
    if (!panel.hidden) render();
  }

  function render() {
    for (const button of panel.querySelectorAll(".library-tab")) {
      button.classList.toggle("is-active", button.dataset.library === section);
    }
    const items = section === "bookmarks" ? bookmarks : visits;
    if (!items.length) {
      body.innerHTML =
        '<div class="library-empty">' +
        (section === "bookmarks" ? "No bookmarks yet. Use the star or the menu." : "No pages visited yet.") +
        "</div>";
      return;
    }
    body.innerHTML = items
      .map(
        (item, index) =>
          '<div class="library-item">' +
          '<button class="library-open" data-index="' + index + '">' +
          "<b>" + esc(item.title || hostOf(item.url)) + "</b>" +
          "<small>" + esc(item.url) + "</small></button>" +
          (section === "bookmarks"
            ? '<button class="library-remove" data-remove="' + index + '" aria-label="Remove bookmark">×</button>'
            : "") +
          "</div>",
      )
      .join("");
  }

  function openPanel() {
    paintStar();
    panel.hidden = false;
    render();
  }

  function closePanel() {
    panel.hidden = true;
  }

  function goTo(url) {
    closePanel();
    omnibox.value = url;
    if (typeof omniboxForm.requestSubmit === "function") {
      omniboxForm.requestSubmit();
    } else {
      omniboxForm.dispatchEvent(new Event("submit", { cancelable: true }));
    }
  }

  function onPanelClick(event) {
    const tabButton = event.target.closest("[data-library]");
    if (tabButton) {
      section = tabButton.dataset.library;
      render();
      return;
    }
    const remove = event.target.closest("[data-remove]");
    if (remove) {
      bookmarks.splice(Number(remove.dataset.remove), 1);
      write();
      paintStar();
      render();
      return;
    }
    const open = event.target.closest("[data-index]");
    if (!open) return;
    const items = section === "bookmarks" ? bookmarks : visits;
    const item = items[Number(open.dataset.index)];
    if (item) goTo(item.url);
  }

  bookmarks = read("bfpx-bookmarks");
  visits = read("bfpx-visits");

  star.addEventListener("click", toggleBookmark);
  closeButton.addEventListener("click", closePanel);
  panel.addEventListener("click", onPanelClick);

  const menu = $("menu");
  document.addEventListener("click", (event) => {
    if (
      !panel.hidden &&
      !panel.contains(event.target) &&
      !star.contains(event.target) &&
      !(menu && menu.contains(event.target))
    ) {
      closePanel();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) closePanel();
  });

  // app.js keeps the address bar in step with the active tab. Watch it for
  // URL changes, so history stays right without a second source of truth.
  setInterval(() => {
    record(currentUrl());
    paintStar();
  }, 700);

  record(currentUrl());
  paintStar();

  // The menu item opens the panel. Stop this click, so the document handler
  // above does not close the panel in the same tick.
  if (menu) {
    const libraryItem = menu.querySelector("[data-command='library']");
    if (libraryItem) {
      const bookmarkItem = document.createElement("button");
      bookmarkItem.className = "menu-item";
      bookmarkItem.dataset.command = "bookmark-page";
      bookmarkItem.innerHTML = "<span>Bookmark this page</span>";
      libraryItem.after(bookmarkItem);
    }
    menu.addEventListener("click", (event) => {
      const item = event.target.closest("[data-command]");
      if (!item) return;
      const command = item.dataset.command;
      if (command === "library") {
        event.stopPropagation();
        openPanel();
      } else if (command === "bookmark-page") {
        event.stopPropagation();
        toggleBookmark();
        closePanel();
      }
    });
  }
})();
