import {
  fetchJson, h, isNonEmpty, normalizeProjects, projectHref, renderMediaInto,
  sanitizeHref, svgEl, trackLinkActivation,
} from "./projects-shared.js";

(() => {
  const ICON_PATHS = {
    "arrow-up-right": ["M4.5 11.5L11.5 4.5M11.5 4.5H6M11.5 4.5V10"],
    copy: ["M5.75 5.75H12.75V12.75H5.75V5.75Z", "M10.25 5.75V3.25H3.25V10.25H5.75"],
    file: ["M4 2.25H9.5L12.5 5.25V13.75H4V2.25Z", "M9.25 2.5V5.5H12.25", "M6 8.5H10.5M6 11H9"],
    linkedin: [
      "M3.25 2.5H12.75C13.16 2.5 13.5 2.84 13.5 3.25V12.75C13.5 13.16 13.16 13.5 12.75 13.5H3.25C2.84 13.5 2.5 13.16 2.5 12.75V3.25C2.5 2.84 2.84 2.5 3.25 2.5Z",
      "M5.25 7.25V11M5.25 5V5.1M7.75 11V7.25M7.75 8.6C7.75 7.75 8.35 7.25 9.25 7.25C10.15 7.25 10.75 7.8 10.75 8.8V11",
    ],
    github: [
      {
        d: "M8 2.1C4.7 2.1 2 4.8 2 8.1C2 10.7 3.7 13 6.1 13.8C6.4 13.85 6.5 13.65 6.5 13.5V12.4C4.85 12.75 4.5 11.7 4.5 11.7C4.25 11.05 3.85 10.85 3.85 10.85C3.3 10.5 3.9 10.5 3.9 10.5C4.5 10.55 4.8 11.15 4.8 11.15C5.35 12.05 6.2 11.8 6.55 11.65C6.6 11.25 6.75 11 6.9 10.85C5.55 10.7 4.15 10.2 4.15 7.9C4.15 7.25 4.4 6.7 4.8 6.3C4.75 6.15 4.5 5.5 4.85 4.65C4.85 4.65 5.35 4.5 6.5 5.25C7 5.1 7.5 5.05 8 5.05C8.5 5.05 9 5.1 9.5 5.25C10.65 4.5 11.15 4.65 11.15 4.65C11.5 5.5 11.25 6.15 11.2 6.3C11.6 6.7 11.85 7.25 11.85 7.9C11.85 10.2 10.45 10.7 9.1 10.85C9.3 11.05 9.5 11.4 9.5 11.95V13.5C9.5 13.65 9.6 13.85 9.9 13.8C12.3 13 14 10.7 14 8.1C14 4.8 11.3 2.1 8 2.1Z",
        fill: "currentColor",
        stroke: "none",
      },
    ],
  };

  const state = {
    projects: [],
    activeTag: "ALL",
    toastTimer: null,
  };

  const byId = (id) => document.getElementById(id);
  const el = {
    navWorkLink: byId("nav-work-link"),
    navResumeLink: byId("nav-resume-link"),
    profileIntro: byId("profile-intro"),
    bentoChannels: byId("bento-channels"),
    workSection: byId("work"),
    projectCount: byId("project-count"),
    tagFilterBar: byId("tag-filter-bar"),
    projectsStatus: byId("projects-status"),
    projectsGrid: byId("projects-grid"),
    liveToast: byId("live-toast"),
  };

  const padIndex = (n) => String(n).padStart(2, "0");

  function createIcon(name, className = "icon") {
    const svg = svgEl("svg", { class: className, viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true" });
    for (const item of ICON_PATHS[name] || []) {
      const spec = typeof item === "string" ? { d: item } : item;
      svg.appendChild(
        svgEl("path", {
          d: spec.d,
          stroke: spec.stroke || "currentColor",
          "stroke-width": "1.65",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          ...(spec.fill ? { fill: spec.fill } : {}),
        })
      );
    }
    return svg;
  }

  function parseEmail(raw) {
    if (!isNonEmpty(raw)) return null;
    const address = raw.trim().replace(/^mailto:/i, "").trim();
    if (!address || /[\r\n<>]/.test(address)) return null;
    return { address, href: `mailto:${encodeURI(address)}` };
  }

  function showToast(message) {
    if (!el.liveToast) return;
    el.liveToast.textContent = message;
    el.liveToast.hidden = false;
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => { el.liveToast.hidden = true; }, 2400);
  }

  async function copyEmail(address, labelEl) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(address);
      } else {
        const temp = h("textarea", { readonly: true, style: "position:fixed;opacity:0" });
        temp.value = address;
        document.body.appendChild(temp);
        try {
          temp.select();
          if (!document.execCommand("copy")) throw new Error("Copy failed");
        } finally {
          temp.remove();
        }
      }
      if (labelEl) {
        const prev = labelEl.textContent;
        labelEl.textContent = "Copied";
        window.setTimeout(() => { labelEl.textContent = prev; }, 1800);
      }
      showToast("Email copied to clipboard");
      window.portfolioAnalytics?.capture("contact_intent", { method: "copy" });
    } catch {
      showToast("Could not copy email");
    }
  }

  /* Profile Rendering */
  function describeGitHub(href) {
    try {
      const parsed = new URL(href);
      const user = parsed.pathname.replace(/^\/+|\/+$/g, "").split("/")[0];
      const host = parsed.hostname.replace(/^www\./, "");
      return user ? { eyebrow: `@${user}`, sub: `${host}/${user}` } : { eyebrow: "Code", sub: host };
    } catch {
      return { eyebrow: "Code", sub: "" };
    }
  }

  function describeUrlSub(href) {
    try {
      const parsed = new URL(href, window.location.href);
      if (parsed.origin === window.location.origin) return parsed.pathname.replace(/^\/+/, "");
      return `${parsed.hostname.replace(/^www\./, "")}${parsed.pathname.replace(/\/+$/, "")}`;
    } catch {
      return "";
    }
  }

  function buildEmailTile({ address, href }) {
    const copyLabel = h("span", null, "Copy");
    const copyBtn = h(
      "button",
      {
        type: "button",
        class: "copy-pill",
        "aria-label": `Copy email address ${address}`,
        on: { click: () => copyEmail(address, copyLabel) },
      },
      createIcon("copy"),
      copyLabel
    );

    return h(
      "div",
      { class: "tile tile-channel tile-email" },
      h(
        "div",
        { class: "channel-top" },
        h("span", { class: "tile-label" }, "Contact"),
        h("div", { class: "channel-actions" }, copyBtn, createIcon("arrow-up-right", "icon channel-arrow"))
      ),
      h(
        "div",
        { class: "channel-main" },
        h("a", { class: "tile-stretched-link channel-title", href }, "Email me"),
        h("span", { class: "channel-sub" }, address)
      )
    );
  }

  function buildLinkTile({ className, eyebrow, title, sub, href, icon }) {
    return h(
      "a",
      { class: `tile tile-channel ${className}`, href, target: "_blank", rel: "noopener noreferrer" },
      h(
        "div",
        { class: "channel-top" },
        h("span", { class: "tile-label" }, eyebrow),
        h(
          "div",
          { class: "channel-actions" },
          icon && h("span", { class: "channel-icon-badge" }, createIcon(icon)),
          createIcon("arrow-up-right", "icon channel-arrow")
        )
      ),
      h(
        "div",
        { class: "channel-main" },
        h("span", { class: "channel-title" }, title),
        sub && h("span", { class: "channel-sub" }, sub)
      )
    );
  }

  function renderProfile(profile) {
    if (!profile || typeof profile !== "object") return;

    if (isNonEmpty(profile.intro)) {
      const paragraphs = profile.intro.trim().split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
      el.profileIntro.replaceChildren(...paragraphs.map((text) => h("p", null, text)));
      el.profileIntro.hidden = paragraphs.length === 0;
    }

    const emailInfo = parseEmail(profile.email);
    const githubHref = sanitizeHref(profile.github, { allowRelative: false, assumeHttps: true });
    const linkedinHref = sanitizeHref(profile.linkedin, { allowRelative: false, assumeHttps: true });
    const resumeHref = sanitizeHref(profile.resume, { allowRelative: true, assumeHttps: true });

    if (resumeHref) {
      el.navResumeLink.href = resumeHref;
      el.navResumeLink.hidden = false;
    }

    const tiles = [];
    if (emailInfo) tiles.push(buildEmailTile(emailInfo));
    if (githubHref) {
      const gh = describeGitHub(githubHref);
      tiles.push(buildLinkTile({ className: "tile-github", eyebrow: gh.eyebrow, title: "GitHub", sub: gh.sub, href: githubHref, icon: "github" }));
    }
    if (linkedinHref) {
      tiles.push(buildLinkTile({ className: "tile-linkedin", eyebrow: "Profile", title: "LinkedIn", sub: describeUrlSub(linkedinHref), href: linkedinHref, icon: "linkedin" }));
    }
    if (resumeHref) {
      const isPdf = /\.pdf(?:[?#]|$)/i.test(resumeHref);
      tiles.push(buildLinkTile({ className: "tile-resume", eyebrow: isPdf ? "PDF" : "Document", title: "Resume", sub: isPdf ? "View PDF" : "Open resume", href: resumeHref, icon: "file" }));
    }

    el.bentoChannels.replaceChildren(...tiles);
    el.bentoChannels.dataset.count = String(tiles.length);
    el.bentoChannels.hidden = tiles.length === 0;
  }

  function syncWorkVisibility(hasProjects, showError = false) {
    const showSection = hasProjects || showError;
    el.navWorkLink.hidden = !hasProjects;
    el.workSection.hidden = !showSection;
    document.body.classList.toggle("is-bento-only", !showSection);
  }

  function renderStatusMessage(title, description, actionLabel, onAction) {
    el.projectsGrid.hidden = true;
    el.projectsStatus.hidden = false;
    el.projectsStatus.replaceChildren(
      h(
        "div",
        { class: "empty-card" },
        h("h3", null, title),
        description && h("p", null, description),
        actionLabel && onAction && h("button", { type: "button", class: "btn btn-sm btn-pink", on: { click: onAction } }, actionLabel)
      )
    );
  }

  function renderTagFilters() {
    const counts = new Map();
    for (const p of state.projects) {
      for (const tag of p.tags) counts.set(tag, (counts.get(tag) || 0) + 1);
    }
    if (counts.size === 0) {
      el.tagFilterBar.hidden = true;
      return;
    }

    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const makeChip = (label, value, count) =>
      h(
        "button",
        {
          type: "button",
          class: "filter-chip",
          "aria-pressed": String(state.activeTag === value),
          on: {
            click: () => {
              if (state.activeTag === value) return;
              state.activeTag = value;
              renderTagFilters();
              renderProjectsGrid();
            },
          },
        },
        h("span", null, label),
        h("span", { class: "filter-chip-count" }, String(count))
      );

    el.tagFilterBar.replaceChildren(
      makeChip("All", "ALL", state.projects.length),
      ...sorted.map(([tag, count]) => makeChip(tag, tag, count))
    );
    el.tagFilterBar.hidden = false;
  }

  function renderProjectsGrid() {
    const filtered =
      state.activeTag === "ALL"
        ? state.projects
        : state.projects.filter((p) => p.tags.includes(state.activeTag));

    if (state.projects.length === 0) {
      el.projectCount.hidden = true;
      el.projectsGrid.hidden = true;
      el.projectsStatus.hidden = true;
      syncWorkVisibility(false);
      return;
    }

    const noun = filtered.length === 1 ? "project" : "projects";
    el.projectCount.textContent =
      filtered.length === state.projects.length
        ? `${padIndex(state.projects.length)} ${noun}`
        : `${padIndex(filtered.length)} of ${padIndex(state.projects.length)}`;
    el.projectCount.hidden = false;
    syncWorkVisibility(true);

    if (filtered.length === 0) {
      renderStatusMessage("No matching projects", `No projects are tagged with "${state.activeTag}".`, "Show all projects", () => {
        state.activeTag = "ALL";
        renderTagFilters();
        renderProjectsGrid();
      });
      return;
    }

    el.projectsStatus.hidden = true;
    el.projectsGrid.hidden = false;
    el.projectsGrid.dataset.count = String(filtered.length);

    const cards = filtered.map((project) => {
      const media = h("div", { class: "project-media" });
      renderMediaInto(media, project, project.originalIndex);
      media.appendChild(h("span", { class: "project-index-badge", "aria-hidden": "true" }, padIndex(project.originalIndex + 1)));

      const postLink = h(
        "a",
        {
          class: "card-open-btn",
          href: projectHref(project.slug),
          "aria-label": `Read post about ${project.title}`,
        },
        "Read post"
      );

      const extLink =
        project.url &&
        h(
          "a",
          {
            class: "card-ext-link",
            href: project.url,
            "data-project-slug": project.slug,
            target: "_blank",
            rel: "noopener noreferrer",
            "aria-label": `Open external link for ${project.title}`,
          },
          h("span", null, "Visit"),
          createIcon("arrow-up-right")
        );

      return h(
        "article",
        { class: "project-card" },
        media,
        h(
          "div",
          { class: "project-body" },
          project.role && h("div", { class: "project-meta" }, h("span", { class: "role-pill" }, project.role)),
          h("h3", { class: "project-title" }, project.title),
          project.summary && h("p", { class: "project-summary" }, project.summary),
          project.tags.length > 0 && h("div", { class: "tag-list" }, project.tags.map((t) => h("span", { class: "tag-chip" }, t))),
          h("div", { class: "project-footer" }, postLink, extLink)
        )
      );
    });

    el.projectsGrid.replaceChildren(...cards);
  }

  function redirectLegacyProjectLink() {
    const prefix = "#project-";
    if (!window.location.hash.startsWith(prefix)) return;
    const slug = window.location.hash.slice(prefix.length);
    if (state.projects.some((project) => project.slug === slug)) {
      window.location.replace(projectHref(slug));
    }
  }

  async function loadPortfolioData() {
    const [profileRes, projectsRes] = await Promise.allSettled([fetchJson("./profile.json"), fetchJson("./projects.json")]);
    if (profileRes.status === "fulfilled" && profileRes.value) renderProfile(profileRes.value);

    if (projectsRes.status === "fulfilled") {
      const normalized = normalizeProjects(projectsRes.value);
      if (normalized) {
        state.projects = normalized;
        renderTagFilters();
        renderProjectsGrid();
        redirectLegacyProjectLink();
        return;
      }
    }

    syncWorkVisibility(false, true);
    renderStatusMessage("Unable to load projects", "Could not fetch ./projects.json right now.", "Try again", loadPortfolioData);
  }

  document.addEventListener("click", trackLinkActivation, true);
  document.addEventListener("auxclick", trackLinkActivation, true);
  window.addEventListener("hashchange", redirectLegacyProjectLink);
  loadPortfolioData();
})();
