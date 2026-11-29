const SVG_NS = "http://www.w3.org/2000/svg";

const isNonEmpty = (v) => typeof v === "string" && v.trim().length > 0;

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

function slugify(text, fallbackIndex) {
  const base = String(text || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || `item-${fallbackIndex + 1}`;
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

function normalizeProjects(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.projects) ? raw.projects : null;
  if (!list) return null;

  const seen = new Set();
  return list
    .filter((item) => item && typeof item === "object")
    .map((item, idx) => {
      const title = isNonEmpty(item.title) ? item.title.trim() : `Project ${idx + 1}`;
      const base = slugify(title, idx);
      let slug = base;
      let suffix = idx + 1;
      while (seen.has(slug)) slug = `${base}-${suffix++}`;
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

async function fetchJson(path) {
  const res = await fetch(path, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function projectHref(slug) {
  return `./project.html?slug=${encodeURIComponent(slug)}`;
}

export { fetchJson, h, isNonEmpty, normalizeProjects, projectHref, renderMediaInto, sanitizeHref, svgEl, trackLinkActivation };
