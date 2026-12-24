'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const { after, before, describe, test } = require('node:test');

const app = require('../app');

let appServer;

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function close(server) {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(resolve));
}

function postPullRequest(fields) {
  const body = new URLSearchParams(fields).toString();
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port: appServer.address().port,
      path: '/github/pr',
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body)
      }
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.setTimeout(2000, () => req.destroy(new Error('no response from /github/pr')));
    req.on('error', reject);
    req.end(body);
  });
}

function mergedRelease() {
  return JSON.stringify({
    action: 'closed',
    number: 42,
    pull_request: {
      merged: true,
      merged_by: { login: 'reviewer' },
      base: { ref: 'main' },
      head: { ref: 'develop' },
      commits: 2,
      additions: 4,
      deletions: 1,
      changed_files: 1,
      html_url: 'https://example.invalid/pr/42'
    },
    repository: { full_name: 'org/repo' }
  });
}

async function withSlack(statusCode, fn) {
  const slack = await listen(http.createServer((req, res) => {
    req.resume();
    res.writeHead(statusCode).end('slack');
  }));
  process.env.RELEASE_WEBHOOK = `http://127.0.0.1:${slack.address().port}/webhook`;
  try {
    await fn();
  } finally {
    await close(slack);
  }
}

describe('POST /github/pr', () => {
  before(async () => {
    appServer = await listen(http.createServer(app));
  });

  after(() => close(appServer));

  test('ignores pull requests that were not merged', async () => {
    const payload = JSON.stringify({ action: 'opened', pull_request: {} });
    assert.equal(await postPullRequest({ payload }), 200);
  });

  test('rejects a request without a payload', async () => {
    assert.equal(await postPullRequest({ other: '1' }), 400);
  });

  test('rejects a payload that is not JSON', async () => {
    assert.equal(await postPullRequest({ payload: 'not-json' }), 400);
  });

  test('rejects a payload that is not a JSON object', async () => {
    assert.equal(await postPullRequest({ payload: 'null' }), 400);
  });

  test('posts the release alert to Slack', async () => {
    await withSlack(200, async () => {
      assert.equal(await postPullRequest({ payload: mergedRelease() }), 200);
    });
  });

  test('reports a Slack error status', async () => {
    await withSlack(500, async () => {
      assert.equal(await postPullRequest({ payload: mergedRelease() }), 502);
    });
  });

  test('reports a Slack success status other than 200', async () => {
    await withSlack(201, async () => {
      assert.equal(await postPullRequest({ payload: mergedRelease() }), 502);
    });
  });

  test('reports an unreachable Slack webhook', async () => {
    process.env.RELEASE_WEBHOOK = 'http://127.0.0.1:1/webhook';
    assert.equal(await postPullRequest({ payload: mergedRelease() }), 502);
  });
});
