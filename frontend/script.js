document.addEventListener("DOMContentLoaded", () => {
  const header = document.getElementById("header");
  const menuToggle = document.querySelector(".menu-toggle");
  const nav = document.getElementById("nav");
  const navLinks = [...document.querySelectorAll('.nav a[href^="#"]')];
  const sections = [...document.querySelectorAll("main section[id], .full-gallery[id]")];
  const form = document.getElementById("leadForm");
  const success = document.getElementById("formSuccess");
  const year = document.getElementById("year");

  if (year) year.textContent = new Date().getFullYear();

  menuToggle?.addEventListener("click", () => {
    const open = nav.classList.toggle("open");
    menuToggle.setAttribute("aria-expanded", String(open));
  });

  navLinks.forEach(link => {
    link.addEventListener("click", (event) => {
      const targetId = link.getAttribute("href");
      nav.classList.remove("open");
      menuToggle?.setAttribute("aria-expanded", "false");

      // Smooth, reliable in-page navigation.
      if (targetId && targetId.startsWith("#")) {
        const target = document.querySelector(targetId);
        if (target) {
          event.preventDefault();
          target.scrollIntoView({ behavior: "smooth", block: "start" });
          history.replaceState(null, "", targetId);
        }
      }
    });
  });

  const sectionObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      navLinks.forEach(link => link.classList.remove("active"));
      const active = document.querySelector(`.nav a[href="#${entry.target.id}"]`);
      active?.classList.add("active");
    });
  }, { rootMargin: "-25% 0px -65% 0px", threshold: 0 });

  sections.forEach(section => sectionObserver.observe(section));

  window.addEventListener("scroll", () => {
    header?.classList.toggle("scrolled", window.scrollY > 20);
  }, { passive: true });

  /* ---- Enquiry / Feedback form ---- */
  const formType = document.getElementById("formType");
  const messageBox = document.getElementById("message");
  const messageLabel = document.getElementById("messageLabel");
  const submitBtn = document.getElementById("formSubmit");

  const applyFormType = () => {
    if (!form || !formType) return;
    const type = formType.value;
    form.querySelectorAll("[data-for]").forEach(el => { el.hidden = el.dataset.for !== type; });
    document.getElementById("level").required = type === "Enquiry";
    document.getElementById("program").required = type === "Enquiry";
    document.getElementById("fbRating").required = type === "Feedback";
    if (type === "Feedback") {
      messageLabel.textContent = "Your Feedback";
      messageBox.placeholder = "Tell us about your experience with Velocity Chess Academy...";
      submitBtn.textContent = "Send Feedback on WhatsApp";
    } else {
      messageLabel.textContent = "Goal / Message";
      messageBox.placeholder = "e.g. Improve tournament performance, prepare for rating, learn from basics...";
      submitBtn.textContent = "Continue on WhatsApp";
    }
    success.style.display = "none";
  };
  formType?.addEventListener("change", applyFormType);
  applyFormType();

  form?.addEventListener("submit", (event) => {
    event.preventDefault();

    const type = formType.value;
    const val = (id) => document.getElementById(id).value.trim();
    const name = val("name");
    const phone = val("phone");
    const message = val("message");

    const fail = (text) => {
      success.style.display = "block";
      success.style.background = "#fff1f1";
      success.style.color = "#a33131";
      success.textContent = text;
    };

    let text;
    if (type === "Feedback") {
      const topic = val("fbTopic") || "Not specified";
      const rating = val("fbRating");
      if (!name || !phone || !rating) return fail("Please complete the required fields before continuing.");
      text =
`Hello Velocity Chess Academy,

I would like to share my feedback.

Name: ${name}
WhatsApp: ${phone}
Feedback About: ${topic}
Rating: ${rating}
Feedback: ${message || "No additional comments"}

Thank you.`;
    } else {
      const age = val("age") || "Not provided";
      const level = val("level");
      const program = val("program");
      if (!name || !phone || !level || !program) return fail("Please complete the required fields before continuing.");
      text =
`Hello Velocity Chess Academy,

I would like to enquire about chess coaching.

Name: ${name}
WhatsApp: ${phone}
Player Age: ${age}
Current Level: ${level}
Interested In: ${program}
Goal / Message: ${message || "No additional message"}

Please let me know the suitable next step and trial session details.

Thank you.`;
    }

    const whatsappUrl = `https://wa.me/918500564155?text=${encodeURIComponent(text)}`;
    success.style.display = "block";
    success.style.background = "#e8f8ef";
    success.style.color = "#197348";
    success.textContent = type === "Feedback"
      ? "Opening WhatsApp with your feedback…"
      : "Opening WhatsApp with your enquiry…";

    setTimeout(() => {
      window.open(whatsappUrl, "_blank", "noopener,noreferrer");
    }, 250);
  });

});

/* ===== ACHIEVEMENT CAROUSEL (arrows, autoplay, swipe on phone) ===== */
document.addEventListener("DOMContentLoaded", () => {
  const carousel = document.querySelector(".achievement-carousel");
  if (!carousel) return;

  const slides = [...carousel.querySelectorAll(".achievement-slide")];
  const counter = carousel.querySelector(".achievement-count b");
  const total = carousel.querySelector(".achievement-count");
  const prev = carousel.querySelector(".achievement-prev");
  const next = carousel.querySelector(".achievement-next");
  let index = 0;
  let timer;

  const showSlide = (nextIndex) => {
    index = (nextIndex + slides.length) % slides.length;
    slides.forEach((slide, i) => slide.classList.toggle("active", i === index));
    if (counter) counter.textContent = index + 1;
    if (total) total.lastChild.textContent = " / " + slides.length;
  };

  const restartAuto = () => {
    clearInterval(timer);
    timer = setInterval(() => showSlide(index + 1), 4500);
  };

  prev?.addEventListener("click", () => { showSlide(index - 1); restartAuto(); });
  next?.addEventListener("click", () => { showSlide(index + 1); restartAuto(); });

  carousel.addEventListener("mouseenter", () => clearInterval(timer));
  carousel.addEventListener("mouseleave", restartAuto);

  // Swipe left / right on phones
  let startX = 0, startY = 0;
  carousel.addEventListener("touchstart", (e) => {
    startX = e.touches[0].clientX; startY = e.touches[0].clientY;
  }, { passive: true });
  carousel.addEventListener("touchend", (e) => {
    const dx = e.changedTouches[0].clientX - startX;
    const dy = e.changedTouches[0].clientY - startY;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
      showSlide(index + (dx < 0 ? 1 : -1));
      restartAuto();
    }
  }, { passive: true });

  showSlide(0);
  restartAuto();
});


/* ===== GALLERY: VIEW MORE SLIDE + BIG IMAGE VIEWER ===== */
document.addEventListener("DOMContentLoaded", () => {
  const panel = document.getElementById("galleryPanel");
  const openBtn = document.getElementById("viewMoreBtn");
  const closePanelBtn = document.getElementById("panelClose");
  const lightbox = document.getElementById("galleryLightbox");
  const lbImg = document.getElementById("galleryLightboxImage");
  const lbCounter = document.getElementById("lbCounter");
  const lbClose = lightbox?.querySelector(".gallery-lightbox-close");
  const lbPrev = lightbox?.querySelector(".lb-prev");
  const lbNext = lightbox?.querySelector(".lb-next");
  if (!panel || !lightbox) return;

  /* ---- View-more slide ---- */
  const openPanel = () => {
    panel.classList.add("open");
    panel.setAttribute("aria-hidden", "false");
    document.body.classList.add("lightbox-open");
    panel.querySelector(".gallery-panel-body").scrollTop = 0;
    closePanelBtn?.focus({ preventScroll: true });
  };
  const closePanel = () => {
    panel.classList.remove("open");
    panel.setAttribute("aria-hidden", "true");
    document.body.classList.remove("lightbox-open");
    openBtn?.focus({ preventScroll: true });
  };
  openBtn?.addEventListener("click", openPanel);
  closePanelBtn?.addEventListener("click", closePanel);

  /* ---- Big viewer (works for the top 10 and for the slide) ---- */
  let set = [];
  let pos = 0;

  const lbShow = (n) => {
    pos = (n + set.length) % set.length;
    const img = set[pos];
    lbImg.src = img.currentSrc || img.src;
    lbImg.alt = img.alt || "Velocity Chess Academy gallery image";
    lbCounter.textContent = (pos + 1) + " / " + set.length;
    lbPrev.hidden = lbNext.hidden = set.length < 2;
  };
  const lbOpen = (images, n) => {
    set = images;
    lbShow(n);
    lightbox.classList.add("open");
    lightbox.setAttribute("aria-hidden", "false");
    document.body.classList.add("lightbox-open");
  };
  const lbCloseFn = () => {
    lightbox.classList.remove("open");
    lightbox.setAttribute("aria-hidden", "true");
    lbImg.src = "";
    if (!panel.classList.contains("open")) document.body.classList.remove("lightbox-open");
  };

  ["galleryMain", "galleryMore"].forEach((id) => {
    const grid = document.getElementById(id);
    if (!grid) return;
    const imgs = [...grid.querySelectorAll("img")];
    imgs.forEach((img, i) => {
      img.closest("button").addEventListener("click", () => lbOpen(imgs, i));
    });
  });

  lbClose?.addEventListener("click", lbCloseFn);
  lbPrev?.addEventListener("click", (e) => { e.stopPropagation(); lbShow(pos - 1); });
  lbNext?.addEventListener("click", (e) => { e.stopPropagation(); lbShow(pos + 1); });
  lightbox.addEventListener("click", (e) => { if (e.target === lightbox) lbCloseFn(); });

  // Swipe in the big viewer
  let sx = 0, sy = 0;
  lightbox.addEventListener("touchstart", (e) => {
    sx = e.touches[0].clientX; sy = e.touches[0].clientY;
  }, { passive: true });
  lightbox.addEventListener("touchend", (e) => {
    const dx = e.changedTouches[0].clientX - sx;
    const dy = e.changedTouches[0].clientY - sy;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) lbShow(pos + (dx < 0 ? 1 : -1));
  }, { passive: true });

  document.addEventListener("keydown", (e) => {
    if (lightbox.classList.contains("open")) {
      if (e.key === "Escape") lbCloseFn();
      if (e.key === "ArrowRight") lbShow(pos + 1);
      if (e.key === "ArrowLeft") lbShow(pos - 1);
    } else if (e.key === "Escape" && panel.classList.contains("open")) {
      closePanel();
    }
  });
});

/* ===== ACHIEVEMENTS POP-UP ===== */
document.addEventListener("DOMContentLoaded", () => {
  const AUTO_CLOSE_MS = 5000;
  const SHOW_ONCE_PER_VISIT = false;

  const popup = document.getElementById("achPopup");
  const closeBtn = document.getElementById("achPopupClose");

  if (!popup || !closeBtn) return;

  try {
    if (
      SHOW_ONCE_PER_VISIT &&
      sessionStorage.getItem("achPopupSeen")
    ) return;
  } catch (e) {}

  const body = document.body;
  const scrollbar =
    window.innerWidth - document.documentElement.clientWidth;

  let lastFocus = null;
  let timer = null;

  const close = () => {
    clearTimeout(timer);

    popup.classList.remove("show");
    document.removeEventListener("keydown", onKey);

    setTimeout(() => {
      popup.hidden = true;
      body.style.overflow = "";
      body.style.paddingRight = "";

      lastFocus?.focus?.({ preventScroll: true });
    }, 250);

    try {
      sessionStorage.setItem("achPopupSeen", "1");
    } catch (e) {}
  };

  const onKey = (e) => {
    if (e.key === "Escape") close();

    if (e.key === "Tab") {
      e.preventDefault();
      closeBtn.focus();
    }
  };

  const open = () => {
    lastFocus = document.activeElement;

    body.style.overflow = "hidden";

    if (scrollbar > 0) {
      body.style.paddingRight = scrollbar + "px";
    }

    popup.hidden = false;

    requestAnimationFrame(() => {
      popup.classList.add("show");
    });

    closeBtn.focus({ preventScroll: true });

    document.addEventListener("keydown", onKey);

    // Automatically close after 5 seconds
    timer = setTimeout(close, AUTO_CLOSE_MS);
  };

  closeBtn.addEventListener("click", close);

  popup.addEventListener("click", (e) => {
    if (e.target === popup) close();
  });

  open();
});
