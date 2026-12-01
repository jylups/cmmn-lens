(function() {
  'use strict';

  var config = JSON.parse(document.getElementById('cmmn-lens-config').textContent);
  var statusEl = document.getElementById('status');
  var canvasEl = document.getElementById('canvas');
  var problemsEl = document.getElementById('problems');
  var problemsSummaryEl = document.getElementById('problems-summary');
  var problemsListEl = document.getElementById('problems-list');
  var propertiesEl = document.getElementById('properties');
  var propertiesToggleEl = document.getElementById('properties-toggle');
  var properties = window.cmmnLensProperties(
    document.getElementById('properties-body'),
    document.getElementById('properties-title')
  );

  var propertiesBodyEl = document.getElementById('properties-body');
  var propertiesEditorEl = document.getElementById('properties-editor');
  var editButton = document.getElementById('edit');
  var saveButton = document.getElementById('save');
  var doneButton = document.getElementById('done');

  // the diagram: the model type's viewer in view mode, its modeler with the
  // Flowable properties panel in edit mode (both diagram-js, answering the
  // same calls used here); the moddle extensions both read the file with
  var viewer = null;
  var moddleExtensions = null;
  var mode = 'view';
  var isDirty = false;
  var isSaving = false;
  var editorLoading = null;

  // a change to the file while there are unsaved edits: the version the
  // file holds, and the version the user chose to overwrite ("Keep my edits")
  var conflictEl = document.getElementById('conflict');
  var conflictVersion = null;
  var overwriteVersion = null;

  // the version of the file the page shows, and the XML of the last version
  // that opened, which the page goes back to when a new version fails
  var shownVersion = null;
  var lastGood = null;

  // the newest state the event stream reported, and whether a load runs
  var fileState = null;
  var isLoading = false;

  // the user's selection, as the semantic ids of the selected elements, kept
  // across re-imports and posted to the server when it changes
  var selectedIds = [];
  var isImporting = false;
  var postTimer = null;

  // the agent's highlight: the one waiting for its version of the file to be
  // shown, and the one marked on the canvas
  var HIGHLIGHT_MARKER = 'cmmn-lens-highlight';

  // a decision table's selected rows and columns (dmn-js)
  var TABLE_SELECTED = 'cmmn-lens-selected';

  // the dmn-js viewers already listened to, as views open
  var attachedViewers = [];

  // whether the instance is a viewer or a modeler ('view' or 'edit')
  var instanceKind = 'view';
  var pendingHighlight = null;
  var shownHighlight = null;

  // the properties panel's request in flight, so an older answer can't
  // replace a newer one
  var propertiesRequest = 0;

  // the Simple view (BPMN and CMMN): the model as plain boxes, drawn by
  // @jylups/flowable-simple-view from the newest version of the file, in a
  // pane the page switches to from the diagram (config.simpleView says
  // whether the page has it, and whether it draws a process or a case plan)
  var SELECTED = 'cmmn-lens-selected';
  var simpleEl = document.getElementById('simple-view');
  var viewsEl = document.getElementById('views');
  var diagramTabEl = document.getElementById('view-diagram');
  var simpleTabEl = document.getElementById('view-simple');
  var simpleView = null;
  var simpleXml = null;
  var simpleShownXml = null;
  var pageView = 'diagram';

  function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.setAttribute('data-kind', kind || 'ok');
  }

  function plural(count, word) {
    return count + ' ' + word + (count === 1 ? '' : 's');
  }

  function time() {
    return new Date().toLocaleTimeString();
  }

  /**
   * Lists the error and warnings of the last import under the bar.
   *
   * @param {Error} [error] the import error, if the import failed
   * @param {Array<{ message: string }>} [warnings]
   */
  function showProblems(error, warnings) {
    var messages = [];

    if (error) {
      messages.push({ kind: 'error', text: error.message });
    }

    (warnings || []).forEach(function(warning) {
      messages.push({ kind: 'warning', text: warning.message });
    });

    problemsListEl.textContent = '';
    messages.forEach(function(message) {
      var item = document.createElement('li');

      item.textContent = message.text;
      item.setAttribute('data-kind', message.kind);
      problemsListEl.appendChild(item);
    });

    var warningCount = (warnings || []).length;

    problemsSummaryEl.textContent = error ?
      'Import error' + (warningCount ? ' and ' + plural(warningCount, 'warning') : '') :
      plural(warningCount, 'import warning');
    problemsEl.hidden = !messages.length;
  }

  /**
   * The viewer that draws now: the instance itself, or for dmn-js, which
   * switches between the decision requirements diagram and a decision's
   * table or literal expression, the active view's viewer.
   */
  function activeViewer() {
    return viewer && viewer.getActiveViewer ? viewer.getActiveViewer() : viewer;
  }

  /** A service of the active viewer, or null where it has none (a decision table has no canvas). */
  function service(name) {
    var active = activeViewer();

    if (!active || !active.get) {
      return null;
    }

    try {
      return active.get(name, false) || null;
    } catch {
      return null;
    }
  }

  /** The id of the decision whose table or literal expression is open (dmn-js), or null. */
  function openDecisionId() {
    var view = viewer && viewer.getActiveView ? viewer.getActiveView() : null;

    return view && view.type !== 'drd' && view.element ? view.element.id : null;
  }

  function hasSize() {
    return canvasEl.clientWidth > 0 && canvasEl.clientHeight > 0;
  }

  /**
   * Zooms to fit once the canvas has a size. Zooming an empty viewport (inside
   * the import callback, or while the pane that shows the page is still
   * opening) divides by zero, so this waits for the canvas to be laid out.
   */
  function fitViewport() {
    function fit() {
      try {
        var canvas = service('canvas');

        if (!canvas) {
          return;
        }

        canvas.resized();
        canvas.zoom('fit-viewport');
      } catch (error) {
        console.warn('cmmn-lens: fit-viewport failed', error);
      }
    }

    if (hasSize()) {
      requestAnimationFrame(fit);

      return;
    }

    var observer = new ResizeObserver(function() {
      if (hasSize()) {
        observer.disconnect();
        fit();
      }
    });

    observer.observe(canvasEl);
  }

  /**
   * The zoom and the top left corner of the view, to keep across a re-import.
   * The scale is kept rather than the visible box, so the zoom stays the same
   * when the canvas changes size (the problems list opening, say).
   */
  function currentViewbox() {
    var canvas = service('canvas');

    if (!lastGood || !hasSize() || !canvas) {
      return null;
    }

    var box = canvas.viewbox();

    return { x: box.x, y: box.y, scale: box.scale };
  }

  function restoreViewbox(view) {
    if (!view) {
      fitViewport();

      return;
    }

    var canvas = service('canvas');

    if (!canvas) {
      return;
    }

    canvas.resized();

    var size = canvas.getSize();

    canvas.viewbox({ x: view.x, y: view.y, width: size.width / view.scale, height: size.height / view.scale });
  }

  /** The semantic ids of selected diagram elements, labels counted as their element. */
  function idsOf(elements) {
    var ids = [];

    elements.forEach(function(element) {
      // a diagram element stands for its business object; a form field is itself
      var id = element.businessObject ? element.businessObject.id : element && element.id;

      if (id && ids.indexOf(id) < 0) {
        ids.push(id);
      }
    });

    return ids;
  }

  function sameIds(a, b) {
    return a.length === b.length && a.every(function(id, index) { return id === b[index]; });
  }

  /** Shows the selected elements' properties, as the file has them now. */
  function refreshProperties() {
    var request = ++propertiesRequest;

    // in edit mode the Flowable properties panel shows the selection
    if (mode === 'edit') {
      return;
    }

    if (!selectedIds.length) {
      properties.show(null);

      return;
    }

    fetch(config.describeUrl + '&ids=' + encodeURIComponent(selectedIds.join(',')), { cache: 'no-store' })
      .then(function(response) { return response.json(); })
      .then(function(result) {
        if (request === propertiesRequest) {
          properties.show(result);
        }
      })
      .catch(function(error) {
        if (request === propertiesRequest) {
          properties.show({ error: error.message });
        }
      });
  }

  function setPropertiesOpen(isOpen) {
    propertiesEl.classList.toggle('is-collapsed', !isOpen);
    propertiesToggleEl.textContent = isOpen ? 'Hide' : 'Show';
    propertiesToggleEl.setAttribute('aria-expanded', String(isOpen));

    try {
      localStorage.setItem('cmmn-lens-properties', isOpen ? 'open' : 'closed');
    } catch {
      // storage blocked: the choice lasts for this page only
    }

    var canvas = service('canvas');

    if (canvas) {
      canvas.resized();
    }
  }

  /** Tells the server what is selected, once the selection has settled. */
  function postSelection() {
    clearTimeout(postTimer);
    postTimer = setTimeout(function() {
      fetch(config.selectionUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: selectedIds })
      }).catch(function(error) {
        console.warn('cmmn-lens: posting the selection failed', error);
      });
    }, 100);
  }

  function onSelectionChanged(event) {
    // an import clears the selection; that is not the user's doing
    if (isImporting) {
      return;
    }

    // diagram-js sends the selected elements; the form editor the one selected field
    var ids = idsOf(event.newSelection || (event.selection ? [event.selection] : []));

    if (!sameIds(ids, selectedIds)) {
      selectedIds = ids;
      postSelection();
      refreshProperties();
      markSimple(false);
    }
  }

  /**
   * In a decision table (dmn-js), a click selects the rule of the row, or the
   * input or output of the column head; in a literal expression, the decision.
   * In the form viewer, a click selects the field (`data-id`); the form editor
   * reports its own selection.
   */
  function onTableClick(event) {
    var id;

    if (config.format === 'json') {
      if (instanceKind !== 'view') {
        return;
      }

      var field = event.target.closest && event.target.closest('[data-id]');

      id = field ? field.getAttribute('data-id') : null;
    } else {
      if (!openDecisionId() || service('canvas')) {
        return;
      }

      var cell = event.target.closest && event.target.closest('[data-row-id], [data-col-id], [data-element-id]');

      id = cell ? cell.getAttribute('data-row-id') || cell.getAttribute('data-col-id') || cell.getAttribute('data-element-id') : openDecisionId();
    }

    var ids = id ? [id] : [];

    if (!sameIds(ids, selectedIds)) {
      selectedIds = ids;
      markTableSelection();
      postSelection();
      refreshProperties();
    }
  }

  /**
   * Nodes that show an element where there is no canvas: a rule's row, an
   * input's or output's column in a decision table; a form field.
   */
  function tableNodes(id) {
    var escaped = window.CSS && CSS.escape ? CSS.escape(id) : id;

    if (config.format === 'json') {
      return Array.prototype.slice.call(canvasEl.querySelectorAll('[data-id="' + escaped + '"]')).slice(0, 1);
    }

    return Array.prototype.slice.call(canvasEl.querySelectorAll(
      '[data-row-id="' + escaped + '"], [data-col-id="' + escaped + '"], [data-element-id="' + escaped + '"]'
    ));
  }

  function markTableSelection() {
    Array.prototype.forEach.call(canvasEl.querySelectorAll('.' + TABLE_SELECTED), function(node) {
      node.classList.remove(TABLE_SELECTED);
    });

    selectedIds.forEach(function(id) {
      tableNodes(id).forEach(function(node) { node.classList.add(TABLE_SELECTED); });
    });
  }

  /** Selects again, after an import, the elements that are still there. */
  function restoreSelection() {
    var registry = service('elementRegistry');
    var selection = service('selection');

    if (!registry || !selection) {
      // a decision table: mark the rows and columns, keep the ids
      markTableSelection();

      return;
    }

    var elements = registry.filter(function(element) {
      return !element.labelTarget && element.businessObject && selectedIds.indexOf(element.businessObject.id) >= 0;
    });

    selection.select(elements);

    var ids = idsOf(elements);

    if (!sameIds(ids, selectedIds)) {
      selectedIds = ids;
      postSelection();
    }
  }

  /**
   * Reads XML into the diagram. cmmn-js takes a callback; bpmn-js and dmn-js
   * return a promise (config.callbacks says which).
   */
  function importXML(xml) {
    isImporting = true;

    var imported = config.format === 'json' ? importSchema(xml) : config.callbacks ? new Promise(function(resolve) {
      viewer.importXML(xml, function(error, warnings) {
        resolve({ error: error, warnings: warnings || [] });
      });
    }) : viewer.importXML(xml).then(function(result) {
      return { error: null, warnings: (result && result.warnings) || [] };
    }, function(error) {
      return { error: error, warnings: error.warnings || [] };
    });

    return imported.then(function(result) {
      if (!result.error) {
        restoreSelection();
      }

      isImporting = false;

      return result;
    });
  }

  /**
   * Reads a form-js schema (the file's JSON) into the form viewer or editor.
   * A file that isn't JSON is an import error, like XML that doesn't parse.
   */
  function importSchema(text) {
    var schema;

    try {
      schema = JSON.parse(text);
    } catch (error) {
      return Promise.resolve({ error: error, warnings: [] });
    }

    return Promise.resolve().then(function() {
      return viewer.importSchema(schema);
    }).then(function(result) {
      return { error: null, warnings: (result && result.warnings) || [] };
    }, function(error) {
      return { error: error, warnings: error.warnings || [] };
    });
  }

  /** The diagram as XML, by callback or promise as importXML; a form as its JSON schema. */
  function exportXML() {
    if (config.format === 'json') {
      return Promise.resolve().then(function() {
        return JSON.stringify(viewer.saveSchema(), null, 2) + '\n';
      });
    }

    if (config.callbacks) {
      return new Promise(function(resolve, reject) {
        viewer.saveXML({ format: true }, function(error, xml) {
          return error ? reject(error) : resolve(xml);
        });
      });
    }

    return viewer.saveXML({ format: true }).then(function(result) {
      return result.xml;
    });
  }

  /**
   * Shows a new version of the file. The first version is fitted to the
   * canvas; later ones keep the zoom and scroll position. A version that
   * fails to open leaves the last one that opened on the canvas.
   */
  function show(xml, version) {
    var box = currentViewbox();
    var isFirst = !lastGood;

    return importXML(xml).then(function(result) {
      // the import replaced the elements, and the marks with them
      shownHighlight = null;
      shownVersion = version;
      showProblems(result.error, result.warnings);
      // the Simple view reads the file on its own: it shows this version even
      // when the diagram can't, or says why it can't either
      setSimpleXml(xml);

      if (!result.error) {
        lastGood = xml;
        restoreViewbox(box);
        syncHighlight();
        refreshProperties();
        updateButtons();

        var count = result.warnings.length;
        var opened = isFirst ? 'Opened' : 'Updated ' + time();

        setStatus(count ? opened + ' with ' + plural(count, 'warning') : opened, count ? 'warning' : 'ok');

        return;
      }

      // the error's details are in the problems list
      setStatus(
        isFirst ? 'Couldn\'t open the diagram.' : 'Couldn\'t open the new version. Showing the last version that opened.',
        'error'
      );

      if (!isFirst) {
        // an import error after parsing clears the canvas: draw the last good version again
        return importXML(lastGood).then(function() {
          restoreViewbox(box);
        });
      }
    });
  }

  function elementsOf(ids) {
    var registry = service('elementRegistry');

    if (!registry || !service('canvas')) {
      return [];
    }

    return ids.map(function(id) { return registry.get(id); }).filter(Boolean);
  }

  function boundsOf(elements) {
    var box = null;

    elements.forEach(function(element) {
      var points = element.waypoints || [
        { x: element.x, y: element.y },
        { x: element.x + element.width, y: element.y + element.height }
      ];

      points.forEach(function(point) {
        if (!box) {
          box = { minX: point.x, minY: point.y, maxX: point.x, maxY: point.y };
        } else {
          box.minX = Math.min(box.minX, point.x);
          box.minY = Math.min(box.minY, point.y);
          box.maxX = Math.max(box.maxX, point.x);
          box.maxY = Math.max(box.maxY, point.y);
        }
      });
    });

    return box;
  }

  /**
   * Brings elements into view: nothing when they are visible, centered at the
   * same zoom when they fit, zoomed out to fit otherwise.
   */
  function scrollTo(elements) {
    var box = boundsOf(elements);

    if (!box || !hasSize()) {
      return;
    }

    var canvas = service('canvas');

    if (!canvas) {
      return;
    }

    var view = canvas.viewbox();
    var padding = 40 / view.scale;
    var isVisible = box.minX >= view.x && box.minY >= view.y &&
      box.maxX <= view.x + view.width && box.maxY <= view.y + view.height;

    if (isVisible) {
      return;
    }

    var width = box.maxX - box.minX + 2 * padding;
    var height = box.maxY - box.minY + 2 * padding;

    if (width <= view.width && height <= view.height) {
      var centerX = (box.minX + box.maxX) / 2;
      var centerY = (box.minY + box.maxY) / 2;

      canvas.viewbox({ x: centerX - view.width / 2, y: centerY - view.height / 2, width: view.width, height: view.height });
    } else {
      canvas.viewbox({ x: box.minX - padding, y: box.minY - padding, width: width, height: height });
    }
  }

  function clearHighlight() {
    if (shownHighlight) {
      var canvas = service('canvas');

      elementsOf(shownHighlight.ids).forEach(function(element) {
        canvas.removeMarker(element, HIGHLIGHT_MARKER);
      });
    }

    Array.prototype.forEach.call(canvasEl.querySelectorAll('.' + HIGHLIGHT_MARKER), function(node) {
      node.classList.remove(HIGHLIGHT_MARKER);
    });

    shownHighlight = null;
    markSimple(false);
  }

  /**
   * Marks the pending highlight once its version of the file is on the
   * canvas, and drops a marked one when another version has replaced it.
   */
  function syncHighlight() {
    if (shownHighlight && shownHighlight.version !== shownVersion) {
      clearHighlight();
    }

    if (!pendingHighlight || pendingHighlight.version !== shownVersion) {
      return;
    }

    clearHighlight();

    var highlight = pendingHighlight;
    var elements = elementsOf(highlight.ids);
    var canvas = service('canvas');

    pendingHighlight = null;
    shownHighlight = highlight;

    elements.forEach(function(element) {
      canvas.addMarker(element, HIGHLIGHT_MARKER);
    });

    scrollTo(elements);
    markSimple(true);

    if (!canvas) {
      // a decision table: mark the rows and columns, and bring the first into view
      var nodes = [];

      highlight.ids.forEach(function(id) {
        nodes = nodes.concat(tableNodes(id));
      });

      nodes.forEach(function(node) { node.classList.add(HIGHLIGHT_MARKER); });

      if (nodes[0] && nodes[0].scrollIntoView) {
        nodes[0].scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
  }

  function isSimple() {
    return pageView === 'simple';
  }

  /** Gives the Simple view the newest XML of the file; it draws it while it is shown. */
  function setSimpleXml(xml) {
    if (!config.simpleView) {
      return;
    }

    simpleXml = xml;
    drawSimple();
  }

  function drawSimple() {
    var render = window.CmmnLensSimpleView && window.CmmnLensSimpleView[config.simpleView];

    if (!isSimple() || !simpleXml || !render) {
      return;
    }

    if (simpleXml !== simpleShownXml) {
      if (simpleView) {
        simpleView.update(simpleXml);
      } else {
        simpleView = render(simpleEl, simpleXml);
      }

      simpleShownXml = simpleXml;
    }

    markSimple(false);
  }

  /**
   * Marks the Simple view's boxes of the selected elements and of the ones
   * the agent points at (by their own ids, and by the ids of the diagram
   * elements they were drawn as), and brings the first pointed-at box into
   * view when asked to.
   */
  function markSimple(scroll) {
    if (!simpleView || !isSimple()) {
      return;
    }

    var pointed = shownHighlight ? shownHighlight.ids.concat(idsOf(elementsOf(shownHighlight.ids))) : [];
    var first = null;

    Array.prototype.forEach.call(simpleEl.querySelectorAll('[data-id]'), function(node) {
      var id = node.getAttribute('data-id');
      var isPointed = pointed.indexOf(id) >= 0;

      node.classList.toggle(SELECTED, selectedIds.indexOf(id) >= 0);
      node.classList.toggle(HIGHLIGHT_MARKER, isPointed);
      first = first || (isPointed ? node : null);
    });

    if (scroll && first && first.scrollIntoView) {
      first.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  /** Shows the diagram or the Simple view ('diagram' or 'simple'). */
  function setPageView(view) {
    pageView = view === 'simple' && config.simpleView ? 'simple' : 'diagram';

    var simple = isSimple();

    canvasEl.hidden = simple;
    document.body.classList.toggle('is-simple', simple);

    if (simpleEl) {
      simpleEl.hidden = !simple;
      diagramTabEl.setAttribute('aria-pressed', String(!simple));
      simpleTabEl.setAttribute('aria-pressed', String(simple));
    }

    if (simple) {
      drawSimple();

      return;
    }

    var canvas = service('canvas');

    if (canvas && hasSize()) {
      canvas.resized();
    }
  }

  /** A click on a box of the Simple view selects its element, as a click in the diagram does. */
  function onSimpleClick(event) {
    var node = event.target.closest ? event.target.closest('[data-id]') : null;
    var ids = node ? [node.getAttribute('data-id')] : [];

    if (sameIds(ids, selectedIds)) {
      return;
    }

    selectedIds = ids;
    // selects the elements in the diagram too; one the diagram doesn't draw drops out
    restoreSelection();
    postSelection();
    refreshProperties();
    markSimple(false);
  }

  function fetchDiagram() {
    return fetch(config.diagramUrl, { cache: 'no-store' }).then(function(response) {
      if (!response.ok) {
        return response.text().then(function(text) {
          throw new Error(text || response.statusText);
        });
      }

      return response.text().then(function(xml) {
        return { xml: xml, version: response.headers.get('X-Diagram-Version') };
      });
    });
  }

  /** Brings the page up to the newest state the event stream reported. */
  function sync() {
    if (isLoading || !fileState) {
      return;
    }

    if (!fileState.exists) {
      setStatus(config.name + ' was deleted or moved' + (lastGood ? '. Showing the last version.' : '.'), 'error');

      return;
    }

    if (fileState.version === shownVersion || isSaving) {
      return;
    }

    if (mode === 'edit' && isDirty) {
      // the unsaved edits stay until the user chooses
      if (fileState.version !== overwriteVersion && fileState.version !== conflictVersion) {
        showConflict(fileState.version);
      }

      return;
    }

    isLoading = true;

    fetchDiagram().then(function(diagram) {
      return diagram.version === shownVersion ? null : show(diagram.xml, diagram.version);
    }).catch(function(error) {
      setStatus('Couldn\'t load the diagram: ' + error.message, 'error');
    }).then(function() {
      isLoading = false;

      // the file may have changed again while this version loaded
      if (fileState.exists && fileState.version !== shownVersion) {
        sync();
      }
    });
  }

  /**
   * Follows the file through the server's event stream. The browser retries a
   * dropped stream; a server that stopped doesn't come back on the same port
   * and token, so the page gives up after a few failed retries.
   */
  function follow() {
    var events = new EventSource(config.eventsUrl);
    var failedRetries = 0;

    // the selection the server holds, sent on connect: a page that loads
    // again shows it, rather than leaving the server with a selection the
    // user can't see
    var hasSelectionFromServer = false;

    events.addEventListener('selection', function(event) {
      if (hasSelectionFromServer) {
        return;
      }

      hasSelectionFromServer = true;
      selectedIds = JSON.parse(event.data).ids || [];

      if (lastGood) {
        restoreSelection();
        refreshProperties();
      }
    });

    events.addEventListener('highlight', function(event) {
      pendingHighlight = JSON.parse(event.data);
      syncHighlight();
    });

    events.addEventListener('state', function(event) {
      fileState = JSON.parse(event.data);
      sync();
    });

    events.addEventListener('error', function() {
      failedRetries++;

      if (events.readyState === EventSource.CLOSED || failedRetries > 3) {
        events.close();
        setStatus('The viewer stopped. Changes to the file aren\'t shown; open the file again for a new view.', 'error');
      } else {
        setStatus('Reconnecting to the viewer…', 'warning');
      }
    });

    events.addEventListener('open', function() {
      var wasRetrying = failedRetries > 0;

      failedRetries = 0;

      if (wasRetrying && lastGood) {
        setStatus('Reconnected', 'ok');
      }
    });
  }

  function updateButtons() {
    editButton.hidden = mode !== 'view' || !lastGood || !config.editor;
    saveButton.hidden = mode !== 'edit';
    doneButton.hidden = mode !== 'edit';
    saveButton.disabled = !isDirty || isSaving;
    document.body.classList.toggle('is-editing', mode === 'edit');

    if (viewsEl) {
      // edit mode edits the diagram: the Simple view waits for the saved file
      viewsEl.hidden = mode === 'edit';
    }
    propertiesBodyEl.hidden = mode === 'edit';
    propertiesEditorEl.hidden = mode !== 'edit';
  }

  /** Asks the user what to do about a change to the file under unsaved edits. */
  function showConflict(version) {
    conflictVersion = version;
    conflictEl.hidden = false;
    setStatus('Unsaved changes. The file changed on disk.', 'warning');
  }

  function hideConflict() {
    conflictEl.hidden = true;
    conflictVersion = null;
  }

  /** Drops the unsaved edits and shows what the file holds. */
  function loadFileVersion() {
    hideConflict();
    overwriteVersion = null;
    isDirty = false;
    updateButtons();

    // force a reload even if the page thinks it shows that version
    shownVersion = null;
    sync();
  }

  /** Keeps the unsaved edits; the next save replaces the file's version. */
  function keepEdits() {
    overwriteVersion = conflictVersion;
    hideConflict();
    setStatus('Unsaved changes. Saving replaces the change on disk.', 'warning');
  }

  function markDirty() {
    if (isImporting) {
      return;
    }

    isDirty = true;
    setStatus('Unsaved changes', 'warning');
    updateButtons();
  }

  /** Replaces the diagram instance with a viewer or a modeler. */
  function createInstance(kind) {
    instanceKind = kind;

    if (viewer) {
      viewer.destroy();
    }

    canvasEl.textContent = '';
    propertiesEditorEl.textContent = '';

    var options = {
      container: canvasEl,
      moddleExtensions: moddleExtensions
    };

    if (kind === 'edit') {
      var editor = window[config.editor.global];

      options.keyboard = { bind: true };
      options.additionalModules = editor.modules;

      if (editor.options) {
        Object.assign(options, editor.options({ canvas: canvasEl, properties: propertiesEditorEl }));
      }

      viewer = new editor.Modeler(options);
    } else {
      viewer = new window[config.viewer](Object.assign(options, config.viewerOptions));
    }

    attachedViewers = [];

    if (viewer.getActiveViewer) {
      // dmn-js: each view has its own viewer, made when it first opens
      viewer.on('views.changed', onViewsChanged);
    } else {
      attachViewer(viewer);
    }
  }

  /** Listens to a viewer's selection, and in edit mode to its changes. */
  function attachViewer(target) {
    if (!target || attachedViewers.indexOf(target) >= 0) {
      return;
    }

    attachedViewers.push(target);
    target.on('selection.changed', onSelectionChanged);

    if (instanceKind === 'edit') {
      target.on('commandStack.changed', markDirty);
    }
  }

  /**
   * dmn-js opened another view (the user went into a decision's table, or
   * back to the diagram): listen to its viewer, and mark the selection and the
   * highlight in it.
   */
  function onViewsChanged() {
    attachViewer(activeViewer());

    if (isImporting) {
      return;
    }

    if (shownHighlight) {
      pendingHighlight = shownHighlight;
      shownHighlight = null;
    }

    // the view renders after this event
    requestAnimationFrame(function() {
      restoreSelection();
      syncHighlight();
    });
  }

  /** Loads the editor bundle and its styles, once. */
  function loadEditor() {
    if (!editorLoading) {
      editorLoading = new Promise(function(resolve, reject) {
        // after the viewer's styles: the panel's, then the context pad tools'
        config.editor.styles.forEach(function(href) {
          var style = document.createElement('link');

          style.rel = 'stylesheet';
          style.href = href;
          document.head.appendChild(style);
        });

        var script = document.createElement('script');

        script.src = config.editor.script;
        script.onload = function() { resolve(); };
        script.onerror = function() {
          editorLoading = null;
          reject(new Error('the editor isn\'t built (npm run build)'));
        };
        document.head.appendChild(script);
      });
    }

    return editorLoading;
  }

  /** Switches to a viewer or a modeler showing the last version that opened. */
  function switchTo(kind) {
    var box = currentViewbox();

    createInstance(kind);
    mode = kind;
    isDirty = false;
    updateButtons();

    return importXML(lastGood).then(function() {
      restoreViewbox(box);
      syncHighlight();
      refreshProperties();
    });
  }

  function enterEdit() {
    if (!lastGood) {
      return;
    }

    setPageView('diagram');
    setStatus('Opening the editor…');

    loadEditor().then(function() {
      return switchTo('edit');
    }).then(function() {
      setStatus('Editing. Save writes the file.');
    }).catch(function(error) {
      setStatus('Couldn\'t open the editor: ' + error.message, 'error');
    });
  }

  function leaveEdit() {
    if (isDirty && !window.confirm('Discard the unsaved changes?')) {
      return;
    }

    hideConflict();
    overwriteVersion = null;

    switchTo('view').then(function() {
      setStatus('Opened');

      // the file may have changed while the editor was open
      sync();
    });
  }

  function save() {
    if (!isDirty || isSaving) {
      return;
    }

    isSaving = true;
    updateButtons();
    setStatus('Saving…');

    exportXML().then(function(xml) {
      return xml;
    }, function(error) {
      isSaving = false;
      updateButtons();
      setStatus('Couldn\'t export the model: ' + error.message, 'error');

      return null;
    }).then(function(xml) {
      if (xml === null) {
        return;
      }

      return fetch(config.saveUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ xml: xml, baseVersion: overwriteVersion || shownVersion })
      }).then(function(response) {
        if (response.status === 409) {
          // the file changed since the edits began: nothing was written
          return response.json().then(function(result) {
            showConflict(result.version);
            setStatus('Not saved: the file changed on disk. Choose which version to keep.', 'error');

            return null;
          });
        }

        return response.ok ? response.json() : response.text().then(function(text) { throw new Error(text); });
      }).then(function(result) {
        if (!result) {
          return;
        }

        lastGood = xml;
        shownVersion = result.version;
        overwriteVersion = null;
        isDirty = false;
        hideConflict();
        setStatus('Saved ' + time());
      }).catch(function(saveError) {
        setStatus('Couldn\'t save: ' + saveError.message, 'error');
      }).then(function() {
        isSaving = false;
        updateButtons();
        sync();
      });
    });
  }

  /** Fetches the model type's moddle extensions, by name. */
  function loadModdleExtensions() {
    var names = Object.keys(config.moddleExtensions || {});

    return Promise.all(names.map(function(name) {
      return fetch(config.moddleExtensions[name]).then(function(response) {
        if (!response.ok) {
          throw new Error(response.statusText);
        }

        return response.json();
      });
    })).then(function(descriptors) {
      var extensions = {};

      names.forEach(function(name, index) {
        extensions[name] = descriptors[index];
      });

      return extensions;
    });
  }

  loadModdleExtensions().then(function(extensions) {
    moddleExtensions = extensions;
    createInstance('view');

    window.addEventListener('resize', function() {
      var canvas = service('canvas');

      if (canvas) {
        canvas.resized();
      }
    });

    canvasEl.addEventListener('click', onTableClick);

    window.addEventListener('beforeunload', function(event) {
      if (isDirty) {
        event.preventDefault();
      }
    });

    editButton.addEventListener('click', enterEdit);
    saveButton.addEventListener('click', save);
    doneButton.addEventListener('click', leaveEdit);
    document.getElementById('conflict-reload').addEventListener('click', loadFileVersion);
    document.getElementById('conflict-keep').addEventListener('click', keepEdits);

    document.addEventListener('keydown', function(event) {
      if ((event.metaKey || event.ctrlKey) && event.key === 's' && mode === 'edit') {
        event.preventDefault();
        save();
      }
    });

    if (simpleEl) {
      diagramTabEl.addEventListener('click', function() { setPageView('diagram'); });
      simpleTabEl.addEventListener('click', function() { setPageView('simple'); });
      simpleEl.addEventListener('click', onSimpleClick);
    }

    // open_view can ask for the Simple view first (?view=simple)
    setPageView(new URLSearchParams(window.location.search).get('view'));

    propertiesToggleEl.addEventListener('click', function() {
      setPropertiesOpen(propertiesEl.classList.contains('is-collapsed'));
    });

    try {
      if (localStorage.getItem('cmmn-lens-properties') === 'closed') {
        setPropertiesOpen(false);
      }
    } catch {
      // storage blocked: the panel starts open
    }

    follow();
  }).catch(function(error) {
    setStatus('Couldn\'t start the viewer: ' + error.message, 'error');
  });
})();
