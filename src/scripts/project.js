import { fetchJson, h, normalizeProjects, projectHref, renderMediaInto, trackLinkActivation } from "./projects-shared.js";

const byId = (id) => document.getElementById(id);

function renderBody(details) {
  const body = byId("post-body");
  if (Array.isArray(details)) {
    if (details.length) body.append(h("ul", null, details.map((text) => h("li", null, text))));
    return;
  }

  let block;
  for (const raw of details.split("\n")) {
    const line = raw.trim();
    if (!line) {
      block = null;
      continue;
    }
    if (/^##\s+/.test(line)) {
      body.append(h("h2", null, line.replace(/^##\s+/, "")));
      block = null;
    } else if (/^[-*•]\s+/.test(line)) {
      if (block?.localName !== "ul") body.append(block = h("ul"));
      block.append(h("li", null, line.replace(/^[-*•]\s+/, "")));
    } else if (block?.localName === "p") {
      block.append(" ", line);
    } else {
      body.append(block = h("p", null, line));
    }
  }
}

function setNeighbor(id, direction, project) {
  if (!project) return;
  const link = byId(id);
  link.href = projectHref(project.slug);
  link.textContent = `${direction}: ${project.title}`;
  link.hidden = false;
  byId("post-nav").hidden = false;
}

async function loadPost() {
  const status = byId("post-status");
  try {
    const projects = normalizeProjects(await fetchJson("./projects.json"));
    if (!projects) throw new Error("Invalid project catalog");
    const slug = new URLSearchParams(location.search).get("slug");
    const project = projects.find((item) => item.slug === slug);
    if (!project) {
      document.title = "Project not found · Caden Rothzeid";
      status.textContent = "Project not found.";
      return;
    }

    document.title = `${project.title} · Caden Rothzeid`;
    byId("post-title").textContent = project.title;
    byId("post-summary").textContent = project.summary;
    byId("post-summary").hidden = !project.summary;
    byId("post-role").textContent = project.role;
    byId("post-role").hidden = !project.role;
    byId("post-tags").replaceChildren(...project.tags.map((tag) => h("span", { class: "tag-chip" }, tag)));
    if (project.url) {
      const link = byId("post-link");
      link.href = project.url;
      link.dataset.projectSlug = slug;
      link.textContent = /(^|\.)github\.com$/i.test(link.hostname) ? "View on GitHub" : "Visit project";
      link.hidden = false;
    }
    renderMediaInto(byId("post-media"), project, project.originalIndex, true);
    renderBody(project.details);
    setNeighbor("post-prev", "Previous", projects[project.originalIndex - 1]);
    setNeighbor("post-next", "Next", projects[project.originalIndex + 1]);
    status.hidden = true;
    byId("post").hidden = false;
    window.portfolioAnalytics?.capture("project_viewed", { project_slug: slug });
  } catch {
    status.textContent = "Couldn’t load this post. Refresh the page to try again.";
  }
}

document.addEventListener("click", trackLinkActivation, true);
document.addEventListener("auxclick", trackLinkActivation, true);
loadPost();
