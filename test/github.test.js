const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');

const SECRET = 'test-webhook-secret';

const startSlack = function() {
  const posts = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      posts.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      res.end('ok');
    });
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, posts, url: `http://127.0.0.1:${server.address().port}/` });
    });
  });
};

const sign = function(body, secret = SECRET) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
};

const formBody = payload => 'payload=' + encodeURIComponent(JSON.stringify(payload));
const jsonBody = payload => JSON.stringify({ payload: JSON.stringify(payload) });

const pushEvent = function(overrides = {}) {
  return {
    ref: 'refs/heads/master',
    after: '0123456789abcdef0123456789abcdef01234567',
    repository: { full_name: 'caremerge/tayo' },
    pusher: { name: 'octocat' },
    head_commit: {
      message: 'hotfix: fix login redirect',
      url: 'https://github.com/caremerge/tayo/commit/0123456789abcdef0123456789abcdef01234567',
    },
    ...overrides,
  };
};

const pullRequestEvent = function(pullRequest = {}) {
  return {
    action: 'closed',
    number: 42,
    repository: { full_name: 'caremerge/tayo' },
    pull_request: {
      merged: true,
      html_url: 'https://github.com/caremerge/tayo/pull/42',
      commits: 2,
      additions: 10,
      deletions: 1,
      changed_files: 3,
      base: { ref: 'main' },
      head: { ref: 'staging' },
      merged_by: { login: 'octocat' },
      ...pullRequest,
    },
  };
};

describe('github webhooks', () => {
  let app;
  let server;
  let baseUrl;
  let hotfix;
  let release;
  let backmerge;

  before(async () => {
    hotfix = await startSlack();
    release = await startSlack();
    backmerge = await startSlack();
    process.env.HOTFIX_WEBHOOK = hotfix.url;
    process.env.RELEASE_WEBHOOK = release.url;
    process.env.BACKMERGE_WEBHOOK = backmerge.url;
    delete process.env.GH_BRANCH_NAME;
    delete process.env.NO_NOTIFICATION_PUSHER;
    app = require('../app');
    await new Promise(resolve => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    const servers = [server, hotfix.server, release.server, backmerge.server];
    await Promise.all(servers.map(s => new Promise(resolve => s.close(resolve))));
  });

  beforeEach(() => {
    process.env.GH_WEBHOOK_SECRET = SECRET;
    hotfix.posts.length = 0;
    release.posts.length = 0;
    backmerge.posts.length = 0;
  });

  const post = async function(path, contentType, body, headers = {}) {
    const res = await fetch(baseUrl + path, {
      method: 'POST',
      headers: { 'Content-Type': contentType, ...headers },
      body,
    });
    return res.status;
  };

  const assertNothingPosted = function() {
    assert.deepEqual([...hotfix.posts, ...release.posts, ...backmerge.posts], []);
  };

  describe('rejected requests', () => {
    test('push without a signature', async () => {
      const status = await post('/github/push', 'application/x-www-form-urlencoded', formBody(pushEvent()));
      assert.equal(status, 401);
      assertNothingPosted();
    });

    test('push signed with a different secret', async () => {
      const body = formBody(pushEvent());
      const status = await post('/github/push', 'application/x-www-form-urlencoded', body, {
        'X-Hub-Signature-256': sign(body, 'other-secret'),
      });
      assert.equal(status, 401);
      assertNothingPosted();
    });

    test('push whose body changed after signing', async () => {
      const signature = sign(formBody(pushEvent()));
      const body = formBody(pushEvent({ ref: 'refs/heads/production' }));
      const status = await post('/github/push', 'application/x-www-form-urlencoded', body, {
        'X-Hub-Signature-256': signature,
      });
      assert.equal(status, 401);
      assertNothingPosted();
    });

    test('push with only a legacy sha1 signature', async () => {
      const body = formBody(pushEvent());
      const status = await post('/github/push', 'application/x-www-form-urlencoded', body, {
        'X-Hub-Signature': 'sha1=' + crypto.createHmac('sha1', SECRET).update(body).digest('hex'),
      });
      assert.equal(status, 401);
      assertNothingPosted();
    });

    test('push when no webhook secret is configured', async () => {
      delete process.env.GH_WEBHOOK_SECRET;
      const body = formBody(pushEvent());
      const status = await post('/github/push', 'application/x-www-form-urlencoded', body, {
        'X-Hub-Signature-256': sign(body),
      });
      assert.equal(status, 401);
      assertNothingPosted();
    });

    test('merged pull request without a signature', async () => {
      const status = await post('/github/pr', 'application/json', jsonBody(pullRequestEvent()));
      assert.equal(status, 401);
      assertNothingPosted();
    });

    test('merged pull request with an invalid signature', async () => {
      const body = jsonBody(pullRequestEvent({ base: { ref: 'development' }, head: { ref: 'master' } }));
      const status = await post('/github/pr', 'application/json', body, {
        'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64),
      });
      assert.equal(status, 401);
      assertNothingPosted();
    });
  });

  describe('signed requests', () => {
    test('push to master posts a hotfix alert', async () => {
      const body = formBody(pushEvent());
      const status = await post('/github/push', 'application/x-www-form-urlencoded', body, {
        'X-Hub-Signature-256': sign(body),
      });
      assert.equal(status, 200);
      assert.equal(hotfix.posts.length, 2);
      assert.equal(hotfix.posts[0].text, 'Repo: caremerge/tayo <!channel>');
      const [attachment] = hotfix.posts[1].attachments;
      assert.equal(attachment.title, 'HotFix Merge Alert');
      assert.equal(attachment.text, 'hotfix: fix login redirect');
      assert.equal(attachment.fields[3].value, pushEvent().head_commit.url);
    });

    test('push escapes Slack markup and drops non-GitHub links', async () => {
      const body = formBody(pushEvent({
        repository: { full_name: 'caremerge/<!here>' },
        pusher: { name: '<@U123>' },
        head_commit: { message: 'deploy <!here> & <https://example.com|docs>', url: 'https://example.com/commit' },
      }));
      const status = await post('/github/push', 'application/x-www-form-urlencoded', body, {
        'X-Hub-Signature-256': sign(body),
      });
      assert.equal(status, 200);
      assert.equal(hotfix.posts[0].text, 'Repo: caremerge/&lt;!here&gt; <!channel>');
      const [attachment] = hotfix.posts[1].attachments;
      assert.equal(attachment.text, 'deploy &lt;!here&gt; &amp; &lt;https://example.com|docs&gt;');
      assert.equal(attachment.fields[1].value, 'caremerge/&lt;!here&gt;');
      assert.equal(attachment.fields[2].value, '&lt;@U123&gt;');
      assert.equal(attachment.fields[3].value, '');
    });

    test('merged release pull request posts to the release channel', async () => {
      const body = jsonBody(pullRequestEvent());
      const status = await post('/github/pr', 'application/json', body, {
        'X-Hub-Signature-256': sign(body),
      });
      assert.equal(status, 200);
      assert.equal(release.posts.length, 2);
      assert.equal(release.posts[0].text, '<!channel>');
      const [attachment] = release.posts[1].attachments;
      assert.equal(attachment.pretext, 'caremerge/tayo: staging released to main by octocat');
      assert.equal(attachment.title_link, 'https://github.com/caremerge/tayo/pull/42');
      assert.deepEqual(backmerge.posts, []);
    });

    test('merged backmerge pull request drops a non-GitHub link', async () => {
      const body = formBody(pullRequestEvent({
        base: { ref: 'development' },
        head: { ref: 'master' },
        html_url: 'https://example.com/pull/42',
        merged_by: { login: '<!channel>' },
      }));
      const status = await post('/github/pr', 'application/x-www-form-urlencoded', body, {
        'X-Hub-Signature-256': sign(body),
      });
      assert.equal(status, 200);
      assert.equal(backmerge.posts.length, 2);
      const [attachment] = backmerge.posts[1].attachments;
      assert.equal(attachment.pretext, 'caremerge/tayo: master backmerged to development by &lt;!channel&gt;');
      assert.equal(attachment.title_link, '');
      assert.deepEqual(release.posts, []);
    });
  });
});
