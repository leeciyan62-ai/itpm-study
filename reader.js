"use strict";

const byId = (id) => document.getElementById(id);
const encoded = new TextEncoder();
const decoded = new TextDecoder();
const siteTitle = document.title;
let book;
let key;
let reading;
let viewMode = "image";

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function link(value, target, className) {
  const anchor = element("a", className, value);
  anchor.href = target;
  return anchor;
}

function entryTitle(entry) {
  return entry.number ? "第 " + entry.number + " 章 " + entry.title : entry.title;
}

function pageRange(entry) {
  const first = entry.first - 1;
  const last = entry.last - 1;
  return first === last ? "第 " + first + " 页" : "第 " + first + "–" + last + " 页";
}

function entryById(id) {
  return book.entries.find((entry) => entry.id === id);
}

async function deriveKey(password) {
  const response = await fetch("key.json");
  if (!response.ok) throw new Error("Key parameters unavailable");
  const config = await response.json();
  if (config.version !== 1) throw new Error("Unsupported reader version");
  const master = await crypto.subtle.importKey(
    "raw", encoded.encode(password), "PBKDF2", false, ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: Uint8Array.from(atob(config.salt), (byte) => byte.charCodeAt(0)),
      iterations: config.iterations
    },
    master, {name: "AES-GCM", length: 256}, false, ["decrypt"]
  );
}

async function decrypt(path, sessionKey, signal) {
  const response = await fetch(path, {signal});
  if (!response.ok) throw new Error("Encrypted page unavailable");
  const sealed = new Uint8Array(await response.arrayBuffer());
  return crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: sealed.subarray(0, 12),
      additionalData: encoded.encode("study-reader:v1/" + path)
    },
    sessionKey,
    sealed.subarray(12)
  );
}

async function readSection(id, sessionKey, signal) {
  const data = await decrypt("data/" + id + ".bin", sessionKey, signal);
  return JSON.parse(decoded.decode(data));
}

function renderCatalog() {
  const title = element("h1", "", book.title);
  title.tabIndex = -1;
  const details = element("div", "catalog-meta");
  details.append(
    element("span", "muted", book.chapterCount + " 章 · " + book.pageCount + " 页"),
    link("查看讲义原目录", "#front/p002")
  );
  const header = element("header", "catalog-head");
  header.append(element("p", "subtitle", book.subtitle), title, details);
  byId("catalog").replaceChildren(header);

  const sidebar = byId("sidebar-links");
  sidebar.replaceChildren(link("目录", "#contents", "sidebar-title"));

  for (const part of book.parts) {
    const section = element("section", "catalog-part");
    const heading = element("h2");
    heading.append(link(part.title, "#" + part.id));
    const list = element("ol", "chapter-list");
    const aside = element("div", "sidebar-group");
    aside.append(element("h2", "", part.title));

    for (const id of part.chapters) {
      const entry = entryById(id);
      const row = element("li");
      const chapter = link(undefined, "#" + id);
      chapter.append(
        element("span", "chapter-number", "第 " + entry.number + " 章"),
        element("span", "", entry.title),
        element("span", "catalog-pages", pageRange(entry))
      );
      row.append(chapter);
      list.append(row);
      aside.append(link(entryTitle(entry), "#" + id));
    }

    section.append(heading, list);
    byId("catalog").append(section);
    sidebar.append(aside);
  }
  const footer = element("footer", "catalog-footer");
  footer.append(link("封面", "#front/p001"), link("封底", "#back"));
  byId("catalog").append(footer);
}

function locationParts() {
  return location.hash.slice(1).split("/", 2);
}

function closeSection() {
  if (!reading) return;
  reading.controller.abort();
  reading.observer?.disconnect();
  for (const url of reading.urls) URL.revokeObjectURL(url);
  reading = undefined;
  byId("papers").replaceChildren();
  byId("neighbors").replaceChildren();
  byId("page-select").replaceChildren();
  byId("reader-controls").hidden = true;
}

async function loadImage(page, section) {
  if (page.state === "loading" || page.state === "ready") return;
  page.state = "loading";
  page.status.textContent = "正在加载原页…";
  page.retry.hidden = true;
  let url;
  try {
    const data = await decrypt("data/" + page.id + ".bin", key, section.controller.signal);
    if (reading !== section) return;
    url = URL.createObjectURL(new Blob([data], {type: "image/webp"}));
    section.urls.add(url);
    page.image.src = url;
    await page.image.decode();
    if (reading !== section) return;
    page.image.hidden = false;
    page.placeholder.hidden = true;
    page.full.href = url;
    page.full.hidden = viewMode !== "image";
    page.state = "ready";
  } catch {
    if (url) {
      URL.revokeObjectURL(url);
      section.urls.delete(url);
    }
    if (reading !== section) return;
    page.state = "error";
    page.status.textContent = "这页暂时加载失败。";
    page.retry.hidden = false;
  }
}

function pageView(data, section) {
  const panel = element("section", "paper");
  panel.id = data.id;
  const header = element("header", "paper-head");
  const full = link("打开原页", "#");
  full.target = "_blank";
  full.rel = "noopener";
  full.hidden = true;
  header.append(element("h2", "", data.label), full);
  panel.append(header);

  const slot = element("div", "image-slot");
  slot.style.aspectRatio = data.width + " / " + data.height;
  const image = element("img");
  image.alt = data.label + "原页";
  image.width = data.width;
  image.height = data.height;
  image.hidden = true;
  const placeholder = element("div", "image-status");
  const status = element("p", "", "正在加载原页…");
  const retry = element("button", "", "重试");
  retry.type = "button";
  retry.hidden = true;
  placeholder.append(status, retry);
  slot.append(image, placeholder);

  const copy = element("div", "copy");
  for (const paragraph of data.text.split(/\n\s*\n/)) {
    if (paragraph.trim()) copy.append(element("p", "", paragraph.trim()));
  }
  if (!copy.childElementCount) copy.append(element("p", "muted", "此页内容可在原页中查看。"));
  panel.append(slot, copy);

  const page = {id: data.id, label: data.label, panel, image, placeholder, status, retry, full, slot, copy};
  retry.addEventListener("click", () => loadImage(page, section));
  return page;
}

function updateMode() {
  if (!reading?.pages) return;
  const useImages = viewMode === "image";
  byId("image-mode").setAttribute("aria-pressed", useImages);
  byId("text-mode").setAttribute("aria-pressed", !useImages);
  reading.observer?.disconnect();

  for (const page of reading.pages) {
    page.copy.hidden = useImages;
    page.slot.hidden = !useImages;
    page.full.hidden = !useImages || page.state !== "ready";
  }

  if (!useImages) return;
  const section = reading;
  section.observer = new IntersectionObserver((entries, observer) => {
    if (reading !== section || section.observer !== observer || viewMode !== "image") return;
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      const page = section.pages.find((item) => item.panel === entry.target);
      if (!page.state) loadImage(page, section);
    }
  }, {rootMargin: "550px 0px"});
  for (const page of section.pages) {
    if (!page.state) section.observer.observe(page.panel);
  }
}

function chooseMode(mode) {
  if (!reading?.pages || viewMode === mode) return;
  const barBottom = byId("site-bar").getBoundingClientRect().bottom;
  const current = reading.pages.find((page) => page.panel.getBoundingClientRect().bottom > barBottom);
  const hidesCurrentPosition = current?.panel.getBoundingClientRect().top < barBottom;
  viewMode = mode;
  updateMode();
  if (hidesCurrentPosition) current.panel.scrollIntoView({block: "start"});
}

function moveToPage(id) {
  if (!reading?.pages) return;
  const page = reading.pages.find((item) => item.id === id);
  byId("page-select").value = (page || reading.pages[0]).id;
  if (page) {
    page.panel.scrollIntoView({block: "start"});
  } else {
    window.scrollTo(0, 0);
    byId("reader-title").focus({preventScroll: true});
  }
}

function renderNeighbors(entry) {
  const container = byId("neighbors");
  const index = book.entries.indexOf(entry);
  const neighbors = [book.entries[index - 1], book.entries[index + 1]];
  neighbors.forEach((neighbor, offset) => {
    if (!neighbor) return;
    const anchor = link(undefined, "#" + neighbor.id);
    anchor.append(element("small", "", offset === 0 ? "上一节" : "下一节"), entryTitle(neighbor));
    container.append(anchor);
  });
}

async function route() {
  if (!book) return;
  const [id, pageId] = locationParts();
  const entry = entryById(id);
  if (!entry) {
    closeSection();
    byId("reader").hidden = true;
    byId("toc-link").hidden = true;
    byId("catalog").hidden = false;
    document.title = book.title + " · 目录";
    window.scrollTo(0, 0);
    byId("catalog").querySelector("h1").focus({preventScroll: true});
    return;
  }
  if (reading?.entry === entry) {
    moveToPage(pageId);
    return;
  }

  closeSection();
  const section = {entry, controller: new AbortController(), urls: new Set()};
  reading = section;
  byId("catalog").hidden = true;
  byId("reader").hidden = false;
  byId("toc-link").hidden = false;
  byId("reader-title").textContent = entryTitle(entry);
  byId("reader-range").textContent = entry.number ? "讲义" + pageRange(entry) : "";
  const part = book.parts.find((item) => item.chapters.includes(entry.id));
  byId("reader-part").textContent = part?.title || "目录";
  byId("reader-part").href = part ? "#" + part.id : "#contents";
  document.title = entryTitle(entry) + " · " + book.title;
  for (const anchor of byId("sidebar-links").querySelectorAll("a")) {
    if (anchor.hash === "#" + entry.id) anchor.setAttribute("aria-current", "page");
    else anchor.removeAttribute("aria-current");
  }
  const status = byId("reader-status");
  status.textContent = "正在打开章节…";
  status.hidden = false;
  window.scrollTo(0, 0);

  try {
    const pages = await readSection(entry.id, key, section.controller.signal);
    if (reading !== section) return;
    section.pages = pages.map((page) => pageView(page, section));
    byId("papers").append(...section.pages.map((page) => page.panel));
    for (const page of section.pages) byId("page-select").add(new Option(page.label, page.id));
    byId("reader-controls").hidden = false;
    status.hidden = true;
    updateMode();
    renderNeighbors(entry);
    moveToPage(locationParts()[1]);
  } catch {
    if (reading !== section) return;
    const retry = element("button", "", "重试");
    retry.type = "button";
    retry.addEventListener("click", () => {
      closeSection();
      route();
    });
    status.replaceChildren("暂时无法打开这一节。 ", retry);
  }
}

byId("unlock-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = byId("unlock");
  const password = byId("password");
  const status = byId("unlock-status");
  if (!window.isSecureContext || !window.crypto?.subtle) {
    status.textContent = "请使用 HTTPS 阅读链接打开此页。";
    return;
  }
  button.disabled = true;
  button.textContent = "正在解锁…";
  status.textContent = "";
  try {
    const candidate = await deriveKey(password.value.trim());
    const manifest = await readSection("book", candidate);
    if (manifest.version !== 1) throw new Error("Unsupported book version");
    key = candidate;
    book = manifest;
    password.value = "";
    renderCatalog();
    byId("locked").hidden = true;
    byId("site-bar").hidden = false;
    await route();
  } catch (error) {
    status.textContent = error.name === "OperationError"
      ? "密码不正确，请重新输入。"
      : "暂时无法打开讲义，请检查网络后重试。";
    password.focus();
    password.select();
  } finally {
    button.disabled = false;
    button.textContent = "解锁阅读";
  }
});

byId("lock").addEventListener("click", () => {
  closeSection();
  key = book = undefined;
  viewMode = "image";
  byId("catalog").replaceChildren();
  byId("sidebar-links").replaceChildren();
  byId("reader-title").textContent = "";
  byId("reader-part").textContent = "";
  byId("reader-part").href = "#contents";
  byId("reader-range").textContent = "";
  byId("catalog").hidden = true;
  byId("reader").hidden = true;
  byId("site-bar").hidden = true;
  byId("locked").hidden = false;
  document.title = siteTitle;
  window.scrollTo(0, 0);
  byId("password").focus();
});

byId("page-select").addEventListener("change", (event) => {
  if (reading) location.hash = reading.entry.id + "/" + event.target.value;
});
byId("image-mode").addEventListener("click", () => chooseMode("image"));
byId("text-mode").addEventListener("click", () => chooseMode("text"));
window.addEventListener("hashchange", route);
