(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const ICON_PATHS = {
    "arrow-up-right": ["M4.5 11.5L11.5 4.5M11.5 4.5H6M11.5 4.5V10"],
    "arrow-right": ["M3.25 8H12.75M12.75 8L8.75 4M12.75 8L8.75 12"],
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
    filteredProjects: [],
    openProjectIndex: -1,
    lastFocusedElement: null,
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
    modal: byId("project-modal"),
    modalSheet: document.querySelector("#project-modal .modal-sheet"),
    modalBody: byId("modal-body"),
    modalIndex: byId("modal-index"),
    modalPager: byId("modal-pager"),
    modalPrevBtn: byId("modal-prev-btn"),
    modalNextBtn: byId("modal-next-btn"),
    modalCloseBtn: byId("modal-close-btn"),
    modalMedia: byId("modal-media"),
    modalMetaRow: byId("modal-meta-row"),
    modalRole: byId("modal-role"),
    modalTags: byId("modal-tags"),
    modalTitle: byId("modal-title"),
    modalSummary: byId("modal-summary"),
    modalDetails: byId("modal-details"),
    modalFooterActions: byId("modal-footer-actions"),
    modalUrlLink: byId("modal-url-link"),
    modalUrlLabel: byId("modal-url-label"),
    liveToast: byId("live-toast"),
  };

  const isNonEmpty = (v) => typeof v === "string" && v.trim().length > 0;
  const padIndex = (n) => String(n).padStart(2, "0");

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === "class") node.className = v;
        else if (k === "on") {
          for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
        } else node.setAttribute(k, v === true ? "" : String(v));
      }
    }
    for (const child of children.flat()) {
      if (child != null && child !== false) {
        node.append(typeof child === "string" ? document.createTextNode(child) : child);
      }
    }
    return node;
  }

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    return node;
  }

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

  function sanitizeHref(raw, { allowRelative = true, assumeHttps = false } = {}) {
    if (!isNonEmpty(raw)) return null;
    const trimmed = raw.trim();
    if (/^(javascript|data|vbscript):/i.test(trimmed)) return null;
    if (/^https?:\/\//i.test(trimmed)) {
      try { return new URL(trimmed).href; } catch { return null; }
    }
    if (assumeHttps && /^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#].*)?$/i.test(trimmed)) {
      try { return new URL(`https://${trimmed}`).href; } catch { return null; }
    }
    if (allowRelative && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed;
    return null;
  }

  function parseEmail(raw) {
    if (!isNonEmpty(raw)) return null;
    const address = raw.trim().replace(/^mailto:/i, "").trim();
    if (!address || /[\r\n<>]/.test(address)) return null;
    return { address, href: `mailto:${encodeURI(address)}` };
  }

  function slugify(text, fallbackIndex) {
    const base = String(text || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return base || `item-${fallbackIndex + 1}`;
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

  /* Project Cover Art Fallback (Charcoal + Pink Bento Geometry) */
  function createProjectCoverSvg(index) {
    const svg = svgEl("svg", {
      class: "project-cover-svg",
      viewBox: "0 0 480 300",
      preserveAspectRatio: "xMidYMid slice",
      "aria-hidden": "true",
    });
    const add = (tag, attrs) => svg.appendChild(svgEl(tag, attrs));
    add("rect", { x: 0, y: 0, width: 480, height: 300, fill: "#14151b" });

    const variant = index % 4;
    if (variant === 0) {
      for (let r = 46; r <= 230; r += 26) {
        add("circle", { cx: 370, cy: 265, r, fill: "none", stroke: "#f472b6", "stroke-width": 1.5, opacity: 0.45 });
      }
      add("rect", { x: 46, y: 46, width: 148, height: 92, rx: 14, fill: "#1f1823", stroke: "#f472b6", "stroke-width": 1.5 });
      add("rect", { x: 46, y: 154, width: 88, height: 98, rx: 14, fill: "#232631", stroke: "#3d4252", "stroke-width": 1.2 });
    } else if (variant === 1) {
      add("rect", { x: 52, y: 44, width: 210, height: 120, rx: 16, fill: "#251722", stroke: "#f472b6", "stroke-width": 1.5 });
      add("rect", { x: 278, y: 44, width: 150, height: 212, rx: 16, fill: "#1d1f28", stroke: "#3d4252", "stroke-width": 1.2 });
      add("rect", { x: 52, y: 180, width: 210, height: 76, rx: 16, fill: "#f47ab7" });
      add("circle", { cx: 353, cy: 150, r: 42, fill: "none", stroke: "#f9a8d4", "stroke-width": 1.6, "stroke-dasharray": "5 5" });
    } else if (variant === 2) {
      for (let r = 34; r <= 130; r += 24) {
        add("circle", { cx: 240, cy: 150, r, fill: "none", stroke: "#f472b6", "stroke-width": 1.4, opacity: (0.55 - r / 340).toFixed(2) });
      }
      add("circle", { cx: 240, cy: 150, r: 14, fill: "#f47ab7" });
    } else {
      add("path", { d: "M48 242 V166 H136 V118 H224 V70 H432 V242 Z", fill: "#221722", stroke: "#f472b6", "stroke-width": 1.5, "stroke-linejoin": "round" });
      add("rect", { x: 256, y: 100, width: 138, height: 24, rx: 12, fill: "#f47ab7" });
      add("rect", { x: 256, y: 140, width: 96, height: 24, rx: 12, fill: "#2a2d3a" });
    }
    return svg;
  }

  function renderMediaInto(container, project, index, eager = false) {
    const safeImg = sanitizeHref(project.image, { allowRelative: true, assumeHttps: false });
    if (!safeImg) {
      container.replaceChildren(createProjectCoverSvg(index));
      return;
    }
    const img = h("img", {
      src: safeImg,
      alt: isNonEmpty(project.title) ? `${project.title} preview` : "Project preview",
      loading: eager ? "eager" : "lazy",
      decoding: "async",
      on: { error: () => container.replaceChildren(createProjectCoverSvg(index)) },
    });
    container.replaceChildren(img);
  }

  /* Projects Normalization, Filters & Grid */
  function normalizeProjects(raw) {
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.projects) ? raw.projects : null;
    if (!list) return null;

    const seen = new Set();
    return list
      .filter((item) => item && typeof item === "object")
      .map((item, idx) => {
        const title = isNonEmpty(item.title) ? item.title.trim() : `Project ${idx + 1}`;
        let slug = slugify(title, idx);
        if (seen.has(slug)) slug = `${slug}-${idx + 1}`;
        seen.add(slug);

        return {
          originalIndex: idx,
          slug,
          title,
          summary: isNonEmpty(item.summary) ? item.summary.trim() : "",
          role: isNonEmpty(item.role) ? item.role.trim() : "",
          details: Array.isArray(item.details)
            ? item.details.filter(isNonEmpty).map((d) => d.trim())
            : isNonEmpty(item.details)
            ? item.details.trim()
            : "",
          tags: Array.isArray(item.tags) ? [...new Set(item.tags.filter(isNonEmpty).map((t) => t.trim()))] : [],
          url: sanitizeHref(item.url, { allowRelative: true, assumeHttps: true }),
          image: sanitizeHref(item.image, { allowRelative: true, assumeHttps: false }),
        };
      });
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
    state.filteredProjects = filtered;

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

    const cards = filtered.map((project, filteredIdx) => {
      const media = h("div", { class: "project-media" });
      renderMediaInto(media, project, project.originalIndex);
      media.appendChild(h("span", { class: "project-index-badge", "aria-hidden": "true" }, padIndex(project.originalIndex + 1)));

      const openBtn = h(
        "button",
        {
          type: "button",
          class: "card-open-btn",
          "aria-label": `Read details for ${project.title}`,
          on: {
            click: (evt) => {
              evt.stopPropagation();
              openProjectModal(filteredIdx, openBtn);
            },
          },
        },
        h("span", null, "Read details"),
        createIcon("arrow-right")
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
            on: { click: (evt) => evt.stopPropagation() },
          },
          h("span", null, "Visit"),
          createIcon("arrow-up-right")
        );

      return h(
        "article",
        {
          class: "project-card",
          on: {
            click: () => {
              if (window.getSelection?.().toString()) return;
              openProjectModal(filteredIdx, openBtn);
            },
          },
        },
        media,
        h(
          "div",
          { class: "project-body" },
          project.role && h("div", { class: "project-meta" }, h("span", { class: "role-pill" }, project.role)),
          h("h3", { class: "project-title" }, project.title),
          project.summary && h("p", { class: "project-summary" }, project.summary),
          project.tags.length > 0 && h("div", { class: "tag-list" }, project.tags.map((t) => h("span", { class: "tag-chip" }, t))),
          h("div", { class: "project-footer" }, openBtn, extLink)
        )
      );
    });

    el.projectsGrid.replaceChildren(...cards);
  }

  /* Project Detail Modal */
  function renderDetailsContent(container, details, fallbackSummary) {
    if (Array.isArray(details) && details.length > 0) {
      container.replaceChildren(h("ul", null, details.map((item) => h("li", null, item))));
      return;
    }

    const text = isNonEmpty(details) ? details : fallbackSummary || "";
    if (!text) {
      container.replaceChildren(h("p", null, "No additional details provided."));
      return;
    }

    const nodes = [];
    for (const block of text.split(/\n{2,}/)) {
      const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
      if (lines.length === 0) continue;
      if (lines.every((l) => /^[-*•]\s+/.test(l))) {
        nodes.push(h("ul", null, lines.map((l) => h("li", null, l.replace(/^[-*•]\s+/, "")))));
      } else {
        nodes.push(h("p", null, lines.join(" ")));
      }
    }
    container.replaceChildren(...nodes);
  }

  function externalUrlLabel(url) {
    try {
      const host = new URL(url, window.location.href).hostname.toLowerCase();
      return host === "github.com" || host.endsWith(".github.com") ? "View on GitHub" : "Visit project";
    } catch {
      return "Visit project";
    }
  }

  function populateModal(filteredIdx) {
    const list = state.filteredProjects;
    if (filteredIdx < 0 || filteredIdx >= list.length) return;

    const project = list[filteredIdx];
    state.openProjectIndex = filteredIdx;

    el.modalIndex.textContent = `${padIndex(filteredIdx + 1)} / ${padIndex(list.length)}`;
    el.modalPager.hidden = list.length <= 1;
    el.modalPrevBtn.disabled = filteredIdx === 0;
    el.modalNextBtn.disabled = filteredIdx === list.length - 1;

    renderMediaInto(el.modalMedia, project, project.originalIndex, true);

    el.modalRole.textContent = project.role;
    el.modalRole.hidden = !project.role;
    el.modalTags.replaceChildren(...project.tags.map((t) => h("span", { class: "tag-chip" }, t)));
    el.modalMetaRow.hidden = !project.role && project.tags.length === 0;

    el.modalTitle.textContent = project.title;
    el.modalSummary.textContent = project.summary;
    el.modalSummary.hidden = !project.summary;
    renderDetailsContent(el.modalDetails, project.details, project.summary);

    el.modalFooterActions.hidden = !project.url;
    if (project.url) {
      el.modalUrlLink.href = project.url;
      el.modalUrlLink.dataset.projectSlug = project.slug;
      el.modalUrlLabel.textContent = externalUrlLabel(project.url);
    }

    el.modalBody.scrollTop = 0;

    const targetHash = `#project-${project.slug}`;
    if (window.location.hash !== targetHash) window.history.replaceState(null, "", targetHash);
    window.portfolioAnalytics?.capture("project_viewed", { project_slug: project.slug });
  }

  function trackLinkActivation(evt) {
    if (evt.type === "auxclick" && evt.button !== 1) return;
    const link = evt.target.closest?.("a[href]");
    if (!link) return;
    if (link.protocol === "mailto:") {
      window.portfolioAnalytics?.capture("contact_intent", { method: "mailto" });
    } else if (link.dataset.projectSlug && /^(www\.)?github\.com$/.test(link.hostname) && /^\/[^/]+\/[^/]+/.test(link.pathname)) {
      window.portfolioAnalytics?.capture("project_repo_clicked", { project_slug: link.dataset.projectSlug });
    }
  }

  function openProjectModal(filteredIdx, triggerEl = null) {
    if (filteredIdx < 0 || filteredIdx >= state.filteredProjects.length) return;
    if (el.modal.hidden) state.lastFocusedElement = triggerEl || document.activeElement;
    populateModal(filteredIdx);
    el.modal.hidden = false;
    document.body.classList.add("modal-open");
    window.requestAnimationFrame(() => el.modalCloseBtn.focus());
  }

  function closeProjectModal({ restoreHash = true } = {}) {
    if (el.modal.hidden) return;
    el.modal.hidden = true;
    document.body.classList.remove("modal-open");
    state.openProjectIndex = -1;

    if (restoreHash && window.location.hash.startsWith("#project-")) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    state.lastFocusedElement?.focus?.();
    state.lastFocusedElement = null;
  }

  function openProjectFromHash() {
    const hash = window.location.hash;
    if (!hash.startsWith("#project-")) {
      if (!el.modal.hidden) closeProjectModal({ restoreHash: false });
      return;
    }

    const slug = hash.slice("#project-".length);
    let idx = state.filteredProjects.findIndex((p) => p.slug === slug);

    if (idx === -1 && state.activeTag !== "ALL") {
      const fullIdx = state.projects.findIndex((p) => p.slug === slug);
      if (fullIdx !== -1) {
        state.activeTag = "ALL";
        renderTagFilters();
        renderProjectsGrid();
        idx = fullIdx;
      }
    }

    if (idx !== -1) openProjectModal(idx);
  }

  function setupModalEvents() {
    el.modalCloseBtn.addEventListener("click", () => closeProjectModal());
    el.modalPrevBtn.addEventListener("click", () => state.openProjectIndex > 0 && populateModal(state.openProjectIndex - 1));
    el.modalNextBtn.addEventListener("click", () => state.openProjectIndex < state.filteredProjects.length - 1 && populateModal(state.openProjectIndex + 1));
    el.modal.addEventListener("click", (evt) => evt.target === el.modal && closeProjectModal());

    document.addEventListener("keydown", (evt) => {
      if (el.modal.hidden) return;
      if (evt.key === "Escape") {
        evt.preventDefault();
        closeProjectModal();
      } else if (evt.key === "ArrowLeft" && !evt.altKey && !evt.metaKey && !evt.ctrlKey && state.openProjectIndex > 0) {
        evt.preventDefault();
        populateModal(state.openProjectIndex - 1);
      } else if (evt.key === "ArrowRight" && !evt.altKey && !evt.metaKey && !evt.ctrlKey && state.openProjectIndex < state.filteredProjects.length - 1) {
        evt.preventDefault();
        populateModal(state.openProjectIndex + 1);
      } else if (evt.key === "Tab") {
        const focusables = Array.from(
          el.modalSheet.querySelectorAll('a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])')
        ).filter((n) => !n.hidden && n.offsetParent !== null);
        if (!focusables.length) return;
        const [first, last] = [focusables[0], focusables[focusables.length - 1]];
        if (evt.shiftKey && document.activeElement === first) {
          evt.preventDefault();
          last.focus();
        } else if (!evt.shiftKey && document.activeElement === last) {
          evt.preventDefault();
          first.focus();
        }
      }
    });

    window.addEventListener("hashchange", openProjectFromHash);
  }

  async function fetchJson(path) {
    const res = await fetch(path, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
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
        openProjectFromHash();
        return;
      }
    }

    syncWorkVisibility(false, true);
    renderStatusMessage("Unable to load projects", "Could not fetch ./projects.json right now.", "Try again", loadPortfolioData);
  }

  // Card links stop propagation so that visiting a repo doesn't also open the details.
  document.addEventListener("click", trackLinkActivation, true);
  document.addEventListener("auxclick", trackLinkActivation, true);
  setupModalEvents();
  loadPortfolioData();
})();
