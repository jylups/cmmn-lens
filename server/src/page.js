/**
 * The viewer page for one file. The page reads its settings from a JSON block
 * and loads the diagram itself (public/viewer.js).
 *
 * @param {object} options
 * @param {string} options.name the file name, shown as the title
 * @param {string} options.path the full path, shown on hover
 * @param {string} options.diagramUrl where the page fetches the file's XML
 * @param {string} options.eventsUrl the stream that says when the file changes
 * @param {string} options.selectionUrl where the page posts the user's selection
 * @param {string} options.describeUrl where the page gets the selected elements' properties
 * @param {string} options.saveUrl where the page saves the model in edit mode
 * @param {import('./types/index.js').ModelType} options.type the file's model
 *   type, whose viewer, styles and editor the page loads
 * @returns {string}
 */
export function renderPage({ name, path, diagramUrl, eventsUrl, selectionUrl, describeUrl, saveUrl, type }) {
  const { styles, scripts, viewer, viewerOptions, callbacks, moddleExtensions, editor, simpleView, format = 'xml' } = type.page;
  const config = jsonForScript({
    name,
    type: type.id,
    diagramUrl,
    eventsUrl,
    selectionUrl,
    describeUrl,
    saveUrl,
    viewer,
    viewerOptions: viewerOptions ?? {},
    callbacks,
    format,
    moddleExtensions,
    editor: editor ?? null,
    simpleView: simpleView ?? null
  });
  const styleLinks = styles.map(href => `  <link rel="stylesheet" href="${escapeHtml(href)}">\n`).join('');
  const viewerScripts = scripts.map(src => `  <script src="${escapeHtml(src)}"></script>\n`).join('');
  // BPMN and CMMN: a switch between the diagram and the Simple view, and the
  // Simple view's own pane, script and styles
  const simpleStyles = simpleView ? '  <link rel="stylesheet" href="/assets/simple-view.css">\n' : '';
  const simpleScript = simpleView ? '  <script src="/assets/simple-view.js"></script>\n' : '';
  const viewSwitch = simpleView
    ? `
    <span class="views" id="views" role="group" aria-label="View">
      <button type="button" id="view-diagram" aria-pressed="true">Diagram</button>
      <button type="button" id="view-simple" aria-pressed="false" title="The ${simpleView === 'case' ? 'case plan' : 'process'} as plain boxes: who works each task, which screen it shows, and what starts it">Simple view</button>
    </span>`
    : '';
  const simplePane = simpleView
    ? `
    <div class="simple-view" id="simple-view" role="region" aria-label="Simple view" data-fsv-theme="light" hidden></div>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>${escapeHtml(name)} · cmmn-lens</title>
${styleLinks}${simpleStyles}  <link rel="stylesheet" href="/assets/viewer.css">
</head>
<body data-model-type="${escapeHtml(type.id)}">
  <header class="bar">
    <span class="file" title="${escapeHtml(path)}">${escapeHtml(name)}</span>${viewSwitch}
    <span class="status" id="status" role="status">Opening…</span>
    <span class="actions">
      <button type="button" id="edit" hidden>Edit</button>
      <button type="button" id="save" hidden>Save</button>
      <button type="button" id="done" hidden>Done</button>
    </span>
  </header>
  <div class="conflict" id="conflict" role="alert" hidden>
    <span>The file changed on disk while you were editing.</span>
    <button type="button" id="conflict-reload">Load the file's version</button>
    <button type="button" id="conflict-keep">Keep my edits</button>
  </div>
  <details class="problems" id="problems" hidden>
    <summary id="problems-summary"></summary>
    <ul id="problems-list"></ul>
  </details>
  <div class="workspace">
    <main class="canvas" id="canvas"></main>${simplePane}
    <aside class="properties" id="properties" aria-label="Properties of the selection">
      <div class="properties-head">
        <h2 id="properties-title">Properties</h2>
        <button type="button" class="properties-toggle" id="properties-toggle" aria-expanded="true" aria-controls="properties-body">Hide</button>
      </div>
      <div class="properties-body" id="properties-body">
        <p class="properties-empty">Select an element to see its properties.</p>
      </div>
      <div class="properties-editor" id="properties-editor" hidden></div>
    </aside>
  </div>
  <script id="cmmn-lens-config" type="application/json">${config}</script>
${viewerScripts}${simpleScript}  <script src="/assets/properties.js"></script>
  <script src="/assets/viewer.js"></script>
</body>
</html>
`;
}

function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** JSON that can't close the script element it sits in. */
function jsonForScript(value) {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026');
}
