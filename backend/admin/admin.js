const $ = s => document.querySelector(s);

const labels = {
  gallery: "Gallery",
  achievement: "Achievements",
  coach: "Coaches",
  youtube: "YouTube"
};

const addLabels = {
  gallery: "Add gallery image",
  achievement: "Add achievement",
  coach: "Add coach",
  youtube: "Add video"
};

// Singular name used in headings and messages.
function itemWord(kind) {
  return kind === "youtube"
    ? "video"
    : labels[kind].toLowerCase().replace(/s$/, "");
}

const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

let currentKind = "gallery";
let allItems = [];      // every item (Published and Hidden) from the admin API
let items = [];         // items of the section currently shown
let editId = null;
let noticeTimer = null;
let previewObjectUrl = null;

async function api(url, options = {}) {
  const res = await fetch(url, {
    credentials: "same-origin",
    ...options
  });

  const data = await res.json().catch(() => ({}));

  // Session expired while the dashboard was open: show the login screen.
  if (res.status === 401 && !url.startsWith("/api/login")) {
    $("#loginScreen").classList.remove("hidden");
  }

  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }

  return data;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

function imageUrl(path) {
  if (!path) return "";
  if (/^(https?:\/\/|data:)/i.test(path)) return path;
  return path.startsWith("/") ? path : "/" + path;
}

function imageFilename(path) {
  return String(path || "").split("/").pop() || "";
}

function showNotice(message, error = false) {
  const notice = $("#notice");

  notice.textContent = message;
  notice.classList.remove("hidden", "error");

  if (error) notice.classList.add("error");

  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    notice.classList.add("hidden");
  }, 5000);
}

function getStatus(item) {
  return item && item.status === "hidden" ? "hidden" : "published";
}

/* ------------------------------------------------------------------
   YouTube link validation (mirrors the checks made by the Flask API)
------------------------------------------------------------------ */

const YOUTUBE_HOSTS = [
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com"
];

const YOUTUBE_ERROR =
  "Enter a valid YouTube video link, for example " +
  "https://www.youtube.com/watch?v=VIDEO_ID or https://youtu.be/VIDEO_ID.";

function youtubeVideoId(value) {
  let url;

  try {
    url = new URL(value);
  } catch (_) {
    return null;
  }

  if (url.protocol !== "https:") return null;

  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);
  let candidate = "";

  if (host === "youtu.be" || host === "www.youtu.be") {
    candidate = parts[0] || "";
  } else if (YOUTUBE_HOSTS.includes(host)) {
    if (url.pathname.replace(/\/+$/, "") === "/watch") {
      candidate = url.searchParams.get("v") || "";
    } else if (
      parts.length >= 2 &&
      ["embed", "shorts", "live", "v"].includes(parts[0])
    ) {
      candidate = parts[1];
    }
  }

  return /^[A-Za-z0-9_-]{11}$/.test(candidate) ? candidate : null;
}

// Returns { url, error }. An empty value means "no video".
function checkYoutubeUrl(raw) {
  let value = (raw || "").trim();

  if (!value) return { url: "" };

  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    value = "https://" + value;
  }

  if (!youtubeVideoId(value)) return { error: YOUTUBE_ERROR };

  return { url: value };
}

/* ------------------------------------------------------------------
   Section handling
------------------------------------------------------------------ */

function setKind(kind) {
  if (!labels[kind]) return;

  currentKind = kind;
  editId = null;

  document.querySelectorAll(".nav").forEach(button => {
    button.classList.toggle("active", button.dataset.kind === kind);
  });

  $("#crumb").textContent = labels[kind];
  $("#pageTitle").textContent = labels[kind];

  $("#sectionHeading").textContent =
    kind === "gallery" ? "Gallery images" :
    kind === "achievement" ? "Achievement records" :
    kind === "coach" ? "Coach profiles" :
    "YouTube videos";

  $("#sectionSub").textContent =
    kind === "gallery"
      ? "Add, edit captions, or remove images."
      : kind === "achievement"
      ? "Shown in the website pop-up, the Achievements section and the top carousel. Title = student name, Description = result (e.g. National Champion)."
      : kind === "coach"
      ? "Manage coach profiles and photos."
      : "Manage the YouTube video links shown on your website.";

  $("#addLabel").textContent = addLabels[kind];

  const titleInput = document.querySelector('#editor [name="title"], form [name="title"]');
  const descInput = document.querySelector('form [name="description"]');
  if (titleInput) titleInput.placeholder = kind === "achievement" ? "e.g. Advik N. Reddy" : "e.g. State Championship 2026";
  if (descInput) descInput.placeholder = kind === "achievement" ? "e.g. National Champion, 3rd Place" : "Optional details shown with this item";

  closeEditor();
  loadItems();
}

function updateCounts() {
  for (const kind of Object.keys(labels)) {
    $("#count-" + kind).textContent =
      allItems.filter(item => item.kind === kind).length;
  }

  items = allItems.filter(item => item.kind === currentKind);

  const published = items.filter(item => getStatus(item) === "published").length;
  const hidden = items.length - published;

  $("#totalItems").textContent = items.length;
  $("#publishedItems").textContent = published;
  $("#hiddenItems").textContent = hidden;
}

async function loadItems() {
  $("#items").innerHTML =
    '<div class="empty">Loading content…</div>';

  try {
    // The admin API returns both Published and Hidden items.
    allItems = await api("/api/admin/content");

    updateCounts();
    renderItems();
  } catch (error) {
    $("#items").innerHTML =
      '<div class="empty"><strong>Could not load content</strong>' +
      escapeHtml(error.message) +
      "</div>";
  }
}

function renderItems() {
  if (!items.length) {
    $("#items").innerHTML =
      '<div class="empty"><strong>No items yet</strong>' +
      "Add your first " +
      escapeHtml(itemWord(currentKind)) +
      " using the button above.</div>";
    return;
  }

  $("#items").innerHTML = items.map(item => {
    const status = getStatus(item);
    const image = imageUrl(item.image);
    const isVideo = item.kind === "youtube";
    const youtube = isVideo && item.youtube_id ? item.youtube_url : "";

    return `
      <article class="item">
        <img
          src="${escapeHtml(image)}"
          alt="${escapeHtml(item.title)}"
          loading="lazy"
        >

        <div class="item-info">
          <h3>${escapeHtml(item.title)}</h3>

          ${
            isVideo
              ? `<p><a href="${escapeHtml(youtube)}"
                   target="_blank"
                   rel="noopener noreferrer">Open YouTube video</a></p>`
              : `<p>${escapeHtml(item.description || "No description added")}</p>`
          }

          <div class="item-foot">
            <span class="tag ${status === "hidden" ? "hidden-status" : ""}">
              ${status === "hidden" ? "Hidden" : "Published"}
            </span>

            <div class="item-actions">
              <button type="button" data-edit="${item.id}">
                Edit details
              </button>

              <button type="button" class="delete" data-delete="${item.id}">
                Delete
              </button>
            </div>
          </div>
        </div>
      </article>
    `;
  }).join("");

  $("#items").querySelectorAll("[data-edit]").forEach(button => {
    button.onclick = () => editItem(Number(button.dataset.edit));
  });

  $("#items").querySelectorAll("[data-delete]").forEach(button => {
    button.onclick = () => deleteItem(Number(button.dataset.delete));
  });
}

/* ------------------------------------------------------------------
   Editor (Add new item / Edit existing item)
------------------------------------------------------------------ */

function releasePreviewUrl() {
  if (previewObjectUrl) {
    URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = null;
  }
}

function currentItem() {
  return editId === null
    ? null
    : allItems.find(entry => entry.id === editId) || null;
}

// Shows the saved image, or the newly chosen one, in the editor.
function refreshImageArea() {
  const input = $("#imageInput");
  const file = input.files[0];
  const item = currentItem();

  releasePreviewUrl();

  const wrap = $("#previewWrap");
  const preview = $("#imagePreview");

  if (file) {
    previewObjectUrl = URL.createObjectURL(file);
    preview.src = previewObjectUrl;
    preview.alt = "Preview of the new image";
    wrap.classList.remove("hidden");

    $("#previewCaption").textContent = "New image preview";
    $("#fileName").textContent =
      file.name + (item ? " — will replace the current image" : "");
  } else if (item) {
    preview.src = imageUrl(item.image);
    preview.alt = "Current image of " + item.title;
    wrap.classList.remove("hidden");

    $("#previewCaption").textContent = "Current image";
    $("#fileName").textContent =
      "Current file: " + imageFilename(item.image) +
      " — kept unless you choose a new image";
  } else {
    preview.removeAttribute("src");
    wrap.classList.add("hidden");

    $("#fileName").textContent = "No file selected";
  }

  $("#uploadTitle").textContent = item
    ? "Choose a new image to replace the current one (optional)"
    : "Choose an image to upload";
}

function updateSaveLabel() {
  const status = $("#statusInput").value;

  $("#saveBtn").textContent = editId !== null
    ? "Save changes"
    : status === "hidden"
    ? "Save as hidden"
    : "Publish item";
}

function openEditor(item = null) {
  editId = item?.id ?? null;

  $("#editorTitle").textContent = editId
    ? "Edit " + (currentKind === "gallery" ? "gallery image" : itemWord(currentKind))
    : addLabels[currentKind];

  const form = $("#contentForm");
  form.reset();

  // Pre-fill everything that is saved for this item.
  form.elements.title.value = item?.title || "";
  form.elements.description.value = item?.description || "";
  form.elements.youtube_url.value = item?.youtube_url || "";
  form.elements.status.value = getStatus(item);

  // The YouTube section has a link instead of a description and an upload.
  const isVideo = currentKind === "youtube";

  $("#youtubeField").classList.toggle("hidden", !isVideo);
  $("#descriptionField").classList.toggle("hidden", isVideo);
  $("#uploadZone").classList.toggle("hidden", isVideo);

  // The image is only required for a new item (not for video links).
  $("#imageInput").required = editId === null && !isVideo;

  refreshImageArea();
  updateSaveLabel();

  $("#editor").classList.remove("hidden");

  $("#editor").scrollIntoView({
    behavior: "smooth",
    block: "start"
  });
}

function closeEditor() {
  releasePreviewUrl();
  $("#editor").classList.add("hidden");
  editId = null;
}

function editItem(id) {
  const item = allItems.find(entry => entry.id === id);

  if (item) openEditor(item);
}

async function deleteItem(id) {
  const item = allItems.find(entry => entry.id === id);

  if (
    !item ||
    !confirm(
      `Delete "${item.title}" permanently? This removes the item from the website.`
    )
  ) {
    return;
  }

  try {
    await api("/api/content/" + id, { method: "DELETE" });

    showNotice("Item deleted.");
    await loadItems();
  } catch (error) {
    showNotice(error.message, true);
  }
}

$("#addBtn").onclick = () => openEditor();

$("#cancelBtn").onclick = $("#cancelBtn2").onclick = closeEditor;

$("#imageInput").onchange = event => {
  const file = event.target.files[0];

  if (file) {
    if (!IMAGE_TYPES.includes(file.type)) {
      event.target.value = "";
      showNotice("Use a PNG, JPG, WEBP or GIF image.", true);
    } else if (file.size > MAX_IMAGE_BYTES) {
      event.target.value = "";
      showNotice("That image is larger than 12 MB.", true);
    }
  }

  refreshImageArea();
};

$("#statusInput").onchange = updateSaveLabel;

$("#contentForm").onsubmit = async event => {
  event.preventDefault();

  const form = event.currentTarget;
  const saveButton = $("#saveBtn");

  if (saveButton.disabled) return; // ignore double clicks

  const title = form.elements.title.value.trim();
  const description = form.elements.description.value.trim();
  const status = form.elements.status.value;
  const file = form.elements.image.files[0];

  if (!title) {
    showNotice("Please enter a title.", true);
    return;
  }

  const isVideo = currentKind === "youtube";
  const youtube = isVideo
    ? checkYoutubeUrl(form.elements.youtube_url.value)
    : { url: "" };

  if (isVideo && !youtube.error && !youtube.url) {
    youtube.error = "Please enter a YouTube video link.";
  }

  if (youtube.error) {
    showNotice(youtube.error, true);
    form.elements.youtube_url.focus();
    return;
  }

  // An image is required only when adding a new image-based item.
  if (!isVideo && editId === null && !file) {
    showNotice("Choose an image before saving.", true);
    return;
  }

  const data = new FormData();

  data.append("title", title);
  data.append("status", status);

  if (isVideo) {
    data.append("youtube_url", youtube.url);
  } else {
    data.append("description", description);

    // When editing, the image is sent only if a new one was chosen.
    // Otherwise the saved image stays exactly as it is.
    if (file) data.append("image", file);
  }

  const wasEditing = editId !== null;

  saveButton.disabled = true;
  saveButton.textContent = "Saving…";

  try {
    if (wasEditing) {
      await api("/api/content/" + editId, {
        method: "PATCH",
        body: data
      });
    } else {
      data.append("kind", currentKind);

      await api("/api/content", {
        method: "POST",
        body: data
      });
    }

    showNotice(
      wasEditing
        ? status === "hidden"
          ? "Changes saved. Item is hidden."
          : "Changes saved. Item is published."
        : status === "hidden"
        ? "Item saved as hidden."
        : "New item published."
    );

    closeEditor();
    await loadItems();
  } catch (error) {
    // Keep the editor open so nothing the admin typed is lost.
    showNotice(error.message, true);
  } finally {
    saveButton.disabled = false;
    updateSaveLabel();
  }
};

/* ------------------------------------------------------------------
   Navigation, login and start-up
------------------------------------------------------------------ */

document.querySelectorAll(".nav").forEach(button => {
  button.onclick = () => setKind(button.dataset.kind);
});

$("#logoutBtn").onclick = async () => {
  try {
    await api("/api/logout", { method: "POST" });
  } finally {
    location.reload();
  }
};

$("#loginForm").onsubmit = async event => {
  event.preventDefault();

  const form = event.currentTarget;

  try {
    await api("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: form.elements.username.value,
        password: form.elements.password.value
      })
    });

    $("#loginError").classList.add("hidden");
    $("#loginScreen").classList.add("hidden");
    setKind(currentKind);
  } catch (error) {
    $("#loginError").textContent = error.message;
    $("#loginError").classList.remove("hidden");
  }
};

(async () => {
  try {
    const session = await api("/api/session");

    if (!session.authenticated) {
      $("#loginScreen").classList.remove("hidden");
    } else {
      setKind(currentKind);
    }
  } catch (_) {
    $("#loginScreen").classList.remove("hidden");
  }
})();