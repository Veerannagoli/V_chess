/* Loads admin-managed content from the Render backend and shows it on the page. */
(function () {
  "use strict";

  function safe(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  var API = String(window.API_URL || "").replace(/\/+$/, "");

  function assetUrl(path) {
    path = String(path || "");
    if (/^(https?:)?\/\//i.test(path)) return path;
    path = path.replace(/^\//, "");
    // Admin uploads live on Render; built-in images live on Cloudflare.
    if (path.indexOf("uploads/") === 0) return API + "/" + path;
    return "/" + path.replace(/^(assets\/.*)\.(png|jpe?g)$/i, "$1.webp");
  }

  function byId(id) { return document.getElementById(id); }
  function all(root, selector) { return Array.prototype.slice.call(root.querySelectorAll(selector)); }

  // Replace an element with a copy of itself so that stale listeners are dropped.
  function fresh(element) {
    var copy = element.cloneNode(true);
    element.parentNode.replaceChild(copy, element);
    return copy;
  }

  /* ---------------------------------------------------------------
     Achievements: the existing carousel
  --------------------------------------------------------------- */
  function renderAchievements(list, native) {
    var carousel = document.querySelector(".achievement-carousel");
    if (!carousel) return;

    // Published list is authoritative: nothing published means nothing shown.
    if (!list.length) { carousel.style.display = "none"; return; }

    if (!native) carousel = fresh(carousel);
    carousel.style.display = "";

    var track = carousel.querySelector(".achievement-track");
    if (!track) return;

    track.innerHTML = list.map(function (x, i) {
      return '<img src="' + safe(assetUrl(x.image)) + '" alt="' +
        safe(x.title || "Velocity Chess Academy achievement") + '" class="achievement-slide' +
        (i === 0 ? " active" : "") + '"' + (i > 0 ? ' loading="lazy"' : "") + ">";
    }).join("");

    var count = carousel.querySelector(".achievement-count");
    if (count) count.innerHTML = "<b>1</b> / " + list.length;

    var slides = all(track, ".achievement-slide");

    if (native) return; // script.js drives the carousel (autoplay, swipe, arrows)

    // Fallback when the page's own script has already run.
    var active = 0, timer = null;
    var show = function (n) {
      active = (n + slides.length) % slides.length;
      slides.forEach(function (s, i) { s.classList.toggle("active", i === active); });
      if (count) count.innerHTML = "<b>" + (active + 1) + "</b> / " + slides.length;
    };
    var restart = function () {
      clearInterval(timer);
      if (slides.length > 1) timer = setInterval(function () { show(active + 1); }, 4500);
    };
    var prev = carousel.querySelector(".achievement-prev");
    var next = carousel.querySelector(".achievement-next");
    if (prev) prev.addEventListener("click", function () { show(active - 1); restart(); });
    if (next) next.addEventListener("click", function () { show(active + 1); restart(); });
    carousel.addEventListener("mouseenter", function () { clearInterval(timer); });
    carousel.addEventListener("mouseleave", restart);
    restart();
  }

  /* ---------------------------------------------------------------
     Achievements showcase: website section + opening pop-up (same "Achievements" records as the carousel)
  --------------------------------------------------------------- */
  function renderShowcase(list) {
    var section = byId("achievements");
    var grid = section && section.querySelector(".ach-grid");
    var popup = byId("achPopup");
    var popupGrid = popup && popup.querySelector(".ach-popup-grid");
    var navLink = document.querySelector('.nav a[href="#achievements"]');

    if (!list.length && !(window.__VELOCITY_ACHIEVEMENTS_TOTAL__ > 0)) {
      // No achievement records exist yet: keep the default section and pop-up as designed.
      return;
    }

    if (!list.length) {
      // Records exist but all are hidden: hide the section, menu link and pop-up.
      if (section) section.style.display = "none";
      if (navLink) navLink.style.display = "none";
      if (popup) {
        var closeBtn = byId("achPopupClose");
        if (document.readyState === "loading" || popup.hidden) {
          // The page script has not opened it yet: remove it so it never opens.
          if (popup.parentNode) popup.parentNode.removeChild(popup);
        } else if (closeBtn) {
          closeBtn.click(); // already open: close it properly, then remove
          setTimeout(function () { if (popup.parentNode) popup.parentNode.removeChild(popup); }, 400);
        }
      }
      return;
    }

    if (section) section.style.display = "";
    if (navLink) navLink.style.display = "";

    if (grid) {
      grid.innerHTML = list.map(function (x, i) {
        var label = x.description || "";
        return '<figure class="ach-card"><div class="ach-photo"><img src="' + safe(assetUrl(x.image)) +
          '" alt="' + safe(label ? x.title + " — " + label : x.title) + '"' + (i > 2 ? ' loading="lazy"' : "") +
          ' decoding="async"></div><figcaption>' + (label ? "<span>" + safe(label) + "</span>" : "") + "<b>" +
          safe(x.title) + "</b></figcaption></figure>";
      }).join("");
    }

    if (popupGrid) {
      popupGrid.innerHTML = list.map(function (x) {
        var label = x.description || "";
        return '<figure><img src="' + safe(assetUrl(x.image)) + '" alt="' + safe(label ? x.title + " — " + label : x.title) +
          '" decoding="async"><figcaption><b>' + safe(x.title) + "</b>" + (label ? "<span>" + safe(label) + "</span>" : "") +
          "</figcaption></figure>";
      }).join("");
    }
  }

  /* ---------------------------------------------------------------
     Gallery: home page grids (with lightbox) and standalone gallery page
  --------------------------------------------------------------- */
  function galleryButton(x) {
    return '<button type="button" class="gal-item" aria-label="Open image: ' + safe(x.title) + '">' +
      '<img src="' + safe(assetUrl(x.image)) + '" alt="' + safe(x.title) +
      '" loading="lazy" decoding="async"></button>';
  }

  // Lightbox handlers, used only when this script runs after script.js has bound.
  function bindLightboxFallback(grids) {
    var lightbox = byId("galleryLightbox");
    if (!lightbox) return;

    lightbox = fresh(lightbox);
    var lbImg = byId("galleryLightboxImage");
    var counter = byId("lbCounter");
    var close = lightbox.querySelector(".gallery-lightbox-close");
    var prev = lightbox.querySelector(".lb-prev");
    var next = lightbox.querySelector(".lb-next");
    var panel = byId("galleryPanel");
    var set = [], pos = 0;

    function show(n) {
      pos = (n + set.length) % set.length;
      lbImg.src = set[pos].currentSrc || set[pos].src;
      lbImg.alt = set[pos].alt || "Velocity Chess Academy gallery image";
      if (counter) counter.textContent = (pos + 1) + " / " + set.length;
      if (prev) prev.hidden = set.length < 2;
      if (next) next.hidden = set.length < 2;
    }
    function open(images, n) {
      set = images;
      show(n);
      lightbox.classList.add("open");
      lightbox.setAttribute("aria-hidden", "false");
      document.body.classList.add("lightbox-open");
    }
    function shut() {
      lightbox.classList.remove("open");
      lightbox.setAttribute("aria-hidden", "true");
      lbImg.src = "";
      if (!panel || !panel.classList.contains("open")) document.body.classList.remove("lightbox-open");
    }

    grids.forEach(function (grid) {
      if (!grid) return;
      var images = all(grid, "img");
      images.forEach(function (img, i) {
        img.closest("button").addEventListener("click", function () { open(images, i); });
      });
    });

    if (close) close.addEventListener("click", shut);
    if (prev) prev.addEventListener("click", function (e) { e.stopPropagation(); show(pos - 1); });
    if (next) next.addEventListener("click", function (e) { e.stopPropagation(); show(pos + 1); });
    lightbox.addEventListener("click", function (e) { if (e.target === lightbox) shut(); });
    document.addEventListener("keydown", function (e) {
      if (!lightbox.classList.contains("open")) return;
      if (e.key === "Escape") shut();
      if (e.key === "ArrowRight") show(pos + 1);
      if (e.key === "ArrowLeft") show(pos - 1);
    });
  }

  function renderGallery(list, native) {
    var mainGrid = byId("galleryMain");
    var moreGrid = byId("galleryMore");

    if (mainGrid) {
      var first = list.slice(0, 10);
      var more = list.slice(10);

      mainGrid.innerHTML = first.map(galleryButton).join("");
      if (moreGrid) moreGrid.innerHTML = more.map(galleryButton).join("");

      // No extra photos published: hide the "View more photos" button.
      var moreWrap = document.querySelector(".gallery-more");
      if (moreWrap) moreWrap.style.display = more.length ? "" : "none";

      if (!native) bindLightboxFallback([mainGrid, moreGrid]);
    }

    // The standalone gallery page uses its own .photo-grid markup and an inline
    // script that has already bound to the original cards, so it is re-bound here.
    var standalone = document.querySelector(".photo-grid");
    if (standalone && !mainGrid) {
      standalone.innerHTML = list.map(function (x) {
        return '<figure class="photo-card"><button class="photo-open" type="button" aria-label="Open ' +
          safe(x.title) + '"><img src="' + safe(assetUrl(x.image)) + '" alt="' + safe(x.title) +
          '" loading="lazy"></button></figure>';
      }).join("");

      // On a normal page load the gallery page's own script binds afterwards.
      // Re-bind here only for the asynchronous API fallback.
      if (!native && typeof window.bindGalleryViewer === "function") {
        window.bindGalleryViewer();
      }
    }
  }

  /* ---------------------------------------------------------------
     Coaches: the existing coach section
  --------------------------------------------------------------- */
  function renderCoaches(list) {
    var section = document.querySelector("#coach");

    // The coach section is part of the page design; if no coach is published,
    // the page's original content is left as it is.
    if (!section || !list.length) return;

    var primary = list[0];
    var hero = section.querySelector(".gallery-main img");
    if (hero) { hero.src = assetUrl(primary.image); hero.alt = primary.title || "Velocity Chess Academy coach"; }

    var name = section.querySelector(".coach-signature b");
    if (name) name.textContent = primary.title;

    var role = section.querySelector(".coach-signature span");
    if (role) role.textContent = primary.description || "Coach, Velocity Chess Academy";

    var lead = section.querySelector(".lead");
    if (lead && primary.title) {
      lead.innerHTML = "Velocity Chess Academy is led by <strong>" + safe(primary.title) + "</strong>. " +
        safe(primary.description || "Professional chess coaching for ambitious players.");
    }

    // Additional coach profiles.
    var extra = byId("admin-extra-coaches");
    if (extra) extra.remove();

    if (list.length > 1) {
      extra = document.createElement("div");
      extra.id = "admin-extra-coaches";
      extra.className = "container";
      extra.style.cssText =
        "display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:18px;margin:25px auto 0";
      extra.innerHTML = list.slice(1).map(function (c) {
        return '<article style="border:1px solid #e4e0d6;border-radius:12px;overflow:hidden;background:#fff">' +
          '<img src="' + safe(assetUrl(c.image)) + '" alt="' + safe(c.title) +
          '" style="width:100%;height:190px;object-fit:cover"><div style="padding:14px">' +
          '<h3 style="margin:0 0 5px">' + safe(c.title) + '</h3><p style="margin:0">' + safe(c.description) + "</p>" +
          "</div></article>";
      }).join("");

      var grid = section.querySelector(".coach-grid") || section;
      grid.insertAdjacentElement("afterend", extra);
    }
  }

  /* ---------------------------------------------------------------
     YouTube videos: the three video cards in the gallery section
  --------------------------------------------------------------- */
  function renderYoutube(list) {
    var container = document.querySelector(".gallery-video-cards");
    if (!container) return;

    // Only Published videos are shown; none published means no cards.
    container.style.display = list.length ? "" : "none";

    container.innerHTML = list.map(function (x) {
      var id = x.youtube_id;
      if (!/^[A-Za-z0-9_-]{11}$/.test(id || "")) return "";
      return '<a class="youtube-card" href="https://www.youtube.com/watch?v=' + id +
        '">' +
        '<span class="youtube-thumb"><img src="https://i.ytimg.com/vi/' + id +
        '/hqdefault.jpg" alt="' + safe(x.title) + ' YouTube video thumbnail">' +
        '<span class="youtube-play"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3.500v17l14-8.500z"/></svg></span></span>' +
        '<span class="youtube-copy"><b>' + safe(x.title) + "</b><small>Watch on YouTube</small></span>" +
        '<span class="youtube-arrow"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg></span></a>';
    }).join("");
  }

  /* ---------------------------------------------------------------
     Start-up
  --------------------------------------------------------------- */
  function apply(rows) {
    // Defensive: the public API already returns Published items only.
    var published = rows.filter(function (x) { return x.status !== "hidden"; });
    var group = function (kind) {
      return published.filter(function (x) { return x.kind === kind; }).sort(function (a, b) {
        return (a.sort_order - b.sort_order) || (a.id - b.id);
      });
    };

    // While the page is still loading, script.js has not bound its handlers yet,
    // so it will pick up the rendered items itself.
    var native = document.readyState === "loading";

    renderAchievements(group("achievement"), native);
    renderShowcase(group("achievement"));
    renderGallery(group("gallery"), native);
    renderCoaches(group("coach"));
    renderYoutube(group("youtube"));
  }

  function swipe(element, prevSelector, nextSelector) {
    if (!element) return;
    var x = 0;
    element.addEventListener("touchstart", function (e) { x = e.touches[0].clientX; }, { passive: true });
    element.addEventListener("touchend", function (e) {
      var dx = e.changedTouches[0].clientX - x;
      var button = element.querySelector(dx < 0 ? nextSelector : prevSelector);
      if (Math.abs(dx) > 50 && button) button.click();
    }, { passive: true });
  }

  function load() {
    fetch(API + "/api/site")
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (data) {
        if (!data || !Array.isArray(data.content)) return;
        window.__VELOCITY_ACHIEVEMENTS_TOTAL__ = data.achievement_total;
        apply(data.content);
        swipe(document.querySelector(".achievement-carousel"), ".achievement-prev", ".achievement-next");
        swipe(byId("galleryLightbox"), ".lb-prev", ".lb-next");
      })
      .catch(function (error) {
        // The page keeps its built-in content if Render cannot be reached.
        console.warn("Velocity dynamic content could not be loaded.", error);
      });
  }

  // Run after script.js has attached its own handlers.
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", load);
  else load();
})();
