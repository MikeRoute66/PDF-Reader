const endpoint = "https://pdf-reader-public-library-mikeroute66.niftycreek131.chatgpt.site/documents";
const dialog = document.querySelector("#public-library-dialog");
const list = document.querySelector("#public-library-files");
const status = document.querySelector("#public-library-status");
const more = document.querySelector("#public-library-more");
const form = document.querySelector("#public-upload-form");
const uploadStatus = document.querySelector("#public-upload-status");
let cursor;
let currentList;

async function loadPage(openDocument, append = false) {
  currentList?.abort();
  const controller = new AbortController();
  currentList = controller;
  more.hidden = true;
  if (!append) {
    cursor = null;
    list.replaceChildren();
    status.textContent = "Loading documents...";
  }
  try {
    const url = new URL(endpoint);
    if (append && cursor) url.searchParams.set("cursor", cursor);
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error("Could not list documents");
    const page = await response.json();
    if (controller.signal.aborted) return;
    status.textContent = page.documents.length || list.children.length ? "" : "No public documents yet.";
    for (const documentEntry of page.documents) {
      const row = document.createElement("li");
      const open = document.createElement("button");
      open.type = "button";
      open.textContent = documentEntry.name;
      open.addEventListener("click", () => {
        dialog.close();
        openDocument(documentEntry.name, async signal => {
          const response = await fetch(`${endpoint}/${encodeURIComponent(documentEntry.id)}`, { signal });
          if (!response.ok) throw new Error("Public document unavailable");
          return new File([await response.blob()], documentEntry.name);
        });
      });
      row.append(open);
      list.append(row);
    }
    cursor = page.cursor;
  } catch {
    if (controller.signal.aborted) return;
    status.textContent = "Could not load the public library. Try again.";
  } finally {
    if (!controller.signal.aborted) more.hidden = !cursor;
  }
}

export function connectPublicLibrary(openDocument) {
  document.querySelector("#open-public-library").addEventListener("click", () => {
    document.querySelector("#library-dialog").close();
    dialog.showModal();
    loadPage(openDocument);
  });
  dialog.addEventListener("close", () => {
    currentList?.abort();
    form.elements.password.value = "";
  });
  more.addEventListener("click", () => loadPage(openDocument, true));
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const file = form.elements.document.files[0];
    if (!file) return;
    const button = form.querySelector("button");
    button.disabled = true;
    uploadStatus.textContent = "Uploading...";
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${form.elements.password.value}`,
          "Content-Type": "application/octet-stream",
          "X-Document-Name": encodeURIComponent(file.name),
        },
        body: file,
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not upload the document.");
      }
      form.reset();
      uploadStatus.textContent = "Document published.";
      if (dialog.open) loadPage(openDocument);
    } catch (error) {
      uploadStatus.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}
