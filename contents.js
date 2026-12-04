const dialog = document.querySelector("#contents-dialog");
const list = document.querySelector("#contents-list");
const status = document.querySelector("#contents-status");
const button = document.querySelector("#open-contents");

export function connectContents(getState, jump) {
  function refresh() {
    if (!dialog.open) return;
    const { entries, loading } = getState();
    const expanded = new Set(Array.from(list.querySelectorAll("details[open]"), details => details.dataset.entry));
    list.replaceChildren();
    status.textContent = entries.length ? "" : loading ? "Looking for headings..." : "No contents found.";
    const tree = [];
    const parents = [{ children: tree, level: 0 }];
    for (const entry of entries) {
      while (parents.length > 1 && parents.at(-1).level >= entry.level) parents.pop();
      const node = { ...entry, children: [] };
      parents.at(-1).children.push(node);
      parents.push(node);
    }

    function fill(target, nodes) {
      for (const node of nodes) {
        const item = document.createElement("li");
        const link = document.createElement("a");
        link.href = `#word-offset-${node.offset}`;
        link.textContent = node.title;
        link.addEventListener("click", event => {
          event.preventDefault();
          jump(node.offset);
          dialog.close();
        });
        if (node.children.length) {
          const details = document.createElement("details");
          details.dataset.entry = node.level + ":" + node.offset + ":" + node.title;
          const summary = document.createElement("summary");
          const children = document.createElement("ul");
          summary.textContent = node.title;
          link.textContent = `Go to ${node.title}`;
          const parentLink = document.createElement("li");
          parentLink.append(link);
          children.append(parentLink);
          details.append(summary, children);
          details.addEventListener("toggle", () => {
            if (details.open && children.childElementCount === 1) fill(children, node.children);
          });
          item.append(details);
          if (expanded.has(details.dataset.entry)) details.open = true;
        } else {
          item.append(link);
        }
        target.append(item);
      }
    }
    fill(list, tree);
  }

  button.addEventListener("click", () => {
    dialog.showModal();
    refresh();
  });
  return refresh;
}

export function segmentContents(segments, start) {
  const entries = [];
  let offset = start;
  for (const { text, heading, kind } of segments) {
    if (heading) {
      entries.push({ ...heading, offset });
    } else if (!kind) {
      for (const match of text.matchAll(/^[ \t]*(?:(#{1,6})[ \t]+([^\r\n]{1,120})|((?:Book|Chapter|Section)[ \t]+(?:\d+|[IVXLCDM]+)(?:[ \t]*[.:-][ \t]*[^\r\n]{1,95})?))[ \t]*$/gimu)) {
        const title = (match[2] || match[3]).trim();
        const level = match[1]?.length ?? (/^Book\b/iu.test(title) ? 1 : 2);
        const startOfTitle = offset + match.index + match[0].indexOf(title);
        const previous = entries.at(-1);
        if (previous?.title !== title || startOfTitle - previous.offset > 3) {
          entries.push({ title, offset: startOfTitle, level });
        }
      }
    }
    offset += text.length;
  }
  return entries;
}
