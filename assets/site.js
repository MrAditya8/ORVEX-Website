const header = document.querySelector(".site-header");
const menuButton = document.querySelector(".menu-toggle");
const navigation = document.querySelector(".primary-nav");
const year = document.querySelector("#current-year");
if (year) year.textContent = String(new Date().getFullYear());

function updateHeader() {
  if (header) header.classList.toggle("is-scrolled", window.scrollY > 18);
}
updateHeader();
window.addEventListener("scroll", updateHeader, { passive: true });

if (menuButton && navigation) {
  menuButton.addEventListener("click", () => {
    const open = menuButton.getAttribute("aria-expanded") !== "true";
    menuButton.setAttribute("aria-expanded", String(open));
    menuButton.setAttribute("aria-label", open ? "Close navigation menu" : "Open navigation menu");
    navigation.classList.toggle("is-open", open);
    document.body.classList.toggle("menu-open", open);
    if (open) navigation.querySelector("a")?.focus();
    else menuButton.focus();
  });
  navigation.querySelectorAll("a").forEach((link) => {
    link.addEventListener("click", () => {
      menuButton.setAttribute("aria-expanded", "false");
      menuButton.setAttribute("aria-label", "Open navigation menu");
      navigation.classList.remove("is-open");
      document.body.classList.remove("menu-open");
    });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && menuButton.getAttribute("aria-expanded") === "true") {
      menuButton.setAttribute("aria-expanded", "false");
      menuButton.setAttribute("aria-label", "Open navigation menu");
      navigation.classList.remove("is-open");
      document.body.classList.remove("menu-open");
      menuButton.focus();
    }
  });
}

if ("IntersectionObserver" in window && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
  document.body.classList.add("has-motion");
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add("is-visible");
      observer.unobserve(entry.target);
    });
  }, { threshold: 0.08 });
  document.querySelectorAll(".reveal").forEach((element) => observer.observe(element));
} else {
  document.querySelectorAll(".reveal").forEach((element) => element.classList.add("is-visible"));
}

const contactForm = document.querySelector("#contact-form");
if (contactForm) {
  const status = contactForm.querySelector(".form-status");
  const submit = contactForm.querySelector('button[type="submit"]');
  fetch("/api/contact-status")
    .then((response) => response.json())
    .then((result) => {
      submit.disabled = !result.configured;
      if (result.configured) {
        status.textContent = "";
        status.dataset.state = "";
        return;
      }
      status.dataset.state = "error";
      status.textContent = "Message delivery is not configured yet. The form will open when an ORVEX inbox is set up.";
    })
    .catch(() => {
      submit.disabled = true;
      status.dataset.state = "error";
      status.textContent = "Message delivery status is unavailable. Please try again later.";
    });
  contactForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.textContent = "";
    status.dataset.state = "";
    if (!contactForm.reportValidity()) return;
    submit.disabled = true;
    submit.textContent = "Sending…";
    try {
      const response = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(new FormData(contactForm).entries()))
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "We could not send your message just now.");
      contactForm.reset();
      status.dataset.state = "success";
      status.textContent = "Thank you. Your message has been sent.";
    } catch (error) {
      status.dataset.state = "error";
      status.textContent = error.message || "We could not send your message just now.";
    } finally {
      const result = await fetch("/api/contact-status").then((response) => response.json()).catch(() => ({ configured: false }));
      submit.disabled = !result.configured;
      submit.textContent = "Send enquiry";
    }
  });
}
