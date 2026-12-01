import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const SERVER = join(import.meta.dirname, '..', 'src', 'index.js');
const FIXTURES = join(import.meta.dirname, 'fixtures');

async function connect(cwd = FIXTURES) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    cwd,
    stderr: 'inherit'
  });
  const client = new Client({ name: 'cmmn-lens-test', version: '0.0.0' });

  await client.connect(transport);

  return client;
}

test('open_view returns a working URL, and the web server stops with the MCP server', async () => {
  const client = await connect();
  let url;

  try {
    const { tools } = await client.listTools();
    const openView = tools.find(tool => tool.name === 'open_view');

    assert.ok(openView, 'open_view is listed');
    assert.equal(openView.annotations.readOnlyHint, true);

    const result = await client.callTool({ name: 'open_view', arguments: { path: 'claim.cmmn' } });

    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /^CMMN viewer for claim\.cmmn: http:\/\/127\.0\.0\.1:/);
    assert.equal(result.structuredContent.type, 'cmmn');

    url = result.structuredContent.url;

    const response = await fetch(url);

    assert.equal(response.status, 200);
    assert.match(await response.text(), /claim\.cmmn/);
  } finally {
    await client.close();
  }

  // the child exits after the client closes stdin; give it a moment
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      await fetch(url);
    } catch {
      return;
    }

    await new Promise(resolve => setTimeout(resolve, 100));
  }

  assert.fail('the web server is still answering after the MCP server closed');
});

test('open_view opens the Simple view first for a BPMN process or a CMMN case plan when asked', async () => {
  const client = await connect();

  try {
    const cmmn = await client.callTool({ name: 'open_view', arguments: { path: 'claim.cmmn', view: 'simple' } });

    assert.match(cmmn.structuredContent.url, /\?t=[0-9a-f]+&view=simple$/);
    assert.match(cmmn.content[0].text, /^CMMN viewer for claim\.cmmn, opening on the Simple view: http:\/\/127\.0\.0\.1:\d+\/view\/[0-9a-f]+\?t=[0-9a-f]+&view=simple$/);

    const bpmn = await client.callTool({ name: 'open_view', arguments: { path: 'holiday.bpmn20.xml', view: 'simple' } });

    assert.match(bpmn.structuredContent.url, /&view=simple$/);

    // the same view, and the same page without the parameter
    const diagram = await client.callTool({ name: 'open_view', arguments: { path: 'claim.cmmn', view: 'diagram' } });
    const plain = await client.callTool({ name: 'open_view', arguments: { path: 'claim.cmmn' } });

    assert.equal(diagram.structuredContent.url, cmmn.structuredContent.url.replace('&view=simple', ''));
    assert.equal(plain.structuredContent.url, diagram.structuredContent.url);
    assert.equal(plain.structuredContent.isReused, true);

    const dmn = await client.callTool({ name: 'open_view', arguments: { path: 'discount.dmn', view: 'simple' } });

    assert.equal(dmn.isError, undefined);
    assert.doesNotMatch(dmn.structuredContent.url, /view=/);
    assert.match(dmn.content[0].text, /\(DMN files have no Simple view; the page shows the diagram\)$/);
  } finally {
    await client.close();
  }
});

test('open_view reports a missing file as a tool error', async () => {
  const client = await connect();

  try {
    const result = await client.callTool({ name: 'open_view', arguments: { path: 'missing.cmmn' } });

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /missing\.cmmn doesn't exist/);
  } finally {
    await client.close();
  }
});

test('validate lists the problems of a file with their element ids', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'cmmn-lens-'));
  const client = await connect(folder);

  try {
    await copyFile(join(FIXTURES, 'claim.cmmn'), join(folder, 'claim.cmmn'));

    const clean = await client.callTool({ name: 'validate', arguments: { path: 'claim.cmmn' } });

    assert.equal(clean.content[0].text, 'claim.cmmn: no problems found.');
    assert.equal(clean.structuredContent.isValid, true);

    const xml = (await readFile(join(folder, 'claim.cmmn'), 'utf8')).replace('definitionRef="Task_approve"', 'definitionRef="Task_gone"');
    await writeFile(join(folder, 'claim.cmmn'), xml);

    const broken = await client.callTool({ name: 'validate', arguments: { path: 'claim.cmmn' } });

    assert.equal(broken.isError, undefined, 'problems in the file are a result, not a tool error');
    assert.match(broken.content[0].text, /^claim\.cmmn: 1 error\n- error \(PI_approve, line \d+\): unresolved reference <Task_gone>$/);
    assert.equal(broken.structuredContent.isValid, false);
    assert.equal(broken.structuredContent.problems[0].elementId, 'PI_approve');
  } finally {
    await client.close();
    await rm(folder, { recursive: true });
  }
});

test('validate reports a path it cannot check as a tool error', async () => {
  const client = await connect();

  try {
    const result = await client.callTool({ name: 'validate', arguments: { path: 'notes.txt' } });

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /is not a CMMN, BPMN, DMN or form file/);
  } finally {
    await client.close();
  }
});

test('get_selection describes what the page posted', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'cmmn-lens-'));
  const client = await connect(folder);

  try {
    await copyFile(join(FIXTURES, 'claim.cmmn'), join(folder, 'claim.cmmn'));

    const none = await client.callTool({ name: 'get_selection', arguments: {} });

    assert.equal(none.content[0].text, 'No viewer is open. Open one with open_view.');

    const { structuredContent: view } = await client.callTool({ name: 'open_view', arguments: { path: 'claim.cmmn' } });
    const empty = await client.callTool({ name: 'get_selection', arguments: {} });

    assert.equal(empty.content[0].text, 'Nothing is selected in the viewer of claim.cmmn.');

    const url = new URL(view.url);
    url.pathname += '/selection';

    const posted = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: ['PI_approve'] })
    });

    assert.equal(posted.status, 204);

    const selected = await client.callTool({ name: 'get_selection', arguments: { path: 'claim.cmmn' } });
    const [summary, ...json] = selected.content[0].text.split('\n');

    assert.equal(summary, 'Selected in claim.cmmn: PI_approve ("Approve the claim")');
    assert.equal(JSON.parse(json.join('\n'))[0].definition.attributes['flowable:candidateGroups'], 'managers');
  } finally {
    await client.close();
    await rm(folder, { recursive: true });
  }
});
